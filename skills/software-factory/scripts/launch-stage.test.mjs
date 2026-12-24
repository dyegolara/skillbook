import { execPath } from "node:process";
import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { isolateEnv, ownTempRoot } from "../harness/isolated_env.mjs";
import {
  CHAIN_OUTCOMES,
  GIVE_UP_ROUTES,
  ConnectionError,
  INJECTED_LINE_LIMIT_BYTES,
  KEPLER_DATA_DIR,
  NO_KEPLER_ADAPTER,
  RETRY_ATTEMPTS,
  RETRY_SLEEPS_SECONDS,
  SENTINEL_PREFIX,
  VERIFY_MAX_RELAUNCHES,
  VERIFY_POLL_INTERVAL_MS,
  VERIFY_TIMEOUT_MS,
  agentEnvironment,
  buildLaunchScript,
  buildResumeCommand,
  buildRetryWrapper,
  buildSlotCommand,
  buildStageCommand,
  buildTerminalInput,
  chainCore,
  chainLabel,
  commandWithPointer,
  createLabeledSession,
  failureLines,
  findLabeledTerminal,
  firstUsableSlot,
  isConnectionError,
  keplerAdapterId,
  launchHelperPath,
  main,
  parseIdFlags,
  pickAnchor,
  reachApi,
  readKeplerApiBase,
  resolveIds,
  runPinEnvironment,
  runSessionHelper,
  sentinelSeen,
  shellQuote,
  stageLabel,
  stageSlots,
  stageSentinel,
  stripAnsi,
  wakeHelperPath,
  writeLaunchScript,
} from "./launch-stage.mjs";
import {
  AGENTS,
  AGENT_COMMANDS,
  buildAgentCommand,
} from "./agent-commands.mjs";
import {
  DEFAULTS,
  PROVIDER_AGENTS,
  PROVIDER_KEY_VARS,
  PROVIDER_SLOTS,
  providerAgent,
  slotVariableName,
  stageKey,
  stageProviderVarName,
} from "./env-defaults.mjs";
import { grillPin } from "./open-grill-session.mjs";
import { fakeKeplerSocket } from "../harness/kepler_fake_ws.mjs";

// The env-defaults stage key for each launch stage. Every pin value in these
// tests comes from the defaults module — the tests carry no pin literals.
const STAGE_KEY_BY_NAME = {
  "dev-flow": "DEV_FLOW",
  "implement-spec": "IMPLEMENT_SPEC",
  "code-review-loop": "CODE_REVIEW_LOOP",
  "create-pr": "CREATE_PR",
  "babysit-pr": "BABYSIT_PR",
};
const LAUNCH_STAGES = Object.keys(STAGE_KEY_BY_NAME);

/**
 * The definition's default Provider id — the prefix of the DEV_FLOW model.
 * No Provider literal: the tests read the definition.
 */
const DEFAULT_PROVIDER = DEFAULTS.stages.DEV_FLOW.model.split("/")[0];

/** The first slot's launch fields for a stage, read from the defaults module. */
function defaultPin(stage) {
  const pin = DEFAULTS.stages[STAGE_KEY_BY_NAME[stage]];
  return { provider: DEFAULT_PROVIDER, model: pin.model, effort: pin.effort, agent: providerAgent(DEFAULT_PROVIDER) };
}

/** A slot descriptor's four launch fields, the shape these tests assert. */
function slotFields({ provider, model, effort, agent }) {
  return { provider, model, effort, agent };
}

/** A filled first slot for the stage, from the definition's own values. */
function slotEnv(stage, overrides = {}) {
  const key = STAGE_KEY_BY_NAME[stage];
  const pin = DEFAULTS.stages[key];
  return {
    DEV_ENV_PROVIDER: DEFAULT_PROVIDER,
    [`DEV_ENV_MODEL_${key}`]: pin.model,
    [`DEV_ENV_EFFORT_${key}`]: pin.effort,
    ...overrides,
  };
}

/** The openrouter slot for a stage: its Agent is `pi` and its model carries an openrouter prefix. */
function openRouterSlotEnv(stage, overrides = {}) {
  const key = STAGE_KEY_BY_NAME[stage];
  return slotEnv(stage, {
    DEV_ENV_PROVIDER: "openrouter",
    [`DEV_ENV_MODEL_${key}`]: `openrouter/${DEFAULTS.stages[key].model.split("/").at(-1)}`,
    ...overrides,
  });
}

/** The `pi` command shape, expressed from the caller's values. */
function piCommand(pin, pointers) {
  return `pi --print --provider ${pin.provider} --model ${pin.model} --thinking ${pin.effort} ${shellQuote(pointers)}`;
}

/** The default slot's command: opencode's documented headless shape, effort on the model id. */
function defaultCommand(stage, pointers) {
  const pin = defaultPin(stage);
  return `opencode run --model '${pin.model}#${pin.effort}' ${shellQuote(pointers)}`;
}

ownTempRoot();

// The worktree the wrapper tests resume from; the resume command cds into it.
const WORKTREE_PATH = mkdtempSync(join(tmpdir(), "software-factory-wt-"));

function wrapperGiveUpIncludesWake(stdout) {
  return (
    stdout.includes("open-wake-session.mjs") ||
    stdout.includes("stalled-marker.mjs") ||
    stdout.includes(".scratch/software-factory/stalled-") ||
    stdout.includes("WAKE NOTICE")
  );
}

/** Tests resolve pins hermetically: an explicit `{}` env, never the ambient one. */
const NO_ENV = {};

/** A hostile caller env used to prove API keys are not forwarded to agents. */
const LAUNCH_ENV = { DEV_ENV_PROVIDER: "openrouter", [PROVIDER_KEY_VARS.openrouter]: "sk-test" };

/** The wrapper tests' environment: an openrouter slot, whose Agent is `pi`. */
const WRAPPER_ENV = openRouterSlotEnv("dev-flow");
const CODE_REVIEW_WRAPPER_ENV = openRouterSlotEnv("code-review-loop");

// The wrapper's give-up codes as the shell hands them to the wake (strings),
// read from the shared route map instead of projecting CHAIN_OUTCOMES by hand.
function giveUpCode(route) {
  const code = Object.keys(GIVE_UP_ROUTES).find((value) => GIVE_UP_ROUTES[value] === route);
  assert.ok(code, `no give-up route ${route}`);
  return code;
}

const RETRIES_EXHAUSTED = giveUpCode("retriesExhausted");
const SLOT_STEP = giveUpCode("slotStep");

/** The deprecated `opencode-go` Provider key spelling, still read during the transition. */
const DEPRECATED_KEY_VARIABLE = "OPENCODE_GO_API_KEY";

function resumeCommand(stage, spec, pointers, env = NO_ENV) {
  return buildResumeCommand({ stage, spec, pointers, worktreePath: WORKTREE_PATH, env });
}

/** The wrapper text the injected `bash '<file>'` line names. */
function injectedScript(input) {
  const match = /^bash '([^']+)'\n$/.exec(input);
  assert.ok(match, `the injected input is not a bash <file> line: ${JSON.stringify(input)}`);
  return readFileSync(match[1], "utf8");
}

// --- the pins: env-defaults plus DEV_ENV_* ---

test("stageKey maps every launch stage to its env-defaults key and rejects the rest", () => {
  for (const [stage, key] of Object.entries(STAGE_KEY_BY_NAME)) assert.equal(stageKey(stage), key);
  assert.throws(() => stageKey("grill-with-spec"), /unknown stage/i);
  assert.throws(() => stageKey("made-up"), /unknown stage/i);
});

test("the launch helper does not re-export the stage guard", async () => {
  const launch = await import("./launch-stage.mjs");
  assert.equal(Object.hasOwn(launch, "stageKey"), false); // the wake helper imports the real target
});

test("the launch guard rejects the grill stage while the grill helper's grillPin still resolves it", () => {
  // The regression: #162's guard validated against all of DEFAULTS.stages, so
  // `grill` built a launch command instead of erroring. The launch helper's
  // stage set is the launch stages; GRILL belongs to grillPin.
  assert.throws(
    () => stageKey("grill"),
    /unknown stage "grill" — expected one of dev-flow, implement-spec, code-review-loop, create-pr, babysit-pr/
  );
  assert.throws(() => stageKey("GRILL"), /unknown stage/i);
  assert.throws(() => firstUsableSlot("grill", NO_ENV), /unknown stage/i);
  assert.throws(() => buildStageCommand("grill", "pointers", NO_ENV), /unknown stage/i);

  // The split guard: the grill helper resolves GRILL through the same
  // env-defaults tables, including the stage's model, effort and adapterId.
  assert.deepEqual(grillPin({ DEV_ENV_PROVIDER: DEFAULT_PROVIDER }), {
    model: DEFAULTS.stages.GRILL.model,
    effort: DEFAULTS.stages.GRILL.effort,
    adapterId: AGENT_COMMANDS[providerAgent(DEFAULT_PROVIDER)].adapterId,
  });
});

test("an order with no filled slot does not launch: the error names the missing provider", () => {
  for (const stage of LAUNCH_STAGES) {
    assert.throws(() => firstUsableSlot(stage, NO_ENV), /no provider slot is filled .*DEV_ENV_PROVIDER/);
    assert.throws(() => buildStageCommand(stage, "pointers", NO_ENV), /no provider slot is filled/);
  }
});

test("the first usable slot carries the first filled slot's Provider, its stage assignment and its Agent", () => {
  for (const stage of LAUNCH_STAGES) {
    assert.deepEqual(slotFields(firstUsableSlot(stage, slotEnv(stage))), defaultPin(stage));
  }
});

test("a filled slot resolves its own stage model and effort", () => {
  assert.deepEqual(
    slotFields(
      firstUsableSlot("dev-flow", {
        DEV_ENV_PROVIDER: "anthropic",
        DEV_ENV_MODEL_DEV_FLOW: "anthropic/claude-opus-5",
        DEV_ENV_EFFORT_DEV_FLOW: "high",
      })
    ),
    { provider: "anthropic", model: "anthropic/claude-opus-5", effort: "high", agent: "claude-code" }
  );
});

test("a set DEV_ENV_AGENT_<STAGE> changes nothing and errors nothing", () => {
  const slot = slotEnv("dev-flow");
  const expected = slotFields(firstUsableSlot("dev-flow", slot));
  for (const agent of [undefined, "", "gemini", "cursor-cli", "claude-code"]) {
    assert.deepEqual(slotFields(firstUsableSlot("dev-flow", { ...slot, DEV_ENV_AGENT_DEV_FLOW: agent })), expected, String(agent));
    assert.equal(
      buildStageCommand("dev-flow", "pointers", { ...slot, DEV_ENV_AGENT_DEV_FLOW: agent }),
      buildStageCommand("dev-flow", "pointers", slot),
      String(agent)
    );
  }
});

test("a slot that omits its model launches with no model flag; its effort still rides", () => {
  const env = { DEV_ENV_PROVIDER: "openrouter", DEV_ENV_EFFORT_DEV_FLOW: "high" };
  assert.equal(firstUsableSlot("dev-flow", env).model, null);
  assert.equal(
    buildStageCommand("dev-flow", "pointers", env),
    `pi --print --provider openrouter --thinking high 'pointers'`
  );
});

test("a slot that omits its effort launches with no effort flag; the per-stage default is not substituted", () => {
  const env = { DEV_ENV_PROVIDER: "openrouter", DEV_ENV_MODEL_DEV_FLOW: "openrouter/glm-5.3" };
  assert.equal(firstUsableSlot("dev-flow", env).effort, null);
  assert.equal(
    buildStageCommand("dev-flow", "pointers", env),
    `pi --print --provider openrouter --model openrouter/glm-5.3 'pointers'`
  );
  assert.ok(!buildStageCommand("dev-flow", "pointers", env).includes(DEFAULTS.stages.DEV_FLOW.effort));
});

test("an empty slot is skipped and the next filled slot launches", () => {
  const env = {
    DEV_ENV_PROVIDER: "   ",
    DEV_ENV_PROVIDER_FALLBACK_1: "",
    DEV_ENV_PROVIDER_FALLBACK_2: "anthropic",
    DEV_ENV_MODEL_FALLBACK_2_DEV_FLOW: "anthropic/claude-opus-5",
    DEV_ENV_EFFORT_FALLBACK_2_DEV_FLOW: "xhigh",
  };
  assert.deepEqual(slotFields(firstUsableSlot("dev-flow", env)), {
    provider: "anthropic",
    model: "anthropic/claude-opus-5",
    effort: "xhigh",
    agent: "claude-code",
  });
});

test("each slot reads its own model and effort variables", () => {
  const env = {
    DEV_ENV_PROVIDER: "openrouter",
    DEV_ENV_MODEL_DEV_FLOW: "openrouter/first",
    DEV_ENV_EFFORT_DEV_FLOW: "high",
    DEV_ENV_PROVIDER_FALLBACK_1: "anthropic",
    DEV_ENV_MODEL_FALLBACK_1_DEV_FLOW: "anthropic/second",
    DEV_ENV_EFFORT_FALLBACK_1_DEV_FLOW: "xhigh",
  };
  assert.equal(buildStageCommand("dev-flow", "pointers", env), `pi --print --provider openrouter --model openrouter/first --thinking high 'pointers'`);
  assert.equal(stageSlots("dev-flow", env)[1].model, "anthropic/second");
  assert.equal(stageSlots("dev-flow", env)[1].effort, "xhigh");
});

test("a crossed model id fails that slot before the program starts and names the model and Provider", () => {
  const env = { DEV_ENV_PROVIDER: "openrouter", DEV_ENV_MODEL_DEV_FLOW: "anthropic/claude-opus-5" };
  assert.throws(
    () => buildStageCommand("dev-flow", "pointers", env),
    /model id "anthropic\/claude-opus-5" does not belong to provider "openrouter"/
  );
  assert.equal(stageSlots("dev-flow", env)[0].problem, 'model id "anthropic/claude-opus-5" does not belong to provider "openrouter"');
});

test("an all-crossed order stops on the last slot's problem, naming its model id and Provider", () => {
  const env = {
    DEV_ENV_PROVIDER: "openrouter",
    DEV_ENV_MODEL_DEV_FLOW: "anthropic/claude-opus-5",
    DEV_ENV_PROVIDER_FALLBACK_1: "anthropic",
    DEV_ENV_MODEL_FALLBACK_1_DEV_FLOW: "openai/gpt-6",
    DEV_ENV_PROVIDER_FALLBACK_2: "openai",
    DEV_ENV_MODEL_FALLBACK_2_DEV_FLOW: "openrouter/glm-5.3",
  };
  const lastProblem = 'model id "openrouter/glm-5.3" does not belong to provider "openai"';
  assert.throws(() => buildStageCommand("dev-flow", "pointers", env), { message: lastProblem });
  assert.throws(() => firstUsableSlot("dev-flow", env), { message: lastProblem });
});

test("an order that repeats a Provider across slots is accepted and runs the filled slots in order", () => {
  const env = {
    DEV_ENV_PROVIDER: "openrouter",
    DEV_ENV_PROVIDER_FALLBACK_1: "openrouter",
    DEV_ENV_PROVIDER_FALLBACK_2: "openrouter",
  };
  assert.deepEqual(
    stageSlots("dev-flow", env).map((slot) => slot.provider),
    ["openrouter", "openrouter", "openrouter"]
  );
});

test("an off-list provider or unsafe effort is a hard error naming its variable", () => {
  assert.throws(() => buildStageCommand("dev-flow", "pointers", { DEV_ENV_PROVIDER: "wat" }), /DEV_ENV_PROVIDER/);
  assert.throws(
    () =>
      buildStageCommand("dev-flow", "pointers", {
        ...slotEnv("dev-flow"),
        DEV_ENV_EFFORT_DEV_FLOW: "high; rm -rf",
      }),
    /shell-safe token/i
  );
  assert.throws(
    () => buildStageCommand("dev-flow", "pointers", { DEV_ENV_PROVIDER_FALLBACK_1: "wat" }),
    /DEV_ENV_PROVIDER_FALLBACK_1/
  );
});

test("an unknown stage is a hard error before any environment is read", () => {
  assert.throws(() => firstUsableSlot("grill-with-spec", { DEV_ENV_PROVIDER: "wat" }), /unknown stage/i);
  assert.throws(() => buildStageCommand("made-up", "pointers", NO_ENV), /unknown stage/i);
});

test("the adapter check takes the Agent and looks its own row up: hermes carries no adapter", () => {
  for (const agent of AGENTS) {
    if (agent === "hermes") continue;
    assert.equal(keplerAdapterId(agent, "the test consequence"), AGENT_COMMANDS[agent].adapterId);
  }
  assert.throws(
    () => keplerAdapterId("hermes", "the test consequence"),
    (error) => {
      assert.equal(error.message, "hermes has no Kepler adapter — the test consequence");
      assert.equal(error.code, NO_KEPLER_ADAPTER);
      return true;
    }
  );
});

// --- the command: built through the resolved agent's AGENT_COMMANDS row ---

test("commandWithPointer names the pointers: a call that misses them is a readable error, not the quoted literal 'undefined'", () => {
  assert.throws(
    () => commandWithPointer(["pi", "--print", "--model", "glm-4.6"]),
    { message: 'commandWithPointer: the argv must end with the pointers — got "glm-4.6", pointers undefined' },
    "the pointers omitted"
  );
  assert.throws(
    () => commandWithPointer(["pi", "--print", undefined], "pointers"),
    { message: 'commandWithPointer: the argv must end with the pointers — got undefined, pointers "pointers"' },
    "the argv's last element is not the pointers (the old 'undefined' case)"
  );
});

test("commandWithPointer quotes the explicit pointers and shell-tokenizes the rest", () => {
  const pointers = "the maintainer's pointers";
  assert.equal(
    commandWithPointer(["pi", "--print", "--model", "glm-4.6", pointers], pointers),
    "pi --print --model glm-4.6 'the maintainer'\\''s pointers'"
  );
});

test("buildStageCommand pins the slot's provider, model, effort and quotes the pointers", () => {
  assert.equal(
    buildStageCommand("code-review-loop", "the maintainer's pointers", slotEnv("code-review-loop")),
    defaultCommand("code-review-loop", "the maintainer's pointers")
  );
});

test("pointers with an embedded single quote are shell-quoted safely", () => {
  assert.equal(shellQuote("it's #55"), "'it'\\''s #55'");
  assert.equal(
    buildStageCommand("create-pr", "the maintainer's pointers", slotEnv("create-pr")),
    defaultCommand("create-pr", "the maintainer's pointers")
  );
});

test("a filled slot builds the command through its Provider's Agent row", () => {
  const env = {
    DEV_ENV_PROVIDER: "anthropic",
    DEV_ENV_MODEL_DEV_FLOW: "anthropic/claude-opus-5",
    DEV_ENV_EFFORT_DEV_FLOW: "xhigh",
    ANTHROPIC_API_KEY: "sk-ant",
  };
  assert.equal(
    buildStageCommand("dev-flow", "pointers", env),
    "claude -p --model claude-opus-5 --effort xhigh 'pointers'"
  );
});

test("a per-stage Provider slot builds its Provider's Agent command", () => {
  const env = {
    DEV_ENV_PROVIDER_DEV_FLOW: "xai",
    DEV_ENV_MODEL_DEV_FLOW: "xai/grok-4",
    DEV_ENV_EFFORT_DEV_FLOW: "high",
  };
  assert.deepEqual(slotFields(firstUsableSlot("dev-flow", env)), {
    provider: "xai",
    agent: "grok-build",
    model: "xai/grok-4",
    effort: "high",
  });
  assert.equal(buildStageCommand("dev-flow", "pointers", env), "grok -p --model grok-4 --effort high 'pointers'");
});

test("each Provider's slot launches that Provider's Agent", () => {
  for (const provider of Object.keys(PROVIDER_AGENTS)) {
    const agent = providerAgent(provider);
    const pin = { provider, model: `${provider}/model-x`, effort: "high", pointers: "pointers" };
    assert.equal(
      buildSlotCommand({ ...pin, agent }, "pointers"),
      commandWithPointer(buildAgentCommand(agent, pin), "pointers"),
      provider
    );
  }
});

test("the pointers travel as one shell-quoted argument for every Agent row", () => {
  const pointers = "read the report at /tmp/review report's path.md";
  for (const agent of AGENTS) {
    assert.ok(
      commandWithPointer(buildAgentCommand(agent, { provider: "openrouter", model: "openrouter/x", effort: "high", pointers }), pointers).endsWith(shellQuote(pointers)),
      agent
    );
  }
});

// --- provider authentication remains user-managed ---

test("the built command carries no key and no variable prefix, whatever the environment holds", () => {
  const keyVariable = PROVIDER_KEY_VARS[DEFAULT_PROVIDER];
  const keyed = buildStageCommand("dev-flow", "pointers", { ...openRouterSlotEnv("dev-flow"), [keyVariable]: "sk-test" });
  assert.equal(keyed, piCommand({ ...defaultPin("dev-flow"), provider: "openrouter", model: openRouterSlotEnv("dev-flow").DEV_ENV_MODEL_DEV_FLOW }, "pointers"));
  assert.equal(
    keyed,
    buildStageCommand("dev-flow", "pointers", openRouterSlotEnv("dev-flow")),
    "the key's presence changes nothing"
  );
  assert.ok(!keyed.includes("API_KEY"), "no key variable rides the command");
  assert.ok(!keyed.includes("sk-test"), "no key value rides the command");
});

test("every stage's command is byte-identical whether the provider's key resolves or not", () => {
  const keyVariable = PROVIDER_KEY_VARS[DEFAULT_PROVIDER];
  for (const stage of LAUNCH_STAGES) {
    assert.equal(
      buildStageCommand(stage, "pointers", { DEV_ENV_PROVIDER: "openrouter" }),
      buildStageCommand(stage, "pointers", { DEV_ENV_PROVIDER: "openrouter", [keyVariable]: "sk-test" }),
      stage
    );
  }
});

test("agentEnvironment strips provider API keys but preserves ordinary variables", () => {
  const env = {
    PATH: "/bin",
    DEV_ENV_PROVIDER: "anthropic",
    ANTHROPIC_API_KEY: "sk-ant",
    OPENAI_API_KEY: "sk-openai",
    DEV_ENV_API_KEY: "legacy-key",
    GITHUB_TOKEN: "github-token",
    DATABASE_URL: "******db.test/app",
    DOCKER_AUTH_CONFIG: "{\"auths\":{}}",
    AWS_ACCESS_KEY_ID: "access-key",
  };
  assert.deepEqual(agentEnvironment(env), { PATH: "/bin", DEV_ENV_PROVIDER: "anthropic" });
});

test("agentEnvironment drops both the documented and the deprecated provider key spellings", () => {
  const env = {
    PATH: "/bin",
    [PROVIDER_KEY_VARS[DEFAULT_PROVIDER]]: "sk-documented",
    [DEPRECATED_KEY_VARIABLE]: "sk-legacy",
  };
  assert.deepEqual(agentEnvironment(env), { PATH: "/bin" });
});

test("a resolved, a missing and a whitespace-only provider key change nothing about the launch input", async () => {
  const keyVariable = PROVIDER_KEY_VARS[DEFAULT_PROVIDER];
  const slot = openRouterSlotEnv("dev-flow");
  const envs = [
    { ...slot, [keyVariable]: "sk-resolved" },
    { ...slot },
    { ...slot, [keyVariable]: "   " },
    { ...slot, [DEPRECATED_KEY_VARIABLE]: "sk-legacy" },
  ];
  const inputs = [];
  const scripts = [];
  for (const env of envs) {
    const { fetchImpl, WebSocketImpl, inputs: inputBodies } = mockKeplerApi({
      terminals: [{ worktreePath: "/work/tree", label: "Terminal 1", repoId: "r", worktreeId: "w", taskId: "t" }],
      terminalEnv: env,
    });
    const result = await main(["dev-flow", "55", "pointers"], {
      env,
      apiBase: "http://api.test",
      fetchImpl, WebSocketImpl,
      worktreePath: "/work/tree",
      write: () => {},
    });
    assert.equal(result.path, "api");
    inputs.push(inputBodies()[0].input);
    scripts.push(injectedScript(inputBodies()[0].input));
  }
  for (const input of inputs) {
    assert.ok(!input.includes("PROVIDER-CREDENTIAL-CHECK"), "no guard header rides the input");
    assert.ok(!input.includes("PROVIDER-CREDENTIAL-MISMATCH"), "no mismatch marker rides the input");
    assert.ok(!input.includes("sk-resolved") && !input.includes("sk-legacy"), "no key value rides the input");
  }
  for (const script of scripts) {
    assert.equal(script, scripts[0], "the resolved key never changes the launch script");
    assert.ok(!script.includes("PROVIDER-CREDENTIAL-CHECK"), "no guard header rides the script");
    assert.ok(!script.includes("PROVIDER-CREDENTIAL-MISMATCH"), "no mismatch marker rides the script");
    assert.ok(!script.includes("sk-resolved") && !script.includes("sk-legacy"), "no key value rides the script");
  }
});

test("an API launch does not require the caller's API key; authentication is user-managed by Kepler", async () => {
  const { fetchImpl, WebSocketImpl } = mockKeplerApi({ terminalId: "term-auth" });
  const { spawnImpl, calls: spawnCalls } = spawnRecorder();
  const result = await main(
    ["dev-flow", "55", "pointers", "--repo-id", "r", "--worktree-id", "w", "--task-id", "t"],
    {
      env: LAUNCH_ENV,
      apiBase: "http://api.test",
      fetchImpl, WebSocketImpl,
      spawnImpl,
      write: () => {},
    }
  );
  assert.equal(result.path, "api");
  assert.equal(result.terminalId, "term-auth");
  assert.equal(spawnCalls.length, 0);
});

test("a whitespace-only provider API key does not block the user-managed offline fallback", async () => {
  const keyVariable = PROVIDER_KEY_VARS[DEFAULT_PROVIDER];
  const { spawnImpl, calls: spawnCalls } = spawnRecorder();
  const result = await main(["dev-flow", "55", "pointers"], {
    env: { ...openRouterSlotEnv("dev-flow"), [keyVariable]: "   " },
    apiBase: "http://127.0.0.1:1",
    fetchImpl: async () => {
      throw new Error("fetch failed");
    },
    spawnImpl,
    write: () => {},
  });
  assert.equal(result.path, "nohup");
  assert.equal(spawnCalls.length, 1);
  assert.equal(spawnCalls[0][2].env[keyVariable], undefined);
});

test("the injected terminal input fits the terminal's per-line buffer", async () => {
  // This round's failure: the wrapper for a real launch rode one input line of
  // 9.1 KB, and the terminal's input path silently dropped the tail. A long
  // pointers string stands in for that round's script.
  const pointers = `read the review report at ${"a/long/path/".repeat(600)}`;
  const wrapper = buildRetryWrapper("code-review-loop", "55", pointers, WORKTREE_PATH, CODE_REVIEW_WRAPPER_ENV);
  assert.ok(Buffer.byteLength(wrapper) > INJECTED_LINE_LIMIT_BYTES, "the wrapper as one line overflows the buffer");
  assert.equal(INJECTED_LINE_LIMIT_BYTES, 4096);

  const { fetchImpl, WebSocketImpl, inputs } = mockKeplerApi({ terminals: [] });
  const result = await main(
    ["code-review-loop", "55", pointers, "--repo-id", "r", "--worktree-id", "w", "--task-id", "t"],
    {
      env: CODE_REVIEW_WRAPPER_ENV,
      apiBase: "http://api.test",
      fetchImpl, WebSocketImpl,
      worktreePath: WORKTREE_PATH,
      write: () => {},
    }
  );

  assert.equal(result.path, "api");
  const input = inputs()[0].input;
  const longest = Math.max(...input.split("\n").map((line) => Buffer.byteLength(line)));
  assert.ok(longest <= INJECTED_LINE_LIMIT_BYTES, `longest injected line is ${longest} bytes`);
  assert.equal(input.split("\n").filter(Boolean).length, 1, "one injected input line");
  assert.match(input, /^bash '\/.*\/launch\.sh'\n$/, "the injected line runs the script file");
  assert.equal(injectedScript(input), `${wrapper}\n`, "the temp file holds the byte-identical wrapper");
  assert.throws(
    () => buildTerminalInput(`/${"x".repeat(INJECTED_LINE_LIMIT_BYTES)}`),
    /per-line buffer/,
    "a path too long for one terminal line is a hard error, never a truncated injection"
  );
});

// --- the helper's post-injection check: the execution sentinel ---

test("chainCore builds the chain #<spec> <stage> core the sentinel and the FAILED marker use", () => {
  assert.equal(chainCore("55", "dev-flow"), "chain #55 dev-flow");
  assert.equal(chainCore(77, "code-review-loop"), "chain #77 code-review-loop");
  assert.throws(() => chainCore("abc", "dev-flow"), { message: 'spec must be a number — got "abc"' });
  assert.ok(stageSentinel("55", "dev-flow").includes(chainCore("55", "dev-flow")));
  assert.ok(
    buildRetryWrapper("dev-flow", "55", "pointers", WORKTREE_PATH, WRAPPER_ENV).includes(
      `FAILED: ${chainCore("55", "dev-flow")} gave up on provider`
    )
  );
});

test("chainLabel builds the chain #<spec>: <stage> terminal label — the named label shape", () => {
  assert.equal(chainLabel("55", "dev-flow"), "chain #55: dev-flow");
  assert.equal(chainLabel(77, "code-review-loop"), "chain #77: code-review-loop");
  assert.throws(() => chainLabel("abc", "dev-flow"), { message: 'spec must be a number — got "abc"' });
});

test("stageSentinel is the documented CHAIN-STAGE-START line and guards the spec", () => {
  assert.equal(SENTINEL_PREFIX, "CHAIN-STAGE-START:");
  assert.equal(stageSentinel("55", "dev-flow"), "CHAIN-STAGE-START: chain #55 dev-flow");
  assert.throws(() => stageSentinel("spec-55", "dev-flow"), /spec/i);
});

test("the wrapper prints the sentinel as its first action and holds it before attempt 1", () => {
  const wrapper = buildRetryWrapper("dev-flow", "55", "pointers", WORKTREE_PATH, WRAPPER_ENV);
  const assignments = Object.entries(runPinEnvironment(WRAPPER_ENV))
    .map(([name, value]) => `${name}=${shellQuote(value)}`)
    .join(" ");
  assert.ok(wrapper.startsWith("NODE_BIN="));
  assert.ok(
    wrapper.includes(
      `printf '%s\\n' ${shellQuote(stageSentinel("55", "dev-flow"))}; \${CHAIN_SLEEP:-sleep} 1; export ${assignments}; chain_slot=1; chain_total=1;`
    )
  );
});

test("the wrapper names its outcome codes instead of comparing bare numbers", () => {
  const wrapper = buildRetryWrapper("dev-flow", "55", "pointers", WORKTREE_PATH, WRAPPER_ENV);
  assert.ok(wrapper.includes("chain_success=1; chain_retries_exhausted=2; chain_slot_step=3;"));
  assert.ok(wrapper.includes("chain_outcome=$chain_success"));
  assert.ok(wrapper.includes("chain_outcome=$chain_retries_exhausted"));
  assert.ok(wrapper.includes("chain_outcome=$chain_slot_step"));
  assert.ok(!/chain_outcome=[123];/.test(wrapper), "no bare outcome code is assigned");
  assert.ok(!/-ne [12] /.test(wrapper), "no comparison reads a bare outcome code");
});

test("sentinelSeen counts only a standalone sentinel line, never the echoed injection", () => {
  const sentinel = stageSentinel("55", "dev-flow");
  const echoed = `user@host:~/worktree$ ${buildTerminalInput("/tmp/skillbook-chain-test/launch.sh")}`;
  assert.equal(sentinelSeen(echoed, sentinel), false);
  assert.equal(sentinelSeen(`user@host:~/worktree$ \r\n${sentinel}\r\n`, sentinel), true);
  assert.equal(stripAnsi(`\u001b[32m${sentinel}\u001b[0m\r\n`), `${sentinel}\r\n`);
});

// --- the start check on a reused reviewer place ---

const REVIEW_SENTINEL = stageSentinel("77", "code-review-loop");
const OLD_ROUND = ["$ bash '/tmp/skillbook-chain-old/launch.sh'", REVIEW_SENTINEL, "round one done"];
const rows = (count) => Array.from({ length: count }, (_, i) => `round line ${i}`);
const screen = (...lines) => lines.join("\r\n") + "\r\n".repeat(8);
const COLORED_PROMPT = "\u001b[32muser@host\u001b[0m:~/task$ ";
const WIDE_PROMPT = `~/task ${" ".repeat(40)} 12:01`;

/** Each case: the screen before the injection, and the screen the typed (then run) line leaves. */
const REUSED_SCREENS = {
  "a plain prompt": {
    prior: screen(...OLD_ROUND, "$ "),
    after: (line, ...started) => screen(...OLD_ROUND, `$ ${line}`, ...started),
  },
  "a colored prompt": {
    prior: screen(...OLD_ROUND, COLORED_PROMPT),
    after: (line, ...started) => screen(...OLD_ROUND, `${COLORED_PROMPT}${line}`, ...started),
  },
  "a two-line prompt": {
    prior: screen(...OLD_ROUND, "~/task main", "> "),
    after: (line, ...started) => screen(...OLD_ROUND, "~/task main", `> ${line}`, ...started),
  },
  "a right-hand prompt that disappears": {
    prior: screen(...OLD_ROUND, WIDE_PROMPT),
    after: (line, ...started) => screen(...OLD_ROUND, `~/task ${line}`, ...started),
  },
  "a transient prompt that is redrawn": {
    prior: screen(...OLD_ROUND, "~/task main 12:01", "> "),
    after: (line, ...started) => screen(...OLD_ROUND, `% ${line}`, ...started),
  },
  "a scroll that leaves no overlap": {
    prior: screen(...rows(20), "$ "),
    after: (line, ...started) => screen("other output", ...OLD_ROUND, `$ ${line}`, ...started),
  },
  "a scroll inside the prior screen": {
    prior: screen(...rows(20), ...OLD_ROUND, "$ "),
    after: (line, ...started) => screen(...rows(20).slice(10), ...OLD_ROUND, `$ ${line}`, ...started),
  },
  "an injected line that wraps": {
    prior: screen(...OLD_ROUND, "$ "),
    after: (line, ...started) => screen(...OLD_ROUND, `$ ${line.slice(0, 12)}`, line.slice(12), ...started),
  },
  "a raw bash echo that repeats the character at the wrap": {
    prior: screen(...OLD_ROUND, "$ "),
    after: (line, ...started) => screen(...OLD_ROUND, `$ ${line.slice(0, 12)}\r${line.slice(11)}`, ...started),
  },
};

/** Launch a later review round into the reused place whose screen `after` draws. */
async function launchReusedRound(host, { prior, after }, started) {
  const worktreePath = "/work/tree";
  let line;
  const text = () => (line === undefined ? prior : after(line, ...started));
  const common = { env: LAUNCH_ENV, worktreePath, sleepImpl: async () => {}, write: () => {} };
  const args = ["code-review-loop", "77", "round two pointers"];
  if (host === "kepler") {
    const label = "chain #77: code-review-loop";
    const { fetchImpl, WebSocketImpl } = mockKeplerApi({
      terminals: [{ worktreePath, label, id: "term-reuse", repoId: "r", worktreeId: "w", taskId: "t" }],
      handlers: {
        input: (call) => {
          line = call.body.input.trimEnd();
          return okResponse(null);
        },
        placeText: text,
      },
    });
    return main(args, { ...common, apiBase: "http://api.test", fetchImpl, WebSocketImpl });
  }
  const answers = {
    get: () => ({ labels: { "herdr.space": "space-1" } }),
    ls: () => ({ terminals: [{ address: "t-review", cwd: worktreePath, state: "live" }] }),
    send: (argv) => {
      line = argv[2];
      return {};
    },
    read: () => ({ text: text() }),
  };
  const hcRunner = async (argv) => ({ status: 0, stdout: JSON.stringify(answers[argv[0]](argv)), stderr: "" });
  return main(args, { ...common, env: { ...LAUNCH_ENV, HC_TERMINAL_ID: "host-t1" }, hcRunner });
}

for (const host of ["kepler", "hc"]) {
  for (const [name, shape] of Object.entries(REUSED_SCREENS)) {
    test(`a reused ${host} place, ${name}: a typed line that never ran is a wedge`, async () => {
      await assert.rejects(launchReusedRound(host, shape, []), { code: "STAGE_SENTINEL_TIMEOUT" });
    });
    test(`a reused ${host} place, ${name}: the start line after the typed line confirms`, async () => {
      assert.equal((await launchReusedRound(host, shape, [REVIEW_SENTINEL, "$ "])).reused, true);
    });
  }
  test(`a reused ${host} place whose screen does not show the typed line yet is not confirmed`, async () => {
    const shape = { prior: screen(...rows(20), "$ "), after: () => screen(...OLD_ROUND, "$ ") };
    await assert.rejects(launchReusedRound(host, shape, []), { code: "STAGE_SENTINEL_TIMEOUT" });
  });
}

// --- a stage that fills the screen at once ---

/**
 * A place with a 30-row screen on a virtual clock. A typed line runs for real
 * with `env`, whose `sleep` prints `<sleep N>` and returns, and the output is
 * laid on the clock with those waits. The worst case for the check: the script
 * starts 1 ms after a read answered, and every read takes `readMs`.
 */
function virtualPlace({ env, prior = [], readMs = 100 }) {
  let now = 0;
  const shown = prior.map((line) => ({ at: 0, text: `${line}\n` }));
  return {
    type(line) {
      shown.push({ at: now, text: `$ ${line.trimEnd()}\n` });
      const [first, ...rest] = spawnSync("bash", ["-c", line], { encoding: "utf8", env }).stdout.split(/<sleep (\d+)>\n/);
      let at = now + readMs + 1;
      shown.push({ at, text: first });
      for (let i = 0; i < rest.length; i += 2) {
        at += Number(rest[i]) * 1000;
        shown.push({ at, text: rest[i + 1] });
      }
    },
    read() {
      now += readMs;
      const text = shown.filter((entry) => entry.at <= now).map((entry) => entry.text).join("");
      return text.split("\n").slice(-30).join("\r\n");
    },
    sleepImpl: async (ms) => {
      now += ms;
    },
  };
}

for (const host of ["kepler", "hc"]) {
  for (const reused of [false, true]) {
    test(`a stage that fills the screen at once on a ${reused ? "reused" : "new"} ${host} place is launched once and left running`, async () => {
      const dir = mkdtempSync(join(tmpdir(), "launch-stage-burst-"));
      const ran = join(dir, "ran.log");
      writeStub(dir, "pi", `#!/bin/sh\necho ran >> ${shellQuote(ran)}\nseq 1 40\n`);
      writeStub(dir, "sleep", '#!/bin/sh\necho "<sleep $1>"\n');
      const place = virtualPlace({
        env: isolateEnv({ ...process.env, PATH: `${dir}:${process.env.PATH}` }),
        prior: reused ? OLD_ROUND : [],
      });
      const worktreePath = WORKTREE_PATH;
      const label = "chain #77: code-review-loop";
      const deps = { env: LAUNCH_ENV, worktreePath, sleepImpl: place.sleepImpl, write: () => {} };
      const args = ["code-review-loop", "77", "pointers"];
      const requests = [];
      try {
        let result;
        if (host === "kepler") {
          const ids = { repoId: "r", worktreeId: "w", taskId: "t" };
          const { fetchImpl, WebSocketImpl, calls } = mockKeplerApi({
            terminals: [{ worktreePath, label: reused ? label : "Terminal 1", id: "term-1", ...ids }],
            handlers: {
              input: (call) => {
                place.type(call.body.input);
                return okResponse(null);
              },
              placeText: place.read,
            },
          });
          result = await main(args, { ...deps, apiBase: "http://api.test", fetchImpl, WebSocketImpl });
          requests.push(...calls.filter((call) => call.method === "POST").map((call) => call.url.split("/").at(-1)));
        } else {
          const answers = {
            get: ([, id]) => (id === "host-t1" || reused ? { labels: { "herdr.space": "space-1" } } : null),
            ls: () => ({ terminals: reused ? [{ address: "t-review", cwd: worktreePath, state: "live" }] : [] }),
            run: () => ({ address: "t-review" }),
            send: ([, , line]) => {
              place.type(line);
              return {};
            },
            read: () => ({ text: place.read() }),
          };
          const hcRunner = async (argv) => {
            if (!["get", "ls", "read"].includes(argv[0])) requests.push(argv[0]);
            const answer = answers[argv[0]]?.(argv) ?? null;
            return { status: answer === null ? 1 : 0, stdout: JSON.stringify(answer), stderr: "" };
          };
          result = await main(args, { ...deps, env: { ...LAUNCH_ENV, HC_TERMINAL_ID: "host-t1" }, hcRunner });
        }
        assert.equal(result.reused, reused);
        const typed = host === "kepler" ? "input" : "send";
        const opened = host === "kepler" ? "start" : "run";
        assert.deepEqual(requests, reused ? [typed] : [opened, typed], "typed once, nothing closed or reopened");
        assert.equal(readFileSync(ran, "utf8"), "ran\n");
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });
  }
}

test("a reused hc reviewer place does not confirm until this injection prints the sentinel", async () => {
  const worktreePath = "/work/tree";
  const label = "chain #77: code-review-loop";
  const sentinel = stageSentinel("77", "code-review-loop");
  let sendCount = 0;
  const hcCalls = [];
  const hcRunner = async (argv) => {
    hcCalls.push(argv);
    if (argv[0] === "get") {
      return { status: 0, stdout: JSON.stringify({ labels: { "herdr.space": "space-1" } }) };
    }
    if (argv[0] === "ls") {
      return {
        status: 0,
        stdout: JSON.stringify({
          terminals: [{ address: "t-review", cwd: worktreePath, state: "live" }],
        }),
      };
    }
    if (argv[0] === "send") {
      sendCount += 1;
      return { status: 0, stdout: "", stderr: "" };
    }
    if (argv[0] === "read") {
      return {
        status: 0,
        stdout: JSON.stringify({ text: `${sentinel}\n` }),
      };
    }
    throw new Error(`unexpected hc ${argv.join(" ")}`);
  };
  await assert.rejects(
    main(["code-review-loop", "77", "round two pointers"], {
      env: { ...LAUNCH_ENV, HC_TERMINAL_ID: "host-t1" },
      hcRunner,
      worktreePath,
      sleepImpl: async () => {},
      write: () => {},
      timeoutMs: 10,
      pollIntervalMs: 1,
    }),
    (error) => error?.code === "STAGE_SENTINEL_TIMEOUT"
  );
  assert.ok(sendCount >= 1);
  assert.ok(!hcCalls.some((argv) => argv[0] === "run"));
});

test("the verification constants are the recorded choices: 250 ms poll, 5000 ms timeout, one relaunch", () => {
  assert.equal(VERIFY_POLL_INTERVAL_MS, 250);
  assert.equal(VERIFY_TIMEOUT_MS, 5000);
  assert.equal(VERIFY_MAX_RELAUNCHES, 1);
});

// --- the retry wrapper ---

test("the retry wrapper streams stage output while the program runs", () => {
  const wrapper = buildRetryWrapper("dev-flow", "55", "pointers", WORKTREE_PATH, WRAPPER_ENV);
  assert.ok(wrapper.includes('eval "$chain_command" 2>&1 | tee "$chain_mix"'));
  assert.ok(wrapper.includes("chain_status=${PIPESTATUS[0]}"));
  assert.ok(!wrapper.includes('eval "$chain_command" >"$chain_mix" 2>&1; chain_status=$?; cat "$chain_mix"'));
});

test("the retry wrapper attempts the command 5 times with doubling sleeps over a 10-minute window", () => {
  const wrapper = buildRetryWrapper("dev-flow", "55", "pointers", WORKTREE_PATH, WRAPPER_ENV);
  assert.equal(RETRY_ATTEMPTS, 5);
  assert.deepEqual(RETRY_SLEEPS_SECONDS, [40, 80, 160, 320]);
  assert.equal(RETRY_SLEEPS_SECONDS.reduce((total, seconds) => total + seconds, 0), 600);
  assert.ok(wrapper.includes('chain_attempt=1; while [ "$chain_attempt" -le 5 ]; do '));
  assert.ok(
    wrapper.includes('case "$chain_attempt" in 1) sleep 40;; 2) sleep 80;; 3) sleep 160;; 4) sleep 320;; esac;')
  );
});

test("the pinned command sits inside the wrapper unchanged", () => {
  const wrapper = buildRetryWrapper("dev-flow", "55", "pointers", WORKTREE_PATH, WRAPPER_ENV);
  assert.ok(
    wrapper.includes(`chain_command=${shellQuote(buildStageCommand("dev-flow", "pointers", WRAPPER_ENV))}`),
    "the pinned command sits inside the slot's command unchanged"
  );
});

test("the resume command re-enters the protected launch route from the worktree", () => {
  assert.equal(launchHelperPath(), fileURLToPath(new URL("./launch-stage.mjs", import.meta.url)));
  const assignments = Object.entries(runPinEnvironment(NO_ENV))
    .map(([name, value]) => `${name}=${shellQuote(value)}`)
    .join(" ");
  assert.equal(
    buildResumeCommand({
      stage: "dev-flow",
      spec: "55",
      pointers: "pointers",
      worktreePath: WORKTREE_PATH,
      env: NO_ENV,
    }),
    `cd '${WORKTREE_PATH}' && export ${assignments} && node '${launchHelperPath()}' dev-flow 55 'pointers'`
  );
});

test("only allowlisted non-secret pin overrides reach stage children and resume commands", () => {
  const env = {
    DEV_ENV_PROVIDER: "anthropic",
    DEV_ENV_MODEL_IMPLEMENT_SPEC: "anthropic/claude-opus-5",
    DEV_ENV_EFFORT_IMPLEMENT_SPEC: "high",
    DEV_ENV_AGENT_IMPLEMENT_SPEC: "claude-code",
    DEV_ENV_UNKNOWN: "ignored",
    DEV_ENV_API_KEY: "must-not-leak",
    ANTHROPIC_API_KEY: "also-must-not-leak",
  };
  const pins = runPinEnvironment(env);
  const pinNames = [
    ...PROVIDER_SLOTS.flatMap((slot) => [
      slot.providerVar,
      ...Object.keys(DEFAULTS.stages).flatMap((stage) => [
        stageProviderVarName(slot.providerVar, stage),
        slotVariableName(slot.modelVar, stage),
        slotVariableName(slot.effortVar, stage),
      ]),
    ]),
  ];
  assert.deepEqual(
    pins,
    Object.fromEntries(pinNames.map((name) => [name, env[name] === undefined ? "" : env[name].trim()]))
  );

  const exported = Object.entries(pins).map(([name, value]) => `${name}=${shellQuote(value)}`).join(" ");
  const wrapper = buildRetryWrapper("dev-flow", "55", "pointers", WORKTREE_PATH, env);
  assert.ok(wrapper.includes(`; export ${exported}; chain_slot=1;`));
  assert.ok(!wrapper.includes("must-not-leak"));
  assert.ok(!wrapper.includes("ANTHROPIC_API_KEY"));

  const resume = buildResumeCommand({
    stage: "dev-flow",
    spec: "55",
    pointers: "pointers",
    worktreePath: WORKTREE_PATH,
    env,
  });
  assert.ok(resume.startsWith(`cd '${WORKTREE_PATH}' && export ${exported} && node `));
  assert.ok(!resume.includes("must-not-leak"));
  assert.ok(!resume.includes("ANTHROPIC_API_KEY"));
});

test("per-stage Provider names survive runPinEnvironment and appear in the resume command", () => {
  const env = {
    DEV_ENV_PROVIDER_DEV_FLOW: "xai",
    DEV_ENV_PROVIDER_FALLBACK_1_DEV_FLOW: "openrouter",
    DEV_ENV_PROVIDER_BABYSIT_PR: "opencode-go",
  };
  const pins = runPinEnvironment(env);
  assert.equal(pins.DEV_ENV_PROVIDER_DEV_FLOW, "xai");
  assert.equal(pins.DEV_ENV_PROVIDER_FALLBACK_1_DEV_FLOW, "openrouter");
  assert.equal(pins.DEV_ENV_PROVIDER_BABYSIT_PR, "opencode-go");
  const resume = buildResumeCommand({
    stage: "dev-flow",
    spec: "55",
    pointers: "pointers",
    worktreePath: WORKTREE_PATH,
    env,
  });
  assert.ok(resume.includes("DEV_ENV_PROVIDER_DEV_FLOW='xai'"));
  assert.ok(resume.includes("DEV_ENV_PROVIDER_FALLBACK_1_DEV_FLOW='openrouter'"));
  assert.ok(resume.includes("DEV_ENV_PROVIDER_BABYSIT_PR='opencode-go'"));
});

test("empty caller pins clear conflicting server overrides, leaving an empty order that does not launch", () => {
  const serverEnv = {
    DEV_ENV_PROVIDER: "openai",
    DEV_ENV_MODEL_DEV_FLOW: "openai/server-model",
    DEV_ENV_EFFORT_DEV_FLOW: "high",
  };
  const callerPins = runPinEnvironment({
    DEV_ENV_PROVIDER: " ",
    DEV_ENV_MODEL_DEV_FLOW: "",
    DEV_ENV_EFFORT_DEV_FLOW: "\t",
    DEV_ENV_AGENT_DEV_FLOW: undefined,
  });
  const childEnv = { ...serverEnv, ...callerPins };

  assert.throws(
    () => buildStageCommand("dev-flow", "pointers", childEnv),
    /no provider slot is filled/
  );
  const resume = buildResumeCommand({
    stage: "dev-flow",
    spec: "55",
    pointers: "pointers",
    worktreePath: WORKTREE_PATH,
    env: { DEV_ENV_PROVIDER: " ", DEV_ENV_AGENT_DEV_FLOW: "" },
  });
  assert.ok(resume.includes("DEV_ENV_PROVIDER=''"));
});

test("the give-up marker names the spec, the stage and the launch-helper resume command on one line each", () => {
  const wrapper = buildRetryWrapper("code-review-loop", "55", "pointers", WORKTREE_PATH, CODE_REVIEW_WRAPPER_ENV);
  const resume = buildResumeCommand({
    stage: "code-review-loop",
    spec: "55",
    pointers: "pointers",
    worktreePath: WORKTREE_PATH,
    env: CODE_REVIEW_WRAPPER_ENV,
  });
  assert.ok(wrapper.includes("FAILED: chain #55 code-review-loop gave up on provider"));
  assert.ok(wrapper.includes(shellQuote(`FAILED: resume with: ${resume}`)));
  assert.ok(
    !wrapper.includes(
      shellQuote(
        `FAILED: resume with: ${piCommand("code-review-loop", "pointers")}`
      )
    ),
    "the resume line is the launch invocation, not the bare pinned command"
  );
});

test("the wrapper actuates the wake through the sibling helper's absolute path and the resume command", () => {
  const wrapper = buildRetryWrapper("dev-flow", "55", "pointers", WORKTREE_PATH, WRAPPER_ENV);
  const wakePath = wakeHelperPath();
  assert.equal(wakePath, fileURLToPath(new URL("./open-wake-session.mjs", import.meta.url)));
  const resume = resumeCommand("dev-flow", "55", "pointers", WRAPPER_ENV);
  assert.ok(wrapper.includes('NODE_BIN=${CHAIN_NODE:-'));
  assert.ok(
    wrapper.includes(
      `"$NODE_BIN" ${shellQuote(wakePath)} dev-flow 55 ${shellQuote(resume)} --agent "$chain_agent" --outcome "$chain_outcome";`
    )
  );
  assert.ok(!wrapper.includes(`"$NODE_BIN" ${shellQuote(wakePath)} dev-flow 55 ${shellQuote(buildStageCommand("dev-flow", "pointers", WRAPPER_ENV))};`));
});

// --- stepping across the Provider order (ADR-0019, ADR-0020) ---

/** Three filled openrouter slots, each with its own model id. */
const THREE_SLOTS = {
  DEV_ENV_PROVIDER: "openrouter",
  DEV_ENV_MODEL_DEV_FLOW: "openrouter/one",
  DEV_ENV_EFFORT_DEV_FLOW: "max",
  DEV_ENV_PROVIDER_FALLBACK_1: "openrouter",
  DEV_ENV_MODEL_FALLBACK_1_DEV_FLOW: "openrouter/two",
  DEV_ENV_EFFORT_FALLBACK_1_DEV_FLOW: "high",
  DEV_ENV_PROVIDER_FALLBACK_2: "openrouter",
  DEV_ENV_MODEL_FALLBACK_2_DEV_FLOW: "openrouter/three",
  DEV_ENV_EFFORT_FALLBACK_2_DEV_FLOW: "xhigh",
};

/**
 * A PATH whose `pi`, `sleep` and `node` are stubs: every command lands in one
 * event log as `pi <argv>`, sleeps return immediately, and `pi` exits 0 only
 * for the model ids named in `succeed`. `node` (the wake) is stubbed too.
 */
function slotStubEnvironment({ succeed = [], slowFirstSeconds = 0 } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "launch-stage-slots-"));
  const log = join(dir, "events.log");
  const count = join(dir, "pi.count");
  const slow =
    slowFirstSeconds === 0
      ? ""
      : `n=0; [ -f ${shellQuote(count)} ] && n=$(cat ${shellQuote(count)}); n=$((n+1)); echo "$n" > ${shellQuote(count)}\n` +
        `if [ "$n" -eq 1 ]; then end=$(( $(date +%s) + ${slowFirstSeconds} )); while [ "$(date +%s)" -lt "$end" ]; do :; done; fi\n`;
  writeStub(
    dir,
    "pi",
    `#!/bin/sh
${slow}echo "pi $*" >> ${shellQuote(log)}
case "$*" in ${succeed
      .map((model) => `*${shellQuote(model)}*) exit 0;;`)
      .join(" ")} esac
exit 1
`
  );
  writeStub(
    dir,
    "sleep",
    `#!/bin/sh
exit 0
`
  );
  writeStub(
    dir,
    "node",
    `#!/bin/sh
case "$1" in
  *usage-limit*|*stalled-marker*) exec ${shellQuote(process.execPath)} "$@" ;;
esac
echo "wake $*" >> ${shellQuote(log)}
exit 0
`
  );
  return { dir, log, env: isolateEnv({ ...process.env, PATH: `${dir}:${process.env.PATH}`, CHAIN_NODE: "node" }) };
}

function runSlotWrapper(stage, spec, pointers, env, wrapperEnv, options) {
  return spawnSync("bash", ["-c", buildRetryWrapper(stage, spec, pointers, WORKTREE_PATH, wrapperEnv, options)], {
    encoding: "utf8",
    env,
  });
}

test("a failure before work steps through the filled slots in order and stops on the last", () => {
  const { dir, log, env } = slotStubEnvironment();
  try {
    const result = runSlotWrapper("dev-flow", "55", "pointers", env, THREE_SLOTS, { workBegunSeconds: 60 });
    const lines = readFileSync(log, "utf8").trim().split("\n");
    assert.deepEqual(lines.slice(0, 3), [
      "pi --print --provider openrouter --model openrouter/one --thinking max pointers",
      "pi --print --provider openrouter --model openrouter/two --thinking high pointers",
      "pi --print --provider openrouter --model openrouter/three --thinking xhigh pointers",
    ]);
    assert.equal(lines.filter((line) => line.startsWith("pi ")).length, 3, "each slot ran once");
    assert.ok(wrapperGiveUpIncludesWake(result.stdout));
    assert.ok(result.stdout.includes("FAILED: provider 'openrouter': exited 1 before work began"));
    assert.ok(result.stdout.includes("FAILED: chain #55 dev-flow gave up on provider 'openrouter'"));
    assert.ok(result.stdout.includes("FAILED: launch error: exited 1 before work began"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("an empty slot in the middle is skipped, never sent as an empty provider", () => {
  const env = {
    DEV_ENV_PROVIDER: "openrouter",
    DEV_ENV_MODEL_DEV_FLOW: "openrouter/one",
    DEV_ENV_PROVIDER_FALLBACK_2: "openrouter",
    DEV_ENV_MODEL_FALLBACK_2_DEV_FLOW: "openrouter/three",
  };
  const { dir, log, env: pathEnv } = slotStubEnvironment();
  try {
    runSlotWrapper("dev-flow", "55", "pointers", pathEnv, env, { workBegunSeconds: 60 });
    const commands = readFileSync(log, "utf8")
      .trim()
      .split("\n")
      .filter((line) => line.startsWith("pi "));
    assert.equal(commands.length, 2);
    assert.ok(commands[0].includes("openrouter/one"));
    assert.ok(commands[1].includes("openrouter/three"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a crossed model id fails that slot before the program starts and the next slot runs", () => {
  const env = {
    DEV_ENV_PROVIDER: "openrouter",
    DEV_ENV_MODEL_DEV_FLOW: "anthropic/claude-opus-5",
    DEV_ENV_PROVIDER_FALLBACK_1: "openrouter",
    DEV_ENV_MODEL_FALLBACK_1_DEV_FLOW: "openrouter/two",
  };
  assert.equal(
    buildStageCommand("dev-flow", "p", env),
    "pi --print --provider openrouter --model openrouter/two 'p'",
    "the single-command form launches the first usable slot"
  );
  const { dir, log, env: pathEnv } = slotStubEnvironment({ succeed: ["openrouter/two"] });
  try {
    const result = runSlotWrapper("dev-flow", "55", "pointers", pathEnv, env, { workBegunSeconds: 60 });
    const lines = readFileSync(log, "utf8").trim().split("\n");
    assert.equal(lines.length, 1, "only the second slot's program ran");
    assert.ok(lines[0].includes("openrouter/two"));
    assert.ok(
      result.stdout.includes(
        `FAILED: provider 'openrouter': model id "anthropic/claude-opus-5" does not belong to provider "openrouter"`
      )
    );
    assert.ok(!result.stdout.includes("gave up"), "the second slot succeeded");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the last filled slot's crossed model id stops the launch with the model and Provider named", () => {
  const env = {
    DEV_ENV_PROVIDER: "openrouter",
    DEV_ENV_MODEL_DEV_FLOW: "anthropic/claude-opus-5",
  };
  const { dir, log, env: pathEnv } = slotStubEnvironment();
  try {
    const result = runSlotWrapper("dev-flow", "55", "pointers", pathEnv, env, { workBegunSeconds: 60 });
    assert.equal(readFileSync(log, "utf8").trim().split("\n").filter((line) => line.startsWith("pi ")).length, 0);
    assert.ok(result.stdout.includes("FAILED: chain #55 dev-flow gave up on provider 'openrouter'"));
    assert.ok(
      result.stdout.includes(
        `FAILED: launch error: model id "anthropic/claude-opus-5" does not belong to provider "openrouter"`
      )
    );
    assert.ok(wrapperGiveUpIncludesWake(result.stdout));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a failure after work has begun stays on that Provider with today's retry schedule", () => {
  const { dir, log, env } = slotStubEnvironment();
  try {
    const result = runSlotWrapper("dev-flow", "55", "pointers", env, THREE_SLOTS, { workBegunSeconds: 0 });
    const commands = readFileSync(log, "utf8")
      .trim()
      .split("\n")
      .filter((line) => line.startsWith("pi "));
    assert.equal(commands.length, RETRY_ATTEMPTS, "the first Provider's retries run");
    assert.ok(commands.every((line) => line.includes("openrouter/one")), "no step to the later slots");
    assert.ok(result.stdout.includes("FAILED: launch error: exited 1 after 5 attempts"));
    assert.ok(wrapperGiveUpIncludesWake(result.stdout));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("once work has begun, a later fast failure stays on that Provider", () => {
  const { dir, log, env } = slotStubEnvironment({ slowFirstSeconds: 2 });
  try {
    const result = runSlotWrapper("dev-flow", "55", "pointers", env, THREE_SLOTS, { workBegunSeconds: 1 });
    const commands = readFileSync(log, "utf8")
      .trim()
      .split("\n")
      .filter((line) => line.startsWith("pi "));
    assert.equal(commands.length, RETRY_ATTEMPTS, "the first Provider keeps today's five retries");
    assert.ok(commands.every((line) => line.includes("openrouter/one")), "no step to the later slots");
    assert.ok(result.stdout.includes("FAILED: launch error: exited 1 after 5 attempts"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the wake opens on the Agent of the slot that gave up", () => {
  const env = {
    DEV_ENV_PROVIDER: "openrouter",
    DEV_ENV_MODEL_DEV_FLOW: "openrouter/one",
    DEV_ENV_PROVIDER_FALLBACK_1: "anthropic",
    DEV_ENV_MODEL_FALLBACK_1_DEV_FLOW: "anthropic/claude-opus-5",
  };
  const { dir, log, env: pathEnv } = slotStubEnvironment();
  // The command binaries differ; stub claude too so both slots fail instantly.
  writeStub(dir, "claude", `#!/bin/sh
echo "claude $*" >> ${shellQuote(log)}
exit 1
`);
  try {
    const result = runSlotWrapper("dev-flow", "55", "pointers", pathEnv, env, { workBegunSeconds: 60 });
    assert.ok(wrapperGiveUpIncludesWake(result.stdout), "the wake actuation ran");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("each launching skill runs its helpers from an isolated installed folder", async () => {
  const installed = mkdtempSync(join(tmpdir(), "software-factory-installed-"));
  try {
    for (const skill of ["grill-with-spec", "dev-flow", "code-review-loop"]) {
      const folder = join(installed, skill);
      cpSync(new URL(`../${skill}/`, import.meta.url), folder, { recursive: true });
      const { main: installedMain } = await import(pathToFileURL(join(folder, "scripts/launch-stage.mjs")));
      const { fetchImpl, WebSocketImpl, calls } = mockKeplerApi({ terminals: [] });
      await installedMain(
        ["dev-flow", "55", "pointers", "--repo-id", "r", "--worktree-id", "w", "--task-id", "t"],
        { env: LAUNCH_ENV, apiBase: "http://api.test", fetchImpl, WebSocketImpl, worktreePath: "/work/tree", write: () => {} }
      );
      assert.equal(calls[0].body.worktreePath, "/work/tree");
      const wake = await import(pathToFileURL(join(folder, "scripts/open-wake-session.mjs")));
      assert.equal(typeof wake.main, "function");
      if (skill === "code-review-loop") {
        const grill = await import(pathToFileURL(join(folder, "scripts/open-grill-session.mjs")));
        assert.equal(typeof grill.main, "function");
      }
    }
  } finally {
    rmSync(installed, { recursive: true, force: true });
  }
});

test("direct helper entrypoints execute when invoked through symlinked skill installs", () => {
  const installed = mkdtempSync(join(tmpdir(), "software-factory-symlink-"));
  try {
    const launchLink = join(installed, "launch-stage.mjs");
    const wakeLink = join(installed, "open-wake-session.mjs");
    symlinkSync(fileURLToPath(new URL("./launch-stage.mjs", import.meta.url)), launchLink);
    symlinkSync(fileURLToPath(new URL("./open-wake-session.mjs", import.meta.url)), wakeLink);

    const launch = spawnSync(process.execPath, [launchLink], { encoding: "utf8", env: isolateEnv(process.env) });
    assert.equal(launch.status, 1);
    assert.match(launch.stderr, /usage: launch-stage\.mjs/);

    const wake = spawnSync(process.execPath, [wakeLink], { encoding: "utf8", env: isolateEnv(process.env) });
    assert.equal(wake.status, 1);
    assert.match(wake.stderr, /open-wake-session: usage:/);
  } finally {
    rmSync(installed, { recursive: true, force: true });
  }
});

test("the shared fresh/re-entry status request encodes all required fields safely", () => {
  const text = readFileSync(new URL("./kepler-status.sh", import.meta.url), "utf8");
  const command = /-d "\$\((jq -n[\s\S]*?)\)" \\/.exec(text)?.[1];
  assert.ok(command, "the status terminal body must be constructed with jq");
  const worktreePath = '/work/a "quoted"\\tree';
  const result = spawnSync("bash", ["-c", command], {
    encoding: "utf8",
    env: isolateEnv({ ...process.env, REPO_ID: "r", WORKTREE_ID: "w", TASK_ID: "t", WORKTREE: worktreePath, SPEC: "55" }),
  });
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), {
    repoId: "r", worktreeId: "w", taskId: "t", worktreePath, label: "chain #55: status",
  });
});

test("the status loop surfaces printed FAILED markers and ignores the wrapper's quoted echo", () => {
  const text = readFileSync(new URL("./kepler-status.sh", import.meta.url), "utf8");
  assert.ok(!text.includes("terminal/buffer"), "Kepler has no buffer route (ADR-0028)");
  assert.ok(text.includes('node "$PLACE_TEXT" "$API" "$tid"'), "the loop reads each chain place over the /ws reader");
  assert.ok(text.includes("/kepler-ws-place-text.mjs\""), "the reader is the packaged /ws helper");
  const pattern = /\| grep -Eq "([^"]+)"/.exec(text)?.[1];
  assert.ok(pattern, "the loop must grep the stripped place text for the FAILED marker");
  assert.ok(text.includes("and .label != $status"), "the loop must skip the status terminal's own buffer");
  const marker = pattern.replace("$SPEC", "55");
  const matches = (sample) => spawnSync("grep", ["-Eq", marker], { input: sample, env: isolateEnv(process.env) }).status === 0;
  assert.equal(matches("\rFAILED: chain #55 dev-flow gave up after 5 attempts\r\n"), true);
  assert.equal(
    matches("$ printf '%s\\n' 'FAILED: chain #55 dev-flow gave up after 5 attempts' 'FAILED: resume with: pi --print ...'\n"),
    false
  );
  assert.equal(matches("FAILED: resume with: pi --print ...\n"), false);
});

test("the status loop passes worktree values as quoted shell assignments", () => {
  const text = readFileSync(new URL("./kepler-status.sh", import.meta.url), "utf8");
  assert.ok(text.includes('git -C "$WORKTREE"'), "the loop uses the WORKTREE variable");
  assert.ok(text.includes('curl -sf --max-time 5 "$API/terminal/list"'), "the loop uses the API variable");
  assert.ok(text.includes('FAILED: chain #$SPEC '), "the loop uses the SPEC variable");
  assert.ok(!/__WORKTREE__|__API__|__SPEC__/.test(text), "the loop does not substitute values into code");

  const marker = join(tmpdir(), `software-factory-injection-${process.pid}`);
  rmSync(marker, { force: true });
  const worktreePath = `/work/tree & "$(touch ${marker})"`;
  const placeText = `/skills/it's $(touch ${marker})/kepler-ws-place-text.mjs`;
  // The script's own line, run on a loop body that prints what reached it.
  const render = /^ *LOOP=\$\(printf .*\)$/m.exec(text)?.[0];
  assert.ok(render, "the script renders the loop with printf");
  const result = spawnSync("bash", ["-c", `${render}\neval "$LOOP"`], {
    encoding: "utf8",
    env: isolateEnv({
      ...process.env,
      WORKTREE: worktreePath,
      API: "http://api.test",
      SPEC: "55",
      PLACE_TEXT: placeText,
      LOOP: `printf '%s\\n' "$WORKTREE" "$API" "$SPEC" "$PLACE_TEXT"`,
    }),
  });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, `${worktreePath}\nhttp://api.test\n55\n${placeText}\n`);
  assert.equal(existsSync(marker), false);
});

test("the status loop lists the open sub-issues of the chain's spec", () => {
  const home = mkdtempSync(join(tmpdir(), "kepler-status-tickets-"));
  try {
    const stub = (name, body) => writeFileSync(join(home, name), `#!/usr/bin/env bash\n${body}\n`, { mode: 0o755 });
    // Kepler: one session for this conversation, no terminal yet; the loop
    // typed into the new terminal is kept in input.json. That body names the
    // other routes, so its case comes first.
    stub("curl", `case "$*" in
  *terminal/input*) printf '%s' "\${@: -1}" > "$STUB_DIR/input.json" ;;
  *terminal/list*) echo '[]' ;;
  *agent/sessions*) printf '[{"worktreePath":"%s","id":"s","repoId":"r","worktreeId":"w","taskId":"t"}]' "$WORKTREE" ;;
  *terminal/start*) echo '{"terminalId":"term"}' ;;
esac`);
    // gh: like the real one, --jq takes one value and a stray argument is an error.
    stub("gh", `[ "$1 $2" = "issue list" ] || exit 1
shift 2
filter=.
while [ $# -gt 0 ]; do
  case "$1" in
    --jq) filter="$2"; shift 2 ;;
    --state|--limit|--json) shift 2 ;;
    *) echo "unknown arguments [\\"$1\\"]" >&2; exit 1 ;;
  esac
done
jq -r "$filter" "$STUB_DIR/issues.json"`);
    writeFileSync(join(home, "issues.json"), JSON.stringify([
      { number: 61, state: "OPEN", title: "First ticket", parent: { number: 55 } },
      { number: 62, state: "OPEN", title: "Ticket of another spec", parent: { number: 555 } },
      { number: 63, state: "OPEN", title: "Issue with no parent", parent: null },
      { number: 64, state: "OPEN", title: "Second ticket", parent: { number: 55 } },
    ]));
    const env = isolateEnv({
      ...process.env,
      PATH: `${home}:${process.env.PATH}`,
      STUB_DIR: home,
      SPEC: "55",
      WORKTREE: home,
      KEPLER_SESSION_ID: "s",
    }, home);
    const opened = spawnSync("bash", [fileURLToPath(new URL("./kepler-status.sh", import.meta.url))], { encoding: "utf8", env });
    assert.equal(opened.status, 0, opened.stderr);

    // One pass of the loop: its closing sleep ends the shell.
    const { input } = JSON.parse(readFileSync(join(home, "input.json"), "utf8"));
    const pass = spawnSync("bash", ["-c", `sleep() { exit 0; }\n${input}`], { encoding: "utf8", env });
    const listing = /-- fix tickets:\n([\s\S]*?)\n-- chain terminals:/.exec(pass.stdout)?.[1];
    assert.equal(listing, "#61 OPEN First ticket\n#64 OPEN Second ticket\n", pass.stderr);
    assert.doesNotMatch(pass.stderr, /unknown arguments/);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

/** The environment the status script and its loop run in, with the stubs in `home`. */
function statusEnv(home) {
  return isolateEnv({
    ...process.env,
    PATH: `${home}:${process.env.PATH}`,
    STUB_DIR: home,
    SPEC: "55",
    WORKTREE: home,
    KEPLER_SESSION_ID: "s",
  }, home);
}

/**
 * The input the status script types into its place, run against stubs written in
 * `home`. `places` maps each chain place's label to the body of the reader that
 * stands in for `node`; `listCall` is the body of the loop's `/terminal/list`
 * call. All of them can use `$STUB_DIR`.
 */
function typedStatusInput(home, places = {}, listCall = 'cat "$STUB_DIR/list.json"') {
  const stub = (name, body) => writeFileSync(join(home, name), `#!/usr/bin/env bash\n${body}\n`, { mode: 0o755 });
  stub("gh", "echo '[]'");
  // Until the loop has been typed, the script itself lists the terminals.
  stub("curl", `case "$*" in
  *terminal/input*) printf '%s' "\${@: -1}" > "$STUB_DIR/input.json" ;;
  *terminal/list*) if [ -e "$STUB_DIR/input.json" ]; then ${listCall}; else cat "$STUB_DIR/list.json"; fi ;;
  *agent/sessions*) printf '[{"worktreePath":"%s","id":"s","repoId":"r","worktreeId":"w","taskId":"t"}]' "$WORKTREE" ;;
  *terminal/start*) echo '{"terminalId":"term"}' ;;
esac`);
  const cases = Object.values(places).map((body, i) => `  t${i}) ${body} ;;`);
  stub("node", `case "$3" in\n${cases.join("\n")}\nesac`);
  writeFileSync(join(home, "list.json"), JSON.stringify(
    Object.keys(places).map((label, i) => ({ id: `t${i}`, worktreePath: home, label, exited: false }))
  ));
  const opened = spawnSync("bash", [fileURLToPath(new URL("./kepler-status.sh", import.meta.url))], { encoding: "utf8", env: statusEnv(home) });
  assert.equal(opened.status, 0, opened.stderr);
  return JSON.parse(readFileSync(join(home, "input.json"), "utf8")).input;
}

/** What the status loop prints until its `sleep` has been called `passes` times. */
function statusLoopOutput(places, { passes = 1, listCall } = {}) {
  const home = mkdtempSync(join(tmpdir(), "kepler-status-failed-"));
  try {
    const input = typedStatusInput(home, places, listCall);
    const sleepStub = `slept=0; sleep() { echo "sleep $1"; slept=$((slept + 1)); [ $slept -lt ${passes} ] || exit 0; }`;
    return spawnSync("bash", ["-c", `${sleepStub}\n${input}`], { encoding: "utf8", env: statusEnv(home), timeout: 30_000 }).stdout;
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}

/** The failed-stages lines from one pass of the status loop. */
function failedStages(places, options) {
  return /-- failed stages:\n([\s\S]*)sleep 30\n$/.exec(statusLoopOutput(places, options))?.[1];
}

test("no line the status script types into the place is a comment, which interactive zsh would run", (t) => {
  const home = mkdtempSync(join(tmpdir(), "kepler-status-typed-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const typed = typedStatusInput(home);
  assert.match(typed, /^while true; do$/m);
  assert.deepEqual(typed.split("\n").filter((line) => line.trimStart().startsWith("#")), []);
});

test("the status loop comes back for another pass after 30 seconds", () => {
  const output = statusLoopOutput({ "chain #55: dev-flow": "echo 'FAILED: chain #55 dev-flow gave up'" }, { passes: 3 });
  const pass = "-- failed stages:\n  chain #55: dev-flow\nsleep 30\n";
  assert.equal(output.split(pass).length - 1, 3, output);
});

test("the status loop shows a terminal list it cannot read as unreadable, and waits for it only so long", () => {
  const places = { "chain #55: dev-flow": "echo 'FAILED: chain #55 dev-flow gave up'" };
  for (const listCall of [
    "exit 7", // refused
    "echo 'Internal Server Error'",
    "echo '{\"error\":\"x\"}'",
    // A silent server: only a call with a time limit gives up on it.
    `case "$*" in *"--max-time 5 "*) exit 28 ;; *) command sleep 2; echo '[]' ;; esac`,
  ]) {
    const output = statusLoopOutput(places, { listCall });
    assert.match(output, /-- chain terminals:\n {2}\(unreadable\)\n\n-- failed stages:\n {2}\(unreadable\)\nsleep 30\n$/, listCall);
  }
  assert.match(statusLoopOutput(places), /-- chain terminals:\n"label":"chain #55: dev-flow"\n/);
});

test("the status loop shows a place it cannot read as unreadable, not as a chain with no failed stage", () => {
  assert.equal(
    failedStages({
      "chain #55: babysit-pr": "echo 'still working'",
      "chain #55: code-review-loop": "echo 'Timed out reading place text' >&2; exit 1",
      "chain #55: dev-flow": "echo 'FAILED: chain #55 dev-flow gave up'",
    }),
    "  chain #55: code-review-loop (unreadable)\n  chain #55: dev-flow\n"
  );
  assert.equal(failedStages({ "chain #55: dev-flow": "echo 'still working'" }), "  (none)\n");
  assert.equal(failedStages({}), "  (none)\n");
});

test("the status loop reads its places at the same time, so several silent ones cost one timeout", () => {
  // Each read answers only once all three have started, and gives up after 5 s.
  const together = `touch "$STUB_DIR/started-$3"
    for _ in $(seq 50); do
      set -- "$STUB_DIR"/started-*
      [ $# -eq 3 ] && { echo 'FAILED: chain #55 read together'; exit 0; }
      sleep 0.1
    done
    exit 1`;
  assert.equal(
    failedStages({ "chain #55: a": together, "chain #55: b": together, "chain #55: c": together }),
    "  chain #55: a\n  chain #55: b\n  chain #55: c\n"
  );
});

test("the Kepler status script exits before CHAIN-IDS when this conversation has no id triple", () => {
  const home = mkdtempSync(join(tmpdir(), "kepler-status-home-"));
  try {
    const result = spawnSync("bash", [fileURLToPath(new URL("./kepler-status.sh", import.meta.url))], {
      encoding: "utf8",
      env: isolateEnv({ PATH: process.env.PATH, SPEC: "55", TMPDIR: home }, home),
    });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /no KEPLER_SESSION_ID/);
    assert.equal(result.stdout.includes("CHAIN-IDS"), false);
    assert.equal(result.stdout.includes("--repo-id"), false);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("stageLabel delegates to chainLabel for the packaged helpers", () => {
  assert.equal(stageLabel(77, "code-review-loop"), "chain #77: code-review-loop");
  assert.equal(stageLabel("55", "dev-flow"), "chain #55: dev-flow");
  assert.throws(() => stageLabel("not-a-number", "dev-flow"), /spec/i);
});

// --- the four-piece contract: explicit id flags ---

test("parseIdFlags returns undefined fields when no id flags are given", () => {
  assert.deepEqual(parseIdFlags(["dev-flow", "55", "pointers"]), {
    repoId: undefined,
    worktreeId: undefined,
    taskId: undefined,
  });
});

test("parseIdFlags reads the three id flags", () => {
  assert.deepEqual(
    parseIdFlags(["dev-flow", "55", "pointers", "--repo-id", "r", "--worktree-id", "w", "--task-id", "t"]),
    { repoId: "r", worktreeId: "w", taskId: "t" }
  );
});

test("parseIdFlags throws on a partial id set", () => {
  assert.throws(() => parseIdFlags(["dev-flow", "55", "pointers", "--repo-id", "r"]), /--repo-id/);
  assert.throws(() => parseIdFlags(["--worktree-id", "w"]), /--repo-id/);
});

test("parseIdFlags throws when a flag value is missing", () => {
  assert.throws(() => parseIdFlags(["dev-flow", "55", "pointers", "--task-id"]), /--task-id/);
});

// --- the four-piece contract: anchor preference ---

test("pickAnchor prefers a chain-labeled terminal on the worktree", () => {
  const worktreePath = "/work/tree";
  const terminals = [
    { worktreePath, label: "Terminal 1", repoId: "plain", worktreeId: "plain", taskId: "plain" },
    { worktreePath, label: "chain #55: implement-spec", repoId: "chain", worktreeId: "chain", taskId: "chain" },
  ];
  assert.equal(pickAnchor(terminals, worktreePath).repoId, "chain");
});

test("pickAnchor accepts any terminal on the worktree when none is chain-labeled", () => {
  const worktreePath = "/work/tree";
  const terminals = [
    { worktreePath: "/somewhere/else", label: "chain #41: dev-flow" },
    { worktreePath, label: "Terminal 1", repoId: "plain", worktreeId: "plain", taskId: "plain" },
  ];
  assert.equal(pickAnchor(terminals, worktreePath).repoId, "plain");
});

test("pickAnchor returns null when the worktree has no terminal", () => {
  assert.equal(pickAnchor([{ worktreePath: "/elsewhere", label: "chain #41: dev-flow" }], "/work/tree"), null);
  assert.equal(pickAnchor([], "/work/tree"), null);
  assert.equal(pickAnchor(undefined, "/work/tree"), null);
});

test("pickAnchor only reuses a chain terminal for the requested spec", () => {
  const worktreePath = "/work/tree";
  const terminals = [
    { worktreePath, label: "chain #41: dev-flow", repoId: "wrong", worktreeId: "wrong", taskId: "wrong" },
    { worktreePath, label: "chain #55: implement-spec", repoId: "right", worktreeId: "right", taskId: "right" },
  ];
  assert.equal(pickAnchor(terminals, worktreePath, "55").repoId, "right");
  assert.equal(pickAnchor(terminals.slice(0, 1), worktreePath, "55"), null);
});

test("pickAnchor may use an unlabeled terminal when no chain terminal exists for another spec", () => {
  const worktreePath = "/work/tree";
  const terminals = [
    { worktreePath, label: "chain #41: dev-flow", repoId: "wrong" },
    { worktreePath, label: "Terminal 1", repoId: "plain" },
  ];
  assert.equal(pickAnchor(terminals, worktreePath, "55"), null);
  assert.equal(
    pickAnchor([{ worktreePath, label: "Terminal 1", repoId: "plain" }], worktreePath, "55").repoId,
    "plain"
  );
});

test("resolveIds returns the explicit flags without touching the API", async () => {
  const ids = await resolveIds({
    apiBase: "http://api.test",
    fetchImpl: async () => {
      throw new Error("the API must not be called");
    },
    worktreePath: "/work/tree",
    flags: { repoId: "r", worktreeId: "w", taskId: "t" },
  });
  assert.deepEqual(ids, { repoId: "r", worktreeId: "w", taskId: "t" });
});

test("resolveIds derives ids from a terminal on the worktree when no flags are given", async () => {
  const { fetchImpl } = mockKeplerApi({
    terminals: [{ worktreePath: "/work/tree", label: "Terminal 1", repoId: "r", worktreeId: "w", taskId: "t" }],
  });
  const ids = await resolveIds({ apiBase: "http://api.test", fetchImpl, worktreePath: "/work/tree" });
  assert.deepEqual(ids, { repoId: "r", worktreeId: "w", taskId: "t" });
});

test("resolveIds throws when there are no flags and no anchor", async () => {
  const { fetchImpl } = mockKeplerApi({ terminals: [] });
  await assert.rejects(
    resolveIds({ apiBase: "http://api.test", fetchImpl, worktreePath: "/work/tree" }),
    /no terminal on/
  );
});

test("resolveIds rejects an anchor chain from a different spec", async () => {
  const { fetchImpl } = mockKeplerApi({
    terminals: [{
      worktreePath: "/work/tree",
      label: "chain #41: dev-flow",
      repoId: "r",
      worktreeId: "w",
      taskId: "t",
    }],
  });
  await assert.rejects(
    resolveIds({ apiBase: "http://api.test", fetchImpl, worktreePath: "/work/tree", spec: "55" }),
    /no terminal matching spec #55/
  );
});

// --- reachApi: the one reach-the-API step ---

test("reachApi resolves the explicit flags against the injected base without touching the API", async () => {
  const reached = await reachApi({
    apiBase: "http://api.test",
    fetchImpl: async () => {
      throw new Error("the API must not be called");
    },
    worktreePath: "/work/tree",
    flags: { repoId: "r", worktreeId: "w", taskId: "t" },
  });
  assert.deepEqual(reached, {
    ok: true,
    apiBase: "http://api.test",
    ids: { repoId: "r", worktreeId: "w", taskId: "t" },
  });
});

test("reachApi derives the base from the data dir and the ids from the anchor terminal", async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "reach-api-"));
  const worktreePath = "/work/tree";
  const { fetchImpl, calls } = mockKeplerApi({
    terminals: [{ worktreePath, label: "Terminal 1", repoId: "r", worktreeId: "w", taskId: "t" }],
  });
  try {
    writeFileSync(join(dataDir, "server.host"), "127.0.0.1\n");
    writeFileSync(join(dataDir, "server.port"), "36325\n");
    const reached = await reachApi({ dataDir, fetchImpl, worktreePath });
    assert.deepEqual(reached, {
      ok: true,
      apiBase: "http://127.0.0.1:36325",
      ids: { repoId: "r", worktreeId: "w", taskId: "t" },
    });
    assert.deepEqual(calls.map((call) => call.url), ["http://127.0.0.1:36325/terminal/list"]);
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test("reachApi classifies a missing API location as connection-level with the read error preserved", async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "reach-api-missing-"));
  try {
    const reached = await reachApi({
      dataDir,
      fetchImpl: async () => {
        throw new Error("the API must not be called");
      },
      worktreePath: "/work/tree",
    });
    assert.equal(reached.ok, false);
    assert.match(reached.error.message, /ENOENT/);
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test("reachApi classifies a connection-level id resolution and preserves the message", async () => {
  const { fetchImpl } = mockKeplerApi({
    handlers: {
      list: () => {
        throw new Error("fetch failed: ECONNREFUSED");
      },
    },
  });
  const reached = await reachApi({ apiBase: "http://127.0.0.1:1", fetchImpl, worktreePath: "/work/tree" });
  assert.equal(reached.ok, false);
  assert.ok(isConnectionError(reached.error));
  assert.equal(reached.error.message, "fetch failed: ECONNREFUSED");
});

test("reachApi throws an anchorless hard error from a reachable API — never a classification", async () => {
  const { fetchImpl } = mockKeplerApi({ terminals: [] });
  await assert.rejects(
    reachApi({ apiBase: "http://api.test", fetchImpl, worktreePath: "/work/tree" }),
    /no terminal on/
  );
});

test("reachApi throws an HTTP error from a reachable API — never a classification", async () => {
  const { fetchImpl } = mockKeplerApi({ handlers: { list: () => errorResponse(500) } });
  await assert.rejects(
    reachApi({ apiBase: "http://api.test", fetchImpl, worktreePath: "/work/tree" }),
    /HTTP 500/
  );
});

// --- the session routes' shared failure report ---

test("failureLines names the route's tool, the error and the created session's id", () => {
  assert.deepEqual(failureLines("open-grill-session", { message: "HTTP 500", sessionId: "sess-1" }), [
    "open-grill-session: HTTP 500",
    "open-grill-session: session sess-1 was already created — terminate it or reuse it",
  ]);
  assert.deepEqual(failureLines("open-wake-session", { message: "fetch failed: ECONNREFUSED" }), [
    "open-wake-session: fetch failed: ECONNREFUSED",
  ]);
});

// --- the session routes' shared create orchestration ---

test("createLabeledSession creates, renames, runs the route's pre-send step, then sends the prompt", async () => {
  const { fetchImpl, calls } = mockAgentApi();
  const preSend = [];
  const result = await createLabeledSession({
    adapterId: "opencode",
    label: "chain #55: grill-with-spec",
    prompt: "Re-enter the grill for spec #55.",
    ids: { repoId: "r", worktreeId: "w", taskId: "t" },
    worktreePath: "/work/tree",
    apiBase: "http://api.test",
    fetchImpl,
    beforeSend: async (sessionId) => {
      preSend.push(sessionId);
    },
  });

  assert.deepEqual(result, { sessionId: "sess-new", label: "chain #55: grill-with-spec" });
  assert.deepEqual(preSend, ["sess-new"]);
  assert.deepEqual(calls, [
    {
      url: "http://api.test/agent/sessions",
      method: "POST",
      body: { adapterId: "opencode", worktreePath: "/work/tree", repoId: "r", worktreeId: "w", taskId: "t" },
    },
    {
      url: "http://api.test/agent/rename-session",
      method: "POST",
      body: { sessionId: "sess-new", name: "chain #55: grill-with-spec" },
    },
    {
      url: "http://api.test/agent/send-prompt",
      method: "POST",
      body: { sessionId: "sess-new", prompt: "Re-enter the grill for spec #55." },
    },
  ]);
});

test("createLabeledSession hard-errors when the create response carries no sessionId", async () => {
  const { fetchImpl, calls } = mockAgentApi({ handlers: { sessions: () => okResponse({}) } });
  await assert.rejects(
    createLabeledSession({
      adapterId: "pi",
      label: "chain #55: wake — dev-flow",
      prompt: "WAKE NOTICE",
      ids: { repoId: "r", worktreeId: "w", taskId: "t" },
      worktreePath: "/work/tree",
      apiBase: "http://api.test",
      fetchImpl,
    }),
    /sessionId/
  );
  assert.deepEqual(calls.map((call) => call.url), ["http://api.test/agent/sessions"]);
});

test("createLabeledSession hard-errors when adapterId is missing — no request", async () => {
  let fetched = false;
  await assert.rejects(
    createLabeledSession({
      label: "chain #55: wake — dev-flow",
      prompt: "WAKE NOTICE",
      ids: { repoId: "r", worktreeId: "w", taskId: "t" },
      worktreePath: "/work/tree",
      apiBase: "http://api.test",
      fetchImpl: async () => {
        fetched = true;
      },
    }),
    /adapterId/
  );
  assert.equal(fetched, false);
});

test("createLabeledSession records the caller's adapter on the create request", async () => {
  const { fetchImpl, calls } = mockAgentApi();
  await createLabeledSession({
    adapterId: "cursor",
    label: "chain #55: wake — dev-flow",
    prompt: "WAKE NOTICE",
    ids: { repoId: "r", worktreeId: "w", taskId: "t" },
    worktreePath: "/work/tree",
    apiBase: "http://api.test",
    fetchImpl,
  });
  assert.equal(calls[0].body.adapterId, "cursor");
});

test("createLabeledSession tags every failure after creation with the session id", async () => {
  const base = {
    adapterId: "pi",
    label: "chain #55: wake — dev-flow",
    prompt: "WAKE NOTICE",
    ids: { repoId: "r", worktreeId: "w", taskId: "t" },
    worktreePath: "/work/tree",
    apiBase: "http://api.test",
  };

  const rename = mockAgentApi({ handlers: { rename: () => errorResponse(500) } });
  await assert.rejects(createLabeledSession({ ...base, fetchImpl: rename.fetchImpl }), (error) => {
    assert.match(error.message, /HTTP 500/);
    assert.equal(error.sessionId, "sess-new");
    return true;
  });

  const preSend = mockAgentApi();
  await assert.rejects(
    createLabeledSession({
      ...base,
      fetchImpl: preSend.fetchImpl,
      beforeSend: async () => {
        throw new Error("pin failed");
      },
    }),
    (error) => {
      assert.match(error.message, /pin failed/);
      assert.equal(error.sessionId, "sess-new");
      return true;
    }
  );
});

// --- the session routes' shared shell ---

test("runSessionHelper creates through the route's step and emits the route's success line", async () => {
  const lines = [];
  const contexts = [];
  const result = await runSessionHelper({
    label: "chain #55: grill-with-spec",
    prompt: "Re-enter the grill for spec #55.",
    flags: { repoId: "r", worktreeId: "w", taskId: "t" },
    deps: { env: NO_ENV, apiBase: "http://api.test", worktreePath: "/work/tree", write: (line) => lines.push(line) },
    successLine: (created) => `open-grill-session: opened ${created.label} as Kepler session ${created.sessionId}`,
    fallbackLines: () => assert.fail("the fallback must not be emitted on the API path"),
    create: async (context) => {
      contexts.push(context);
      return { sessionId: "sess-1", label: context.label };
    },
  });

  assert.deepEqual(result, { path: "api", sessionId: "sess-1", label: "chain #55: grill-with-spec" });
  assert.deepEqual(lines, ["open-grill-session: opened chain #55: grill-with-spec as Kepler session sess-1"]);
  assert.deepEqual(contexts, [
    {
      label: "chain #55: grill-with-spec",
      prompt: "Re-enter the grill for spec #55.",
      ids: { repoId: "r", worktreeId: "w", taskId: "t" },
      worktreePath: "/work/tree",
      apiBase: "http://api.test",
      fetchImpl: fetch,
    },
  ]);
});

test("runSessionHelper falls back on a connection-level failure before any session exists", async () => {
  const lines = [];
  const result = await runSessionHelper({
    label: "chain #55: wake — code-review-loop",
    prompt: "WAKE NOTICE",
    fallbackExtra: { resumeCommand: "cd '/work/tree' && node launch-stage.mjs dev-flow 55 'pointers'" },
    deps: {
      env: NO_ENV,
      apiBase: "http://127.0.0.1:1",
      fetchImpl: async () => {
        throw new Error("fetch failed: ECONNREFUSED");
      },
      worktreePath: "/work/tree",
      write: (line) => lines.push(line),
    },
    successLine: () => assert.fail("the success line must not be emitted on the fallback path"),
    fallbackLines: (fellBack) => [
      `open-wake-session: ${fellBack.reason} — wake session not opened`,
      `open-wake-session: ${fellBack.resumeCommand}`,
    ],
    create: async () => assert.fail("a connection-level failure before creation never reaches create"),
  });

  assert.deepEqual(result, {
    path: "fallback",
    label: "chain #55: wake — code-review-loop",
    reason: "fetch failed: ECONNREFUSED",
    resumeCommand: "cd '/work/tree' && node launch-stage.mjs dev-flow 55 'pointers'",
  });
  assert.deepEqual(lines, [
    "open-wake-session: fetch failed: ECONNREFUSED — wake session not opened",
    "open-wake-session: cd '/work/tree' && node launch-stage.mjs dev-flow 55 'pointers'",
  ]);
});

test("runSessionHelper falls back when the route's create step fails before any session exists", async () => {
  const lines = [];
  const result = await runSessionHelper({
    label: "chain #55: wake — dev-flow",
    prompt: "WAKE NOTICE",
    flags: { repoId: "r", worktreeId: "w", taskId: "t" },
    deps: { env: NO_ENV, apiBase: "http://api.test", worktreePath: "/work/tree", write: (line) => lines.push(line) },
    successLine: () => assert.fail("the success line must not be emitted on the fallback path"),
    fallbackLines: (fellBack) => [`open-wake-session: ${fellBack.reason} — wake session not opened`],
    create: async () => {
      throw new ConnectionError("fetch failed: socket hang up");
    },
  });

  assert.deepEqual(result, {
    path: "fallback",
    label: "chain #55: wake — dev-flow",
    reason: "fetch failed: socket hang up",
  });
  assert.deepEqual(lines, ["open-wake-session: fetch failed: socket hang up — wake session not opened"]);
});

test("runSessionHelper hard-errors on a non-connection create failure — never a fallback", async () => {
  const lines = [];
  await assert.rejects(
    runSessionHelper({
      label: "chain #55: grill-with-spec",
      prompt: "Re-enter the grill for spec #55.",
      flags: { repoId: "r", worktreeId: "w", taskId: "t" },
      deps: { env: NO_ENV, apiBase: "http://api.test", worktreePath: "/work/tree", write: (line) => lines.push(line) },
      successLine: () => assert.fail("the success line must not be emitted"),
      fallbackLines: () => assert.fail("a reachable API failure never falls back"),
      create: async () => {
        throw new Error("POST /agent/sessions -> HTTP 500");
      },
    }),
    /HTTP 500/
  );
  assert.deepEqual(lines, []);
});

test("runSessionHelper never falls back once a session exists — the error carries the session id", async () => {
  const lines = [];
  const failure = new ConnectionError("fetch failed: socket hang up");
  failure.sessionId = "sess-created";
  await assert.rejects(
    runSessionHelper({
      label: "chain #55: grill-with-spec",
      prompt: "Re-enter the grill for spec #55.",
      flags: { repoId: "r", worktreeId: "w", taskId: "t" },
      deps: { env: NO_ENV, apiBase: "http://api.test", worktreePath: "/work/tree", write: (line) => lines.push(line) },
      successLine: () => assert.fail("the success line must not be emitted"),
      fallbackLines: () => assert.fail("a failure after creation never falls back"),
      create: async () => {
        throw failure;
      },
    }),
    (error) => {
      assert.equal(error, failure);
      assert.equal(error.sessionId, "sess-created");
      return true;
    }
  );
  assert.deepEqual(lines, []);
});

test("the session routes' shared CLI boot reports a hard error through failureLines", () => {
  for (const [helper, toolName] of [
    ["open-grill-session.mjs", "open-grill-session"],
    ["open-wake-session.mjs", "open-wake-session"],
  ]) {
    const result = spawnSync(process.execPath, [fileURLToPath(new URL(`./${helper}`, import.meta.url))], {
      encoding: "utf8",
      env: isolateEnv(process.env),
    });
    assert.equal(result.status, 1);
    assert.match(result.stderr, new RegExp(`^${toolName}: usage: ${toolName}\\.mjs`));
  }
});

// --- the API path ---

test("a later code-review-loop round reuses the labeled Kepler terminal instead of POST /terminal/start", async () => {
  const worktreePath = "/work/tree";
  const terminals = [
    {
      worktreePath,
      label: "chain #77: code-review-loop",
      id: "term-reuse",
      repoId: "repo-55",
      worktreeId: "worktree-55",
      taskId: "task-55",
    },
    {
      worktreePath,
      label: "chain #77: implement-spec",
      repoId: "repo-55",
      worktreeId: "worktree-55",
      taskId: "task-55",
    },
  ];
  const { fetchImpl, WebSocketImpl, calls } = mockKeplerApi({ terminals, terminalId: "term-new" });
  const lines = [];

  const result = await main(["code-review-loop", "77", "round two pointers"], {
    env: LAUNCH_ENV,
    apiBase: "http://api.test",
    fetchImpl, WebSocketImpl,
    worktreePath,
    write: (line) => lines.push(line),
  });

  assert.equal(result.path, "api");
  assert.equal(result.reused, true);
  assert.equal(result.terminalId, "term-reuse");
  assert.deepEqual(lines, [
    "launch-stage: delivered chain #77: code-review-loop into Kepler terminal term-reuse",
  ]);
  assert.ok(calls.every((call) => !call.url.endsWith("/terminal/start")));
  const input = calls.find((call) => call.url.endsWith("/terminal/input"));
  assert.equal(input.body.terminalId, "term-reuse");
});

test("findLabeledTerminal matches a live documented list entry by id", async () => {
  const worktreePath = "/work/tree";
  const { fetchImpl } = mockKeplerApi({
    terminals: [
      { worktreePath, label: "chain #77: code-review-loop", id: "t1", exited: false, closing: false },
      { worktreePath, label: "chain #77: dev-flow", id: "t2", exited: false, closing: false },
    ],
  });
  const found = await findLabeledTerminal({
    apiBase: "http://api.test",
    fetchImpl,
    worktreePath,
    label: "chain #77: code-review-loop",
  });
  assert.deepEqual(found, { worktreePath, label: "chain #77: code-review-loop", terminalId: "t1" });
});

test("findLabeledTerminal skips exited or closing terminals", async () => {
  const worktreePath = "/work/tree";
  const label = "chain #77: code-review-loop";
  const { fetchImpl } = mockKeplerApi({
    terminals: [
      { worktreePath, label, id: "gone", exited: true, closing: false },
      { worktreePath, label, id: "closing", exited: false, closing: true },
    ],
  });
  const found = await findLabeledTerminal({
    apiBase: "http://api.test",
    fetchImpl,
    worktreePath,
    label,
  });
  assert.equal(found, null);
});

test("a later code-review-loop round starts a fresh terminal when the labeled one is gone", async () => {
  const worktreePath = "/work/tree";
  const label = "chain #77: code-review-loop";
  const terminals = [
    { worktreePath, label, id: "term-dead", exited: true, closing: false },
    {
      worktreePath,
      label: "chain #77: implement-spec",
      repoId: "repo-55",
      worktreeId: "worktree-55",
      taskId: "task-55",
    },
  ];
  const { fetchImpl, WebSocketImpl, calls } = mockKeplerApi({ terminals, terminalId: "term-fresh" });
  const result = await main(["code-review-loop", "77", "round two pointers"], {
    env: LAUNCH_ENV,
    apiBase: "http://api.test",
    fetchImpl, WebSocketImpl,
    worktreePath,
    write: () => {},
  });
  assert.equal(result.reused, false);
  assert.equal(result.terminalId, "term-fresh");
  assert.ok(calls.some((call) => call.url.endsWith("/terminal/start")));
});

test("a later code-review-loop round reuses an existing hc place instead of hc run", async () => {
  const worktreePath = "/work/tree";
  const label = "chain #77: code-review-loop";
  const hcCalls = [];
  let lastSent = "";
  const hcRunner = async (argv) => {
    hcCalls.push(argv);
    if (argv[0] === "get") {
      return { status: 0, stdout: JSON.stringify({ labels: { "herdr.space": "space-1" } }) };
    }
    if (argv[0] === "ls") {
      return {
        status: 0,
        stdout: JSON.stringify({
          terminals: [{ address: "t-review", cwd: worktreePath, state: "live" }],
        }),
      };
    }
    if (argv[0] === "send") {
      lastSent = argv[2] ?? "";
      return { status: 0, stdout: "", stderr: "" };
    }
    if (argv[0] === "read") {
      const scriptPath = /^bash '([^']+)'/.exec(lastSent)?.[1];
      const sentinel =
        scriptPath && existsSync(scriptPath)
          ? /CHAIN-STAGE-START: chain #\d+ [\w-]+/.exec(readFileSync(scriptPath, "utf8"))?.[0]
          : "";
      return { status: 0, stdout: JSON.stringify({ text: sentinel ? `$ ${lastSent}\n${sentinel}\n` : "" }), stderr: "" };
    }
    throw new Error(`unexpected hc ${argv.join(" ")}`);
  };
  const lines = [];
  const result = await main(["code-review-loop", "77", "round two pointers"], {
    env: { ...LAUNCH_ENV, HC_TERMINAL_ID: "host-t1" },
    hcRunner,
    worktreePath,
    sleepImpl: async () => {},
    write: (line) => lines.push(line),
  });

  assert.equal(result.path, "hc");
  assert.equal(result.reused, true);
  assert.equal(result.terminalId, "t-review");
  assert.ok(!hcCalls.some((argv) => argv[0] === "run"));
  assert.deepEqual(lines, ["launch-stage: delivered chain #77: code-review-loop into hc terminal t-review"]);
});

test("the spec argument builds the label — never the anchor terminal's label", async () => {
  const worktreePath = "/work/tree";
  const terminals = [
    {
      worktreePath,
      label: "chain #77: implement-spec",
      repoId: "repo-55",
      worktreeId: "worktree-55",
      taskId: "task-55",
    },
  ];
  const { fetchImpl, WebSocketImpl, calls } = mockKeplerApi({ terminals, terminalId: "term-new" });
  const lines = [];

  const result = await main(["code-review-loop", "77", "the maintainer's pointers"], {
    env: LAUNCH_ENV,
    apiBase: "http://api.test",
    fetchImpl, WebSocketImpl,
    worktreePath,
    write: (line) => lines.push(line),
  });

  assert.equal(result.path, "api");
  assert.equal(result.terminalId, "term-new");
  assert.equal(result.label, "chain #77: code-review-loop");
  assert.deepEqual(lines, ["launch-stage: launched chain #77: code-review-loop in Kepler terminal term-new"]);

  const start = calls.find((call) => call.url.endsWith("/terminal/start"));
  const input = calls.find((call) => call.url.endsWith("/terminal/input"));
  assert.ok(start, "first code-review-loop round starts a terminal");
  assert.equal(start.method, "POST");
  assert.deepEqual(start.body, {
    repoId: "repo-55",
    worktreeId: "worktree-55",
    taskId: "task-55",
    worktreePath,
    label: "chain #77: code-review-loop",
  });
  assert.equal(input.url, "http://api.test/terminal/input");
  assert.equal(input.body.terminalId, "term-new");
  assert.match(input.body.input, /^bash '\/.*\/launch\.sh'\n$/);
  assert.equal(
    injectedScript(input.body.input),
    buildLaunchScript("code-review-loop", "77", "the maintainer's pointers", worktreePath, LAUNCH_ENV)
  );
});

test("caller API keys never ride the API request or launched input", async () => {
  const worktreePath = "/work/tree";
  const terminals = [{ worktreePath, label: "Terminal 1", repoId: "r", worktreeId: "w", taskId: "t" }];
  const env = {
    DEV_ENV_PROVIDER: "anthropic",
    DEV_ENV_MODEL_DEV_FLOW: "anthropic/opus",
    DEV_ENV_EFFORT_DEV_FLOW: "high",
    ANTHROPIC_API_KEY: "sk-ant",
  };
  const { fetchImpl, WebSocketImpl, calls } = mockKeplerApi({ terminals, terminalEnv: env });

  const result = await main(["dev-flow", "55", "pointers"], {
    env,
    apiBase: "http://api.test",
    fetchImpl, WebSocketImpl,
    worktreePath,
    write: () => {},
  });

  assert.equal(result.path, "api");
  const input = calls.find((call) => call.url.endsWith("/terminal/input")).body.input;
  const script = injectedScript(input);
  assert.ok(
    script.includes("claude -p --model opus --effort high"),
    "the launched command carries the resolved provider's bare model id"
  );
  assert.ok(!input.includes("sk-ant"), "the key value never reaches the injected line");
  assert.ok(!script.includes("PROVIDER-CREDENTIAL-CHECK"), "no credential preflight rides the script");
  assert.ok(!script.includes("sk-ant"), "the key value never reaches the launch script");
  const requests = JSON.stringify(calls);
  assert.ok(!requests.includes("sk-ant"), "the key value is not sent to Kepler");
  const resume = buildResumeCommand({ stage: "dev-flow", spec: "55", pointers: "pointers", worktreePath, env });
  assert.ok(
    script.includes(shellQuote(`FAILED: resume with: ${resume}`)),
    "the resume command re-enters the launch helper"
  );
});

test("an alias-only caller key never rides the API request or launched input", async () => {
  const worktreePath = "/work/tree";
  const terminals = [{ worktreePath, label: "Terminal 1", repoId: "r", worktreeId: "w", taskId: "t" }];
  const env = { ...openRouterSlotEnv("dev-flow"), [DEPRECATED_KEY_VARIABLE]: "sk-legacy" };
  const { fetchImpl, WebSocketImpl, calls, inputs } = mockKeplerApi({ terminals, terminalEnv: env });

  const result = await main(["dev-flow", "55", "pointers"], {
    env,
    apiBase: "http://api.test",
    fetchImpl, WebSocketImpl,
    worktreePath,
    write: () => {},
  });

  assert.equal(result.path, "api");
  const input = inputs()[0].input;
  const script = injectedScript(input);
  assert.ok(!input.includes(DEPRECATED_KEY_VARIABLE), "no key variable rides the injected line");
  assert.ok(!script.includes(DEPRECATED_KEY_VARIABLE), "no key variable rides the launch script");
  assert.ok(!script.includes("sk-legacy"), "the key value never reaches the launch script");
  assert.ok(!JSON.stringify(calls).includes("sk-legacy"), "the key value is not sent to Kepler");
});

test("an API terminal with a different provider key still launches and sends no key", async () => {
  const env = {
    DEV_ENV_PROVIDER: "anthropic",
    ANTHROPIC_API_KEY: "caller-key",
  };
  const { fetchImpl, WebSocketImpl, calls, inputs, placeText } = mockKeplerApi({
    terminals: [VERIFY_TERMINAL],
    terminalEnv: { ANTHROPIC_API_KEY: "server-key" },
  });
  const { spawnImpl, calls: spawnCalls } = spawnRecorder();

  const result = await main(["dev-flow", "55", "pointers"], {
    env,
    apiBase: "http://api.test",
    fetchImpl, WebSocketImpl,
    worktreePath: "/work/tree",
    spawnImpl,
    write: () => {},
    sleepImpl: async () => {},
  });

  assert.equal(result.path, "api");
  assert.equal(inputs().length, 1);
  const script = injectedScript(inputs()[0].input);
  assert.ok(!inputs()[0].input.includes("caller-key"));
  assert.ok(!inputs()[0].input.includes("server-key"));
  assert.ok(!script.includes("caller-key"));
  assert.ok(!script.includes("server-key"));
  assert.ok(!script.includes("PROVIDER-CREDENTIAL-CHECK"));
  assert.ok(sentinelSeen(placeText(), stageSentinel("55", "dev-flow")));
  assert.equal(calls.filter((call) => call.url.endsWith("/terminal/close")).length, 0);
  assert.equal(spawnCalls.length, 0);
});

test("the API path prefers the chain-labeled terminal on the worktree", async () => {
  const worktreePath = "/work/tree";
  const terminals = [
    { worktreePath, label: "Terminal 1", repoId: "repo-plain", worktreeId: "worktree-plain", taskId: "task-plain" },
    {
      worktreePath,
      label: "chain #55: dev-flow",
      repoId: "repo-chain",
      worktreeId: "worktree-chain",
      taskId: "task-chain",
    },
    {
      worktreePath: "/somewhere/else",
      label: "chain #41: dev-flow",
      repoId: "repo-other",
      worktreeId: "worktree-other",
      taskId: "task-other",
    },
  ];
  const { fetchImpl, WebSocketImpl, calls } = mockKeplerApi({ terminals });
  const lines = [];

  const result = await main(["create-pr", "55", "pointers"], {
    env: LAUNCH_ENV,
    apiBase: "http://api.test",
    fetchImpl, WebSocketImpl,
    worktreePath,
    write: (line) => lines.push(line),
  });

  assert.equal(result.path, "api");
  assert.equal(result.label, "chain #55: create-pr");
  const start = calls.find((call) => call.url.endsWith("/terminal/start"));
  assert.deepEqual(start.body, {
    repoId: "repo-chain",
    worktreeId: "worktree-chain",
    taskId: "task-chain",
    worktreePath,
    label: "chain #55: create-pr",
  });
});

test("a reachable API with a non-chain terminal on the worktree uses it as the anchor and launches", async () => {
  const { fetchImpl, WebSocketImpl, calls } = mockKeplerApi({
    terminals: [{ worktreePath: "/work/tree", label: "Terminal 1", repoId: "r", worktreeId: "w", taskId: "t" }],
  });
  const { spawnImpl, calls: spawnCalls } = spawnRecorder();
  const lines = [];

  const result = await main(["create-pr", "55", "pointers"], {
    env: LAUNCH_ENV,
    apiBase: "http://api.test",
    fetchImpl, WebSocketImpl,
    worktreePath: "/work/tree",
    spawnImpl,
    write: (line) => lines.push(line),
  });

  assert.equal(result.path, "api");
  assert.equal(result.label, "chain #55: create-pr");
  assert.equal(spawnCalls.length, 0);
  const start = calls.find((call) => call.url.endsWith("/terminal/start"));
  assert.deepEqual(start.body, { repoId: "r", worktreeId: "w", taskId: "t", worktreePath: "/work/tree", label: "chain #55: create-pr" });
});

test("a reachable API with no anchor and no flags is a hard error — no fallback", async () => {
  const { fetchImpl, WebSocketImpl } = mockKeplerApi({
    terminals: [{ worktreePath: "/elsewhere", label: "Terminal 1", repoId: "r", worktreeId: "w", taskId: "t" }],
  });
  const { spawnImpl, calls: spawnCalls } = spawnRecorder();

  await assert.rejects(
    main(["create-pr", "55", "pointers"], {
      env: LAUNCH_ENV,
      apiBase: "http://api.test",
      fetchImpl, WebSocketImpl,
      worktreePath: "/work/tree",
      spawnImpl,
      write: () => {},
    }),
    /no terminal(?: matching spec #55)? on/
  );
  assert.equal(spawnCalls.length, 0);
});

test("explicit id flags bootstrap a fresh run with no anchor and no list call", async () => {
  const { fetchImpl, WebSocketImpl, calls, placeReads } = mockKeplerApi({
    terminals: [],
    handlers: {
      list: () => {
        throw new Error("terminal/list must not be called with id flags");
      },
    },
    terminalId: "term-fresh",
  });
  const lines = [];

  const result = await main(
    ["dev-flow", "55", "pointers", "--repo-id", "r", "--worktree-id", "w", "--task-id", "t"],
    { env: LAUNCH_ENV, apiBase: "http://api.test", fetchImpl, WebSocketImpl, worktreePath: '/work/a "quoted"\\tree', write: (line) => lines.push(line) }
  );

  assert.equal(result.path, "api");
  assert.equal(result.label, "chain #55: dev-flow");
  assert.equal(result.terminalId, "term-fresh");
  assert.deepEqual(
    calls.map((call) => call.url),
    [
      "http://api.test/terminal/start",
      "http://api.test/terminal/input",
    ]
  );
  assert.deepEqual(placeReads, ["term-fresh"], "the start line is read over /ws");
  assert.deepEqual(calls[0].body, { repoId: "r", worktreeId: "w", taskId: "t", worktreePath: '/work/a "quoted"\\tree', label: "chain #55: dev-flow" });
});

test("a partial id set is a hard usage error before any fetch or spawn", async () => {
  let fetched = false;
  const { spawnImpl, calls: spawnCalls } = spawnRecorder();

  await assert.rejects(
    main(["dev-flow", "55", "pointers", "--repo-id", "r"], {
      env: NO_ENV,
      apiBase: "http://api.test",
      fetchImpl: async () => {
        fetched = true;
        return okResponse([]);
      },
      spawnImpl,
      write: () => {},
    }),
    /--repo-id/
  );
  assert.equal(fetched, false);
  assert.equal(spawnCalls.length, 0);
});

test("an unknown stage fails hard before any launch path is taken", async () => {
  let fetched = false;
  const { spawnImpl, calls: spawnCalls } = spawnRecorder();
  await assert.rejects(
    main(["grill-with-spec", "55", "pointers"], {
      env: NO_ENV,
      apiBase: "http://127.0.0.1:1",
      fetchImpl: async () => {
        fetched = true;
        throw new Error("fetch failed");
      },
      spawnImpl,
      write: () => {},
    }),
    /unknown stage/i
  );
  assert.equal(fetched, false);
  assert.equal(spawnCalls.length, 0);
});

test("invalid stage pins fail before any API request or spawn", async () => {
  for (const env of [
    { ...LAUNCH_ENV, DEV_ENV_EFFORT_DEV_FLOW: "high; rm -rf" },
    { ...LAUNCH_ENV, DEV_ENV_PROVIDER: "wat" },
  ]) {
    let fetched = false;
    const { spawnImpl, calls: spawnCalls } = spawnRecorder();
    await assert.rejects(
      main(["dev-flow", "55", "pointers"], {
        env,
        apiBase: "http://api.test",
        fetchImpl: async () => {
          fetched = true;
          return okResponse([]);
        },
        spawnImpl,
        write: () => {},
      }),
      /DEV_ENV_EFFORT_DEV_FLOW|DEV_ENV_PROVIDER/
    );
    assert.equal(fetched, false);
    assert.equal(spawnCalls.length, 0);
  }
});

test("the grill stage is not a launch stage and fails hard before any launch path is taken", async () => {
  let fetched = false;
  const { spawnImpl, calls: spawnCalls } = spawnRecorder();
  await assert.rejects(
    main(["grill", "55", "pointers"], {
      env: NO_ENV,
      apiBase: "http://127.0.0.1:1",
      fetchImpl: async () => {
        fetched = true;
        throw new Error("fetch failed");
      },
      spawnImpl,
      write: () => {},
    }),
    /unknown stage "grill" — expected one of dev-flow, implement-spec, code-review-loop, create-pr, babysit-pr/
  );
  assert.equal(fetched, false);
  assert.equal(spawnCalls.length, 0);
});

test("an empty order fails before any fetch or spawn and names the missing provider", async () => {
  let fetched = false;
  const { spawnImpl, calls: spawnCalls } = spawnRecorder();
  await assert.rejects(
    main(["dev-flow", "55", "pointers"], {
      env: NO_ENV,
      apiBase: "http://api.test",
      fetchImpl: async () => {
        fetched = true;
        return okResponse([]);
      },
      spawnImpl,
      write: () => {},
    }),
    /no provider slot is filled for dev-flow .*DEV_ENV_PROVIDER/
  );
  assert.equal(fetched, false);
  assert.equal(spawnCalls.length, 0);
});

test("a set DEV_ENV_AGENT_<STAGE> changes nothing at the launch seam and errors nothing", async () => {
  const slot = openRouterSlotEnv("dev-flow");
  const scripts = [];
  for (const agent of [undefined, "", "gemini", "cursor-cli"]) {
    const { fetchImpl, WebSocketImpl, inputs: inputBodies } = mockKeplerApi({
      terminals: [{ worktreePath: "/work/tree", label: "Terminal 1", repoId: "r", worktreeId: "w", taskId: "t" }],
    });
    const result = await main(["dev-flow", "55", "pointers"], {
      env: { ...slot, DEV_ENV_AGENT_DEV_FLOW: agent },
      apiBase: "http://api.test",
      fetchImpl, WebSocketImpl,
      worktreePath: "/work/tree",
      write: () => {},
    });
    assert.equal(result.path, "api", String(agent));
    scripts.push(injectedScript(inputBodies()[0].input));
  }
  for (const script of scripts) assert.equal(script, scripts[0]);
});

test("an invalid spec argument fails hard before any launch path is taken", async () => {
  let fetched = false;
  const { spawnImpl, calls: spawnCalls } = spawnRecorder();
  await assert.rejects(
    main(["dev-flow", "spec-55", "pointers"], {
      env: LAUNCH_ENV,
      apiBase: "http://api.test",
      fetchImpl: async () => {
        fetched = true;
        return okResponse([]);
      },
      spawnImpl,
      write: () => {},
    }),
    /spec/i
  );
  assert.equal(fetched, false);
  assert.equal(spawnCalls.length, 0);
});

test("missing positional arguments are a hard usage error", async () => {
  await assert.rejects(main(["dev-flow", "55"]), /usage/i);
  await assert.rejects(main(["dev-flow"]), /usage/i);
});

// --- connection-level fallback only ---

test("a connection-level fetch rejection falls back to nohup and preserves error.message", async () => {
  const { spawnImpl, calls: spawnCalls } = spawnRecorder();
  const lines = [];

  const result = await main(["dev-flow", "55", "pointers"], {
    env: LAUNCH_ENV,
    apiBase: "http://127.0.0.1:1",
    fetchImpl: async () => {
      throw new Error("fetch failed: ECONNREFUSED");
    },
    spawnImpl,
    write: (line) => lines.push(line),
    worktreePath: "/work/tree",
  });

  assert.equal(result.path, "nohup");
  assert.equal(result.reason, "fetch failed: ECONNREFUSED");
  assert.deepEqual(lines, ["launch-stage: fetch failed: ECONNREFUSED — used nohup fallback"]);
  assert.equal(spawnCalls.length, 1);
  const [command, args, options] = spawnCalls[0];
  assert.equal(command, "sh");
  assert.equal(args[0], "-c");
  assert.equal(args[1], `nohup ${buildStageCommand("dev-flow", "pointers", LAUNCH_ENV)} > /tmp/skillbook-dev-flow-pi.log 2>&1 &`);
  assert.equal(options.detached, true);
  assert.equal(options.env[PROVIDER_KEY_VARS[DEFAULT_PROVIDER]], undefined);
});

test("the detached fallback strips an alias-only provider key from the agent environment", async () => {
  const { spawnImpl, calls: spawnCalls } = spawnRecorder();
  const result = await main(["dev-flow", "55", "pointers"], {
    env: { ...openRouterSlotEnv("dev-flow"), [DEPRECATED_KEY_VARIABLE]: "sk-legacy" },
    apiBase: "http://127.0.0.1:1",
    fetchImpl: async () => {
      throw new Error("fetch failed");
    },
    spawnImpl,
    write: () => {},
  });
  assert.equal(result.path, "nohup");
  assert.equal(spawnCalls.length, 1);
  assert.equal(spawnCalls[0][2].env[DEPRECATED_KEY_VARIABLE], undefined);
  assert.ok(!JSON.stringify(spawnCalls).includes("sk-legacy"));
});

test("a missing Kepler data dir falls back to nohup with the read error's message", async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "launch-stage-missing-"));
  const { spawnImpl, calls: spawnCalls } = spawnRecorder();
  const lines = [];
  try {
    const result = await main(["dev-flow", "55", "pointers"], {
      dataDir,
      env: LAUNCH_ENV,
      spawnImpl,
      write: (line) => lines.push(line),
    });

    assert.equal(result.path, "nohup");
    assert.match(result.reason, /ENOENT/);
    assert.deepEqual(lines, [`launch-stage: ${result.reason} — used nohup fallback`]);
    assert.equal(spawnCalls.length, 1);
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test("an HTTP error from a reachable API is a hard error with zero spawns", async () => {
  const { fetchImpl, WebSocketImpl } = mockKeplerApi({ handlers: { list: () => errorResponse(500) } });
  const { spawnImpl, calls: spawnCalls } = spawnRecorder();

  await assert.rejects(
    main(["dev-flow", "55", "pointers"], {
      env: LAUNCH_ENV,
      apiBase: "http://api.test",
      fetchImpl, WebSocketImpl,
      spawnImpl,
      write: () => {},
    }),
    /HTTP 500/
  );
  assert.equal(spawnCalls.length, 0);
});

test("an HTTP error from terminal/start is a hard error with zero spawns", async () => {
  const { fetchImpl, WebSocketImpl } = mockKeplerApi({
    terminals: [{ worktreePath: process.cwd(), label: "Terminal 1", repoId: "r", worktreeId: "w", taskId: "t" }],
    handlers: { start: () => errorResponse(500) },
  });
  const { spawnImpl, calls: spawnCalls } = spawnRecorder();

  await assert.rejects(
    main(["dev-flow", "55", "pointers"], {
      env: LAUNCH_ENV,
      apiBase: "http://api.test",
      fetchImpl, WebSocketImpl,
      spawnImpl,
      write: () => {},
    }),
    /HTTP 500/
  );
  assert.equal(spawnCalls.length, 0);
});

test("a malformed terminal list response is a hard error with zero spawns", async () => {
  const { fetchImpl, WebSocketImpl } = mockKeplerApi({
    handlers: { list: () => ({ ok: true, status: 200, text: async () => "{not json" }) },
  });
  const { spawnImpl, calls: spawnCalls } = spawnRecorder();

  await assert.rejects(
    main(["dev-flow", "55", "pointers"], {
      env: LAUNCH_ENV,
      apiBase: "http://api.test",
      fetchImpl, WebSocketImpl,
      spawnImpl,
      write: () => {},
    })
  );
  assert.equal(spawnCalls.length, 0);
});

test("a failure after terminal/start succeeded is a hard error with zero spawns — never double-launch", async () => {
  const worktreePath = "/work/tree";
  const { fetchImpl, WebSocketImpl, calls: apiCalls } = mockKeplerApi({
    terminals: [{ worktreePath, label: "Terminal 1", repoId: "r", worktreeId: "w", taskId: "t" }],
    handlers: { input: () => errorResponse(500) },
  });
  const { spawnImpl, calls: spawnCalls } = spawnRecorder();

  await assert.rejects(
    main(["dev-flow", "55", "pointers"], {
      env: LAUNCH_ENV,
      apiBase: "http://api.test",
      fetchImpl, WebSocketImpl,
      worktreePath,
      spawnImpl,
      write: () => {},
    }),
    /HTTP 500/
  );
  assert.equal(spawnCalls.length, 0);
  assert.equal(apiCalls.filter((call) => call.url.endsWith("/terminal/start")).length, 1);
});

test("a connection-level failure on terminal/input after start is still a hard error", async () => {
  const worktreePath = "/work/tree";
  const { fetchImpl, WebSocketImpl } = mockKeplerApi({
    terminals: [{ worktreePath, label: "Terminal 1", repoId: "r", worktreeId: "w", taskId: "t" }],
    handlers: {
      input: () => {
        throw new Error("socket hang up");
      },
    },
  });
  const { spawnImpl, calls: spawnCalls } = spawnRecorder();

  await assert.rejects(
    main(["dev-flow", "55", "pointers"], {
      env: LAUNCH_ENV,
      apiBase: "http://api.test",
      fetchImpl, WebSocketImpl,
      worktreePath,
      spawnImpl,
      write: () => {},
    }),
    /socket hang up/
  );
  assert.equal(spawnCalls.length, 0);
});

// --- the helper's post-injection check: sentinel present, wedge recovery, hard failures ---

const VERIFY_TERMINAL = { worktreePath: "/work/tree", label: "Terminal 1", repoId: "r", worktreeId: "w", taskId: "t" };

/** The `main` deps for the helper's post-injection check tests: instant polls, no real waiting. */
function verifyDeps({ fetchImpl, WebSocketImpl, spawnImpl } = {}) {
  return {
    env: LAUNCH_ENV,
    apiBase: "http://api.test",
    fetchImpl,
    WebSocketImpl,
    worktreePath: "/work/tree",
    spawnImpl,
    write: () => {},
    sleepImpl: async () => {},
  };
}

test("the helper's post-injection check: a sentinel present on the first poll launches with no relaunch", async () => {
  const { fetchImpl, WebSocketImpl, calls, placeReads, inputs } = mockKeplerApi({ terminals: [VERIFY_TERMINAL] });
  const result = await main(["dev-flow", "55", "pointers"], verifyDeps({ fetchImpl, WebSocketImpl }));
  assert.equal(result.path, "api");
  assert.equal(inputs().length, 1);
  assert.deepEqual(placeReads, ["term-new"], "one /ws place-text read");
  assert.equal(calls.some((call) => call.url.includes("/terminal/buffer")), false);
});

test("the helper's post-injection check: a wedged terminal is closed and relaunched once, and the new terminal passes verification", async () => {
  const { fetchImpl, WebSocketImpl, calls, inputs, placeText } = mockKeplerApi({
    terminals: [VERIFY_TERMINAL],
    handlers: {
      // The PTY echo is present, the sentinel was never executed: a wedge
      // until the relaunched terminal's input lands.
      placeText: () => (inputs().length >= 2 ? placeText() : "dev-flow@host$ printf '%s\\n' ...\r\n"),
    },
  });
  const result = await main(["dev-flow", "55", "pointers"], verifyDeps({ fetchImpl, WebSocketImpl }));

  assert.equal(result.path, "api");
  assert.equal(result.terminalId, "term-new-2");
  assert.deepEqual(
    inputs().map((body) => body.terminalId),
    ["term-new", "term-new-2"],
    "the old terminal never receives a second input"
  );
  assert.deepEqual(inputs()[0].input, inputs()[1].input, "the relaunched terminal receives the same input");

  const events = calls.map((call) => `${call.method} ${call.url.replace("http://api.test", "")}`);
  const closeAt = events.findIndex((event) => event === "POST /terminal/close");
  const startAts = events.flatMap((event, index) => (event === "POST /terminal/start" ? [index] : []));
  assert.equal(startAts.length, 2, "one initial start and one relaunch");
  assert.ok(closeAt > startAts[0] && closeAt < startAts[1], "the wedged terminal is closed before the new one starts");
  assert.deepEqual(calls[closeAt].body, { terminalId: "term-new" });
});

test("the helper's post-injection check: a second timeout after the relaunch is a hard error, never a silent pass", async () => {
  const { fetchImpl, WebSocketImpl, calls, inputs } = mockKeplerApi({
    terminals: [VERIFY_TERMINAL],
    handlers: { placeText: () => "echoed, never executed\r\n" },
  });
  const { spawnImpl, calls: spawnCalls } = spawnRecorder();
  await assert.rejects(
    main(["dev-flow", "55", "pointers"], verifyDeps({ fetchImpl, WebSocketImpl, spawnImpl })),
    (error) => {
      assert.match(error.message, /terminal term-new-2 did not show "CHAIN-STAGE-START: chain #55 dev-flow"/);
      assert.match(error.message, /after one relaunch/);
      return true;
    }
  );
  assert.deepEqual(inputs().map((body) => body.terminalId), ["term-new", "term-new-2"]);
  assert.equal(calls.filter((call) => call.url.endsWith("/terminal/close")).length, 1);
  assert.equal(calls.filter((call) => call.url.endsWith("/terminal/start")).length, 2);
  assert.equal(spawnCalls.length, 0);
});

test("the helper's post-injection check: a close failure after a wedge is a hard error and the relaunch never starts", async () => {
  const { fetchImpl, WebSocketImpl, calls, inputs } = mockKeplerApi({
    terminals: [VERIFY_TERMINAL],
    handlers: {
      placeText: () => "echoed, never executed\r\n",
      close: () => errorResponse(500),
    },
  });
  const { spawnImpl, calls: spawnCalls } = spawnRecorder();
  await assert.rejects(main(["dev-flow", "55", "pointers"], verifyDeps({ fetchImpl, WebSocketImpl, spawnImpl })), /HTTP 500/);
  assert.equal(inputs().length, 1);
  assert.equal(calls.filter((call) => call.url.endsWith("/terminal/start")).length, 1);
  assert.equal(calls.filter((call) => call.url.endsWith("/terminal/close")).length, 1);
  assert.equal(spawnCalls.length, 0);
});

test("the helper's post-injection check: a start failure after a wedge is a hard error, never a silent pass", async () => {
  let starts = 0;
  const { fetchImpl, WebSocketImpl, calls, inputs } = mockKeplerApi({
    terminals: [VERIFY_TERMINAL],
    handlers: {
      placeText: () => "echoed, never executed\r\n",
      start: () => (++starts === 1 ? okResponse({ terminalId: "term-new" }) : errorResponse(500)),
    },
  });
  const { spawnImpl, calls: spawnCalls } = spawnRecorder();
  await assert.rejects(main(["dev-flow", "55", "pointers"], verifyDeps({ fetchImpl, WebSocketImpl, spawnImpl })), /HTTP 500/);
  assert.equal(inputs().length, 1);
  assert.equal(starts, 2, "the relaunch start was attempted");
  assert.equal(calls.filter((call) => call.url.endsWith("/terminal/close")).length, 1);
  assert.equal(spawnCalls.length, 0);
});

test("the helper's post-injection check: the place-text poll waits for the sentinel before it declares success", async () => {
  const { fetchImpl, WebSocketImpl, inputs, placeText } = mockKeplerApi({
    terminals: [VERIFY_TERMINAL],
    handlers: {
      placeText: (() => {
        let reads = 0;
        return () => (reads++ < 2 ? "" : placeText());
      })(),
    },
  });
  const result = await main(["dev-flow", "55", "pointers"], verifyDeps({ fetchImpl, WebSocketImpl }));
  assert.equal(result.path, "api");
  assert.equal(inputs().length, 1);
});

test("the helper's post-injection check: ANSI escapes in the place text are stripped before matching", async () => {
  const { fetchImpl, WebSocketImpl, inputs, placeText } = mockKeplerApi({
    terminals: [VERIFY_TERMINAL],
    handlers: { placeText: () => `\u001b[33m${placeText()}\u001b[0m` },
  });
  const result = await main(["dev-flow", "55", "pointers"], verifyDeps({ fetchImpl, WebSocketImpl }));
  assert.equal(result.path, "api");
  assert.equal(inputs().length, 1);
});

test("the helper's post-injection check: an attach error on the place-text read is a hard error with no relaunch", async () => {
  const { fetchImpl, WebSocketImpl, inputs } = mockKeplerApi({
    terminals: [VERIFY_TERMINAL],
    handlers: { placeText: () => ({ error: "TERMINAL_NOT_FOUND" }) },
  });
  const { spawnImpl, calls: spawnCalls } = spawnRecorder();
  await assert.rejects(main(["dev-flow", "55", "pointers"], verifyDeps({ fetchImpl, WebSocketImpl, spawnImpl })), /TERMINAL_NOT_FOUND/);
  assert.equal(inputs().length, 1);
  assert.equal(spawnCalls.length, 0);
});

test("the helper's post-injection check: a socket failure on the place-text read is a hard error with no relaunch", async () => {
  const { fetchImpl, WebSocketImpl, inputs } = mockKeplerApi({
    terminals: [VERIFY_TERMINAL],
    handlers: { placeText: () => new Error("socket hang up") },
  });
  const { spawnImpl, calls: spawnCalls } = spawnRecorder();
  await assert.rejects(
    main(["dev-flow", "55", "pointers"], verifyDeps({ fetchImpl, WebSocketImpl, spawnImpl })),
    /WebSocket error connecting to ws:\/\/api\.test\/ws/
  );
  assert.equal(inputs().length, 1);
  assert.equal(spawnCalls.length, 0);
});

test("the helper's post-injection check: an attach result with no replay text is a hard error with no relaunch", async () => {
  const { fetchImpl, WebSocketImpl, inputs } = mockKeplerApi({
    terminals: [VERIFY_TERMINAL],
    handlers: { placeText: () => ({ attachment: { binding: {} } }) },
  });
  const { spawnImpl, calls: spawnCalls } = spawnRecorder();
  await assert.rejects(
    main(["dev-flow", "55", "pointers"], verifyDeps({ fetchImpl, WebSocketImpl, spawnImpl })),
    /carried no replay text/
  );
  assert.equal(inputs().length, 1);
  assert.equal(spawnCalls.length, 0);
});

test("a buffer HTTP 200 is not a place-text read: only the /ws attach result counts", async () => {
  // Kepler 0.27.0 and 0.28.0 both answer 404 on the buffer route (ADR-0028).
  // A server that answered 200 with the sentinel must still not pass the check
  // while the place text over /ws lacks it.
  const { fetchImpl: apiFetch, WebSocketImpl, calls, inputs, placeText } = mockKeplerApi({
    terminals: [VERIFY_TERMINAL],
    handlers: { placeText: () => "echoed, never executed\r\n" },
  });
  const fetchImpl = async (url, init = {}) =>
    String(url).includes("/terminal/buffer")
      ? (calls.push({ url, method: init.method ?? "GET" }), okResponse(placeText()))
      : apiFetch(url, init);
  await assert.rejects(
    main(["dev-flow", "55", "pointers"], verifyDeps({ fetchImpl, WebSocketImpl })),
    /did not show "CHAIN-STAGE-START: chain #55 dev-flow"/
  );
  assert.equal(inputs().length, 2, "the launch relaunched once, then gave up");
  assert.equal(calls.filter((call) => String(call.url).includes("/terminal/buffer")).length, 0, "the buffer route is never read");
});

// --- the data dir ---

test("readKeplerApiBase reads the host and port files instead of hardcoding them", () => {
  const dataDir = mkdtempSync(join(tmpdir(), "launch-stage-api-"));
  try {
    writeFileSync(join(dataDir, "server.host"), "127.0.0.1\n");
    writeFileSync(join(dataDir, "server.port"), "36325\n");
    assert.equal(readKeplerApiBase({ dataDir }), "http://127.0.0.1:36325");
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test("the Kepler data dir is derived home-relative, not hardcoded", () => {
  assert.equal(KEPLER_DATA_DIR, join(homedir(), ".kepler-server", "data"));
  const source = readFileSync(new URL("./host-kepler.mjs", import.meta.url), "utf8");
  assert.match(source, /homedir\(\)/);
  assert.ok(!source.includes('"/config/.kepler-server'));
});

// --- the wrapper executes: the give-up path against a stubbed environment ---

function writeStub(dir, name, body) {
  const file = join(dir, name);
  writeFileSync(file, body);
  chmodSync(file, 0o755);
  return file;
}

/**
 * A PATH whose `pi`, `sleep` and `node` are stubs: every invocation lands in
 * one event log, sleeps return immediately, and `pi` fails its first
 * `failTimes` calls, printing `failOutput`, and prints `successOutput` on the
 * calls after them. `CHAIN_NODE` is the `node` stub,
 * under `nodeDir` inside the stub directory; it logs the wake instead of
 * creating a Kepler session and hands everything else to the real Node.
 */
function stubEnvironment({ failTimes = 0, failOutput = "", successOutput = "", wakeStatus = 0, nodeDir = "" } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "launch-stage-stub-"));
  const log = join(dir, "events.log");
  const count = join(dir, "pi.count");
  writeStub(
    dir,
    "pi",
    `#!/bin/sh\nn=0\n[ -f ${shellQuote(count)} ] && n=$(cat ${shellQuote(count)})\nn=$((n + 1))\necho "$n" > ${shellQuote(count)}\necho "pi attempt $n" >> ${shellQuote(log)}\n[ "$n" -le ${failTimes} ] && { ${failOutput && `echo ${shellQuote(failOutput)}; `}exit 1; }\n${successOutput && `echo ${shellQuote(successOutput)}\n`}exit 0\n`
  );
  writeStub(dir, "sleep", `#!/bin/sh\necho "sleep $1" >> ${shellQuote(log)}\nexit 0\n`);
  mkdirSync(join(dir, nodeDir), { recursive: true });
  const node = writeStub(
    join(dir, nodeDir),
    "node",
    `#!/bin/sh
case "$1" in
  *open-wake-session*) echo "wake $*" >> ${shellQuote(log)}; echo "wake-stub" >&2; exit ${wakeStatus} ;;
esac
exec ${shellQuote(process.execPath)} "$@"
`
  );
  return {
    dir,
    log,
    env: isolateEnv({ ...process.env, PATH: `${dir}:${process.env.PATH}`, CHAIN_NODE: node }),
  };
}

function runWrapper(stage, spec, pointers, env, { workBegunSeconds = 0, worktree = WORKTREE_PATH } = {}) {
  return spawnSync("bash", ["-c", buildRetryWrapper(stage, spec, pointers, worktree, WRAPPER_ENV, { workBegunSeconds })], {
    encoding: "utf8",
    env,
  });
}

test("the injected `bash <file>` line executes the byte-identical wrapper", () => {
  const { dir, log, env } = stubEnvironment();
  const scriptPath = writeLaunchScript("dev-flow", "55", "pointers", WORKTREE_PATH, WRAPPER_ENV, { dir });
  try {
    const input = buildTerminalInput(scriptPath);
    assert.equal(
      readFileSync(scriptPath, "utf8"),
      `${buildRetryWrapper("dev-flow", "55", "pointers", WORKTREE_PATH, WRAPPER_ENV)}\n`,
      "the temp file holds the wrapper byte-identically"
    );
    const result = spawnSync("bash", ["-c", input], { encoding: "utf8", env });
    assert.equal(result.status, 0);
    assert.equal(result.stdout, `${stageSentinel("55", "dev-flow")}\n`);
    assert.deepEqual(readFileSync(log, "utf8").trim().split("\n"), ["sleep 1", "pi attempt 1"]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the injected `bash <file>` line keeps the give-up markers and the wake", () => {
  const { dir, log, env } = stubEnvironment({ failTimes: 5 });
  const scriptPath = writeLaunchScript("dev-flow", "55", "pointers", WORKTREE_PATH, WRAPPER_ENV, {
    dir,
    workBegunSeconds: 0,
  });
  try {
    const result = spawnSync("bash", ["-c", buildTerminalInput(scriptPath)], { encoding: "utf8", env });
    const resume = resumeCommand("dev-flow", "55", "pointers", WRAPPER_ENV);
    assert.equal(result.status, 0);
    assert.ok(result.stdout.startsWith(`${stageSentinel("55", "dev-flow")}\n`));
    assert.ok(result.stdout.includes(`FAILED: resume with: ${resume}\n`));
    assert.ok(wrapperGiveUpIncludesWake(result.stdout));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

const TWO_SLOTS = {
  DEV_ENV_PROVIDER: "openrouter",
  DEV_ENV_MODEL_DEV_FLOW: "openrouter/one",
  DEV_ENV_EFFORT_DEV_FLOW: "max",
  DEV_ENV_PROVIDER_FALLBACK_1: "openrouter",
  DEV_ENV_MODEL_FALLBACK_1_DEV_FLOW: "openrouter/two",
  DEV_ENV_EFFORT_FALLBACK_1_DEV_FLOW: "high",
};

test("a usage limit on an earlier filled slot steps to the next Provider", () => {
  const dir = mkdtempSync(join(tmpdir(), "launch-stage-limit-step-"));
  const log = join(dir, "events.log");
  writeStub(
    dir,
    "pi",
    `#!/bin/sh
echo "pi $*" >> ${shellQuote(log)}
if echo "$*" | grep -q openrouter/one; then
  echo "HTTP 429 rate limit exceeded — reset 2099-06-01T12:00:00Z"
  exit 1
fi
exit 0
`
  );
  writeStub(dir, "sleep", `#!/bin/sh\necho "sleep $1" >> ${shellQuote(log)}\nexit 0\n`);
  writeStub(
    dir,
    "node",
    `#!/bin/sh
case "$1" in
  *usage-limit*|*stalled-marker*) exec ${shellQuote(process.execPath)} "$@" ;;
esac
exit 0
`
  );
  const env = isolateEnv({ ...process.env, PATH: `${dir}:${process.env.PATH}`, CHAIN_NODE: "node" });
  try {
    const result = runSlotWrapper("dev-flow", "55", "pointers", env, TWO_SLOTS, { workBegunSeconds: 60 });
    assert.equal(result.status, 0);
    assert.ok(result.stdout.includes(stageSentinel("55", "dev-flow")));
    assert.ok(!result.stdout.includes("WAITING:"));
    const piLines = readFileSync(log, "utf8")
      .trim()
      .split("\n")
      .filter((line) => line.startsWith("pi "));
    assert.equal(piLines.length, 2);
    assert.ok(piLines[0].includes("openrouter/one"));
    assert.ok(piLines[1].includes("openrouter/two"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a usage limit with no parsed reset on the last slot waits 30 minutes then retries", () => {
  const dir = mkdtempSync(join(tmpdir(), "launch-stage-limit-noreset-"));
  const log = join(dir, "events.log");
  const count = join(dir, "pi.count");
  writeStub(
    dir,
    "pi",
    `#!/bin/sh
n=0
[ -f ${shellQuote(count)} ] && n=$(cat ${shellQuote(count)})
n=$((n + 1))
echo "$n" > ${shellQuote(count)}
echo "pi attempt $n" >> ${shellQuote(log)}
if [ "$n" -eq 1 ]; then
  echo "rate limit exceeded"
  exit 1
fi
exit 0
`
  );
  writeStub(dir, "sleep", `#!/bin/sh\necho "sleep $1" >> ${shellQuote(log)}\nexit 0\n`);
  writeStub(
    dir,
    "node",
    `#!/bin/sh
case "$1" in
  *usage-limit*|*stalled-marker*) exec ${shellQuote(process.execPath)} "$@" ;;
esac
exit 0
`
  );
  const env = isolateEnv({ ...process.env, PATH: `${dir}:${process.env.PATH}`, CHAIN_NODE: "node", CHAIN_SLEEP: "sleep" });
  try {
    const result = runWrapper("dev-flow", "55", "pointers", env, { workBegunSeconds: 60 });
    assert.equal(result.status, 0);
    assert.ok(result.stdout.includes("WAITING: chain #55 dev-flow on openrouter usage limit until"));
    assert.ok(readFileSync(log, "utf8").includes("sleep 1800"));
    assert.deepEqual(
      readFileSync(log, "utf8")
        .trim()
        .split("\n")
        .filter((line) => line.startsWith("pi ")),
      ["pi attempt 1", "pi attempt 2"]
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a usage limit on the last slot prints WAITING and retries after CHAIN_SLEEP", () => {
  const dir = mkdtempSync(join(tmpdir(), "launch-stage-limit-"));
  const log = join(dir, "events.log");
  const count = join(dir, "pi.count");
  writeStub(
    dir,
    "pi",
    `#!/bin/sh
n=0
[ -f ${shellQuote(count)} ] && n=$(cat ${shellQuote(count)})
n=$((n + 1))
echo "$n" > ${shellQuote(count)}
echo "pi attempt $n" >> ${shellQuote(log)}
if [ "$n" -eq 1 ]; then
  echo "HTTP 429 rate limit exceeded — reset 2099-06-01T12:00:00Z"
  exit 1
fi
exit 0
`
  );
  writeStub(dir, "sleep", `#!/bin/sh\necho "sleep $1" >> ${shellQuote(log)}\nexit 0\n`);
  writeStub(
    dir,
    "node",
    `#!/bin/sh
case "$1" in
  *usage-limit*|*stalled-marker*) exec ${shellQuote(process.execPath)} "$@" ;;
esac
exit 0
`
  );
  const env = isolateEnv({ ...process.env, PATH: `${dir}:${process.env.PATH}`, CHAIN_NODE: "node", CHAIN_SLEEP: "sleep" });
  try {
    const result = runWrapper("dev-flow", "55", "pointers", env, { workBegunSeconds: 60 });
    assert.equal(result.status, 0);
    assert.ok(result.stdout.includes("WAITING: chain #55 dev-flow on openrouter usage limit until"));
    assert.ok(readFileSync(log, "utf8").includes("sleep "));
    assert.deepEqual(
      readFileSync(log, "utf8")
        .trim()
        .split("\n")
        .filter((line) => line.startsWith("pi ")),
      ["pi attempt 1", "pi attempt 2"]
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// The retry after a wait must capture its output too, or the second limit goes unseen.
test("a usage limit hit again after a wait on the last slot waits again", () => {
  const { dir, log, env } = stubEnvironment({ failTimes: 2, failOutput: "rate limit exceeded" });
  try {
    const result = runWrapper("dev-flow", "55", "pointers", env, { workBegunSeconds: 60 });
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(readFileSync(log, "utf8").trim().split("\n"), [
      "sleep 1",
      "pi attempt 1",
      "sleep 1800",
      "pi attempt 2",
      "sleep 1800",
      "pi attempt 3",
    ]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// An old timestamp, such as a log prefix, reads as a reset that has passed.
test("a past reset printed again after a wait waits thirty minutes up to the six-hour cap", () => {
  // The stub stops failing after 20 launches, so a wrapper that keeps
  // retrying each second ends the test instead of holding it.
  const failOutput = "2020-01-01T00:00:00Z rate limit exceeded";
  const { dir, log, env } = stubEnvironment({ failTimes: 20, failOutput });
  const worktree = join(dir, "worktree");
  try {
    const result = runWrapper("dev-flow", "55", "pointers", env, { workBegunSeconds: 60, worktree });
    assert.equal(result.status, 0, result.stderr);
    const logLines = readFileSync(log, "utf8").trim().split("\n");
    // The start-line hold, the one-second retry, then 30-minute waits and what is left of six hours.
    assert.deepEqual(
      logLines.filter((line) => line.startsWith("sleep ")),
      ["sleep 1", "sleep 1", ...Array(11).fill("sleep 1800"), "sleep 1799"]
    );
    assert.equal(logLines.filter((line) => line.startsWith("pi ")).length, 14);
    assert.ok(result.stdout.includes("FAILED: launch error: usage limit cap on openrouter\n"), result.stdout);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// A stage that works on this code prints the limit words and still succeeds.
for (const [slots, wrapperEnv] of [
  ["one filled slot", WRAPPER_ENV],
  ["two filled slots", TWO_SLOTS],
]) {
  test(`a stage that exits 0 runs once with ${slots}, whatever its output says`, () => {
    const output = "HTTP 429 rate limit exceeded: usage limit";
    const { dir, log, env } = stubEnvironment({ successOutput: output });
    const captures = join(dir, "captures");
    mkdirSync(captures);
    try {
      const result = runSlotWrapper("dev-flow", "55", "pointers", { ...env, TMPDIR: captures }, wrapperEnv);
      assert.equal(result.status, 0, result.stderr);
      assert.equal(result.stdout, `${stageSentinel("55", "dev-flow")}\n${output}\n`);
      assert.deepEqual(readFileSync(log, "utf8").trim().split("\n"), ["sleep 1", "pi attempt 1"]);
      assert.deepEqual(readdirSync(captures), []);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
}

test("after 5 failed attempts the wrapper prints the marker and actuates the wake", () => {
  const { dir, log, env } = stubEnvironment({ failTimes: 5 });
  try {
    const result = runWrapper("dev-flow", "55", "pointers", env);
    const resume = resumeCommand("dev-flow", "55", "pointers", WRAPPER_ENV);
    assert.equal(result.status, 0);
    const logLines = readFileSync(log, "utf8")
      .trim()
      .split("\n")
      .filter((line) => !line.startsWith("wake "));
    assert.deepEqual(logLines, [
      "sleep 1",
      "pi attempt 1",
      "sleep 40",
      "pi attempt 2",
      "sleep 80",
      "pi attempt 3",
      "sleep 160",
      "pi attempt 4",
      "sleep 320",
      "pi attempt 5",
    ]);
    assert.ok(readFileSync(log, "utf8").includes("open-wake-session.mjs"));
    assert.ok(wrapperGiveUpIncludesWake(result.stdout));
    assert.ok(result.stdout.includes(".scratch/software-factory/stalled-55.json"));
    assert.ok(result.stdout.startsWith(`${stageSentinel("55", "dev-flow")}\n`));
    assert.ok(result.stdout.includes("FAILED: chain #55 dev-flow gave up on provider 'openrouter'\n"));
    assert.ok(result.stdout.includes("FAILED: launch error: exited 1 after 5 attempts\n"));
    assert.ok(result.stdout.includes(`FAILED: resume with: ${resume}\n`));
    assert.ok(result.stdout.includes(".scratch/software-factory/stalled-55.json"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("an attempt that succeeds stops the retries and leaves no marker", () => {
  const { dir, log, env } = stubEnvironment({ failTimes: 2 });
  try {
    const result = runWrapper("dev-flow", "55", "pointers", env);
    assert.equal(result.status, 0);
    assert.deepEqual(readFileSync(log, "utf8").trim().split("\n"), [
      "sleep 1",
      "pi attempt 1",
      "sleep 40",
      "pi attempt 2",
      "sleep 80",
      "pi attempt 3",
    ]);
    assert.equal(result.stdout, `${stageSentinel("55", "dev-flow")}\n`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a failed wake leaves the marker printed and the helper's failure visible", () => {
  const { dir, log, env } = stubEnvironment({ failTimes: 5, wakeStatus: 7 });
  try {
    const result = runWrapper("dev-flow", "55", "pointers", env);
    assert.equal(result.status, 7);
    assert.ok(result.stdout.startsWith(`${stageSentinel("55", "dev-flow")}\n`));
    assert.match(result.stdout, /FAILED: chain #55 dev-flow gave up on provider 'openrouter'\n/);
    assert.match(result.stdout, /FAILED: launch error: exited 1 after 5 attempts\n/);
    assert.match(
      result.stdout,
      new RegExp(
        `FAILED: resume with: cd '${WORKTREE_PATH.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}' && export DEV_ENV_PROVIDER='openrouter' .* && node '.*launch-stage\\.mjs' dev-flow 55 `
      )
    );
    assert.match(result.stderr, /wake-stub/);
    assert.match(
      readFileSync(log, "utf8"),
      new RegExp(
        `wake .*open-wake-session\\.mjs dev-flow 55 cd '${WORKTREE_PATH.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}' && export DEV_ENV_PROVIDER='openrouter' .*--outcome ${RETRIES_EXHAUSTED}$`,
        "m"
      )
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// --- helpers ---

function okResponse(value) {
  return { ok: true, status: 200, text: async () => (value === null ? "" : JSON.stringify(value)) };
}

function errorResponse(status) {
  return { ok: false, status, text: async () => "" };
}

function mockKeplerApi({ terminals, terminalId = "term-new", terminalEnv = LAUNCH_ENV, handlers = {} }) {
  const calls = [];
  const inputBodies = [];
  const placeReads = [];
  let buffer = "";
  let starts = 0;
  const fetchImpl = async (url, init = {}) => {
    const method = init.method ?? "GET";
    const call = { url, method, body: init.body ? JSON.parse(init.body) : undefined };
    calls.push(call);
    if (method === "GET" && url.endsWith("/terminal/list")) {
      return handlers.list ? handlers.list(call) : okResponse(terminals);
    }
    if (method === "POST" && url.endsWith("/terminal/start")) {
      starts += 1;
      return handlers.start ? handlers.start(call) : okResponse({ terminalId: starts === 1 ? terminalId : `${terminalId}-${starts}` });
    }
    if (method === "POST" && url.endsWith("/terminal/close")) {
      return handlers.close ? handlers.close(call) : okResponse(null);
    }
    if (method === "POST" && url.endsWith("/terminal/input")) {
      inputBodies.push(call.body);
      buffer += call.body.input;
      // A working launch executes the wrapper file; its sentinel is a standalone line.
      const scriptPath = /^bash '([^']+)'\n$/.exec(call.body.input)?.[1];
      const sentinel =
        scriptPath && existsSync(scriptPath)
          ? /CHAIN-STAGE-START: chain #\d+ [\w-]+/.exec(readFileSync(scriptPath, "utf8"))?.[0]
          : null;
      if (sentinel) buffer += `\r\n${sentinel}\r\n`;
      return handlers.input ? handlers.input(call) : okResponse(null);
    }
    throw new Error(`unexpected ${method} ${url}`);
  };
  // Place text is read over /ws only: the attach result carries the scrollback.
  const WebSocketImpl = fakeKeplerSocket((id) => {
    placeReads.push(id);
    return handlers.placeText ? handlers.placeText(id) : buffer;
  });
  return { fetchImpl, WebSocketImpl, calls, placeReads, inputs: () => inputBodies, placeText: () => buffer };
}

function spawnRecorder() {
  const calls = [];
  return {
    calls,
    spawnImpl: (...args) => {
      calls.push(args);
      return { unref() {} };
    },
  };
}

function mockAgentApi({ sessionId = "sess-new", handlers = {} } = {}) {
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    const method = init.method ?? "GET";
    const call = { url, method, body: init.body ? JSON.parse(init.body) : undefined };
    calls.push(call);
    if (method === "POST" && url.endsWith("/agent/sessions")) {
      return handlers.sessions ? handlers.sessions(call) : okResponse({ sessionId });
    }
    if (method === "POST" && url.endsWith("/agent/rename-session")) {
      return handlers.rename ? handlers.rename(call) : okResponse(null);
    }
    if (method === "POST" && url.endsWith("/agent/send-prompt")) {
      return handlers.send ? handlers.send(call) : okResponse(null);
    }
    throw new Error(`unexpected ${method} ${url}`);
  };
  return { fetchImpl, calls };
}

test("without CHAIN_NODE the wrapper runs its helpers on this Node binary", () => {
  const dir = mkdtempSync(join(tmpdir(), "launch-stage-node-default-"));
  writeStub(dir, "pi", "#!/bin/sh\necho 'stage done'\nexit 0\n");
  writeStub(dir, "sleep", "#!/bin/sh\nexit 0\n");
  const { CHAIN_NODE: _unset, ...inherited } = process.env;
  try {
    const result = runSlotWrapper(
      "dev-flow",
      "55",
      "pointers",
      isolateEnv({ ...inherited, PATH: `${dir}:/usr/bin:/bin` }),
      { DEV_ENV_PROVIDER: "openrouter", DEV_ENV_MODEL_DEV_FLOW: "openrouter/one" },
      { workBegunSeconds: 60 }
    );
    assert.equal(result.status, 0, result.stderr);
    assert.doesNotMatch(result.stderr, /not found|No such file/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a CHAIN_NODE path with a space still writes the stalled marker and starts the wake", () => {
  const { dir, log, env } = stubEnvironment({ failTimes: 1, nodeDir: "a b" });
  const worktree = join(dir, "worktree");
  try {
    const result = runWrapper("dev-flow", "55", "pointers", env, { workBegunSeconds: 60, worktree });
    assert.equal(result.status, 0, result.stderr);
    const marker = JSON.parse(readFileSync(join(worktree, ".scratch", "software-factory", "stalled-55.json"), "utf8"));
    assert.equal(marker.stage, "dev-flow");
    assert.match(readFileSync(log, "utf8"), /^wake \S*open-wake-session\.mjs dev-flow 55 /m);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a CHAIN_NODE path with a space still waits out a usage limit", () => {
  const { dir, env } = stubEnvironment({ failTimes: 1, failOutput: "HTTP 429 rate limit exceeded", nodeDir: "a b" });
  try {
    const result = runWrapper("dev-flow", "55", "pointers", env, { workBegunSeconds: 60 });
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /WAITING: chain #55 dev-flow on openrouter usage limit until \d{4}-/);
    // No use of the Node path was split at its space.
    assert.doesNotMatch(result.stderr, /\/a: /);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

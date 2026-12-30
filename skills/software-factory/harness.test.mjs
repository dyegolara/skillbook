import test from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULTS, PROVIDER_KEY_VARS } from "./scripts/env-defaults.mjs";
import {
  DEFAULT_KEY_ENV,
  DEFAULT_PROVIDER,
  FALLBACK_SCENARIO,
  FIXTURE,
  FIXTURE_KEY,
  GRILL_SCENARIOS,
  INVALID_VALUE_CASES,
  LAUNCH_SCENARIOS,
  LAUNCH_STAGE_NAMES,
  MISSING_KEY_CASES,
  defaultCommand,
  openRouterSlotEnv,
  piCommand,
  slotEnv,
} from "./harness/fixture_data.mjs";
import { runPinEnvironment } from "./scripts/chain-wrapper.mjs";
import { withRunPinContext } from "./scripts/open-grill-session.mjs";
import {
  injectedCommand,
  rejectingFetch,
  runGrillFixture,
  runLaunchFixture,
} from "./harness/run_fixture.mjs";
import { spawnGroup, startFakeKeplerApi } from "./harness/fake_kepler_api.mjs";
import { STAGE_ENDING_ENV, hasStageEnding, readStageEnding } from "./scripts/stage-ending.mjs";
import { isolateEnv, killProcessesUnder, ownTempRoot, processesUnder, waitForProcessesUnder } from "./harness/isolated_env.mjs";
import { stopTmuxServer } from "./harness/tmux-teardown.mjs";
import { writeExitStub, writeStubGrok } from "./harness/stub-grok.mjs";
import { sleep } from "./scripts/host-place.mjs";
import { tmuxExec, tmuxOnPath } from "./scripts/host-tmux.mjs";
import { openStatusPlace } from "./scripts/open-status-place.mjs";
import { startThrowawayHc } from "./integration/hc_lab.mjs";
import { startFlowHost } from "./integration/flow_scenarios.mjs";
import { buildStubChainEnv } from "./integration/mux_hosts.mjs";
import { hcExec } from "./scripts/host-hc.mjs";
import { host as keplerHost } from "./scripts/host-kepler.mjs";
import { createKeplerRepoTask, startThrowawayKepler } from "./integration/kepler_lab.mjs";
import { decodeOneFrame, encodeTextFrame } from "./harness/kepler_fake_ws.mjs";
import { readTerminalPlaceText } from "./scripts/kepler-ws-place-text.mjs";

ownTempRoot();

/** The limit for one child process a test starts itself. */
const CHILD_TIMEOUT_MS = 30_000;
/** `spawnSync` options for a child that starts none of its own; `spawnGroup` is for one that does. */
const CHILD_LIMIT = Object.freeze({ timeout: CHILD_TIMEOUT_MS, killSignal: "SIGKILL" });

// The fixture harness is the end-to-end behavior proof (spec #160, testing
// seam 3): a real `launchStage` / `openGrillSession` call, a controlled
// `deps.env`, a fake Kepler API bound to loopback, and no network beyond it.
// Default pin *values* come from env-defaults.mjs (ticket #162's rule); only
// deliberately explicit scenario values are literals.

/** The command carries no key: no variable name, no value, no assignment prefix. */
function assertNoKeyInjected(command, { keyVariable, keyValue }) {
  assert.equal(typeof command, "string");
  assert.ok(!command.includes(keyVariable), `no ${keyVariable} in the command`);
  assert.ok(!command.includes(keyValue), "no key value in the command");
  assert.doesNotMatch(command, /^\w+=/, "no VAR='key' prefix");
}

test("provider API keys are not sent to Kepler or injected into any launch stage", async () => {
  for (const stage of LAUNCH_STAGE_NAMES) {
    const out = await runLaunchFixture({ stage, env: { ...slotEnv(stage), ...DEFAULT_KEY_ENV } });
    assert.equal(out.error, null, `${stage}: ${out.error?.message}`);
    assert.equal(out.result.kind, "api", stage);
    assert.deepEqual(out.spawnCalls, [], `${stage}: the nohup fallback never runs`);
    assert.equal(out.inputs.length, 1, stage);
    assert.equal(injectedCommand(out.script), defaultCommand(stage), stage);
    assert.ok(!injectedCommand(out.script).includes("API_KEY"), `${stage}: no key variable is ever injected`);
    assert.ok(!out.input.includes(FIXTURE_KEY), `${stage}: no key value is ever injected`);
    assert.ok(!out.script.includes(FIXTURE_KEY), `${stage}: no key value is ever in the script`);
    assert.ok(!out.script.includes("PROVIDER-CREDENTIAL-CHECK"), `${stage}: no credential preflight runs`);
    assert.ok(!JSON.stringify(out.calls).includes(FIXTURE_KEY), `${stage}: no key value is sent to Kepler`);
  }
});

test("the fixture drives the real helper over loopback HTTP: start, input, then the /ws place-text check", async () => {
  const out = await runLaunchFixture({ stage: "dev-flow", env: { ...slotEnv("dev-flow"), ...DEFAULT_KEY_ENV } });
  assert.match(out.apiBase, /^http:\/\/127\.0\.0\.1:\d+$/);
  assert.deepEqual(
    out.calls.map((call) => `${call.method} ${call.path}`),
    ["POST /terminal/start", "POST /terminal/input"]
  );
  assert.deepEqual(out.attaches, ["term-fixture"], "the start line is read over one /ws attach");
  assert.deepEqual(out.calls[0].body, {
    ...FIXTURE.ids,
    worktreePath: FIXTURE.worktreePath,
    label: `chain #${FIXTURE.spec}: dev-flow`,
  });
  assert.equal(out.result.placeId, "term-fixture");
  assert.equal("terminalId" in out.result, false);
  assert.match(out.input, /^bash '\/.*\/launch\.sh'\n$/, "the injected input is the one short script line");
  assert.ok(
    out.script.includes(`CHAIN-STAGE-START: chain #${FIXTURE.spec} dev-flow`),
    "the temp script carries the wrapper's sentinel"
  );
});

test("provider switch selects its model provider without sending its API key", async () => {
  const scenario = LAUNCH_SCENARIOS["provider-switch"];
  const provider = scenario.env.DEV_ENV_PROVIDER;
  const keyVariable = PROVIDER_KEY_VARS[provider];
  assert.equal(scenario.env[keyVariable], FIXTURE_KEY, "the fixture env carries the provider's own key variable");

  const out = await runLaunchFixture(scenario);
  assert.equal(out.error, null);
  assert.equal(out.result.kind, "api");
  const command = injectedCommand(out.script);
  assert.equal(command, scenario.expectedCommand);
  assert.equal(
    command,
    piCommand({
      provider,
      model: openRouterSlotEnv(scenario.stage).DEV_ENV_MODEL_DEV_FLOW,
      effort: DEFAULTS.stages.DEV_FLOW.effort,
    }),
    "the provider's own slot command shape"
  );
  assertNoKeyInjected(command, { keyVariable, keyValue: FIXTURE_KEY });
  assert.ok(!out.script.includes("PROVIDER-CREDENTIAL-CHECK"), "no credential preflight runs");
  assert.ok(!JSON.stringify(out.calls).includes(FIXTURE_KEY));
  assert.deepEqual(out.spawnCalls, [], "the nohup fallback never runs");
});

test("a mismatched API-child provider key does not block the stage and never transmits either key", async () => {
  const callerEnv = {
    DEV_ENV_PROVIDER: "anthropic",
    ANTHROPIC_API_KEY: "caller-key",
  };
  const out = await runLaunchFixture({
    stage: "dev-flow",
    env: callerEnv,
    terminalEnv: { ANTHROPIC_API_KEY: "server-key" },
  });

  assert.equal(out.error, null);
  assert.equal(out.result.kind, "api");
  assert.equal(out.inputs.length, 1);
  assert.ok(!out.input.includes("caller-key"));
  assert.ok(!out.input.includes("server-key"));
  assert.ok(!out.script.includes("caller-key"));
  assert.ok(!out.script.includes("server-key"));
  assert.ok(!out.script.includes("PROVIDER-CREDENTIAL-CHECK"));
  assert.ok(!JSON.stringify(out.calls).includes("caller-key"));
  assert.ok(!JSON.stringify(out.calls).includes("server-key"));
  assert.deepEqual(out.spawnCalls, []);
  assert.deepEqual(
    out.calls.filter((call) => call.method === "POST").map((call) => call.path),
    ["/terminal/start", "/terminal/input"]
  );
});

test("per-stage retune: the stage's model and effort change only that stage's command", async () => {
  const scenario = LAUNCH_SCENARIOS["per-stage-retune"];
  const [retuned, sibling] = scenario.runs;
  const retunedOut = await runLaunchFixture({ stage: retuned.stage, env: scenario.env });
  const siblingOut = await runLaunchFixture({ stage: sibling.stage, env: scenario.env });

  assert.equal(injectedCommand(retunedOut.script), retuned.expectedCommand);
  assert.equal(injectedCommand(siblingOut.script), sibling.expectedCommand);
  assert.notEqual(retuned.expectedCommand, sibling.expectedCommand);
  assert.notEqual(retunedOut.script, siblingOut.script, "only the retuned stage's command changed");
});

test("pin overrides survive a handoff when the server environment differs", async () => {
  const callerEnv = {
    DEV_ENV_PROVIDER: "anthropic",
    DEV_ENV_MODEL_IMPLEMENT_SPEC: "anthropic/claude-opus-5",
    DEV_ENV_EFFORT_IMPLEMENT_SPEC: "high",
    DEV_ENV_AGENT_IMPLEMENT_SPEC: "claude-code",
    ANTHROPIC_API_KEY: FIXTURE_KEY,
  };
  const serverEnv = {
    DEV_ENV_PROVIDER: "openai",
    DEV_ENV_MODEL_IMPLEMENT_SPEC: "openai/model-from-server",
    DEV_ENV_EFFORT_IMPLEMENT_SPEC: "max",
    DEV_ENV_AGENT_IMPLEMENT_SPEC: "pi",
  };

  const first = await runLaunchFixture({ stage: "dev-flow", env: callerEnv });
  assert.equal(first.error, null);
  assert.ok(first.script.includes("DEV_ENV_PROVIDER='anthropic'"));
  assert.ok(first.script.includes("DEV_ENV_MODEL_IMPLEMENT_SPEC='anthropic/claude-opus-5'"));
  assert.ok(first.script.includes("DEV_ENV_EFFORT_IMPLEMENT_SPEC='high'"));
  assert.ok(!first.script.includes("DEV_ENV_AGENT_"), "no per-stage agent rides the carried pins");
  assert.ok(first.script.includes("DEV_ENV_MODEL_GRILL=''"), "unset pins explicitly clear server overrides");
  assert.ok(!first.script.includes(FIXTURE_KEY));
  assert.ok(!first.script.includes("PROVIDER-CREDENTIAL-CHECK"), "no credential preflight runs");

  const resumed = await runLaunchFixture({
    stage: "implement-spec",
    env: { ...serverEnv, ...runPinEnvironment(callerEnv) },
  });
  assert.equal(resumed.error, null);
  assert.equal(
    injectedCommand(resumed.script),
    `claude -p --model claude-opus-5 --effort high '${FIXTURE.pointers}'`
  );
});

test("a filled fallback slot runs as its own Agent with that slot's assignment", async () => {
  const scenario = LAUNCH_SCENARIOS["fallback-slot"];
  const out = await runLaunchFixture(scenario);
  assert.equal(out.error, null);
  const command = injectedCommand(out.script);
  assert.equal(command, scenario.expectedCommand);
  assert.ok(command.startsWith("claude -p --model claude-opus-5 --effort high "));
  assert.ok(!out.script.includes("DEV_ENV_PROVIDER='openrouter'"), "the empty Provider slot is never sent");
});

test("invalid value: a readable hard error names the variable and the rule it broke", async () => {
  for (const { name, variable, env, badValue, allowed, shellSafe } of INVALID_VALUE_CASES) {
    const out = await runLaunchFixture({ stage: "dev-flow", env });
    assert.ok(out.error instanceof Error, name);
    assert.match(out.error.message, new RegExp(variable), name);
    assert.ok(out.error.message.includes(`"${badValue}"`), `${name}: ${out.error.message}`);
    if (shellSafe) {
      assert.match(out.error.message, /shell-safe token/i, `${name}: ${out.error.message}`);
    } else {
      assert.ok(out.error.message.includes(allowed.join(", ")), `${name}: ${out.error.message}`);
    }
    assert.equal(out.inputs.length, 0, `${name}: nothing is injected`);
    assert.deepEqual(out.spawnCalls, [], `${name}: the nohup fallback never runs`);
  }
});

test("provider authentication remains user-managed when API-key env vars are unset or blank", async () => {
  for (const { name, env, keyVariable } of MISSING_KEY_CASES) {
    const out = await runLaunchFixture({ stage: "dev-flow", env });
    assert.equal(out.error, null, name);
    assert.equal(out.result.kind, "api", name);
    assert.ok(out.inputs.length > 0, `${name}: stage command is injected`);
    assert.deepEqual(out.spawnCalls, [], `${name}: the nohup fallback never runs`);
    assert.ok(!out.script.includes(keyVariable), `${name}: no provider key variable rides the script`);
  }
});

test("fallback launches without forwarding the provider API key to the agent", async () => {
  const scenario = FALLBACK_SCENARIO;
  const keyVariable = scenario.keyVariable;
  const keyValue = scenario.env[keyVariable];
  assert.equal(keyValue, FIXTURE_KEY, "the fixture env carries the provider's own key variable");

  const out = await runLaunchFixture({
    stage: scenario.stage,
    env: scenario.env,
    ids: scenario.ids,
    fetchImpl: rejectingFetch(scenario.fetchError),
  });

  assert.equal(out.error, null);
  assert.equal(out.result.kind, "nohup");
  assert.equal(out.result.reason, scenario.fetchError);
  assert.equal(out.result.command, scenario.expectedCommand);
  assert.equal(out.result.log, scenario.expectedLog);
  assert.ok(
    out.result.log.startsWith(join(FIXTURE.worktreePath, ".scratch", "software-factory")),
    `the fallback log lives under the worktree chain files: ${out.result.log}`
  );
  assert.deepEqual(out.calls, [], "the injected fetch never reached the loopback fake");
  assert.deepEqual(out.inputs, [], "nothing is injected into a terminal");
  assert.equal(out.spawnCalls.length, 1, "exactly one detached spawn");

  const [command, args, options] = out.spawnCalls[0];
  assert.equal(command, "sh");
  assert.equal(args[0], "-c");
  assert.equal(
    args[1],
    `nohup ${scenario.expectedCommand} > ${scenario.expectedLog} 2>&1 &`,
    "nohup receives the launchable command, not a key assignment"
  );
  assert.equal(args[1], `nohup ${defaultCommand(scenario.stage)} > ${scenario.expectedLog} 2>&1 &`);
  assert.match(args[1], /^nohup opencode run /, "nohup's command argument starts with the binary");
  assertNoKeyInjected(args[1], { keyVariable, keyValue });
  assert.equal(options.detached, true);
  assert.equal(options.stdio, "ignore");
  assert.equal(options.env[keyVariable], undefined, "the child does not inherit the provider API key");
  assert.ok(!Object.values(options.env).includes(keyValue), "the child environment does not contain the key value");
});

test("grill route: the fake agent API receives the resolved model/effort options and the grill adapterId", async () => {
  const scenario = GRILL_SCENARIOS.defaults;
  const out = await runGrillFixture(scenario);
  assert.equal(out.result.kind, "api");
  assert.equal(out.result.placeId, "sess-fixture");
  assert.deepEqual(out.lines, [`open-grill-session: opened ${scenario.expected.label} as Kepler session sess-fixture`]);

  const create = out.calls.find((call) => call.path === "/agent/sessions");
  const rename = out.calls.find((call) => call.path === "/agent/rename-session");
  const configs = out.calls
    .filter((call) => call.path === "/agent/session-config-option")
    .map((call) => call.body);
  const prompt = out.calls.find((call) => call.path === "/agent/send-prompt");

  assert.equal(create.body.adapterId, scenario.expected.adapterId);
  assert.deepEqual(rename.body, { sessionId: "sess-fixture", name: scenario.expected.label });
  assert.deepEqual(configs, [
    { sessionId: "sess-fixture", configId: "model", value: scenario.expected.model },
    { sessionId: "sess-fixture", configId: "effort", value: scenario.expected.effort },
  ]);
  assert.deepEqual(prompt.body, {
    sessionId: "sess-fixture",
    prompt: withRunPinContext(FIXTURE.reEntryPrompt, scenario.env),
  });
});

test("review → grill → dev-flow carries caller pins across conflicting server environments", async () => {
  const callerEnv = {
    DEV_ENV_PROVIDER: "anthropic",
    DEV_ENV_MODEL_DEV_FLOW: "anthropic/claude-opus-5",
    DEV_ENV_EFFORT_DEV_FLOW: "high",
    ANTHROPIC_API_KEY: FIXTURE_KEY,
  };
  const serverEnv = {
    DEV_ENV_PROVIDER: "openai",
    DEV_ENV_MODEL_DEV_FLOW: "openai/server-model",
    DEV_ENV_EFFORT_DEV_FLOW: "max",
  };

  const grill = await runGrillFixture({ env: callerEnv });
  const prompt = grill.calls.find((call) => call.path === "/agent/send-prompt").body.prompt;
  const context = /Run pin configuration for this chain[\s\S]*?```json\n([\s\S]*?)\n```/.exec(prompt);
  assert.ok(context, "the grill session receives the serialized run pins");
  const resumedEnv = { ...serverEnv, ...JSON.parse(context[1]) };
  const resumed = await runLaunchFixture({ stage: "dev-flow", env: resumedEnv });

  assert.equal(resumed.error, null);
  assert.equal(
    injectedCommand(resumed.script),
    "claude -p --model claude-opus-5 --effort high '" + FIXTURE.pointers + "'"
  );
  assert.ok(!prompt.includes(FIXTURE_KEY));
  assert.ok(!prompt.includes("ANTHROPIC_API_KEY"));
});

test("grill route: a Provider switch follows the Provider's Agent with the grill's own pins", async () => {
  const scenario = GRILL_SCENARIOS["provider-switch"];
  const out = await runGrillFixture(scenario);
  const create = out.calls.find((call) => call.path === "/agent/sessions");
  const configs = out.calls
    .filter((call) => call.path === "/agent/session-config-option")
    .map((call) => call.body);

  assert.equal(create.body.adapterId, scenario.expected.adapterId);
  assert.equal(create.body.adapterId, "claude-code");
  assert.deepEqual(configs, [
    { sessionId: "sess-fixture", configId: "model", value: scenario.expected.model },
    { sessionId: "sess-fixture", configId: "effort", value: scenario.expected.effort },
  ]);
});

test("fully offline: every captured request hit the loopback fake API and no fallback spawn ran", async () => {
  const launch = await runLaunchFixture({
    stage: "dev-flow",
    env: { ...slotEnv("dev-flow"), ...DEFAULT_KEY_ENV },
  });
  const grill = await runGrillFixture({ env: { DEV_ENV_PROVIDER: DEFAULT_PROVIDER } });

  for (const out of [launch, grill]) {
    assert.ok(out.calls.length > 0);
    const expectedHost = new URL(out.apiBase).host;
    for (const call of out.calls) {
      assert.equal(call.host, expectedHost, `${call.method} ${call.path} left loopback`);
    }
  }
  assert.equal(launch.result.kind, "api");
  assert.deepEqual(launch.spawnCalls, []);
  assert.equal(grill.result.kind, "api");
});

test("a launch whose sentinel never shows returns promptly instead of waiting out the verify timeout", async () => {
  // An empty replay keeps the sentinel missing and isolates the runner's own poll waits.
  const started = Date.now();
  const out = await runLaunchFixture({ stage: "dev-flow", env: slotEnv("dev-flow"), replayFor: () => "" });
  const elapsed = Date.now() - started;
  assert.ok(out.error instanceof Error, "a missing sentinel is a hard error");
  assert.match(out.error.message, /did not show/);
  assert.ok(elapsed < 2000, `returned in ${elapsed}ms`);
});

test("stub grok prints nothing, writes the handoff, and exits 0 on a wrapper launch", () => {
  const root = mkdtempSync(join(tmpdir(), "skillbook-stub-print-"));
  try {
    const handoff = join(root, "handoff.md");
    const run = spawnSync(join(writeStubGrok(root), "grok"), ["-p", "the stage prompt"], {
      env: isolateEnv({ ...process.env, STUB_AGENT_HANDOFF_PATH: handoff }),
      encoding: "utf8",
      ...CHILD_LIMIT,
    });
    assert.equal(run.status, 0);
    assert.equal(run.stdout, "");
    assert.equal(run.stderr, "");
    assert.equal(readFileSync(handoff, "utf8"), "# stub agent handoff\n-p\nthe stage prompt\n");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("stub grok writes the launched attempt's stage ending record unless suppressed", () => {
  const root = mkdtempSync(join(tmpdir(), "skillbook-stub-ending-"));
  try {
    const worktree = join(root, "worktree");
    mkdirSync(worktree, { recursive: true });
    const grok = join(writeStubGrok(root), "grok");
    const env = isolateEnv({
      ...process.env,
      [STAGE_ENDING_ENV.spec]: "55",
      [STAGE_ENDING_ENV.stage]: "dev-flow",
      [STAGE_ENDING_ENV.attempt]: "stub-attempt",
      [STAGE_ENDING_ENV.worktree]: worktree,
    });
    const run = spawnSync(grok, ["-p", "the stage prompt"], { env, encoding: "utf8", ...CHILD_LIMIT });
    assert.equal(run.status, 0, run.stderr);
    const record = readStageEnding(worktree, "55");
    assert.equal(record.ending, "next-stage");
    assert.equal(record.stage, "dev-flow");
    assert.equal(record.attempt, "stub-attempt");
    assert.equal(
      hasStageEnding({ worktreePath: worktree, spec: "55", stage: "dev-flow", attempt: "stub-attempt" }),
      true
    );

    const suppressed = spawnSync(grok, ["-p", "the stage prompt"], {
      env: { ...env, STUB_AGENT_NO_STAGE_ENDING: "1", [STAGE_ENDING_ENV.attempt]: "no-ending" },
      encoding: "utf8",
      ...CHILD_LIMIT,
    });
    assert.equal(suppressed.status, 0, suppressed.stderr);
    assert.equal(
      hasStageEnding({ worktreePath: worktree, spec: "55", stage: "dev-flow", attempt: "no-ending" }),
      false
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("stub grok answers Kepler's ACP launch and writes the handoff when the prompt arrives", async () => {
  const root = mkdtempSync(join(tmpdir(), "skillbook-stub-acp-"));
  try {
    const grok = join(writeStubGrok(root), "grok");
    const handoff = join(root, "handoff.md");
    const lines = [
      { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: 1 } },
      { jsonrpc: "2.0", id: 2, method: "session/new", params: { cwd: root, mcpServers: [] } },
      { jsonrpc: "2.0", method: "session/cancel", params: {} },
      { jsonrpc: "2.0", id: 3, method: "session/set_config_option", params: { configId: "mode", value: "plan" } },
    ];
    const beforePrompt = spawnSync(grok, ["agent", "stdio"], {
      input: lines.map((line) => JSON.stringify(line)).join("\n") + "\n",
      env: isolateEnv({ ...process.env, STUB_AGENT_HANDOFF_PATH: handoff }),
      encoding: "utf8",
      ...CHILD_LIMIT,
    });
    assert.equal(beforePrompt.status, 0);
    assert.deepEqual(beforePrompt.stdout.trim().split("\n").map((line) => JSON.parse(line)), [
      { jsonrpc: "2.0", id: 1, result: { protocolVersion: 1, agentCapabilities: {}, authMethods: [] } },
      { jsonrpc: "2.0", id: 2, result: { sessionId: "stub-session" } },
      { jsonrpc: "2.0", id: 3, result: {} },
    ]);
    assert.equal(existsSync(handoff), false);

    const prompted = spawnSync(grok, ["agent", "stdio"], {
      input: `${JSON.stringify({ jsonrpc: "2.0", id: 4, method: "session/prompt", params: { sessionId: "stub-session", prompt: [{ type: "text", text: "the notice" }] } })}\n`,
      env: isolateEnv({ ...process.env, STUB_AGENT_HANDOFF_PATH: handoff }),
      encoding: "utf8",
      ...CHILD_LIMIT,
    });
    assert.deepEqual(JSON.parse(prompted.stdout), { jsonrpc: "2.0", id: 4, result: { stopReason: "end_turn" } });
    assert.equal(readFileSync(handoff, "utf8"), "# stub agent handoff\nthe notice\n");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("the fake /ws codec carries a 64 KiB+ text frame in the 64-bit length form", () => {
  const text = "x".repeat(70_000);
  const frame = encodeTextFrame(text);
  assert.equal(frame[1], 127);
  const decoded = decodeOneFrame(frame);
  assert.equal(decoded.opcode, 0x1);
  assert.equal(decoded.payload.toString("utf8"), text);
  assert.equal(decoded.total, frame.length);
});

test("the fake /ws codec consumes a control frame instead of stalling the text behind it", () => {
  const close = Buffer.from([0x88, 0x02, 0x03, 0xe8]);
  const buffer = Buffer.concat([close, encodeTextFrame("after")]);
  const first = decodeOneFrame(buffer);
  assert.equal(first.opcode, 0x8);
  const second = decodeOneFrame(buffer.subarray(first.total));
  assert.equal(second.payload.toString("utf8"), "after");
});

test("the Kepler status place lists a failed stage it reads over /ws", async () => {
  const root = mkdtempSync(join(tmpdir(), "skillbook-status-"));
  const worktreePath = join(root, "worktree");
  mkdirSync(worktreePath);
  const bin = writeExitStub(root, "gh", 0);
  const env = isolateEnv({ ...process.env, PATH: `${bin}:${process.env.PATH}` }, root);
  const api = await startFakeKeplerApi({ execute: true, terminalEnv: env });
  const { ids } = FIXTURE;
  const post = async (path, body) =>
    (await fetch(`${api.apiBase}${path}`, { method: "POST", body: JSON.stringify(body) })).json();
  try {
    const stage = await post("/terminal/start", { ...ids, worktreePath, label: "chain #164: dev-flow" });
    await post("/terminal/input", {
      terminalId: stage.terminalId,
      input: "\r\nFAILED: chain #164 dev-flow gave up after 5 attempts\r\n",
    });
    await openStatusPlace({
      spec: "164",
      deps: { env, host: keplerHost, apiBase: api.apiBase, worktreePath, write: () => {} },
    });
    const list = await (await fetch(`${api.apiBase}/terminal/list`)).json();
    const status = list.find((entry) => entry.label === "chain #164: status");
    assert.ok(status, "the multiplexer host opened the labelled status place");
    let text = "";
    for (const deadline = Date.now() + 10_000; !text.includes("-- failed stages:\n  chain #164: dev-flow") && Date.now() < deadline; ) {
      await sleep(50);
      text = (await readTerminalPlaceText({ apiBase: api.apiBase, terminalId: status.id }).catch(() => "")).replaceAll("\r", "");
    }
    assert.match(text, /== chain #164 \(software-factory\) ==/);
    assert.match(text, /-- failed stages:\n  chain #164: dev-flow/);
  } finally {
    await api.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test("killing under a removed directory does not bring it back", () => {
  const root = mkdtempSync(join(tmpdir(), "skillbook-gone-"));
  rmSync(root, { recursive: true });
  killProcessesUnder(root);
  assert.equal(existsSync(root), false);
});

test("waiting under a directory lets a pane-like bash finish its HUP write, then kills a process still there at the limit", { timeout: 30_000 }, async (t) => {
  const root = mkdtempSync(join(tmpdir(), "skillbook-wait-"));
  const other = mkdtempSync(join(tmpdir(), "skillbook-other-"));
  t.after(() => {
    killProcessesUnder(root);
    killProcessesUnder(other);
    rmSync(root, { recursive: true, force: true });
    rmSync(other, { recursive: true, force: true });
  });
  const home = join(root, "home");
  const writer = spawn(
    "bash",
    ["-c", `trap 'sleep 0.1; printf "grok wake\\n" > "$HOME/.bash_history"; exit 0' HUP; : > "$HOME/ready"; while :; do sleep 0.05; done`],
    { env: isolateEnv({ ...process.env }, home), stdio: "ignore" }
  );
  const stubborn = spawn(
    "sh",
    ["-c", `trap "" HUP; : > "$HOME/stubborn"; while :; do sleep 0.05; done`],
    { env: isolateEnv({ ...process.env }, join(root, "stubborn-home")), stdio: "ignore" }
  );
  const bystander = spawn("sleep", ["300"], {
    env: isolateEnv({ ...process.env, NAMED: other }),
    stdio: "ignore",
  });
  const writerExit = once(writer, "exit");
  const stubbornExit = once(stubborn, "exit");
  await until(() => existsSync(join(home, "ready")) && existsSync(join(root, "stubborn-home", "stubborn")));
  assert.ok(existsSync(join(home, "ready")), "the pane-like bash is waiting");
  assert.ok(existsSync(join(root, "stubborn-home", "stubborn")), "the stubborn process is running");
  process.kill(writer.pid, "SIGHUP");
  await waitForProcessesUnder(root, { timeoutMs: 1_000, pollMs: 10 });
  assert.deepEqual(processesUnder(root), []);
  assert.equal(readFileSync(join(home, ".bash_history"), "utf8"), "grok wake\n");
  assert.deepEqual(await writerExit, [0, null]);
  assert.deepEqual(await stubbornExit, [null, "SIGKILL"]);
  assert.deepEqual(processesUnder(other), [String(bystander.pid)]);
});

test("with a readable /proc, the process detectors start no pgrep", { timeout: 30_000 }, async (t) => {
  const root = mkdtempSync(join(tmpdir(), "skillbook-proc-readable-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const calls = fakePgrep(t);
  assert.deepEqual(processesUnder(root), []);
  await waitForProcessesUnder(root, { timeoutMs: 50, pollMs: 10 });
  killProcessesUnder(root);
  assert.equal(existsSync(calls), false, "no pgrep process is started when /proc is readable");
});

test("waiting under a directory detects a process through the pgrep fallback and kills it at the limit", { timeout: 30_000 }, async (t) => {
  const { root, procDir, target, targetExit } = spawnTargetUnderTemp(t, "skillbook-wait-pgrep-");
  const calls = fakePgrep(t, target.pid);
  const started = Date.now();
  await waitForProcessesUnder(root, { timeoutMs: 300, pollMs: 10, procDir });
  const elapsed = Date.now() - started;
  assert.ok(elapsed >= 300, `waited out the timeout before killing (${elapsed}ms)`);
  assert.deepEqual(await targetExit, [null, "SIGKILL"]);
  assert.ok(readFileSync(calls, "utf8").split("\n").includes(`-f ${root}`), "pgrep ran with -f and the root");
});

test("killing under a directory detects a process through the pgrep fallback when /proc is unreadable", { timeout: 30_000 }, async (t) => {
  const { root, procDir, target, targetExit } = spawnTargetUnderTemp(t, "skillbook-kill-pgrep-");
  await once(target, "spawn");
  fakePgrep(t, target.pid);
  assert.deepEqual(processesUnder(root, procDir), [String(target.pid)]);
  killProcessesUnder(root, procDir);
  assert.deepEqual(await targetExit, [null, "SIGKILL"]);
});

test("stopTmuxServer kills the throwaway server, waits for processes under the root, then removes the root", { timeout: 30_000 }, async (t) => {
  const fixture = tmuxRootFixture(t, "skillbook-tmux-stop-");
  if (!fixture) return;
  const { base, root, worktree, env } = fixture;
  const ready = join(base, "ready");
  const sawRoot = join(base, "hup-saw-root");
  const script = `trap 'sleep 0.2; if [ -d "${root}" ]; then echo yes; else echo no; fi > "${sawRoot}"; exit 0' HUP; : > "${ready}"; while :; do sleep 0.05; done`;
  const started = await tmuxExec(
    ["new-session", "-d", "-s", "keeper", "-n", "keeper", "-c", worktree, "--", "bash", "-c", script],
    { env }
  );
  assert.equal(started.status, 0, started.stderr);
  await until(() => existsSync(ready));
  assert.ok(existsSync(ready), "the pane process is waiting");

  await stopTmuxServer(root, env);

  assert.equal(readFileSync(sawRoot, "utf8").trim(), "yes", "the pane's HUP handler ran before the root was removed");
  assert.deepEqual(processesUnder(root), []);
  assert.equal(existsSync(root), false);
  assert.notEqual((await tmuxExec(["list-sessions"], { env })).status, 0, "the throwaway server is gone");
});

test("stopTmuxServer tolerates a server that is already gone and waits for a process under the root", { timeout: 30_000 }, async (t) => {
  const fixture = tmuxRootFixture(t, "skillbook-tmux-gone-");
  if (!fixture) return;
  const { root, worktree, env } = fixture;
  writeFileSync(join(worktree, "file"), "x");
  const stubborn = spawn("sleep", ["300"], { env: isolateEnv({ ...process.env, NAMED: root }), stdio: "ignore" });
  const exited = once(stubborn, "exit");
  await once(stubborn, "spawn");

  await stopTmuxServer(root, env);

  assert.deepEqual(processesUnder(root), []);
  assert.deepEqual(await exited, [null, "SIGKILL"]);
  assert.equal(existsSync(root), false);
  // Stopping again with the server and root already gone is harmless.
  await stopTmuxServer(root, env);
  assert.equal(existsSync(root), false);
});

test("killing under a directory ends each process that names it, in argv or environment, and not the caller", { timeout: 30_000 }, async (t) => {
  const root = mkdtempSync(join(tmpdir(), "skillbook-named-"));
  const sleepers = [
    spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)", root], { env: isolateEnv(process.env), stdio: "ignore" }),
    spawn("sleep", ["300"], { env: isolateEnv({ ...process.env, NAMED: root }), stdio: "ignore" }),
  ];
  t.after(() => {
    for (const child of sleepers) child.kill("SIGKILL");
    rmSync(root, { recursive: true, force: true });
  });
  const ends = sleepers.map((child) => once(child, "exit"));
  await Promise.all(sleepers.map((child) => once(child, "spawn")));
  // The caller names the directory too. It is a child, so a kill that matches it spares the test runner.
  const script = `
    import { killProcessesUnder } from "${new URL("./harness/isolated_env.mjs", import.meta.url)}";
    killProcessesUnder(process.argv[1]);
    console.log("the caller is left");
  `;
  const caller = spawnGroup(process.execPath, ["--input-type=module", "-e", script, root], isolateEnv(process.env), CHILD_TIMEOUT_MS);
  assert.equal((await caller.ended).stdout, "the caller is left\n");
  assert.deepEqual(await Promise.all(ends), [[null, "SIGKILL"], [null, "SIGKILL"]]);
});

test("a process whose temp directory is already gone still exits cleanly and leaves nothing", (t) => {
  const outer = mkdtempSync(join(tmpdir(), "skillbook-exit-"));
  t.after(() => rmSync(outer, { recursive: true, force: true }));
  const script = `
    import { rmSync } from "node:fs";
    import { tmpdir } from "node:os";
    import { ownTempRoot } from "${new URL("./harness/isolated_env.mjs", import.meta.url)}";
    ownTempRoot();
    rmSync(tmpdir(), { recursive: true, force: true });
  `;
  const env = isolateEnv({ ...process.env, TMPDIR: outer });
  const ran = spawnSync(process.execPath, ["--input-type=module", "-e", script], { env, encoding: "utf8", ...CHILD_LIMIT });
  assert.equal(ran.status, 0, ran.stderr);
  assert.deepEqual(readdirSync(outer), []);
});

/**
 * A fake whose status pass never ends: its reader prints a line, then stays
 * alive. Resolves once the reader runs; `root` names every process of the pass.
 */
async function startEndlessPass(t, options) {
  const root = mkdtempSync(join(tmpdir(), "skillbook-endless-"));
  const started = join(root, "started");
  const api = await startFakeKeplerApi({ execute: true, terminalEnv: { STARTED: started }, ...options });
  t.after(async () => {
    killProcessesUnder(root);
    await api.close().catch(() => {}); // The test may have closed it.
    rmSync(root, { recursive: true, force: true });
  });
  const reader = `bash -c 'echo text; touch "$STARTED"; exec sleep 300'`;
  await fetch(`${api.apiBase}/terminal/input`, {
    method: "POST",
    body: JSON.stringify({ terminalId: "t-status", input: `while true; do\n  text=$(${reader} & wait)\n  sleep 30\ndone\n` }),
  });
  await until(() => existsSync(started));
  assert.ok(existsSync(started), "the pass got as far as its reader");
  return { api, root };
}

/** Wait until `probe` holds, for at most 10 s; the caller asserts the outcome. */
async function until(probe) {
  for (const deadline = Date.now() + 10_000; !probe() && Date.now() < deadline; ) await sleep(50);
}

/**
 * Put a fake `pgrep` first on PATH for one test. It records each call in the
 * returned file and prints `pid` while that process is alive (none if omitted).
 */
function fakePgrep(t, pid) {
  const bin = mkdtempSync(join(tmpdir(), "skillbook-pgrep-bin-"));
  const calls = join(bin, "calls");
  const savedPath = process.env.PATH;
  t.after(() => {
    process.env.PATH = savedPath;
    rmSync(bin, { recursive: true, force: true });
  });
  const report =
    pid === undefined
      ? ""
      : `case "$(ps -o stat= -p ${pid} 2>/dev/null)" in ""|*Z*) exit 0 ;; esac\nprintf '%s\\n' ${pid}\n`;
  writeFileSync(join(bin, "pgrep"), `#!/bin/sh\nprintf '%s\\n' "$*" >> "${calls}"\n${report}`, { mode: 0o755 });
  process.env.PATH = `${bin}:${savedPath}`;
  return calls;
}

/**
 * A long-lived target under its own temp root, with a proc dir that cannot be
 * read. Kills a live target and removes the root after the test.
 */
function spawnTargetUnderTemp(t, prefix) {
  const root = mkdtempSync(join(tmpdir(), prefix));
  const procDir = join(root, "no-proc");
  const target = spawn("sleep", ["300"], { env: isolateEnv(process.env), stdio: "ignore" });
  const targetExit = once(target, "exit");
  t.after(() => {
    if (target.exitCode === null && target.signalCode === null) target.kill("SIGKILL");
    rmSync(root, { recursive: true, force: true });
  });
  return { root, procDir, target, targetExit };
}

/**
 * A throwaway tmux root for one test: its socket dir, worktree and isolated
 * env, removed after the test. Skips the test when tmux is not on PATH.
 */
function tmuxRootFixture(t, prefix) {
  if (!tmuxOnPath(process.env)) {
    t.skip("tmux binary not on PATH — tmux teardown tests skipped");
    return null;
  }
  const base = mkdtempSync(join(tmpdir(), prefix));
  const root = join(base, "root");
  const tmuxDir = join(root, "tmp");
  const worktree = join(root, "worktree");
  for (const dir of [tmuxDir, worktree]) mkdirSync(dir, { recursive: true });
  const env = isolateEnv({ PATH: process.env.PATH }, join(root, "home"));
  env.TMUX_TMPDIR = tmuxDir;
  t.after(() => {
    killProcessesUnder(root);
    rmSync(base, { recursive: true, force: true });
  });
  return { base, root, worktree, env };
}

test("closing the Kepler fake ends a status pass that never ends, and its reader", { timeout: 30_000 }, async (t) => {
  const { api, root } = await startEndlessPass(t);
  await api.close();
  assert.deepEqual(processesUnder(root), []);
});

test("a status pass that never ends is ended at its time limit", { timeout: 30_000 }, async (t) => {
  const { root } = await startEndlessPass(t, { passTimeoutMs: 1_000 });
  await until(() => processesUnder(root).length === 0);
  assert.deepEqual(processesUnder(root), []);
});

test("a Kepler lab git call that never ends is reported as a timeout", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "skillbook-git-"));
  const path = process.env.PATH;
  t.after(() => {
    process.env.PATH = path;
    rmSync(root, { recursive: true, force: true });
  });
  writeFileSync(join(root, "git"), "#!/bin/sh\nexec sleep 20\n", { mode: 0o755 });
  process.env.PATH = `${root}:${path}`;
  // The first `git` call hangs, so the task is never created and no server is asked.
  await assert.rejects(
    createKeplerRepoTask("http://127.0.0.1:1", "stuck", join(root, "repo"), { timeoutMs: 1_000 }),
    /^Error: git init .*: timed out after 1000 ms$/
  );
});

test("a Kepler lab server that logs after its ready line is not blocked", { timeout: 30_000 }, async (t) => {
  const tree = mkdtempSync(join(tmpdir(), "skillbook-chatty-tree-"));
  t.after(() => rmSync(tree, { recursive: true, force: true }));
  const logged = join(tree, "logged");
  mkdirSync(join(tree, "bin"));
  // The tree's `node` is a shell script: ready, then far more than an unread pipe holds.
  writeFileSync(
    join(tree, "bin", "node"),
    `#!/bin/sh\necho 'KEPLER_READY {"host":"127.0.0.1","port":1}'\nyes 'log line' | head -c 4194304\ntouch '${logged}'\nexec sleep 20\n`,
    { mode: 0o755 }
  );
  const lab = await startThrowawayKepler(tree);
  t.after(lab.stop);
  await until(() => existsSync(logged));
  assert.ok(existsSync(logged), "the server wrote all of its log");
});

/**
 * A stand-in for the hc binary, for the lab's own limits: it answers what
 * `startThrowawayHc` asks, and a call whose first two arguments start with
 * `call` runs `does` first, which by default never ends in time. `server start`
 * first leaves a core running. `home()` is the lab's home, as the stub saw it.
 */
function writeStubHc(t, call, does = "exec sleep 20") {
  const root = mkdtempSync(join(tmpdir(), "skillbook-stub-hc-"));
  const seen = join(root, "lab-home");
  const home = () => readFileSync(seen, "utf8").trim();
  t.after(() => {
    if (existsSync(seen)) killProcessesUnder(home());
    rmSync(root, { recursive: true, force: true });
  });
  const bin = join(root, "hc");
  const script = [
    "#!/bin/sh",
    `echo "$HOME" > '${seen}'`,
    'if [ "$1 $2" = "server start" ]; then sleep 300 >/dev/null 2>&1 & fi',
    `case "$1 $2" in "${call}"*) ${does} ;; esac`,
    'if [ "$1 $2" = "server start" ]; then',
    '  dir="$XDG_STATE_HOME/herdr-core/$HC_SESSION"',
    '  mkdir -p "$dir" && : > "$dir/$HC_SESSION.sock"',
    `  echo '{"live":0,"finished":0}'`,
    "else",
    `  echo '{"address":"t-host"}'`,
    "fi",
  ];
  writeFileSync(bin, `${script.join("\n")}\n`, { mode: 0o755 });
  return { bin, home };
}

test("an hc lab start that never ends is a timeout, and the core it forked is ended with the home", (t) => {
  const { bin, home } = writeStubHc(t, "server start");
  assert.throws(() => startThrowawayHc(bin, { timeoutMs: 2_000 }), /hc server: timed out after 2000 ms/);
  assert.deepEqual(processesUnder(home()), []);
  assert.equal(existsSync(home()), false);
});

test("an hc server stop that never ends is reported, and the core is ended before the home goes", (t) => {
  const lab = startThrowawayHc(writeStubHc(t, "server stop").bin, { timeoutMs: 2_000 });
  assert.notDeepEqual(processesUnder(lab.env.HOME), [], "the core is running");
  const reported = t.mock.method(console, "error", () => {});
  lab.stop();
  assert.deepEqual(processesUnder(lab.env.HOME), []);
  assert.equal(existsSync(lab.env.HOME), false);
  assert.deepEqual(
    reported.mock.calls.map((call) => call.arguments),
    [["hc server stop: timed out after 2000 ms"]]
  );
});

/** The hc flow host, on a lab whose binary is the stub `bin`. */
async function startStubHcFlowHost(t, bin) {
  const saved = process.env.HC_LAB_BIN;
  const { root, env } = buildStubChainEnv();
  t.after(() => {
    if (saved === undefined) delete process.env.HC_LAB_BIN;
    else process.env.HC_LAB_BIN = saved;
    rmSync(root, { recursive: true, force: true });
  });
  process.env.HC_LAB_BIN = bin;
  return startFlowHost("hc", { env, hcTimeoutMs: 2_000 });
}

test("an hc place call the flows make that never ends is killed and fails as a timeout", { timeout: 30_000 }, async (t) => {
  // The call also leaves a process of another session holding its output.
  const { bin, home } = writeStubHc(t, "read ", 'echo $$ > "$HOME/hung.pid"; setsid sleep 300 & exec sleep 300');
  const observer = await startStubHcFlowHost(t, bin);

  await assert.rejects(observer.placeText({ placeId: "t-place" }), /^Error: hc read: timed out after 2000 ms$/);
  const hung = Number(readFileSync(join(home(), "hung.pid"), "utf8"));
  assert.throws(() => process.kill(hung, 0), { code: "ESRCH" }, "the hung call is killed");
  await assert.rejects(observer.stop(), /^Error: hc read: timed out after 2000 ms$/);
  assert.deepEqual(processesUnder(home()), []);
  assert.equal(existsSync(home()), false);
});

test("an hc call timeout the chain swallows still fails when the lab stops", { timeout: 30_000 }, async (t) => {
  const { bin, home } = writeStubHc(t, "get t-host");
  const observer = await startStubHcFlowHost(t, bin);

  // Multiplexer host detection reads a failed `hc get` as "no hc here" and goes on.
  const opened = await openStatusPlace({ spec: "164", deps: observer.deps });
  assert.equal(opened.kind, "none");
  await assert.rejects(observer.stop(), /^Error: hc get: timed out after 2000 ms$/);
  assert.equal(existsSync(home()), false);
});

test("an hc call the flows make that exits non-zero is a result, run in the deps' environment", async (t) => {
  const does = `echo "$HC_TERMINAL_ID: $*"; echo 'hc: no terminal' >&2; exit 3`;
  const observer = await startStubHcFlowHost(t, writeStubHc(t, "read ", does).bin);

  assert.deepEqual(await hcExec(["read", "t-gone", "--json"], observer.deps), {
    status: 3,
    stdout: "t-host: read t-gone --json\n",
    stderr: "hc: no terminal\n",
  });
  await observer.stop();
});

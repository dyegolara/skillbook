import { test } from "node:test";
import assert from "node:assert/strict";
import {
  AGENTS,
  AGENT_COMMANDS,
  DEFAULTS,
  EFFORTS,
  PROVIDERS,
  PROVIDER_AGENTS,
  PROVIDER_KEY_VARS,
  PROVIDER_SLOTS,
  providerAgent,
  allProviderKeyNames,
  buildAgentCommand,
  providerKeyNames,
  resolveEffort,
  resolveModel,
  resolveProviderKey,
  resolveProviderSlots,
  resolveValue,
} from "./env-defaults.mjs";

// Independent source of truth: ticket #161's pin list — today's pins.
const TODAYS_PINS = {
  provider: "opencode-go",
  stages: {
    GRILL: { model: "opencode-go/glm-5.3", effort: "max" },
    DEV_FLOW: { model: "opencode-go/glm-5.3", effort: "max" },
    IMPLEMENT_SPEC: { model: "opencode-go/deepseek-v4.1-flash", effort: "max" },
    CODE_REVIEW_LOOP: { model: "opencode-go/mimo-v2.6-pro", effort: "high" },
    CREATE_PR: { model: "opencode-go/muse-spark-1.3-contributor", effort: "xhigh" },
  },
};

test("DEFAULTS carries today's pins exactly", () => {
  assert.deepEqual(DEFAULTS, { stages: TODAYS_PINS.stages });
});

test("the allowed lists are exactly the ticket's", () => {
  assert.deepEqual(PROVIDERS, [
    "openrouter",
    "opencode-go",
    "openai",
    "xai",
    "anthropic",
    "copilot",
    "nousresearch/portal",
  ]);
  assert.deepEqual(EFFORTS, ["max", "xhigh", "high"]);
  assert.deepEqual(AGENTS, ["pi", "opencode", "codex", "grok-build", "claude-code", "copilot", "hermes"]);
});

test("PROVIDER_AGENTS pairs one Agent with each Provider (ADR-0019)", () => {
  assert.deepEqual(PROVIDER_AGENTS, {
    openrouter: "pi",
    "opencode-go": "opencode",
    openai: "codex",
    xai: "grok-build",
    anthropic: "claude-code",
    copilot: "copilot",
    "nousresearch/portal": "hermes",
  });
  for (const [provider, agent] of Object.entries(PROVIDER_AGENTS)) {
    assert.ok(PROVIDERS.includes(provider), provider);
    assert.ok(AGENTS.includes(agent), agent);
    assert.equal(providerAgent(provider), agent);
  }
  assert.throws(() => providerAgent("not-a-provider"), /unknown provider "not-a-provider"/);
});

test("PROVIDER_KEY_VARS maps each provider to its documented key variable", () => {
  assert.deepEqual(PROVIDER_KEY_VARS, {
    openrouter: "OPENROUTER_API_KEY",
    "opencode-go": "OPENCODE_API_KEY",
    openai: "OPENAI_API_KEY",
    xai: "XAI_API_KEY",
    anthropic: "ANTHROPIC_API_KEY",
    copilot: "COPILOT_GITHUB_TOKEN",
  });
  assert.equal(PROVIDER_KEY_VARS["nousresearch/portal"], undefined, "no invented key for Nous Portal");
});

test("providerKeyNames: the documented name first, then the deprecated alias", () => {
  assert.deepEqual(providerKeyNames("opencode-go"), ["OPENCODE_API_KEY", "OPENCODE_GO_API_KEY"]);
  assert.deepEqual(providerKeyNames("anthropic"), ["ANTHROPIC_API_KEY"]);
  assert.deepEqual(providerKeyNames("not-a-provider"), []);
});

test("allProviderKeyNames carries every provider's documented name and alias", () => {
  const names = allProviderKeyNames();
  for (const name of Object.values(PROVIDER_KEY_VARS)) assert.ok(names.includes(name), name);
  assert.ok(names.includes("OPENCODE_GO_API_KEY"), "the deprecated alias is stripped too");
});

test("resolveProviderKey: the documented name alone resolves", () => {
  assert.deepEqual(resolveProviderKey("opencode-go", { OPENCODE_API_KEY: "sk-documented" }), {
    name: "OPENCODE_API_KEY",
    value: "sk-documented",
  });
});

test("resolveProviderKey: the deprecated alias alone still resolves", () => {
  assert.deepEqual(resolveProviderKey("opencode-go", { OPENCODE_GO_API_KEY: "sk-legacy" }), {
    name: "OPENCODE_GO_API_KEY",
    value: "sk-legacy",
  });
});

test("resolveProviderKey: with both spellings set the documented name wins", () => {
  assert.deepEqual(
    resolveProviderKey("opencode-go", { OPENCODE_API_KEY: "sk-documented", OPENCODE_GO_API_KEY: "sk-legacy" }),
    { name: "OPENCODE_API_KEY", value: "sk-documented" }
  );
});

test("resolveProviderKey trims a set value and reads blank or whitespace-only as absent", () => {
  assert.deepEqual(resolveProviderKey("opencode-go", { OPENCODE_API_KEY: "  sk-documented  " }), {
    name: "OPENCODE_API_KEY",
    value: "sk-documented",
  });
  for (const raw of ["", "   ", "\t\n "]) {
    assert.equal(resolveProviderKey("opencode-go", { OPENCODE_API_KEY: raw }), null, JSON.stringify(raw));
    assert.deepEqual(
      resolveProviderKey("opencode-go", { OPENCODE_API_KEY: raw, OPENCODE_GO_API_KEY: "sk-legacy" }),
      { name: "OPENCODE_GO_API_KEY", value: "sk-legacy" },
      `a blank documented name falls through to the alias: ${JSON.stringify(raw)}`
    );
  }
});

test("resolveProviderKey: no key resolves to null, and an unknown provider has no names", () => {
  assert.equal(resolveProviderKey("opencode-go", {}), null);
  assert.equal(resolveProviderKey("not-a-provider", { OPENCODE_API_KEY: "sk-documented" }), null);
});

test("resolveValue uses the fallback when the variable is unset", () => {
  assert.equal(resolveValue({ name: "DEV_ENV_PROVIDER", env: {}, fallback: "opencode-go" }), "opencode-go");
});

test("resolveValue trims a set value and lets it win over the fallback", () => {
  assert.equal(
    resolveValue({ name: "DEV_ENV_PROVIDER", env: { DEV_ENV_PROVIDER: "  openai  " }, fallback: "opencode-go" }),
    "openai"
  );
});

test("an empty or whitespace-only value reads as unset and the fallback applies", () => {
  const fallback = "opencode-go";
  for (const raw of ["", "   ", "\t\n "]) {
    assert.equal(resolveValue({ name: "DEV_ENV_PROVIDER", env: { DEV_ENV_PROVIDER: raw }, fallback }), fallback);
  }
});

// Independent source of truth: spec #160's per-stage variable names.
const STAGE_ENV_NAMES = {
  GRILL: { model: "DEV_ENV_MODEL_GRILL", effort: "DEV_ENV_EFFORT_GRILL" },
  DEV_FLOW: { model: "DEV_ENV_MODEL_DEV_FLOW", effort: "DEV_ENV_EFFORT_DEV_FLOW" },
  IMPLEMENT_SPEC: { model: "DEV_ENV_MODEL_IMPLEMENT_SPEC", effort: "DEV_ENV_EFFORT_IMPLEMENT_SPEC" },
  CODE_REVIEW_LOOP: { model: "DEV_ENV_MODEL_CODE_REVIEW_LOOP", effort: "DEV_ENV_EFFORT_CODE_REVIEW_LOOP" },
  CREATE_PR: { model: "DEV_ENV_MODEL_CREATE_PR", effort: "DEV_ENV_EFFORT_CREATE_PR" },
};

test("a value outside the allowed list is a hard error naming the variable and the allowed values", () => {
  assert.throws(
    () =>
      resolveValue({
        name: "DEV_ENV_EFFORT_GRILL",
        env: { DEV_ENV_EFFORT_GRILL: "turbo" },
        fallback: "max",
        allowed: EFFORTS,
      }),
    (error) => {
      assert.match(error.message, /DEV_ENV_EFFORT_GRILL/);
      assert.match(error.message, /turbo/);
      for (const allowed of EFFORTS) assert.match(error.message, new RegExp(allowed));
      return true;
    }
  );
});

test("an empty order is not filled with a default Provider; a set value is checked and off-list is a hard error", () => {
  assert.deepEqual(resolveProviderSlots("GRILL", {}), [], "an empty order is not filled with a default Provider");
  assert.equal(resolveProviderSlots("GRILL", { DEV_ENV_PROVIDER: "anthropic" })[0].provider, "anthropic");
  assert.throws(
    () => resolveProviderSlots("GRILL", { DEV_ENV_PROVIDER: "wat" }),
    (error) => {
      assert.match(error.message, /DEV_ENV_PROVIDER/);
      assert.match(error.message, /wat/);
      for (const provider of PROVIDERS) assert.match(error.message, new RegExp(provider));
      return true;
    }
  );
});

test("resolveProviderSlots: filled slots in order, empty slots skipped", () => {
  const env = {
    DEV_ENV_PROVIDER: "  ",
    DEV_ENV_PROVIDER_FALLBACK_1: "openrouter",
    DEV_ENV_MODEL_FALLBACK_1_DEV_FLOW: "openrouter/x",
    DEV_ENV_PROVIDER_FALLBACK_2: "anthropic",
    DEV_ENV_EFFORT_FALLBACK_2_DEV_FLOW: "high",
  };
  const slots = resolveProviderSlots("DEV_FLOW", env);
  assert.deepEqual(
    slots.map(({ key, provider, agent, model, effort }) => ({ key, provider, agent, model, effort })),
    [
      { key: "fallback_1", provider: "openrouter", agent: "pi", model: "openrouter/x", effort: null },
      { key: "fallback_2", provider: "anthropic", agent: "claude-code", model: null, effort: "high" },
    ]
  );
});

test("resolveProviderSlots: each slot reads its own stage variables", () => {
  const env = {
    DEV_ENV_PROVIDER: "openrouter",
    DEV_ENV_MODEL_DEV_FLOW: "openrouter/first",
    DEV_ENV_EFFORT_DEV_FLOW: "high",
    DEV_ENV_PROVIDER_FALLBACK_1: "opencode-go",
    DEV_ENV_MODEL_FALLBACK_1_DEV_FLOW: "opencode-go/second",
    DEV_ENV_EFFORT_FALLBACK_1_DEV_FLOW: "max",
    DEV_ENV_PROVIDER_FALLBACK_2: "openai",
    DEV_ENV_MODEL_FALLBACK_2_DEV_FLOW: "openai/third",
  };
  const slots = resolveProviderSlots("DEV_FLOW", env);
  assert.deepEqual(
    slots.map(({ provider, model, effort, modelVar, effortVar }) => ({ provider, model, effort, modelVar, effortVar })),
    [
      {
        provider: "openrouter",
        model: "openrouter/first",
        effort: "high",
        modelVar: "DEV_ENV_MODEL_DEV_FLOW",
        effortVar: "DEV_ENV_EFFORT_DEV_FLOW",
      },
      {
        provider: "opencode-go",
        model: "opencode-go/second",
        effort: "max",
        modelVar: "DEV_ENV_MODEL_FALLBACK_1_DEV_FLOW",
        effortVar: "DEV_ENV_EFFORT_FALLBACK_1_DEV_FLOW",
      },
      {
        provider: "openai",
        model: "openai/third",
        effort: null,
        modelVar: "DEV_ENV_MODEL_FALLBACK_2_DEV_FLOW",
        effortVar: "DEV_ENV_EFFORT_FALLBACK_2_DEV_FLOW",
      },
    ]
  );
});

test("resolveProviderSlots: a crossed model id is a slot problem naming the model and Provider", () => {
  const [slot] = resolveProviderSlots("DEV_FLOW", {
    DEV_ENV_PROVIDER: "openrouter",
    DEV_ENV_MODEL_DEV_FLOW: "anthropic/claude-opus-5",
  });
  assert.equal(slot.problem, 'model id "anthropic/claude-opus-5" does not belong to provider "openrouter"');
});

test("resolveProviderSlots: a repeated Provider is accepted in order; off-list slots and efforts error", () => {
  const repeated = resolveProviderSlots("DEV_FLOW", {
    DEV_ENV_PROVIDER: "openrouter",
    DEV_ENV_PROVIDER_FALLBACK_1: "openrouter",
  });
  assert.deepEqual(repeated.map((slot) => slot.provider), ["openrouter", "openrouter"]);
  assert.throws(
    () => resolveProviderSlots("DEV_FLOW", { DEV_ENV_PROVIDER_FALLBACK_1: "wat" }),
    /DEV_ENV_PROVIDER_FALLBACK_1/
  );
  assert.throws(
    () => resolveProviderSlots("DEV_FLOW", { DEV_ENV_PROVIDER: "openrouter", DEV_ENV_EFFORT_DEV_FLOW: "turbo" }),
    /DEV_ENV_EFFORT_DEV_FLOW/
  );
});

test("resolveProviderSlots: a model id with the Provider's slash prefix belongs to it", () => {
  const [slot] = resolveProviderSlots("DEV_FLOW", {
    DEV_ENV_PROVIDER: "nousresearch/portal",
    DEV_ENV_MODEL_DEV_FLOW: "nousresearch/portal/hermes-4-405b",
  });
  assert.equal(slot.problem, null);
  assert.equal(slot.agent, "hermes");
});

test("DEFAULTS carries no default Provider", () => {
  assert.equal(Object.hasOwn(DEFAULTS, "provider"), false);
});

test("resolveModel: each stage defaults to today's pin", () => {
  for (const [stage, pin] of Object.entries(TODAYS_PINS.stages)) {
    assert.equal(resolveModel(stage, {}), pin.model);
  }
});

test("resolveModel: a set value wins and is a free non-empty string (no provider cross-validation)", () => {
  assert.equal(
    resolveModel("DEV_FLOW", { DEV_ENV_MODEL_DEV_FLOW: "anthropic/claude-opus-5" }),
    "anthropic/claude-opus-5"
  );
  assert.equal(resolveModel("DEV_FLOW", { DEV_ENV_MODEL_DEV_FLOW: "   " }), TODAYS_PINS.stages.DEV_FLOW.model);
});

test("resolveEffort: each stage defaults to today's pin, a set value wins, off-list is a hard error", () => {
  for (const [stage, pin] of Object.entries(TODAYS_PINS.stages)) {
    const name = STAGE_ENV_NAMES[stage].effort;
    assert.equal(resolveEffort(stage, {}), pin.effort);
    assert.equal(resolveEffort(stage, { [name]: "high" }), "high");
    assert.throws(() => resolveEffort(stage, { [name]: "highest" }), new RegExp(name));
  }
});

test("there is no per-stage agent resolver: the Provider's Agent is the only program authority", () => {
  assert.equal(Object.hasOwn(DEFAULTS.stages.GRILL, "agent"), false);
  assert.equal(typeof resolveAgent, "undefined");
});

test("an unknown stage is a hard error on every stage resolver", () => {
  for (const resolver of [resolveModel, resolveEffort]) {
    assert.throws(() => resolver("GRILL_WITH_SPEC", {}), /unknown stage/i);
  }
});

test("the pi row builds today's exact pinned-command shape", () => {
  assert.deepEqual(
    buildAgentCommand("pi", {
      provider: "opencode-go",
      model: "opencode-go/glm-5.3",
      effort: "max",
      pointers: "the pointers",
    }),
    ["pi", "--print", "--provider", "opencode-go", "--model", "opencode-go/glm-5.3", "--thinking", "max", "the pointers"]
  );
});

// `opencode run` (2.4.6) has no `--variant` flag: the effort rides the model
// id. Without an effort the suffix drops; without a model the effort has no
// carrier, so neither the model flag nor the effort is emitted.
test("the opencode row rides the effort on the model id and drops both with an absent model", () => {
  const pin = { provider: "opencode-go", model: "opencode-go/glm-5.3", pointers: "p" };
  assert.deepEqual(buildAgentCommand("opencode", { ...pin, effort: "max" }), [
    "opencode", "run", "--model", "opencode-go/glm-5.3#max", "p",
  ]);
  assert.deepEqual(buildAgentCommand("opencode", { ...pin, effort: null }), [
    "opencode", "run", "--model", "opencode-go/glm-5.3", "p",
  ]);
  assert.deepEqual(buildAgentCommand("opencode", { ...pin, model: null, effort: "max" }), [
    "opencode", "run", "p",
  ]);
});

// ADR-0011: `pi` and `opencode` take the canonical `provider/model` id; on
// opencode the effort rides that id as a `#variant` suffix.
test("pi receives the provider/model id byte-identically and opencode carries the effort on it", () => {
  const pin = { provider: "opencode-go", model: "opencode-go/glm-5.3", effort: "max", pointers: "p" };
  assert.deepEqual(buildAgentCommand("pi", pin), [
    "pi", "--print", "--provider", "opencode-go", "--model", "opencode-go/glm-5.3", "--thinking", "max", "p",
  ]);
  assert.deepEqual(buildAgentCommand("opencode", pin), [
    "opencode", "run", "--model", "opencode-go/glm-5.3#max", "p",
  ]);
});

// ADR-0011: the bare agents strip the Provider prefix from the model id.
test("claude-code, codex, grok-build, copilot and hermes receive the bare model id", () => {
  for (const agent of ["claude-code", "codex", "grok-build", "copilot", "hermes"]) {
    const argv = buildAgentCommand(agent, {
      provider: "opencode-go",
      model: "opencode-go/glm-5.3",
      effort: "max",
      pointers: "p",
    });
    const model = argv[argv.indexOf("--model") + 1];
    assert.equal(model, "glm-5.3", agent);
    assert.ok(!argv.some((arg) => arg.includes("opencode-go/")), `${agent}: no provider prefix in the argv`);
  }
});

test("a model id without a `/` passes through unchanged for every agent", () => {
  for (const agent of AGENTS) {
    const argv = buildAgentCommand(agent, { provider: "opencode-go", model: "glm-5.3", effort: "max", pointers: "p" });
    // opencode appends the effort to the id after `#`; the id itself is unchanged.
    assert.equal(argv[argv.indexOf("--model") + 1].split("#")[0], "glm-5.3", agent);
  }
});

test("only the Provider prefix is stripped, so a nested id keeps its remainder", () => {
  for (const agent of ["claude-code", "codex", "grok-build", "copilot", "hermes"]) {
    const argv = buildAgentCommand(agent, {
      provider: "openrouter",
      model: "openrouter/anthropic/claude-x",
      effort: "high",
      pointers: "p",
    });
    assert.equal(argv[argv.indexOf("--model") + 1], "anthropic/claude-x", agent);
  }
});

test("a Provider id with a slash is stripped whole, not by its first segment", () => {
  const argv = buildAgentCommand("hermes", {
    provider: "nousresearch/portal",
    model: "nousresearch/portal/hermes-4-405b",
    effort: "high",
    pointers: "p",
  });
  assert.equal(argv[argv.indexOf("--model") + 1], "hermes-4-405b");
});

test("the pointers travel as one argv element, verbatim", () => {
  const pointers = "read the report at /tmp/review report's path.md";
  const command = buildAgentCommand("pi", { provider: "opencode-go", model: "m", effort: "high", pointers });
  assert.equal(command.at(-1), pointers);
});

test("every AGENT_COMMANDS row declares its model-id format and applies it to the emitted argv", () => {
  const allowed = ["provider/model", "bare"];
  const expected = {
    pi: "provider/model",
    opencode: "provider/model",
    codex: "bare",
    "claude-code": "bare",
    "grok-build": "bare",
    copilot: "bare",
    hermes: "bare",
  };
  for (const agent of AGENTS) {
    const row = AGENT_COMMANDS[agent];
    assert.ok(allowed.includes(row.modelIdFormat), `${agent}: ${row.modelIdFormat} is not an allowed model-id format`);
    assert.equal(row.modelIdFormat, expected[agent], agent);

    // The row's declared format is the one the argv actually carries.
    const argv = buildAgentCommand(agent, {
      provider: "opencode-go",
      model: "opencode-go/glm-5.3",
      effort: "max",
      pointers: "p",
    });
    // opencode appends the effort to the id after `#`; the id itself is unchanged.
    const emitted = argv[argv.indexOf("--model") + 1].split("#")[0];
    assert.equal(emitted, row.modelIdFormat === "bare" ? "glm-5.3" : "opencode-go/glm-5.3", agent);
  }
});

test("every AGENT_COMMANDS row carries a binary, a doc source and an args builder; only hermes has no adapter", () => {
  assert.deepEqual([...Object.keys(AGENT_COMMANDS)].sort(), [...AGENTS].sort());
  const expected = {
    pi: { binary: "pi", adapterId: "pi" },
    opencode: { binary: "opencode", adapterId: "opencode" },
    codex: { binary: "codex", adapterId: "codex" },
    "claude-code": { binary: "claude", adapterId: "claude-code" },
    "grok-build": { binary: "grok", adapterId: "grok" },
    copilot: { binary: "copilot", adapterId: "copilot" },
    hermes: { binary: "hermes" },
  };
  for (const agent of AGENTS) {
    const row = AGENT_COMMANDS[agent];
    assert.equal(row.binary, expected[agent].binary, agent);
    assert.equal(row.adapterId, expected[agent].adapterId, agent);
    assert.equal(Object.hasOwn(row, "adapterId"), agent !== "hermes", `${agent}: adapterId presence`);
    assert.ok(Array.isArray(row.docs) && row.docs.length > 0, `${agent} has no doc source`);
    assert.ok(row.docs.every((doc) => typeof doc === "string" && doc.length > 0), `${agent} doc sources must be strings`);
    assert.equal(typeof row.args, "function", `${agent} args must be a builder`);
  }
});

test("each external row builds its documented headless command from the pins", () => {
  const pin = { provider: "opencode-go", model: "vendor/model-x", effort: "high", pointers: "p" };
  assert.deepEqual(buildAgentCommand("opencode", pin), [
    "opencode", "run", "--model", "vendor/model-x#high", "p",
  ]);
  assert.deepEqual(buildAgentCommand("codex", pin), [
    "codex", "exec", "--model", "model-x", "-c", "model_reasoning_effort=high", "p",
  ]);
  assert.deepEqual(buildAgentCommand("claude-code", pin), [
    "claude", "-p", "--model", "model-x", "--effort", "high", "p",
  ]);
  assert.deepEqual(buildAgentCommand("grok-build", pin), [
    "grok", "-p", "--model", "model-x", "--effort", "high", "p",
  ]);
  assert.deepEqual(buildAgentCommand("copilot", pin), [
    "copilot", "--model", "model-x", "--reasoning-effort", "high", "-p", "p",
  ]);
  assert.deepEqual(buildAgentCommand("hermes", pin), [
    "hermes", "chat", "--provider", "nous", "--model", "model-x", "-q", "p",
  ]);
});

test("an absent model or effort drops its flag in every row", () => {
  for (const agent of AGENTS) {
    const argv = buildAgentCommand(agent, {
      provider: "opencode-go",
      model: null,
      effort: null,
      pointers: "p",
    });
    assert.ok(!argv.includes("--model"), `${agent}: the model flag drops`);
    assert.ok(!argv.includes("--effort"), `${agent}: the effort flag drops`);
    assert.ok(!argv.includes("--thinking"), `${agent}: the thinking flag drops`);
    assert.ok(!argv.includes("--reasoning-effort"), `${agent}: the reasoning-effort flag drops`);
    assert.ok(!argv.join(" ").includes("model_reasoning_effort"), `${agent}: the codex config drops`);
    assert.equal(argv.at(-1), "p", `${agent}: the pointers still close the argv`);
  }
});

test("no AGENT_COMMANDS row carries a trust or approval flag", () => {
  for (const agent of AGENTS) {
    const argv = buildAgentCommand(agent, {
      provider: "opencode-go",
      model: "opencode-go/glm-5.3",
      effort: "high",
      pointers: "p",
    }).join(" ");
    for (const flag of [
      "--trust",
      "--allow-all",
      "--always-approve",
      "--yolo",
      "--approve",
      "--auto",
      "--dangerously-skip-permissions",
    ]) {
      assert.ok(!argv.includes(flag), `${agent} carries ${flag}`);
    }
  }
});

test("hermes does not invent an effort flag the Hermes docs do not document", () => {
  const argv = buildAgentCommand("hermes", { provider: "nousresearch/portal", model: "m", effort: "max", pointers: "p" });
  assert.ok(!argv.includes("--effort"));
  assert.ok(!argv.includes("--thinking"));
  assert.ok(!argv.join(" ").includes("max"));
});

test("an unknown agent is a hard error naming the agent and the allowed values", () => {
  assert.throws(
    () => buildAgentCommand("gemini", { model: "m", pointers: "p" }),
    (error) => {
      assert.match(error.message, /unknown agent "gemini"/);
      assert.ok(error.message.includes(AGENTS.join(", ")), error.message);
      return true;
    }
  );
});

test("resolveModel returns the canonical provider/model id verbatim for every stage", () => {
  for (const [stage, names] of Object.entries(STAGE_ENV_NAMES)) {
    for (const model of ["anthropic/claude-opus-5", "openrouter/anthropic/claude-x", "glm-5.3"]) {
      assert.equal(resolveModel(stage, { [names.model]: model }), model, stage);
    }
  }
});

test("every stage's resolved pins compose into its Provider's Agent command", () => {
  const provider = TODAYS_PINS.stages.DEV_FLOW.model.split("/")[0];
  const agent = providerAgent(provider);
  for (const stage of Object.keys(TODAYS_PINS.stages)) {
    const argv = buildAgentCommand(agent, {
      provider,
      model: resolveModel(stage, {}),
      effort: resolveEffort(stage, {}),
      pointers: "p",
    });
    const modelIndex = argv.indexOf("--model");
    const pinModel = TODAYS_PINS.stages[stage].model;
    const formatModel = AGENT_COMMANDS[agent].modelIdFormat === "bare"
      ? pinModel.slice(pinModel.indexOf("/") + 1)
      : pinModel;
    // opencode carries the effort on the model id; the other rows use a flag.
    const expectedModel = agent === "opencode" ? `${formatModel}#${resolveEffort(stage, {})}` : formatModel;
    assert.equal(argv[modelIndex + 1], expectedModel, stage);
    assert.equal(argv.at(-1), "p", stage);
  }
});

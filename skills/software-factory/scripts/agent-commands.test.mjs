import { test } from "node:test";
import assert from "node:assert/strict";
import {
  AGENTS,
  AGENT_COMMANDS,
  buildAgentCommand,
  buildAgentCommandInteractive,
} from "./agent-commands.mjs";
import { KEPLER_ADAPTERS } from "./host-kepler.mjs";
import {
  providerAgent,
  resolveEffort,
  resolveModel,
  resolveProviderSlots,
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
    BABYSIT_PR: { model: "opencode-go/glm-5.3", effort: "max" },
  },
};

test("the Agent roster is exactly the ticket's", () => {
  assert.deepEqual(AGENTS, ["pi", "opencode", "codex", "grok-build", "claude-code", "copilot", "hermes"]);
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

test("every AGENT_COMMANDS row carries a binary, a doc source and an args builder; adapters live in the Kepler multiplexer host", () => {
  assert.deepEqual([...Object.keys(AGENT_COMMANDS)].sort(), [...AGENTS].sort());
  const expected = {
    pi: { binary: "pi" },
    opencode: { binary: "opencode" },
    codex: { binary: "codex" },
    "claude-code": { binary: "claude" },
    "grok-build": { binary: "grok" },
    copilot: { binary: "copilot" },
    hermes: { binary: "hermes" },
  };
  for (const agent of AGENTS) {
    const row = AGENT_COMMANDS[agent];
    assert.equal(row.binary, expected[agent].binary, agent);
    assert.equal(Object.hasOwn(row, "adapterId"), false, `${agent}: the Agent table carries no adapter id`);
    assert.ok(Array.isArray(row.docs) && row.docs.length > 0, `${agent} has no doc source`);
    assert.ok(row.docs.every((doc) => typeof doc === "string" && doc.length > 0), `${agent} doc sources must be strings`);
    assert.equal(typeof row.args, "function", `${agent} args must be a builder`);
  }
  const expectedAdapters = {
    pi: "pi",
    opencode: "opencode",
    codex: "codex",
    "claude-code": "claude-code",
    "grok-build": "grok",
    copilot: "copilot",
  };
  assert.deepEqual(KEPLER_ADAPTERS, expectedAdapters);
  assert.equal(Object.hasOwn(KEPLER_ADAPTERS, "hermes"), false);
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

// ADR-0019: the hermes row carries no effort flag, so a slot's present Effort
// drops deliberately — not a slot failure, not a step — and the program runs
// at its own default effort. Assert the drop from a resolved slot, so the
// test fails if the row ever grows an effort surface without the decision
// changing.
test("a hermes slot that carries an Effort launches with no effort in its argv", () => {
  const slots = resolveProviderSlots("DEV_FLOW", {
    DEV_ENV_PROVIDER: "nousresearch/portal",
    DEV_ENV_MODEL_DEV_FLOW: "nousresearch/portal/hermes-4-405b",
    DEV_ENV_EFFORT_DEV_FLOW: "max",
  });
  assert.equal(slots[0].agent, "hermes");
  assert.equal(slots[0].effort, "max");

  const argv = buildAgentCommand(slots[0].agent, { ...slots[0], pointers: "p" });
  assert.deepEqual(argv, [
    "hermes", "chat", "--provider", "nous", "--model", "hermes-4-405b", "-q", "p",
  ]);
  for (const flag of ["--effort", "--thinking", "--reasoning-effort"]) {
    assert.ok(!argv.includes(flag), `${flag} does not ride the hermes command`);
  }
  assert.ok(!argv.join(" ").includes("max"), "the Effort value does not ride the hermes command");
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

test("every agent has an interactive emission without print-mode flags", () => {
  const pin = { provider: "opencode-go", model: "opencode-go/glm-5.3", effort: "max", pointers: "p" };
  for (const agent of AGENTS) {
    const argv = buildAgentCommandInteractive(agent, pin);
    assert.equal(argv.at(-1), "p", agent);
    assert.equal(argv.includes("--print"), false, agent);
    assert.equal(argv.includes("-p"), false, agent);
    assert.equal(argv.includes("-q"), false, agent);
    assert.ok(argv.length >= 2, agent);
  }
});

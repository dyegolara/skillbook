import { test } from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULTS,
  PROVIDERS,
  PROVIDER_AGENTS,
  PROVIDER_KEY_VARS,
  PROVIDER_SLOTS,
  providerAgent,
  allProviderKeyNames,
  providerKeyNames,
  resolveEffort,
  resolveModel,
  resolveProviderSlots,
  resolveValue,
} from "./env-defaults.mjs";
import { AGENTS } from "./agent-commands.mjs";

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

test("DEFAULTS carries today's pins exactly", () => {
  assert.deepEqual(DEFAULTS, { stages: TODAYS_PINS.stages });
});

test("the allowed provider list is exactly the ticket's", () => {
  assert.deepEqual(PROVIDERS, [
    "openrouter",
    "opencode-go",
    "openai",
    "xai",
    "anthropic",
    "copilot",
    "nousresearch/portal",
  ]);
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
  BABYSIT_PR: { model: "DEV_ENV_MODEL_BABYSIT_PR", effort: "DEV_ENV_EFFORT_BABYSIT_PR" },
};

test("a value outside the allowed list is a hard error naming the variable and the allowed values", () => {
  assert.throws(
    () =>
      resolveValue({
        name: "DEV_ENV_PROVIDER",
        env: { DEV_ENV_PROVIDER: "wat" },
        fallback: "opencode-go",
        allowed: PROVIDERS,
      }),
    (error) => {
      assert.match(error.message, /DEV_ENV_PROVIDER/);
      assert.match(error.message, /wat/);
      for (const allowed of PROVIDERS) assert.match(error.message, new RegExp(allowed));
      return true;
    }
  );
});

test("an unsafe Effort token is a hard error naming the variable and the shell-safe rule", () => {
  for (const [name, value] of [
    ["DEV_ENV_EFFORT_DEV_FLOW", "high; rm -rf"],
    ["DEV_ENV_EFFORT_GRILL", "a b"],
    ["DEV_ENV_EFFORT_GRILL", "it's"],
  ]) {
    assert.throws(
      () => resolveValue({ name, env: { [name]: value }, fallback: "max", shellSafe: true }),
      (error) => {
        assert.match(error.message, new RegExp(name));
        assert.match(error.message, /shell-safe token/i);
        return true;
      },
      value
    );
  }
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

test("resolveProviderSlots: a repeated Provider is accepted in order; off-list provider slots and unsafe Effort tokens error", () => {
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
    () =>
      resolveProviderSlots("DEV_FLOW", {
        DEV_ENV_PROVIDER: "openrouter",
        DEV_ENV_EFFORT_DEV_FLOW: "high; rm -rf",
      }),
    /shell-safe token/i
  );
  const [turboSlot] = resolveProviderSlots("DEV_FLOW", {
    DEV_ENV_PROVIDER: "openrouter",
    DEV_ENV_EFFORT_DEV_FLOW: "turbo",
  });
  assert.equal(turboSlot.effort, "turbo");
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

test("resolveEffort: each stage defaults to today's pin and any shell-safe token passes through", () => {
  for (const [stage, pin] of Object.entries(TODAYS_PINS.stages)) {
    const name = STAGE_ENV_NAMES[stage].effort;
    assert.equal(resolveEffort(stage, {}), pin.effort);
    for (const effort of ["high", "medium", "low", "minimal", "ultra", "highest"]) {
      assert.equal(resolveEffort(stage, { [name]: effort }), effort, `${stage} ${effort}`);
    }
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

test("resolveModel returns the canonical provider/model id verbatim for every stage", () => {
  for (const [stage, names] of Object.entries(STAGE_ENV_NAMES)) {
    for (const model of ["anthropic/claude-opus-5", "openrouter/anthropic/claude-x", "glm-5.3"]) {
      assert.equal(resolveModel(stage, { [names.model]: model }), model, stage);
    }
  }
});

test("resolveProviderSlots: each stage resolves its own Provider, Agent and model", () => {
  const env = {
    DEV_ENV_PROVIDER_DEV_FLOW: "xai",
    DEV_ENV_MODEL_DEV_FLOW: "xai/grok-4",
    DEV_ENV_EFFORT_DEV_FLOW: "high",
    DEV_ENV_PROVIDER_BABYSIT_PR: "opencode-go",
    DEV_ENV_MODEL_BABYSIT_PR: "opencode-go/glm-5.3",
    DEV_ENV_EFFORT_BABYSIT_PR: "max",
  };
  const fields = ({ provider, agent, model, effort }) => ({ provider, agent, model, effort });
  assert.deepEqual(resolveProviderSlots("DEV_FLOW", env).map(fields), [
    { provider: "xai", agent: "grok-build", model: "xai/grok-4", effort: "high" },
  ]);
  assert.deepEqual(resolveProviderSlots("BABYSIT_PR", env).map(fields), [
    { provider: "opencode-go", agent: "opencode", model: "opencode-go/glm-5.3", effort: "max" },
  ]);
});

test("resolveProviderSlots: a stage with only its primary set gets one slot, even with the general fallbacks set", () => {
  const env = {
    DEV_ENV_PROVIDER: "openrouter",
    DEV_ENV_PROVIDER_FALLBACK_1: "anthropic",
    DEV_ENV_PROVIDER_FALLBACK_2: "openai",
    DEV_ENV_PROVIDER_DEV_FLOW: "xai",
    DEV_ENV_MODEL_DEV_FLOW: "xai/grok-4",
  };
  assert.deepEqual(
    resolveProviderSlots("DEV_FLOW", env).map(({ key, provider }) => ({ key, provider })),
    [{ key: "provider", provider: "xai" }]
  );
});

test("resolveProviderSlots: per-stage Provider variables are all-or-nothing for that stage", () => {
  const env = {
    DEV_ENV_PROVIDER: "openrouter",
    DEV_ENV_MODEL_DEV_FLOW: "openrouter/first",
    DEV_ENV_PROVIDER_FALLBACK_1_DEV_FLOW: "anthropic",
    DEV_ENV_MODEL_FALLBACK_1_DEV_FLOW: "anthropic/claude-opus-5",
  };
  assert.deepEqual(
    resolveProviderSlots("DEV_FLOW", env).map(({ key, provider, agent, model }) => ({
      key,
      provider,
      agent,
      model,
    })),
    [{ key: "fallback_1", provider: "anthropic", agent: "claude-code", model: "anthropic/claude-opus-5" }]
  );
});

test("resolveProviderSlots: blank per-stage values leave the general order in force", () => {
  const env = {
    DEV_ENV_PROVIDER: "openai",
    DEV_ENV_PROVIDER_DEV_FLOW: "  ",
    DEV_ENV_PROVIDER_FALLBACK_1_DEV_FLOW: "",
    DEV_ENV_PROVIDER_FALLBACK_2_DEV_FLOW: "\t",
  };
  assert.deepEqual(
    resolveProviderSlots("DEV_FLOW", env).map(({ provider }) => provider),
    ["openai"]
  );
});

test("resolveProviderSlots: an off-list per-stage Provider is refused naming the variable read", () => {
  assert.throws(
    () => resolveProviderSlots("DEV_FLOW", { DEV_ENV_PROVIDER_FALLBACK_1_DEV_FLOW: "wat" }),
    (error) => {
      assert.match(error.message, /DEV_ENV_PROVIDER_FALLBACK_1_DEV_FLOW/);
      assert.match(error.message, /wat/);
      return true;
    }
  );
});

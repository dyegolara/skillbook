#!/usr/bin/env node
/**
 * fixture_data.mjs — the fixture harness's scenarios.
 *
 * The inputs (`stage`, `env`, ids, pointers) and the command each scenario
 * must produce. Default pin values come from `env-defaults.mjs`, never copied
 * (ticket #162's rule); the command shapes are the documented flag shapes the
 * helpers build through `AGENT_COMMANDS`. Every scenario carries its `env`
 * explicitly, including `{}` for "nothing set", so the ambient environment
 * never leaks into a run.
 *
 * Since ADR-0019 the launch resolves the Provider order, so a launchable
 * scenario fills a slot: its Provider variable plus that slot's stage model
 * and effort variables. The per-stage `DEFAULTS.stages` values are the
 * dashboard's suggestion, not a launch fallback.
 *
 * Plain ESM per ADR-0002, zero dependencies beyond Node.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chainFilesDir } from "../scripts/chain-files.mjs";
import { KEPLER_ADAPTERS } from "../scripts/host-kepler.mjs";
import {
  DEFAULTS,
  LAUNCH_STAGES,
  PROVIDERS,
  PROVIDER_KEY_VARS,
  providerAgent,
  stageKey,
} from "../scripts/env-defaults.mjs";

// The fixtures' worktree is real because the launch script and markers live
// under its .scratch/software-factory/ folder; removed when the process exits.
const FIXTURE_WORKTREE = mkdtempSync(join(tmpdir(), "skillbook-fixture-worktree-"));
process.once("exit", () => rmSync(FIXTURE_WORKTREE, { recursive: true, force: true }));

/** The fixture's fixed launch facts: spec, pointers, ids and worktree. */
export const FIXTURE = Object.freeze({
  spec: "164",
  pointers: "read ticket #164 and the review report at /reports/review-164.md",
  reEntryPrompt:
    "Re-enter the grill for spec #164: read skills/software-factory/grill-with-spec/SKILL.md and the review report at /reports/review-164.md.",
  ids: { repoId: "repo-fixture", worktreeId: "worktree-fixture", taskId: "task-fixture" },
  worktreePath: FIXTURE_WORKTREE,
});

/** Every launch-stage name the harness drives, in the defaults table's order. */
export const LAUNCH_STAGE_NAMES = Object.keys(LAUNCH_STAGES);

/**
 * The default Provider's id, read from the definition: the prefix of the
 * DEV_FLOW model id. The fixture never copies a Provider literal.
 */
export const DEFAULT_PROVIDER = DEFAULTS.stages.DEV_FLOW.model.split("/")[0];

/** The stage's default pins read from env-defaults: the first slot's values. */
export function defaultPin(stage) {
  const pin = DEFAULTS.stages[stageKey(stage)];
  return {
    provider: DEFAULT_PROVIDER,
    model: pin.model,
    effort: pin.effort,
    agent: providerAgent(DEFAULT_PROVIDER),
  };
}

/**
 * A slot environment for one stage: the Provider slot filled with the
 * definition's default Provider, model and effort. Overrides replace the
 * caller's slot variables.
 */
export function slotEnv(stage, overrides = {}) {
  const key = stageKey(stage);
  const pin = DEFAULTS.stages[key];
  return {
    DEV_ENV_PROVIDER: DEFAULT_PROVIDER,
    [`DEV_ENV_MODEL_${key}`]: pin.model,
    [`DEV_ENV_EFFORT_${key}`]: pin.effort,
    ...overrides,
  };
}

/** The openrouter slot's environment, whose Agent is `pi`. */
export function openRouterSlotEnv(stage, overrides = {}) {
  const key = stageKey(stage);
  return slotEnv(stage, {
    DEV_ENV_PROVIDER: "openrouter",
    [`DEV_ENV_MODEL_${key}`]: `openrouter/${DEFAULTS.stages[key].model.split("/").at(-1)}`,
    ...overrides,
  });
}

/** Fake secret used only to prove launch helpers do not forward it. */
export const FIXTURE_KEY = "fixture-secret-value-123";

/**
 * A caller environment with a fake provider key. The helper must not forward
 * it to Kepler or a launched agent.
 */
export function providerKeyEnv(provider = DEFAULT_PROVIDER, key = FIXTURE_KEY) {
  return { [PROVIDER_KEY_VARS[provider]]: key };
}

/** The default-provider fixture environment with a fake key to strip. */
export const DEFAULT_KEY_ENV = providerKeyEnv();

/**
 * The `pi` command shape, with the values from the caller. `pi` is
 * openrouter's Agent; the fixture spells the documented flags out.
 */
export function piCommand({ provider, model, effort }, pointers = FIXTURE.pointers) {
  return `pi --print --provider ${provider} --model ${model} --thinking ${effort} '${pointers}'`;
}

/** The default slot's command: its paired Agent's documented headless shape, effort on the model id. */
export function defaultCommand(stage) {
  const pin = defaultPin(stage);
  return `opencode run --model '${pin.model}#${pin.effort}' '${FIXTURE.pointers}'`;
}

/**
 * The launch scenarios: the default slot, a provider switch, a per-stage
 * retune (the retuned stage plus a sibling sharing the same env) and a filled
 * fallback slot after an empty Provider slot.
 */
export const LAUNCH_SCENARIOS = {
  defaults: {
    stage: "dev-flow",
    env: { ...slotEnv("dev-flow"), ...DEFAULT_KEY_ENV },
    expectedCommand: defaultCommand("dev-flow"),
  },
  "provider-switch": {
    stage: "dev-flow",
    env: { ...openRouterSlotEnv("dev-flow"), ...providerKeyEnv("openrouter") },
    // The environment carries the key under the provider's own variable; the
    // injected command is the provider's own slot command.
    expectedCommand: piCommand({
      provider: "openrouter",
      model: openRouterSlotEnv("dev-flow").DEV_ENV_MODEL_DEV_FLOW,
      effort: DEFAULTS.stages.DEV_FLOW.effort,
    }),
  },
  "per-stage-retune": {
    env: {
      ...slotEnv("dev-flow", {
        DEV_ENV_MODEL_DEV_FLOW: `${DEFAULT_PROVIDER}/deepseek-v4.1`,
        DEV_ENV_EFFORT_DEV_FLOW: "high",
      }),
      ...DEFAULT_KEY_ENV,
    },
    runs: [
      {
        stage: "dev-flow",
        expectedCommand:
          `opencode run --model '${DEFAULT_PROVIDER}/deepseek-v4.1#high' '${FIXTURE.pointers}'`,
      },
      // The sibling stage has no saved assignment in this env: its slot
      // launches with no model and no effort, never the per-stage default.
      {
        stage: "create-pr",
        expectedCommand: `opencode run '${FIXTURE.pointers}'`,
      },
    ],
  },
  "fallback-slot": {
    stage: "dev-flow",
    env: {
      DEV_ENV_PROVIDER: "",
      DEV_ENV_PROVIDER_FALLBACK_1: "anthropic",
      DEV_ENV_MODEL_FALLBACK_1_DEV_FLOW: "anthropic/claude-opus-5",
      DEV_ENV_EFFORT_FALLBACK_1_DEV_FLOW: "high",
    },
    // Fallback 1 runs as Anthropic's Agent with fallback 1's own assignment.
    expectedCommand: `claude -p --model claude-opus-5 --effort high '${FIXTURE.pointers}'`,
  },
};

/**
 * The scenarios that must stop with a hard error instead of injecting a
 * command. Provider cases set `allowed` so the message lists permitted
 * values; Effort cases set `shellSafe` so the message names the shell-safe
 * token rule (skillbook defines no Effort list).
 */
export const INVALID_VALUE_CASES = [
  {
    name: "provider",
    variable: "DEV_ENV_PROVIDER",
    env: { ...slotEnv("dev-flow"), ...DEFAULT_KEY_ENV, DEV_ENV_PROVIDER: "wat" },
    badValue: "wat",
    allowed: PROVIDERS,
  },
  {
    name: "effort",
    variable: "DEV_ENV_EFFORT_DEV_FLOW",
    env: { ...slotEnv("dev-flow"), ...DEFAULT_KEY_ENV, DEV_ENV_EFFORT_DEV_FLOW: "high; rm -rf" },
    badValue: "high; rm -rf",
    shellSafe: true,
  },
];

/** The launch runs of a scenario: a single `stage` or a `runs` list sharing one env. */
export function launchRuns(scenario) {
  return scenario.runs ?? [{ stage: scenario.stage, expectedCommand: scenario.expectedCommand }];
}

/** User-managed auth cases: the provider API-key variable is unset or blank. */
function missingKeyCase(name, env) {
  const keyVariable = PROVIDER_KEY_VARS[DEFAULT_PROVIDER];
  return { name, env, keyVariable };
}

export const MISSING_KEY_CASES = [
  missingKeyCase("unset", { ...slotEnv("dev-flow") }),
  missingKeyCase("whitespace-only", { ...slotEnv("dev-flow"), [PROVIDER_KEY_VARS[DEFAULT_PROVIDER]]: "   " }),
];

/**
 * The provider key is present only to verify that the no-API fallback strips
 * it before starting an agent; the user's saved CLI login supplies auth.
 */
export const FALLBACK_SCENARIO = {
  stage: "dev-flow",
  provider: DEFAULT_PROVIDER,
  keyVariable: PROVIDER_KEY_VARS[DEFAULT_PROVIDER],
  env: { ...slotEnv("dev-flow"), ...DEFAULT_KEY_ENV },
  // No bootstrap flags: the helper asks the API for an anchor terminal.
  ids: {},
  fetchError: "fetch failed: ECONNREFUSED",
  expectedCommand: defaultCommand("dev-flow"),
  expectedLog: join(
    chainFilesDir(FIXTURE.worktreePath),
    `skillbook-dev-flow-${providerAgent(DEFAULT_PROVIDER)}.log`
  ),
};

/**
 * The grill route's scenarios: the default Provider's Agent with the grill
 * stage's own model and effort, and a Provider switch whose Agent is
 * `claude-code`. The grill's adapter follows the Provider; the grill's model
 * and effort stay its own pin.
 */
export const GRILL_SCENARIOS = {
  defaults: {
    env: { DEV_ENV_PROVIDER: DEFAULT_PROVIDER },
    expected: {
      label: `chain #${FIXTURE.spec}: grill-with-spec`,
      model: DEFAULTS.stages.GRILL.model,
      effort: DEFAULTS.stages.GRILL.effort,
      adapterId: KEPLER_ADAPTERS[providerAgent(DEFAULT_PROVIDER)],
    },
  },
  "provider-switch": {
    env: {
      DEV_ENV_PROVIDER: "anthropic",
      DEV_ENV_MODEL_GRILL: "anthropic/claude-opus-5",
      DEV_ENV_EFFORT_GRILL: "xhigh",
      DEV_ENV_AGENT_GRILL: "opencode",
    },
    expected: {
      label: `chain #${FIXTURE.spec}: grill-with-spec`,
      model: "anthropic/claude-opus-5",
      effort: "xhigh",
      // The documented Kepler adapterId for `claude-code`.
      adapterId: "claude-code",
    },
  },
};

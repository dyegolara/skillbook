#!/usr/bin/env node
/**
 * env-defaults.mjs — the software-factory chain's single source of pins.
 *
 * Plain ESM per ADR-0002, zero dependencies beyond Node. The launch helper
 * (`launch-stage.mjs`) and the grill helper (`open-grill-session.mjs`) import
 * it: every pin resolves from here plus `DEV_ENV_*`, and the literal
 * `STAGE_PINS`/`GRILL_PIN` tables are gone (ticket #162).
 *
 * Every pin the chain resolves lives here: the provider→agent pairs
 * (`PROVIDER_AGENTS`, ADR-0019), the defaults (today's pins, per ticket #161
 * and ADR-0006), the allowed values, the documented Provider key map
 * (`PROVIDER_KEY_VARS`) with its deprecated aliases (`PROVIDER_KEY_ALIASES`),
 * the key-name helpers (`providerKeyNames`, `allProviderKeyNames`), and the
 * resolution rules. The Agent launch table and its emission (`AGENTS`,
 * `AGENT_COMMANDS`, `MODEL_ID_FORMATS`, `buildAgentCommand`, `flag`,
 * `isAbsent`) live beside it in `agent-commands.mjs` (ADR-0021).
 * The key names are also the strip set that keeps credentials out of child
 * agents. Resolution is environment-injectable: the functions take an `env`
 * object defaulting to `process.env`, so tests need no global mutation.
 *
 * Variables: the general Provider slots (`DEV_ENV_PROVIDER`,
 * `DEV_ENV_PROVIDER_FALLBACK_1`, `DEV_ENV_PROVIDER_FALLBACK_2`) and each
 * stage's own slots (`DEV_ENV_PROVIDER_<STAGE>`,
 * `DEV_ENV_PROVIDER_FALLBACK_1_<STAGE>`,
 * `DEV_ENV_PROVIDER_FALLBACK_2_<STAGE>`), with each slot's stage model and
 * effort `DEV_ENV_MODEL[_FALLBACK_N]_<STAGE>` and
 * `DEV_ENV_EFFORT[_FALLBACK_N]_<STAGE>` for GRILL, DEV_FLOW, IMPLEMENT_SPEC,
 * CODE_REVIEW_LOOP, CREATE_PR and BABYSIT_PR. When a stage sets any of its
 * three Provider variables, only those define its order and an unset position
 * is an empty slot; when it sets none, the general variables apply. There is
 * no per-stage agent variable: a set `DEV_ENV_AGENT_<STAGE>` is ignored
 * (ADR-0019).
 */

/** Allowed providers for `DEV_ENV_PROVIDER`, in one list. */
export const PROVIDERS = [
  "openrouter",
  "opencode-go",
  "openai",
  "xai",
  "anthropic",
  "copilot",
  "nousresearch/portal",
];

/**
 * The provider→agent pairs (ADR-0019): the definition's single copy of which
 * program a Provider runs as. Every Stage that runs a Provider uses its Agent,
 * so two stages on one Provider share one program.
 */
export const PROVIDER_AGENTS = Object.freeze({
  openrouter: "pi",
  "opencode-go": "opencode",
  openai: "codex",
  xai: "grok-build",
  anthropic: "claude-code",
  copilot: "copilot",
  "nousresearch/portal": "hermes",
});

/**
 * The Provider order's three slots, in launch order (ADR-0019). A slot is
 * filled when its provider variable is set and non-blank; an empty slot is
 * absent. The first slot keeps today's per-stage variable names; the fallbacks
 * spell the dashboard's `FALLBACK_1`/`FALLBACK_2` before the stage name. The
 * `<STAGE>` token in the model and effort templates is the `DEFAULTS` stage
 * key. `PROVIDER_SLOTS` is the definition's one copy; the contract publishes
 * it and the launch reads it. A stage's own Provider variables append
 * `_<STAGE>` to each slot's `providerVar` (spec #426); they stay out of the
 * published slot shape.
 */
export const PROVIDER_SLOTS = Object.freeze([
  {
    key: "provider",
    providerVar: "DEV_ENV_PROVIDER",
    modelVar: "DEV_ENV_MODEL_<STAGE>",
    effortVar: "DEV_ENV_EFFORT_<STAGE>",
  },
  {
    key: "fallback_1",
    providerVar: "DEV_ENV_PROVIDER_FALLBACK_1",
    modelVar: "DEV_ENV_MODEL_FALLBACK_1_<STAGE>",
    effortVar: "DEV_ENV_EFFORT_FALLBACK_1_<STAGE>",
  },
  {
    key: "fallback_2",
    providerVar: "DEV_ENV_PROVIDER_FALLBACK_2",
    modelVar: "DEV_ENV_MODEL_FALLBACK_2_<STAGE>",
    effortVar: "DEV_ENV_EFFORT_FALLBACK_2_<STAGE>",
  },
]);

/**
 * Shell-safe tokens for Effort values and injected flag values (spec #318):
 * the same rule `chain-wrapper.mjs` uses when quoting argv. Unquoted tokens
 * may contain only letters, digits, underscore, and `@%+=:,./-`.
 */
export const SHELL_SAFE_TOKEN = /^[\w@%+=:,./-]+$/;

/** Whether a value may appear unquoted in the injected shell command. */
export function isShellSafeToken(value) {
  return SHELL_SAFE_TOKEN.test(String(value));
}

/** Hard error when a set Effort fails the shell-safe token rule. */
function rejectUnsafeEffort(name, value) {
  throw new Error(
    `${name}="${value}" is not a shell-safe token — only letters, digits, underscore, and @%+=:,./- may appear without quoting`
  );
}

/**
 * Each Stage's suggested model and effort — the dashboard's suggestion, kept
 * for the contract (ADR-0019). The launch reads a slot's own stage variables
 * and never substitutes these when the slot omits them. The grill still
 * resolves its own pin from here. There is no default Provider.
 */
export const DEFAULTS = {
  stages: {
    GRILL: { model: "opencode-go/glm-5.3", effort: "max" },
    DEV_FLOW: { model: "opencode-go/glm-5.3", effort: "max" },
    IMPLEMENT_SPEC: { model: "opencode-go/deepseek-v4.1-flash", effort: "max" },
    CODE_REVIEW_LOOP: { model: "opencode-go/mimo-v2.6-pro", effort: "high" },
    CREATE_PR: { model: "opencode-go/muse-spark-1.3-contributor", effort: "xhigh" },
    BABYSIT_PR: { model: "opencode-go/glm-5.3", effort: "max" },
  },
};

/**
 * The launch stages and their env-defaults keys, in one map: the kebab name
 * the helpers take and the SCREAMING key `DEFAULTS.stages` uses. `GRILL` is
 * deliberately absent — it is the grill helper's stage (`open-grill-session.mjs`
 * `grillPin`), which resolves it through this module without entering a launch
 * or wake path. The map owns the launch stage set and both spellings; the
 * launch guard and the fixture harness both read it.
 */
export const LAUNCH_STAGES = Object.freeze({
  "dev-flow": "DEV_FLOW",
  "implement-spec": "IMPLEMENT_SPEC",
  "code-review-loop": "CODE_REVIEW_LOOP",
  "create-pr": "CREATE_PR",
  "babysit-pr": "BABYSIT_PR",
});

/**
 * Documented Provider key variable per Provider (GLOSSARY: Provider key).
 * `nousresearch/portal` has no entry: the Hermes docs list no API key.
 */
export const PROVIDER_KEY_VARS = {
  openrouter: "OPENROUTER_API_KEY",
  "opencode-go": "OPENCODE_API_KEY",
  openai: "OPENAI_API_KEY",
  xai: "XAI_API_KEY",
  anthropic: "ANTHROPIC_API_KEY",
  copilot: "COPILOT_GITHUB_TOKEN",
};

/** Deprecated Provider key spellings, still read during the transition. */
export const PROVIDER_KEY_ALIASES = {
  "opencode-go": ["OPENCODE_GO_API_KEY"],
};

/**
 * Read one variable the way every rule here does: unset, nullish, empty and
 * whitespace-only all read as absent; any other value is trimmed.
 */
function readEnv(env, name) {
  const raw = env?.[name];
  if (raw === undefined || raw === null) return null;
  const value = String(raw).trim();
  return value === "" ? null : value;
}

/**
 * What `providerKeyNames` returns: the Provider's key variable names in
 * resolution order — the documented name first, then its deprecated aliases.
 * An unknown Provider has no names, so the result is an empty array.
 */
export function providerKeyNames(provider) {
  const documented = PROVIDER_KEY_VARS[provider];
  if (!documented) return [];
  return [documented, ...(PROVIDER_KEY_ALIASES[provider] ?? [])];
}

/**
 * What `allProviderKeyNames` returns: every Provider key variable name — each
 * documented name and each deprecated alias — for the strip set.
 */
export function allProviderKeyNames() {
  return Object.keys(PROVIDER_KEY_VARS).flatMap((provider) => providerKeyNames(provider));
}

/**
 * The general value rule (spec #160): a set, non-empty value after trim wins;
 * empty or whitespace-only reads as unset and the fallback applies; a value
 * outside `allowed` is a hard error naming the variable and listing the
 * allowed values. A missing `allowed` list means a free non-empty string —
 * the model's rule; v1 does not cross-validate it against the provider.
 * When `shellSafe` is true (Effort), an unsafe token is a hard error naming
 * the shell-safe rule; skillbook defines no Effort list.
 */
export function resolveValue({ name, env = process.env, fallback, allowed = null, shellSafe = false }) {
  const value = readEnv(env, name);
  if (value === null) return fallback;
  if (allowed && !allowed.includes(value)) {
    throw new Error(`${name}="${value}" is not allowed — expected one of ${allowed.join(", ")}`);
  }
  if (shellSafe && !isShellSafeToken(value)) {
    rejectUnsafeEffort(name, value);
  }
  return value;
}

/** The one unknown-stage error: the caller's stage argument and the expected names. */
function unknownStage(stage, expected) {
  return new Error(`unknown stage "${stage}" — expected one of ${expected.join(", ")}`);
}

/** The stage's default pin, or a hard error for a stage outside the chain. */
export function stageDefaults(stage) {
  const defaults = DEFAULTS.stages[stage];
  if (!defaults) throw unknownStage(stage, Object.keys(DEFAULTS.stages));
  return defaults;
}

/**
 * The env-defaults stage key for a launch-stage name: `code-review-loop`
 * resolves `CODE_REVIEW_LOOP`. This is the launch guard — the launch helper
 * calls it before any launch path, and the wake helper calls it directly (from
 * this module) before any fetch — so the launch stage set and the
 * kebab⇄SCREAMING conversion have one source. An unknown stage emits the same
 * single error shape `stageDefaults` emits, naming the launch stages.
 */
export function stageKey(stage) {
  const name = String(stage).replaceAll("_", "-").toLowerCase();
  if (!Object.hasOwn(LAUNCH_STAGES, name)) throw unknownStage(stage, Object.keys(LAUNCH_STAGES));
  return LAUNCH_STAGES[name];
}

/**
 * The Agent a Provider runs as (ADR-0019), or a hard error for an unknown
 * Provider. The pairs table is the one copy; the launch, the grill and the
 * wake all read the Agent through here.
 */
export function providerAgent(provider) {
  const agent = PROVIDER_AGENTS[provider];
  if (!agent) {
    throw new Error(`unknown provider "${provider}" — expected one of ${PROVIDERS.join(", ")}`);
  }
  return agent;
}

/** The slot's variable name for one stage: its `<STAGE>` template filled in. */
export function slotVariableName(template, stage) {
  return template.replace("<STAGE>", stage);
}

/** A stage's own Provider variable: the slot's providerVar plus `_<STAGE>` (spec #426). */
export function stageProviderVarName(providerVar, stage) {
  return `${providerVar}_${stage}`;
}

/** Whether a model id's prefix belongs to the slot's Provider. */
export function modelBelongsToProvider(model, provider) {
  return model === provider || model.startsWith(`${provider}/`);
}

/**
 * The filled slots of the Provider order, in launch order. An empty slot is
 * absent and absent slots are skipped, never sent as an empty provider.
 * A stage's own three Provider variables are all-or-nothing: when a stage sets
 * any of its three, only those define its order and an unset position is an
 * empty slot; when it sets none, the general `DEV_ENV_PROVIDER*` names apply.
 * A filled slot resolves its own stage model and effort; a missing model or
 * effort stays `null` — the launch passes no flag and substitutes no
 * per-stage default. A present model whose prefix is not the slot's Provider
 * records a `problem` on that slot, so the launch can step instead of
 * starting the program. An off-list provider or an unsafe Effort token is a
 * hard error naming the variable that was read.
 *
 * @returns {Array<{ key: string, providerVar: string, provider: string, agent: string, model: string|null, effort: string|null, modelVar: string, effortVar: string, problem: string|null }>}
 */
export function resolveProviderSlots(stage, env = process.env) {
  stageDefaults(stage); // unknown stage is a hard error before any variable is read
  const usesStageOrder = PROVIDER_SLOTS.some(
    (slot) => readEnv(env, stageProviderVarName(slot.providerVar, stage)) !== null
  );
  const slots = [];
  for (const slot of PROVIDER_SLOTS) {
    const providerVar = usesStageOrder
      ? stageProviderVarName(slot.providerVar, stage)
      : slot.providerVar;
    const provider = readEnv(env, providerVar);
    if (provider === null) continue; // an empty slot is absent
    if (!PROVIDERS.includes(provider)) {
      throw new Error(
        `${providerVar}="${provider}" is not allowed — expected one of ${PROVIDERS.join(", ")}`
      );
    }
    const modelVar = slotVariableName(slot.modelVar, stage);
    const effortVar = slotVariableName(slot.effortVar, stage);
    const model = readEnv(env, modelVar);
    const effort = readEnv(env, effortVar);
    if (effort !== null && !isShellSafeToken(effort)) {
      rejectUnsafeEffort(effortVar, effort);
    }
    slots.push({
      key: slot.key,
      providerVar,
      provider,
      agent: providerAgent(provider),
      model,
      effort,
      modelVar,
      effortVar,
      problem:
        model !== null && !modelBelongsToProvider(model, provider)
          ? `model id "${model}" does not belong to provider "${provider}"`
          : null,
    });
  }
  return slots;
}

/**
 * The two per-stage pin fields in one table: each row is keyed by the field it
 * resolves in `DEFAULTS.stages[<STAGE>]` and carries that field's
 * `DEV_ENV_<SUFFIX>_<STAGE>` variable suffix and its resolution flags. Model
 * is a free non-empty string (`allowed: null`). Effort is any shell-safe
 * token (`shellSafe: true`); skillbook defines no Effort list. There is no
 * per-stage agent: the Provider's Agent is the only program authority
 * (ADR-0019).
 */
const STAGE_FIELDS = {
  model: { suffix: "MODEL", allowed: null },
  effort: { suffix: "EFFORT", allowed: null, shellSafe: true },
};

/**
 * The one stage-field resolver: the row's `DEV_ENV_<SUFFIX>_<STAGE>` variable
 * over the same `resolveValue` rule, the stage's `DEFAULTS` field as the
 * fallback. An unknown stage is a hard error before any variable is read.
 */
function resolveStageField(field, stage, env = process.env) {
  const { suffix, allowed, shellSafe = false } = STAGE_FIELDS[field];
  return resolveValue({
    name: `DEV_ENV_${suffix}_${stage}`,
    env,
    fallback: stageDefaults(stage)[field],
    allowed,
    shellSafe,
  });
}

/** The stage's model: `DEV_ENV_MODEL_<STAGE>`, defaulting to today's pin. */
export function resolveModel(stage, env = process.env) {
  return resolveStageField("model", stage, env);
}

/** The stage's effort: `DEV_ENV_EFFORT_<STAGE>`, checked for shell-safe tokens. */
export function resolveEffort(stage, env = process.env) {
  return resolveStageField("effort", stage, env);
}

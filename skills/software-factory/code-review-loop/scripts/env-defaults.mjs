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
 * the resolution helpers for both (`resolveProviderKey`, `providerKeyNames`,
 * `allProviderKeyNames`), the agent→launch table, and the resolution rules.
 * The key names are also the strip set that keeps credentials out of child
 * agents. Resolution is environment-injectable: the functions take an `env`
 * object defaulting to `process.env`, so tests need no global mutation.
 *
 * Variables: the Provider slots (`DEV_ENV_PROVIDER`,
 * `DEV_ENV_PROVIDER_FALLBACK_1`, `DEV_ENV_PROVIDER_FALLBACK_2`) with each
 * slot's `DEV_ENV_MODEL[_FALLBACK_N]_<STAGE>` and
 * `DEV_ENV_EFFORT[_FALLBACK_N]_<STAGE>` for GRILL, DEV_FLOW, IMPLEMENT_SPEC,
 * CODE_REVIEW_LOOP and CREATE_PR. There is no per-stage agent variable: a set
 * `DEV_ENV_AGENT_<STAGE>` is ignored (ADR-0019).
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
 * it and the launch reads it.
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

/** Allowed effort values for `DEV_ENV_EFFORT_<STAGE>`, in one list. */
export const EFFORTS = ["max", "xhigh", "high"];

/**
 * The Agent roster: every program a Provider can run as. The contract
 * publishes it; `PROVIDER_AGENTS` is the pairing, and there is no per-stage
 * agent variable.
 */
export const AGENTS = ["pi", "opencode", "codex", "grok-build", "claude-code", "copilot", "hermes"];

/**
 * The model-id emission formats, keyed by the name each `AGENT_COMMANDS` row
 * declares in `modelIdFormat` (ADR-0011). `provider/model` passes the
 * canonical id through unchanged; `bare` strips the slot Provider's whole
 * prefix — not just its first segment, so `nousresearch/portal/<model>`
 * keeps `<model>` — and falls back to stripping the first segment when the
 * id does not start with the Provider. An id without `/` passes through
 * unchanged. This is emission, not validation: the slot's model variable
 * keeps its canonical form.
 */
const MODEL_ID_FORMATS = Object.freeze({
  "provider/model": (model) => model,
  bare: (model, provider) => {
    // A Provider id may itself carry a slash (`nousresearch/portal`), so strip
    // the whole Provider prefix first and fall back to the first segment.
    if (provider && model.startsWith(`${provider}/`)) return model.slice(provider.length + 1);
    const slash = model.indexOf("/");
    return slash === -1 ? model : model.slice(slash + 1);
  },
});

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
 * Whether a slot omits a pin field: `null` and `undefined` are absent, so the
 * flag or the model-id emission is skipped. The one spelling of that rule;
 * `flag` (what the rows call) and `buildAgentCommand` both read it.
 */
function isAbsent(value) {
  return value === null || value === undefined;
}

/**
 * One launch flag built from a slot field: `[name, value]` when the slot
 * carries the value, no elements when it omits it. Every `AGENT_COMMANDS` row
 * calls this for its model and effort flags and keeps its literal flag name;
 * `format` shapes a compound flag value (codex's `-c key=value`).
 */
function flag(name, value, format) {
  return isAbsent(value) ? [] : [name, format ? format(value) : value];
}

/**
 * The agent→launch table: each row names the CLI binary, Kepler's adapter id,
 * the doc that verifies its flags, its model-id emission format (ADR-0011)
 * and builds the argv after the binary from the stage pins (`provider`,
 * `model`, `effort`, `pointers`). `modelIdFormat` is one of
 * `MODEL_ID_FORMATS`'s keys: `provider/model` for the agents whose `--model`
 * flag takes the canonical id, `bare` for those that take a bare model id.
 * `buildAgentCommand` applies the row's rule before `args` sees the model, so
 * a new agent extends this table with its format instead of adding a second
 * model representation. `buildAgentCommand` prepends the binary. Binaries
 * verified 2026-10-16 (ticket #161): `pi→pi`, `opencode→opencode` (v2),
 * `codex→codex`, `claude-code→claude`; and 2026-12-08 (ticket #259):
 * `grok-build→grok` (unified 2.x, ADR-0017), `copilot→copilot`, `hermes→hermes`.
 * Kepler adapterIds verified against the local `GET /agent/adapters` registry:
 * pi, opencode, codex, claude-code, grok, copilot (2026-12-08). `hermes` has
 * no adapter there, so its row carries none (ADR-0019).
 */
export const AGENT_COMMANDS = {
  // Today's exact pinned shape: `pi --print --provider <p> --model <m>
  // --thinking <e>` (launch-stage.mjs `buildStageCommand` / ADR-0006). Flags
  // verified against `pi --help` (pi 1.3.0, 2026-10-16): `--print`,
  // `--provider`, `--model`, `--thinking`. pi is always told the active
  // Provider. A missing model or effort drops its flag.
  pi: {
    binary: "pi",
    adapterId: "pi",
    docs: ["pi --help (pi 1.3.0)"],
    // ADR-0011: pi emits the canonical provider/model id.
    modelIdFormat: "provider/model",
    args: ({ provider, model, effort, pointers }) => [
      "--print",
      "--provider",
      provider,
      ...flag("--model", model),
      ...flag("--thinking", effort),
      pointers,
    ],
  },
  // `opencode run` is the documented non-interactive command; `--model` takes
  // the `provider/model` id and the provider-specific reasoning effort rides
  // it as a `#variant` suffix — `--model provider/model#variant`. Verified
  // 2026-12-08 against `opencode run --help` (opencode 2.4.6): there is no
  // `--variant` flag. Docs: https://opencode.ai/docs/cli/ (run flags) and
  // https://opencode.ai/docs/models/ (built-in variants include `high`,
  // `xhigh`, `max`). A missing effort drops the suffix; a missing model has
  // no id to carry the variant, so neither the model flag nor the effort is
  // passed.
  opencode: {
    binary: "opencode",
    adapterId: "opencode",
    docs: ["https://opencode.ai/docs/cli/", "https://opencode.ai/docs/models/"],
    // ADR-0011: the model flag takes the `provider/model` id (see above).
    modelIdFormat: "provider/model",
    args: ({ model, effort, pointers }) => [
      "run",
      ...flag("--model", model, (id) => (isAbsent(effort) ? id : `${id}#${effort}`)),
      pointers,
    ],
  },
  // `codex exec` is the documented non-interactive command; `--model`
  // overrides the model and `-c key=value` overrides config inline; the
  // effort is codex's `model_reasoning_effort` config key with levels
  // low/medium/high/xhigh/max/ultra. Docs (2026-10-16):
  // https://developers.openai.com/codex/cli/reference (`codex exec` options)
  // and https://developers.openai.com/codex/config-reference.
  codex: {
    binary: "codex",
    adapterId: "codex",
    docs: [
      "https://developers.openai.com/codex/cli/reference",
      "https://developers.openai.com/codex/config-reference",
    ],
    // ADR-0011: codex takes a bare model id or alias.
    modelIdFormat: "bare",
    args: ({ model, effort, pointers }) => [
      "exec",
      ...flag("--model", model),
      ...flag("-c", effort, (value) => `model_reasoning_effort=${value}`),
      pointers,
    ],
  },
  // `claude -p` prints non-interactively; `--model` sets the model and
  // `--effort` the reasoning effort (low/medium/high/xhigh/max/ultracode).
  // Docs (2026-10-16): https://docs.claude.com/en/docs/claude-code/cli-reference.
  "claude-code": {
    binary: "claude",
    adapterId: "claude-code",
    docs: ["https://docs.claude.com/en/docs/claude-code/cli-reference"],
    // ADR-0011: the model flag takes a bare model id or alias.
    modelIdFormat: "bare",
    args: ({ model, effort, pointers }) => [
      "-p",
      ...flag("--model", model),
      ...flag("--effort", effort),
      pointers,
    ],
  },
  // Grok Build on the unified 2.x line (ADR-0017): the binary is `grok`,
  // `grok --version` starts with `2.`, and `-p/--single` prints one prompt.
  // `-m/--model` picks the model; `--reasoning-effort` (alias `--effort`)
  // picks the effort. Docs: https://docs.x.ai/build/cli/headless-scripting,
  // https://docs.x.ai/build/cli/reference, and the unified line's
  // https://docs.grok.com/build/whats-new.
  "grok-build": {
    binary: "grok",
    adapterId: "grok",
    docs: [
      "https://docs.x.ai/build/cli/headless-scripting",
      "https://docs.x.ai/build/cli/reference",
      "https://docs.grok.com/build/whats-new",
    ],
    // ADR-0011: the model flag takes a bare model id or alias.
    modelIdFormat: "bare",
    args: ({ model, effort, pointers }) => [
      "-p",
      ...flag("--model", model),
      ...flag("--effort", effort),
      pointers,
    ],
  },
  // `copilot -p` is the non-interactive prompt mode; `--model` picks the
  // model and `--reasoning-effort` the effort (none/minimal/low/medium/high/
  // xhigh/max). Docs: https://docs.github.com/en/copilot/how-tos/copilot-cli
  // and `copilot --help` (GitHub Copilot CLI 1.0.122). The row adds no
  // approval flag: permissions stay the operator's configuration.
  copilot: {
    binary: "copilot",
    adapterId: "copilot",
    docs: ["https://docs.github.com/en/copilot/how-tos/copilot-cli", "copilot --help (GitHub Copilot CLI 1.0.122)"],
    // ADR-0011: the model flag takes a bare model id or alias.
    modelIdFormat: "bare",
    args: ({ model, effort, pointers }) => [
      ...flag("--model", model),
      ...flag("--reasoning-effort", effort),
      "-p",
      pointers,
    ],
  },
  // Hermes Agent (Nous Portal): `hermes chat -q` is the one-prompt form and
  // `--provider nous` selects Nous Portal. Docs:
  // https://github.com/NousResearch/hermes-agent. No Kepler adapter exists in
  // the local registry, so this row carries no `adapterId` (ADR-0019): a grill
  // or wake for this Provider fails the slot instead of inventing one.
  hermes: {
    binary: "hermes",
    docs: ["https://github.com/NousResearch/hermes-agent"],
    // ADR-0011: the model flag takes a bare model id or alias.
    modelIdFormat: "bare",
    args: ({ model, pointers }) => [
      "chat",
      "--provider",
      "nous",
      ...flag("--model", model),
      "-q",
      pointers,
    ],
  },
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
 * Resolve a Provider's key from an injected environment: the first name in
 * `providerKeyNames` order that resolves wins, so the documented spelling
 * beats a deprecated alias when both are set and the old spelling alone still
 * resolves. `readEnv`'s rule applies to each name — unset, empty and
 * whitespace-only are absent, any other value is trimmed. No key, or an
 * unknown Provider, resolves to null.
 */
export function resolveProviderKey(provider, env = process.env) {
  for (const name of providerKeyNames(provider)) {
    const value = readEnv(env, name);
    if (value !== null) return { name, value };
  }
  return null;
}

/**
 * The general value rule (spec #160): a set, non-empty value after trim wins;
 * empty or whitespace-only reads as unset and the fallback applies; a value
 * outside `allowed` is a hard error naming the variable and listing the
 * allowed values. A missing `allowed` list means a free non-empty string —
 * the model's rule; v1 does not cross-validate it against the provider.
 */
export function resolveValue({ name, env = process.env, fallback, allowed = null }) {
  const value = readEnv(env, name);
  if (value === null) return fallback;
  if (allowed && !allowed.includes(value)) {
    throw new Error(`${name}="${value}" is not allowed — expected one of ${allowed.join(", ")}`);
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

/** Whether a model id's prefix belongs to the slot's Provider. */
export function modelBelongsToProvider(model, provider) {
  return model === provider || model.startsWith(`${provider}/`);
}

/**
 * The filled slots of the Provider order, in launch order. An empty slot is
 * absent and absent slots are skipped, never sent as an empty provider. A
 * filled slot resolves its own stage model and effort; a missing model or
 * effort stays `null` — the launch passes no flag and substitutes no
 * per-stage default. A present model whose prefix is not the slot's Provider
 * records a `problem` on that slot, so the launch can step instead of
 * starting the program. An off-list provider or effort is a hard error naming
 * its variable.
 *
 * @returns {Array<{ key: string, providerVar: string, provider: string, agent: string, model: string|null, effort: string|null, modelVar: string, effortVar: string, problem: string|null }>}
 */
export function resolveProviderSlots(stage, env = process.env) {
  stageDefaults(stage); // unknown stage is a hard error before any variable is read
  const slots = [];
  for (const slot of PROVIDER_SLOTS) {
    const provider = readEnv(env, slot.providerVar);
    if (provider === null) continue; // an empty slot is absent
    if (!PROVIDERS.includes(provider)) {
      throw new Error(
        `${slot.providerVar}="${provider}" is not allowed — expected one of ${PROVIDERS.join(", ")}`
      );
    }
    const modelVar = slotVariableName(slot.modelVar, stage);
    const effortVar = slotVariableName(slot.effortVar, stage);
    const model = readEnv(env, modelVar);
    const effort = readEnv(env, effortVar);
    if (effort !== null && !EFFORTS.includes(effort)) {
      throw new Error(`${effortVar}="${effort}" is not allowed — expected one of ${EFFORTS.join(", ")}`);
    }
    slots.push({
      key: slot.key,
      providerVar: slot.providerVar,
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
 * `DEV_ENV_<SUFFIX>_<STAGE>` variable suffix and the `allowed` list. A null
 * list means a free non-empty string — the model's rule. There is no
 * per-stage agent: the Provider's Agent is the only program authority
 * (ADR-0019).
 */
const STAGE_FIELDS = {
  model: { suffix: "MODEL", allowed: null },
  effort: { suffix: "EFFORT", allowed: EFFORTS },
};

/**
 * The one stage-field resolver: the row's `DEV_ENV_<SUFFIX>_<STAGE>` variable
 * over the same `resolveValue` rule, the stage's `DEFAULTS` field as the
 * fallback. An unknown stage is a hard error before any variable is read.
 */
function resolveStageField(field, stage, env = process.env) {
  const { suffix, allowed } = STAGE_FIELDS[field];
  return resolveValue({
    name: `DEV_ENV_${suffix}_${stage}`,
    env,
    fallback: stageDefaults(stage)[field],
    allowed,
  });
}

/** The stage's model: `DEV_ENV_MODEL_<STAGE>`, defaulting to today's pin. */
export function resolveModel(stage, env = process.env) {
  return resolveStageField("model", stage, env);
}

/** The stage's effort: `DEV_ENV_EFFORT_<STAGE>`, checked against `EFFORTS`. */
export function resolveEffort(stage, env = process.env) {
  return resolveStageField("effort", stage, env);
}

/**
 * Build an agent's launch argv from a stage's pins. The command construction
 * goes through `AGENT_COMMANDS`, and the row's `modelIdFormat` (ADR-0011) is
 * applied here — the one emission point: the pins keep the canonical
 * `provider/model` id, while the row's agent receives the shape its `--model`
 * flag documents. An unknown agent or table format is a hard error.
 */
export function buildAgentCommand(agent, pin) {
  const row = AGENT_COMMANDS[agent];
  if (!row) {
    throw new Error(`unknown agent "${agent}" — expected one of ${AGENTS.join(", ")}`);
  }
  const format = MODEL_ID_FORMATS[row.modelIdFormat];
  if (!format) {
    throw new Error(
      `unknown model-id format "${row.modelIdFormat}" for agent "${agent}" — expected one of ${Object.keys(MODEL_ID_FORMATS).join(", ")}`
    );
  }
  const model = isAbsent(pin.model) ? pin.model : format(pin.model, pin.provider);
  return [row.binary, ...row.args({ ...pin, model })];
}

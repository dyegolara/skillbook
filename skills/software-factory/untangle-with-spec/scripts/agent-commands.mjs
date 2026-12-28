#!/usr/bin/env node
/**
 * agent-commands.mjs — the Agent launch table and its emission.
 *
 * Plain ESM per ADR-0002, zero dependencies beyond Node. The launch helper
 * (`launch-stage.mjs`), the wake helper (`open-wake-session.mjs`) and the
 * contract generator import it directly: every Agent's binary, Kepler adapter
 * and argv build from here, and the model-id emission formats live beside the
 * table (ADR-0011). The grill helper (`open-grill-session.mjs`) resolves its
 * adapter through the launch helper's `keplerAdapterId` check with the slot's
 * Agent. The pin definition and its resolution stay in `env-defaults.mjs`
 * (ADR-0021); this module re-exports none of them.
 */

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
 * calls this for its model and effort flags and keeps its literal flag name.
 * The optional `shape` hook shapes the emitted flag value and may read a
 * second slot field through the row's `args` closure: codex formats its Effort
 * as `-c key=value`, and the opencode row folds the slot's Effort into the
 * model id — the id is the effort's only carrier (ADR-0011 as amended with
 * #269).
 */
function flag(name, value, shape) {
  return isAbsent(value) ? [] : [name, shape ? shape(value) : value];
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
    interactiveArgs: ({ provider, model, effort, pointers }) => [
      "--provider",
      provider,
      ...flag("--model", model),
      ...flag("--thinking", effort),
      pointers,
    ],
  },
  // `opencode run` is the documented non-interactive command. `--model` takes
  // the `provider/model` id, and the row's `flag` shape hook deliberately
  // folds the slot's Effort into that id as a `#variant` suffix —
  // `--model provider/model#variant` — because the id is the effort's only
  // carrier (ADR-0011 as amended with #269). Verified 2026-12-08 against
  // `opencode run --help` (opencode 2.4.6): there is no `--variant` flag.
  // Docs: https://opencode.ai/docs/cli/ (run flags) and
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
      // The shape hook folds the slot's Effort into the id, its only carrier.
      ...flag("--model", model, (id) => (isAbsent(effort) ? id : `${id}#${effort}`)),
      pointers,
    ],
    interactiveArgs: ({ model, effort, pointers }) => [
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
    interactiveArgs: ({ model, effort, pointers }) => [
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
    interactiveArgs: ({ model, effort, pointers }) => [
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
    interactiveArgs: ({ model, effort, pointers }) => [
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
    interactiveArgs: ({ model, effort, pointers }) => [
      ...flag("--model", model),
      ...flag("--reasoning-effort", effort),
      pointers,
    ],
  },
  // Hermes Agent (Nous Portal): `hermes chat -q` is the one-prompt form and
  // `--provider nous` selects Nous Portal. Docs:
  // https://github.com/NousResearch/hermes-agent. This row carries no effort
  // flag because the Hermes docs document none, so a slot's present Effort
  // drops deliberately and the program runs at its own default effort: the
  // drop is neither a slot failure nor a step (ADR-0019 records the decision
  // and its rejected alternatives). No Kepler adapter exists in the local
  // registry, so this row carries no `adapterId` (ADR-0019): a grill or wake
  // for this Provider fails the slot instead of inventing one.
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
    interactiveArgs: ({ model, pointers }) => [
      "chat",
      "--provider",
      "nous",
      ...flag("--model", model),
      pointers,
    ],
  },
};

/**
 * Build an agent's launch argv from a stage's pins. The command construction
 * goes through `AGENT_COMMANDS`, and the row's `modelIdFormat` (ADR-0011) is
 * applied here — the one emission point: the pins keep the canonical
 * `provider/model` id, while the row's agent receives the shape its `--model`
 * flag documents. An unknown agent or table format is a hard error.
 */
function buildArgvFromRow(row, agent, pin, shape) {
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
  const build = shape === "interactive" ? row.interactiveArgs ?? row.args : row.args;
  return [row.binary, ...build({ ...pin, model })];
}

export function buildAgentCommand(agent, pin) {
  return buildArgvFromRow(AGENT_COMMANDS[agent], agent, pin, "print");
}

/** hc grill and wake argv: interactive agent with the prompt on the command line (ADR-0006). */
export function buildAgentCommandInteractive(agent, pin) {
  return buildArgvFromRow(AGENT_COMMANDS[agent], agent, pin, "interactive");
}

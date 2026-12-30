/**
 * chain-context.mjs — the chain's shared invocation context: provider slots,
 * shell quoting, run-pin environment, resume commands and the agent
 * environment.
 *
 * chain-wrapper.mjs builds the retry wrapper and re-exports these helpers for
 * its callers, so the wrapper stays small and the shell and env rules live
 * once.
 */
import { fileURLToPath } from "node:url";
import {
  DEFAULTS,
  PROVIDER_SLOTS,
  allProviderKeyNames,
  isShellSafeToken,
  resolveProviderSlots,
  slotVariableName,
  stageKey,
  stageProviderVarName,
} from "./env-defaults.mjs";

/**
 * The stage's filled Provider slots, in launch order (ADR-0019). Each slot
 * carries its own stage model and effort, may omit either, and names the
 * Agent its Provider runs as. An order with no filled slot is an empty array;
 * the launch treats that as a hard error before a terminal starts. An unknown
 * stage is a hard error before any environment is read.
 */
export function stageSlots(stage, env = process.env) {
  return resolveProviderSlots(stageKey(stage), env);
}

/** The one empty-order error: it names the provider the caller must set. */
export function missingProviderError(stage) {
  return new Error(
    `no provider slot is filled for ${stage} — set DEV_ENV_PROVIDER, DEV_ENV_PROVIDER_FALLBACK_1 or DEV_ENV_PROVIDER_FALLBACK_2`
  );
}

/**
 * The first filled slot without a problem; an empty order throws the missing
 * provider, and an all-crossed order throws the last slot's problem.
 */
export function firstUsableSlot(stage, env = process.env) {
  const slots = stageSlots(stage, env);
  if (slots.length === 0) throw missingProviderError(stage);
  const slot = slots.find((candidate) => !candidate.problem);
  if (!slot) throw new Error(slots.at(-1).problem);
  return slot;
}

export function shellQuote(value) {
  return `'${String(value).replaceAll("'", "'\\''")}'`;
}

// Shell-safe flag values stay unquoted in the injected command; pointers and
// anything else are single-quoted. The rule lives in env-defaults.mjs.
function shellToken(value) {
  const text = String(value);
  return isShellSafeToken(text) ? text : shellQuote(text);
}

/**
 * Join an agent argv into the shell command. The pointers are an explicit
 * parameter, not a positional convention: `AGENT_COMMANDS` rows append them
 * last, so the argv's trailing element must be the same `pointers`, and the
 * pointers are always single-quoted. A call that misses them — or whose argv
 * does not end with them — is a readable hard error instead of the quoted
 * literal `'undefined'`.
 */
export function commandWithPointer(argv, pointers) {
  const last = argv.at(-1);
  if (pointers === undefined || last !== pointers) {
    throw new Error(
      `commandWithPointer: the argv must end with the pointers — got ${JSON.stringify(last)}, pointers ${JSON.stringify(pointers)}`
    );
  }
  return [...argv.slice(0, -1).map(shellToken), shellQuote(pointers)].join(" ");
}

/**
 * The extra environment a stage program needs for its Agent. Claude Code's
 * print mode stops background tasks after ten minutes unless
 * CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS is zero, so a Claude Code slot's
 * program gets it set to zero. Other Agents carry no extra variables and
 * their launches stay unchanged. The retry wrapper applies this to the slot's
 * command and the detached fallback passes it in the spawned child's
 * environment.
 */
export function stageProgramEnvironment(agent) {
  return agent === "claude-code" ? { CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS: "0" } : {};
}

/** This launch helper's installed path — the resume command re-enters through it. */
export function launchHelperPath() {
  return fileURLToPath(new URL("./launch-stage.mjs", import.meta.url));
}

/**
 * The carried pin environment: every slot's general and per-stage Provider
 * variables plus its stage model and effort names. Slot variables travel so a
 * resumed launch re-resolves the same order; the set is allowlisted and
 * non-secret, and it carries no agent name (the Provider's Agent is the only
 * program authority).
 */
const RUN_PIN_ENV_NAMES = [
  ...PROVIDER_SLOTS.flatMap((slot) => [
    slot.providerVar,
    ...Object.keys(DEFAULTS.stages).flatMap((stage) => [
      stageProviderVarName(slot.providerVar, stage),
      slotVariableName(slot.modelVar, stage),
      slotVariableName(slot.effortVar, stage),
    ]),
  ]),
];

/** The allowlisted, non-secret pin overrides carried to a child stage. */
export function runPinEnvironment(env = process.env) {
  return Object.fromEntries(
    RUN_PIN_ENV_NAMES.map((name) => {
      const value = env?.[name];
      return [name, value === undefined || value === null ? "" : String(value).trim()];
    })
  );
}

/** Join `NAME='value'` shell assignments, optionally omitting empty values. */
export function shellEnvironmentAssignments(values, { omitEmpty = false } = {}) {
  return Object.entries(values ?? {})
    .filter(([, value]) => !omitEmpty || (value !== undefined && value !== null && value !== ""))
    .map(([name, value]) => `${name}=${shellQuote(value)}`)
    .join(" ");
}

/** The allowlisted run pins as one `NAME='value'` assignment string. */
export function pinEnvironmentAssignments(env = process.env) {
  return shellEnvironmentAssignments(runPinEnvironment(env));
}

/** The resume-command prefix: worktree, run-pin exports and this helper. */
export function resumeCommandPrefix({
  worktreePath,
  env = process.env,
  scriptPath = launchHelperPath(),
}) {
  const assignments = pinEnvironmentAssignments(env);
  return (
    `cd ${shellQuote(worktreePath)} && ` +
    `${assignments ? `export ${assignments} && ` : ""}` +
    `node ${shellQuote(scriptPath)}`
  );
}

/**
 * The resume command the give-up marker and the wake carry: re-enter this
 * protected route — the launch helper from the stage's worktree — so a resume
 * runs under the retry wrapper and the helper's post-injection check, never
 * the bare pinned command.
 */
export function buildResumeCommand({ stage, spec, pointers, worktreePath, env = process.env }) {
  return `${resumeCommandPrefix({ worktreePath, env })} ${stage} ${spec} ${shellQuote(pointers)}`;
}

/** Remove credential-like variables from the environment inherited by agents. */
export function agentEnvironment(env = process.env) {
  const keyNames = new Set(allProviderKeyNames());
  const sensitiveVariable =
    /API[_-]?KEY|ACCESS[_-]?KEY|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL|AUTH|PRIVATE[_-]?KEY|CONNECTION[_-]?(?:STRING|URL|URI)|(?:^|_)(?:DATABASE|DB|REDIS|MONGO(?:DB)?|MYSQL|POSTGRES(?:QL)?|PG)(?:_|$)/i;
  return Object.fromEntries(
    Object.entries(env).filter(([name]) => !keyNames.has(name) && !sensitiveVariable.test(name))
  );
}

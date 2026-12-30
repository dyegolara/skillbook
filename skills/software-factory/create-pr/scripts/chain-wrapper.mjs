#!/usr/bin/env node
/**
 * chain-wrapper.mjs — the chain script every multiplexer host injects.
 *
 * The retry wrapper, the slot commands, and the sentinel text live here.
 * Multiplexer host modules open the place. They do not carry a second copy of
 * this script.
 */
import { execPath } from "node:process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { buildAgentCommand } from "./agent-commands.mjs";
import { chainFilesDir } from "./chain-files.mjs";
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
 * One slot's pinned command, built through the slot Agent's
 * `AGENT_COMMANDS` row (`buildAgentCommand`) and shell-quoted for injection.
 * The slot's provider, model, effort and agent plus the pointers travel whole
 * to the builder: the rows destructure the fields they build with and drop a
 * flag a slot omits. The command never carries a key; the child environment
 * strips every Provider key variable (ADR-0018).
 */
export function buildSlotCommand(slot, pointers) {
  return commandWithPointer(
    buildAgentCommand(slot.agent, {
      provider: slot.provider,
      model: slot.model,
      effort: slot.effort,
      pointers,
    }),
    pointers
  );
}

/**
 * The first usable filled slot's pinned command — the shape a single-command
 * caller (the detached fallback) uses. The retry wrapper builds every slot's
 * command so it can step; this function is the one-slot form. The launch never
 * checks the Provider key and never inspects the terminal for a login prompt
 * (ADR-0018). An empty order names the missing provider; an order whose every
 * filled slot has a crossed model id names the last slot's problem.
 */
export function buildStageCommand(stage, pointers, env = process.env) {
  return buildSlotCommand(firstUsableSlot(stage, env), pointers);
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

/**
 * The retry wrapper's parameters: five attempts with a doubling backoff whose
 * four sleeps sum to 600 seconds — a ten-minute give-up window. Explicit, not
 * jittered, so a stage launch is deterministic. The retry loop runs on one
 * slot after work has begun.
 */
export const RETRY_ATTEMPTS = 5;
export const RETRY_SLEEPS_SECONDS = [40, 80, 160, 320];

/**
 * The work-begun signal (ADR-0020): a program that exits non-zero within its
 * first `WORK_BEGUN_SECONDS` of wall-clock life failed before the stage began
 * its work, so the wrapper steps to the next filled slot. A program that
 * exits after the window stays on that Provider with today's retries and
 * wake. A login prompt does not exit, so the chain never steps while one is
 * on screen. The window is explicit and injectable so the wrapper tests can
 * drive both sides without waiting.
 */
export const WORK_BEGUN_SECONDS = 60;

/**
 * The retry wrapper's give-up outcome codes, named in its shell as
 * `chain_success`/`chain_retries_exhausted`/`chain_slot_step` and handed to the
 * wake as `--outcome`. `retriesExhausted` is the stayed route (the stage's
 * work had begun on that Provider); `slotStep` is the walked route (a pre-work
 * failure or a crossed model id stopped the last filled slot).
 */
export const CHAIN_OUTCOMES = Object.freeze({
  success: 1,
  retriesExhausted: 2,
  slotStep: 3,
  endedWithoutHandoff: 4,
});

/**
 * The wake's give-up routes keyed by their numeric `CHAIN_OUTCOMES` code:
 * `retriesExhausted` is the stayed route (the stage's work had begun),
 * `slotStep` the walked route, `endedWithoutHandoff` the route that exits 0
 * without leaving the stage ending record twice (ADR-0033). Success is not a
 * give-up route. The wake's CLI receives the codes as strings, so its parser
 * looks both forms up here.
 */
export const GIVE_UP_ROUTES = Object.freeze({
  [CHAIN_OUTCOMES.retriesExhausted]: "retriesExhausted",
  [CHAIN_OUTCOMES.slotStep]: "slotStep",
  [CHAIN_OUTCOMES.endedWithoutHandoff]: "endedWithoutHandoff",
});

/** The reason the FAILED marker gives after two attempts without a stage ending. */
export const ENDED_WITHOUT_HANDOFF_REASON = "ended without a handoff";

/** The stalled marker's reason value for that give-up. */
export const ENDED_WITHOUT_HANDOFF_MARKER_REASON = "ended-without-handoff";

/**
 * The fixed notice appended to the second attempt's prompt when the first
 * exited 0 without a stage ending record (ADR-0033).
 */
export const ENDED_WITHOUT_HANDOFF_NOTICE =
  "Notice: The stage ended without handing off. Nobody answers questions in this place. " +
  "Inspect what was left half-done — uncommitted work, ticket worktrees, open tickets — finish the work, " +
  "and end through a helper. If a decision of the person is really needed, use the pause.";

/** The one greppable line printed before the wraparound attempt. */
export function endedWithoutHandoffRetryLine(spec, stage, provider) {
  return (
    `RETRY: ${chainCore(spec, stage)} ended without a handoff on provider '${provider}' — ` +
    "running the stage once more"
  );
}

/**
 * The post-injection check's parameters: the wrapper prints the sentinel as
 * its first action, and the helper polls the terminal buffer every 250 ms for
 * up to 5000 ms before calling the launch wedged. A timed-out wait closes the
 * wedged terminal and relaunches it with the same input exactly once; a
 * second timeout is a hard error. Explicit, like the retry schedule, so the
 * behaviour is deterministic.
 */
export const SENTINEL_PREFIX = "CHAIN-STAGE-START:";
export const VERIFY_POLL_INTERVAL_MS = 250;
export const VERIFY_TIMEOUT_MS = 5000;
export const VERIFY_MAX_RELAUNCHES = 1;

/**
 * How long the wrapper waits, silent, between the start line and the first
 * command. A read may show only the screen, so a stage that fills it at once
 * would scroll the start line away between two polls and be relaunched while
 * it runs. The hold outlasts one poll interval and the reads on either side of
 * it. Whole seconds, because POSIX `sleep` takes no fraction. The wrapper is
 * the same on every multiplexer host, so the none multiplexer host's log,
 * which keeps the start line, gets the hold too. `CHAIN_SLEEP` replaces the
 * `sleep` command.
 */
export const START_LINE_HOLD_SECONDS = 1;

/**
 * The `chain #<spec> <stage>` core, built by the two emitted shapes that use
 * it: the sentinel (`CHAIN-STAGE-START: chain #N S`) and the FAILED marker
 * (`FAILED: chain #N S gave up after N attempts`).
 */
export function chainCore(spec, stage) {
  return `chain #${specNumber(spec)} ${stage}`;
}

/** The `chain #<spec>: <stage>` terminal label — the second named shape. */
export function chainLabel(spec, stage) {
  return `chain #${specNumber(spec)}: ${stage}`;
}

/**
 * The execution sentinel the wrapper prints before attempt 1. It is the
 * stable string the helper greps the terminal buffer for; text that merely
 * contains it (a pasted resume command, an earlier transcript) is not
 * execution, so only a standalone line counts as execution (see
 * `sentinelSeen`).
 */
export function stageSentinel(spec, stage) {
  return `${SENTINEL_PREFIX} ${chainCore(spec, stage)}`;
}

/** The sibling wake helper, resolved from this module's own installed location. */
export function wakeHelperPath() {
  return fileURLToPath(new URL("./open-wake-session.mjs", import.meta.url));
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

/**
 * The retry wrapper injected into the stage terminal (ADR-0019, ADR-0020,
 * ADR-0033): the sentinel's line and its hold (`START_LINE_HOLD_SECONDS`)
 * before the first attempt, then the filled slots in order.
 * An attempt that exits 0 ends the run as a success only with the current
 * attempt's stage ending record; the output is never read for that decision.
 * Without the record the wrapper prints one greppable line and runs the stage
 * once more on the same slot with the fixed notice appended to the prompt; a
 * second exit 0 without the record gives up with the "ended without a handoff"
 * reason. Only the output of a failed attempt is read for a usage limit.
 * Each slot runs up to `RETRY_ATTEMPTS` times with the doubling backoff. A
 * program that exits non-zero inside its first `workBegunSeconds` of life
 * failed before the stage began its work: the wrapper steps to the next
 * filled slot. That signal latches for the slot: once an attempt has run past
 * the window, later failures stay on that Provider with the retries. A slot whose model id crossed the Provider fails before
 * the program starts and steps too. An empty slot is never in this list. The
 * command text keeps its shell quoting inside `chain_command`, so the wrapper
 * runs it through `eval` instead of letting a variable expansion re-split it.
 * On the last failure the wrapper prints the FAILED marker — spec, stage, the
 * slot's Provider and launch error, then the exact resume command, one
 * greppable line each — into the terminal buffer, then actuates the wake on
 * the failing slot's Agent (`--agent`); the wake's output and exit status are
 * never swallowed. The pinned command inside stays unchanged; the resume
 * command re-enters this helper.
 */
export function buildRetryWrapper(
  stage,
  spec,
  pointers,
  worktreePath,
  env = process.env,
  { workBegunSeconds = WORK_BEGUN_SECONDS } = {}
) {
  const slots = stageSlots(stage, env);
  if (slots.length === 0) throw missingProviderError(stage);
  const sentinel = stageSentinel(spec, stage); // the first action, before any attempt
  const resumeCommand = buildResumeCommand({ stage, spec, pointers, worktreePath, env });
  const noticePointers = `${pointers}\n\n${ENDED_WITHOUT_HANDOFF_NOTICE}`;
  const assignments = pinEnvironmentAssignments(env);
  const cases = slots
    .map((slot, index) => {
      const command = slot.problem ? "" : buildSlotCommand(slot, pointers);
      const noticeCommand = slot.problem ? "" : buildSlotCommand(slot, noticePointers);
      const environment = slot.problem
        ? ""
        : shellEnvironmentAssignments(stageProgramEnvironment(slot.agent), { omitEmpty: true });
      return (
        `${index + 1}) chain_provider=${shellQuote(slot.provider)}; ` +
        `chain_agent=${shellQuote(slot.agent)}; ` +
        `chain_env=${shellQuote(environment ? `${environment} ` : "")}; ` +
        `chain_command=${shellQuote(command)}; ` +
        `chain_problem=${shellQuote(slot.problem ?? "")}; ` +
        `chain_command_notice=${shellQuote(noticeCommand)};;`
      );
    })
    .join(" ");
  const sleepCases = RETRY_SLEEPS_SECONDS.map((seconds, index) => `${index + 1}) sleep ${seconds};;`).join(" ");
  const providerFailure = "printf '%s\\n' \"FAILED: provider '$chain_provider': $chain_reason\"; ";
  const nodeBin = '"$NODE_BIN"'; // quoted: a Node path may have a space
  const usageLimitCli = shellQuote(fileURLToPath(new URL("./usage-limit.mjs", import.meta.url)));
  const stalledCli = shellQuote(fileURLToPath(new URL("./stalled-marker.mjs", import.meta.url)));
  const endingCli = shellQuote(fileURLToPath(new URL("./stage-ending.mjs", import.meta.url)));
  const quotedSpec = shellQuote(specNumber(spec));
  const quotedStage = shellQuote(stage);
  const quotedWorktree = shellQuote(worktreePath);
  const recordCheck =
    `${nodeBin} ${endingCli} check --worktree ${quotedWorktree} --spec ${quotedSpec} ` +
    `--stage ${quotedStage} --attempt "$1" >/dev/null 2>&1`;
  const attemptExport = (value) =>
    `export SKILLBOOK_CHAIN_SPEC=${quotedSpec} SKILLBOOK_CHAIN_STAGE=${quotedStage} ` +
    `SKILLBOOK_CHAIN_ATTEMPT="${value}" SKILLBOOK_CHAIN_WORKTREE=${quotedWorktree}; `;
  const unsetIdentity =
    "unset SKILLBOOK_CHAIN_SPEC SKILLBOOK_CHAIN_STAGE SKILLBOOK_CHAIN_ATTEMPT SKILLBOOK_CHAIN_WORKTREE; ";
  const retryLine =
    `printf '%s\\n' "RETRY: chain #${spec} ${stage} ended without a handoff on provider '$chain_provider' — ` +
    'running the stage once more"; ';
  const markerReason =
    `chain_marker_reason=retries-exhausted; [ "$chain_outcome" -eq "$chain_ended_without_handoff" ] ` +
    `&& chain_marker_reason=${shellQuote(ENDED_WITHOUT_HANDOFF_MARKER_REASON)}; `;
  const marker = [
    `${nodeBin} ${stalledCli} write --worktree ${shellQuote(worktreePath)} --spec ${spec} --stage ${shellQuote(stage)} --reason "$chain_marker_reason" --resume ${shellQuote(resumeCommand)}; `,
    `printf '%s\\n' \"FAILED: ${chainCore(spec, stage)} gave up on provider '$chain_provider'\"; `,
    `printf '%s\\n' \"FAILED: launch error: $chain_reason\"; `,
    `printf '%s\\n' ${shellQuote(`FAILED: resume with: ${resumeCommand}`)}; `,
    `${nodeBin} ${shellQuote(wakeHelperPath())} ${stage} ${spec} ${shellQuote(resumeCommand)} ` +
      `--agent "$chain_agent" --outcome "$chain_outcome";`,
  ].join("");
  return (
    `NODE_BIN=\${CHAIN_NODE:-${shellQuote(execPath)}}; ` +
    `printf '%s\\n' ${shellQuote(sentinel)}; ` +
    // Nothing prints between the start line and the end of the hold.
    `\${CHAIN_SLEEP:-sleep} ${START_LINE_HOLD_SECONDS}; ` +
    `${assignments ? `export ${assignments}; ` : ""}` +
    `chain_slot=1; chain_total=${slots.length}; chain_outcome=0; chain_status=1; chain_reason=''; ` +
    // The wrapper's outcome codes, named once so the comparisons read.
    `chain_success=${CHAIN_OUTCOMES.success}; chain_retries_exhausted=${CHAIN_OUTCOMES.retriesExhausted}; chain_slot_step=${CHAIN_OUTCOMES.slotStep}; chain_ended_without_handoff=${CHAIN_OUTCOMES.endedWithoutHandoff}; ` +
    `chain_wrap=0; chain_attempt_id=''; ` +
    // Exit 0 reads only the current attempt's record, never the output (#421).
    `chain_recorded() { ${recordCheck}; }; ` +
    "chain_after_zero() { " +
    'rm -f "$chain_mix"; ' +
    'if chain_recorded "$chain_attempt_id"; then chain_outcome=$chain_success; return 0; fi; ' +
    'if [ "$chain_wrap" -eq 0 ]; then ' +
    "chain_wrap=1; " +
    retryLine +
    "chain_started=$(date +%s); " +
    'chain_mix=$(mktemp "${TMPDIR:-/tmp}/skillbook-chain.XXXXXX"); ' +
    'chain_attempt_id="${chain_mix##*/}-$chain_slot-$chain_attempt-wrap"; ' +
    attemptExport("$chain_attempt_id") +
    'set -o pipefail; eval "$chain_env$chain_command_notice" 2>&1 | tee "$chain_mix"; chain_status=${PIPESTATUS[0]}; ' +
    unsetIdentity +
    'if [ "$chain_status" -eq 0 ]; then ' +
    'rm -f "$chain_mix"; ' +
    'if chain_recorded "$chain_attempt_id"; then chain_outcome=$chain_success; return 0; fi; ' +
    `chain_reason="${ENDED_WITHOUT_HANDOFF_REASON}"; chain_outcome=$chain_ended_without_handoff; return 1; ` +
    "fi; " +
    "chain_outcome=0; return 2; " +
    "fi; " +
    `chain_reason="${ENDED_WITHOUT_HANDOFF_REASON}"; chain_outcome=$chain_ended_without_handoff; return 1; ` +
    "}; " +
    'while [ "$chain_slot" -le "$chain_total" ]; do ' +
    `case "$chain_slot" in ${cases} esac; ` +
    "chain_outcome=0; " +
    'if [ -n "$chain_problem" ]; then ' +
    "chain_status=1; chain_reason=$chain_problem; chain_outcome=$chain_slot_step; " +
    "else " +
    "chain_begun=0; chain_waited=0; " +
    `chain_attempt=1; while [ "$chain_attempt" -le ${RETRY_ATTEMPTS} ]; do ` +
    "chain_started=$(date +%s); " +
    'chain_mix=$(mktemp "${TMPDIR:-/tmp}/skillbook-chain.XXXXXX"); ' +
    'chain_attempt_id="${chain_mix##*/}-$chain_slot-$chain_attempt"; ' +
    attemptExport("$chain_attempt_id") +
    'set -o pipefail; eval "$chain_env$chain_command" 2>&1 | tee "$chain_mix"; chain_status=${PIPESTATUS[0]}; ' +
    unsetIdentity +
    'if [ "$chain_status" -eq 0 ]; then chain_after_zero; chain_zero_rc=$?; if [ "$chain_zero_rc" -eq 2 ]; then :; else break; fi; fi; ' +
    `chain_limit=$(${nodeBin} ${usageLimitCli} classify --agent "$chain_agent" <"$chain_mix"); rm -f "$chain_mix"; ` +
    'if echo "$chain_limit" | grep -q \'"limit":true\'; then ' +
    'if [ "$chain_slot" -lt "$chain_total" ]; then chain_reason="usage limit on $chain_provider"; chain_outcome=$chain_slot_step; break; fi; ' +
    'while :; do ' +
    `chain_reset=$(printf '%s' "$chain_limit" | ${nodeBin} -e 'const j=JSON.parse(require("fs").readFileSync(0,"utf8"));process.stdout.write(j.resetIso===null?"null":j.resetIso)'); ` +
    `chain_sleep=$(${nodeBin} ${usageLimitCli} compute-wait --reset "$chain_reset" --now-ms $(($(date +%s)*1000)) --waited "$chain_waited" 2>/dev/null || echo 0); ` +
    '[ "$chain_sleep" -le 0 ] && { chain_reason="usage limit cap on $chain_provider"; chain_outcome=$chain_retries_exhausted; break 2; }; ' +
    `chain_until=$(${nodeBin} -e 'process.stdout.write(new Date(Date.now()+Number(process.argv[1])*1000).toISOString())' "$chain_sleep"); ` +
    `printf '%s\\n' "WAITING: chain #${spec} ${stage} on $chain_provider usage limit until $chain_until"; ` +
    '${CHAIN_SLEEP:-sleep} "$chain_sleep"; chain_waited=$((chain_waited + chain_sleep)); ' +
    'chain_mix=$(mktemp "${TMPDIR:-/tmp}/skillbook-chain.XXXXXX"); ' +
    'chain_attempt_id="${chain_mix##*/}-$chain_slot-$chain_attempt-wait"; ' +
    attemptExport("$chain_attempt_id") +
    'set -o pipefail; eval "$chain_env$chain_command" 2>&1 | tee "$chain_mix"; chain_status=${PIPESTATUS[0]}; ' +
    unsetIdentity +
    'if [ "$chain_status" -eq 0 ]; then chain_after_zero; chain_zero_rc=$?; if [ "$chain_zero_rc" -eq 2 ]; then :; else break 2; fi; fi; ' +
    `chain_limit=$(${nodeBin} ${usageLimitCli} classify --agent "$chain_agent" <"$chain_mix"); rm -f "$chain_mix"; ` +
    'echo "$chain_limit" | grep -q \'"limit":true\' || { chain_reason="exited $chain_status after usage-limit wait"; break; }; ' +
    "done; " +
    '[ "$chain_outcome" -eq "$chain_success" ] && break; ' +
    "[ \"$chain_outcome\" -eq \"$chain_slot_step\" ] && break; " +
    "fi; " +
    'chain_elapsed=$(( $(date +%s) - chain_started )); ' +
    `if [ "$chain_begun" -eq 0 ] && [ "$chain_elapsed" -lt ${workBegunSeconds} ]; then ` +
    'chain_reason="exited $chain_status before work began"; chain_outcome=$chain_slot_step; break; fi; ' +
    `[ "$chain_elapsed" -ge ${workBegunSeconds} ] && chain_begun=1; ` +
    `case "$chain_attempt" in ${sleepCases} esac; ` +
    "chain_attempt=$((chain_attempt+1)); done; " +
    `[ "$chain_outcome" -eq 0 ] && { chain_reason="exited $chain_status after ${RETRY_ATTEMPTS} attempts"; chain_outcome=$chain_retries_exhausted; }; ` +
    "fi; " +
    'if [ "$chain_outcome" -ne "$chain_success" ] && [ "$chain_outcome" -ne "$chain_retries_exhausted" ] && [ "$chain_outcome" -ne "$chain_ended_without_handoff" ] && [ "$chain_slot" -lt "$chain_total" ]; then ' +
    providerFailure +
    "chain_slot=$((chain_slot+1)); continue; fi; " +
    "break; " +
    "done; " +
    'if [ "$chain_outcome" -ne "$chain_success" ]; then ' +
    markerReason +
    marker +
    " fi"
  );
}

/**
 * The terminal's per-line input budget. The input path drops bytes past its
 * per-line buffer (measured 2026-12-08: 5,593 bytes arrived whole, 9,157 lost
 * its tail mid-quote), so the wrapper never rides an input line: the helper
 * writes its byte-identical script under the worktree's chain files and injects
 * `bash <file>`.
 */
export const INJECTED_LINE_LIMIT_BYTES = 4096;

/** The launch script's bytes: the retry wrapper plus its terminating newline. */
export function buildLaunchScript(
  stage,
  spec,
  pointers,
  worktreePath,
  env = process.env,
  { workBegunSeconds = WORK_BEGUN_SECONDS } = {}
) {
  return `${buildRetryWrapper(stage, spec, pointers, worktreePath, env, { workBegunSeconds })}\n`;
}

/**
 * Write the launch script to a fresh folder under the shared worktree's chain
 * files folder and return its path. The terminal runs the file, so the
 * wrapper's 9 KB never reach a terminal input line; the file stays in place
 * while the running wrapper reads it. `dir` overrides the folder for tests.
 */
export function writeLaunchScript(
  stage,
  spec,
  pointers,
  worktreePath,
  env = process.env,
  { dir, ...wrapperOptions } = {}
) {
  const scriptRoot = dir ?? chainFilesDir(worktreePath);
  mkdirSync(scriptRoot, { recursive: true });
  const scriptDir = mkdtempSync(join(scriptRoot, "skillbook-chain-"));
  const scriptPath = join(scriptDir, "launch.sh");
  writeFileSync(scriptPath, buildLaunchScript(stage, spec, pointers, worktreePath, env, wrapperOptions), {
    mode: 0o700,
  });
  return scriptPath;
}

/**
 * The terminal input for a launch script: one short `bash <file>` line.
 *
 * The per-line limit guard below is a defensive bound, not an expected path:
 * the input is always one short line, so it can only fire on a pathological
 * temp path. It stays because ticket #268's criterion requires the bound;
 * deleting it would drop the guard the line-limit fix promised.
 */
export function buildTerminalInput(scriptPath) {
  const input = `bash ${shellQuote(scriptPath)}\n`;
  const longest = Math.max(...input.split("\n").map((line) => Buffer.byteLength(line)));
  if (longest > INJECTED_LINE_LIMIT_BYTES) {
    throw new Error(
      `the injected terminal input line is ${longest} bytes — over the ${INJECTED_LINE_LIMIT_BYTES}-byte per-line buffer`
    );
  }
  return input;
}

/** The packaged helpers' name for the label shape; delegates to `chainLabel`. */
export function stageLabel(spec, stage) {
  return chainLabel(spec, stage);
}

/** The one spec-number guard: the label, the sentinel and the FAILED marker all carry it. */
export function specNumber(spec) {
  const text = String(spec ?? "");
  if (!/^\d+$/.test(text)) {
    throw new Error(`spec must be a number — got "${spec}"`);
  }
  return text;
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

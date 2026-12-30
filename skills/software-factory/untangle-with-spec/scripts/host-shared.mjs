/**
 * host-shared.mjs — utilities shared by the multiplexer host modules and the
 * session routes that are not specific to reading a place: command
 * collection, handoff parsing, the no-op name-free operation, person-pause
 * lines, the shared CLI boot, and the pause emitter.
 */
import { spawn } from "node:child_process";
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";

/** The environment variable name that forces a multiplexer host. */
export const HOST_ENV_VAR = "SKILLBOOK_HOST";

/**
 * Run a command and collect its status and output. A multiplexer host or
 * fixture runner injected through `runner` replaces the real process; `env` is
 * passed to the child.
 */
export function runCommand(command, argv, { env = process.env, runner } = {}) {
  if (runner) return Promise.resolve().then(() => runner(argv));
  return new Promise((resolve, reject) => {
    const child = spawn(command, argv, { env });
    let stdout = "";
    let stderr = "";
    child.stdout?.on("data", (chunk) => {
      stdout += chunk;
    });
    child.stderr?.on("data", (chunk) => {
      stderr += chunk;
    });
    child.on("error", reject);
    child.on("close", (status) => resolve({ status: status ?? 1, stdout, stderr }));
  });
}

/**
 * The contract's `freeFinishedPlaceName` for multiplexer hosts whose places
 * are never looked up by name: nothing to free, so the label comes back
 * unchanged.
 */
export function keepFinishedPlaceName({ label }) {
  return label;
}

/** The handoff doc path embedded in a prompt or resume command, or null. */
export function extractHandoffPath(text) {
  const match = String(text ?? "").match(/Read the handoff doc at ([^\s,']+)/i);
  return match?.[1] ?? null;
}

/** The explicit handoff path override (`--handoff` or `deps.handoffPath`). */
export function parseHandoffFlag(argv = [], deps = {}) {
  if (deps.handoffPath) return String(deps.handoffPath);
  if (!Array.isArray(argv)) return undefined;
  const index = argv.indexOf("--handoff");
  if (index === -1) return undefined;
  const value = argv[index + 1];
  if (value === undefined || value.startsWith("--")) throw new Error("missing value for --handoff");
  return value;
}

/**
 * The person pause a multiplexer host prints in the launching conversation
 * when nobody may be attached to its place (ADR-0032): the finding or failure,
 * the handoff path and the exact resume command.
 */
export function personPauseLines({ kind, label, finding, failure, handoffPath, resumeCommand, reason }) {
  if (kind !== "grill" && kind !== "wake") return [];
  const tool = kind === "grill" ? "open-grill-session" : "open-wake-session";
  const lines = [];
  if (reason) lines.push(`${tool}: ${reason}`);
  lines.push(`${tool}: paused ${label} for the person`);
  lines.push(`${tool}: ${kind === "grill" ? "finding" : "failure"}:`);
  lines.push(kind === "grill" ? finding : failure);
  lines.push(
    `${tool}: handoff: ${handoffPath || `none named in the ${kind === "grill" ? "re-entry prompt" : "resume command"}`}`
  );
  lines.push(`${tool}: resume with this exact command:`);
  lines.push(resumeCommand);
  return lines;
}

/**
 * The shared hard-error report for the grill and wake routes: the route's tool
 * name and the error's message, plus the created place's id when the failure
 * happened after the place existed — so nothing is lost silently.
 */
export function failureLines(toolName, error) {
  const lines = [`${toolName}: ${error.message}`];
  if (error.sessionId) {
    lines.push(`${toolName}: place ${error.sessionId} was already created — terminate it or reuse it`);
  }
  return lines;
}

/**
 * Path equality with a symlink-tolerant fallback for the worktree match.
 */
export function pathsMatch(a, b) {
  if (!a || !b) return false;
  if (a === b) return true;
  try {
    return realpathSync(a) === realpathSync(b);
  } catch {
    return false;
  }
}

/**
 * The shared CLI boot: when the module is the invoked script, run `main` and
 * report a hard error through `failureLines`, so the guard and catch shape
 * exist once. `moduleUrl` is the route's own `import.meta.url` — this
 * module's URL is never the invoked one.
 */
export function runCli({ toolName, moduleUrl, main }) {
  if (
    process.argv[1] &&
    realpathSync(fileURLToPath(moduleUrl)) === realpathSync(process.argv[1])
  ) {
    main().catch((error) => {
      for (const line of failureLines(toolName, error)) console.error(line);
      process.exitCode = 1;
    });
  }
}

/**
 * Write the multiplexer host's pause lines, or the route's own fallback lines
 * when the multiplexer host supplied none. One place for the pause-emitting
 * branch.
 */
export function emitPauseLines({ write, pauseLines, fallbackLines }) {
  const lines = pauseLines.length > 0 ? pauseLines : fallbackLines;
  for (const line of lines) write(line);
}

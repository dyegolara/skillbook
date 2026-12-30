/**
 * host-place.mjs — the host contract's shared place-text and CLI utilities.
 *
 * Every multiplexer host fills the same contract (see host-registry.mjs); the
 * started-check below is shared by the stage launch so each host polls its own
 * read operation with the same sentinel rule and one relaunch.
 */
import { realpathSync } from "node:fs";
import { basename } from "node:path";
import { fileURLToPath } from "node:url";
import { AGENT_COMMANDS, buildAgentCommandInteractive } from "./agent-commands.mjs";
import { PROVIDER_AGENTS, resolveProviderSlots } from "./env-defaults.mjs";
import {
  VERIFY_MAX_RELAUNCHES,
  VERIFY_POLL_INTERVAL_MS,
  VERIFY_TIMEOUT_MS,
  missingProviderError,
} from "./chain-wrapper.mjs";

const SHELL_BASES = new Set(["bash", "sh", "zsh"]);
const AGENT_BINARIES = new Set(Object.values(AGENT_COMMANDS).map((row) => row.binary));
const LAUNCH_SCRIPT = /skillbook-chain-[^/]*\/launch\.sh$/;
const INTERPRETERS = new Set(["node", "env", "python", "python3", "ruby", "perl"]);

function scriptTarget(argv) {
  for (let index = 1; index < argv.length; index += 1) {
    const part = String(argv[index]);
    if (part.startsWith("-")) continue;
    const base = basename(part);
    if (INTERPRETERS.has(base)) continue;
    return base;
  }
  return null;
}

/**
 * The place name derived from a chain label: lowercase, safe punctuation,
 * trimmed to 32 characters. Shared by every host whose places are named.
 */
export function placeName(label) {
  const cleaned = String(label)
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");
  return (cleaned || "chain-place").slice(0, 32);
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
 * The person pause a host prints in the launching conversation when nobody may
 * be attached to its place (ADR-0032): the finding or failure, the handoff
 * path and the exact resume command.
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
 * Classify a foreground process by its argv (ADR-0025): a bare shell has no
 * argument and no agent; a launch script is a shell running one; an agent is
 * one of the roster's binaries; anything else is blocked.
 */
export function classifyForeground(foreground) {
  const argv = Array.isArray(foreground?.argv) ? foreground.argv : [];
  if (argv.some((part) => LAUNCH_SCRIPT.test(String(part)))) return "launch";
  const base = basename(String(argv[0] ?? ""));
  if (AGENT_BINARIES.has(base)) return "agent";
  if (SHELL_BASES.has(base)) {
    const target = scriptTarget(argv);
    if (target && AGENT_BINARIES.has(target)) return "agent";
    return argv.length <= 1 ? "bare-shell" : "launch";
  }
  if (INTERPRETERS.has(base) && AGENT_BINARIES.has(scriptTarget(argv))) return "agent";
  return "blocked";
}

/**
 * The interactive Agent argv for a grill or wake place: the grill uses the
 * first filled GRILL slot's pins, the wake uses the named slot Agent with its
 * Provider and no model or effort (ADR-0006).
 */
export function interactiveAgentProgram({ kind, prompt, agent, env = process.env }) {
  if (kind === "grill") {
    const slots = resolveProviderSlots("GRILL", env);
    const slot = slots[0];
    if (!slot) throw missingProviderError("grill-with-spec");
    return buildAgentCommandInteractive(slot.agent, {
      provider: slot.provider,
      ...(slot.model ? { model: slot.model } : {}),
      ...(slot.effort ? { effort: slot.effort } : {}),
      pointers: prompt,
    });
  }
  const provider = Object.keys(PROVIDER_AGENTS).find((name) => PROVIDER_AGENTS[name] === agent);
  return buildAgentCommandInteractive(agent, { provider, pointers: prompt });
}

/**
 * The sentinel line, as the wrapper prints it. A substring match would read a
 * buffer that merely mentions the sentinel — a pasted command, an echoed
 * transcript — as a started stage; only a line that is exactly the sentinel
 * (after ANSI stripping and carriage-return trimming) proves the wrapper
 * executed.
 */
export function sentinelSeen(buffer, sentinel) {
  return String(buffer)
    .split("\n")
    .some((line) => line.replace(/\r$/, "").trim() === sentinel);
}

/**
 * Like `sentinelSeen`, but only below the line this injection typed, for a
 * reused place whose screen may still show an earlier round's identical start
 * line. Every launch types a fresh script path, so the typed line is unique to
 * the launch, however the screen scrolled or the prompt was redrawn. A screen
 * that does not show the typed line proves nothing, so it does not count. The
 * comparison ignores whitespace because a long typed line wraps across rows, and
 * drops the character bash repeats after a bare carriage return at the wrap.
 */
export function sentinelSeenAfter(buffer, sentinel, injectedLine) {
  const typed = injectedLine.replace(/\s/g, "");
  const lines = stripAnsi(buffer).replace(/(\S)\r\1/g, "$1").split("\n");
  // One search over all the text: a search per row grows with its square.
  const rows = lines.map((line) => line.replace(/\s/g, ""));
  const typedStart = rows.join("").indexOf(typed);
  if (typedStart < 0) return false;
  let charsThroughRow = 0;
  const typedRow = rows.findIndex((row) => (charsThroughRow += row.length) >= typedStart + typed.length);
  return sentinelSeen(lines.slice(typedRow + 1).join("\n"), sentinel);
}

// CSI sequences (colors, cursor movement) and OSC sequences (terminal title).
const ANSI_PATTERN = /\u001B(?:\[[0-?]*[ -/]*[@-~]|\][^\u0007\u001B]*(?:\u0007|\u001B\\))/g;

/** Strip the terminal's ANSI escapes so buffer lines can be matched as text. */
export function stripAnsi(text) {
  return String(text).replace(ANSI_PATTERN, "");
}

/**
 * The wedge signal: the sentinel wait timed out, so the helper's
 * post-injection check relaunches once.
 */
export class SentinelTimeoutError extends Error {
  constructor({ terminalId, sentinel, timeoutMs, relaunched }) {
    super(
      `terminal ${terminalId} did not show "${sentinel}" within ${timeoutMs}ms` +
        (relaunched ? " after one relaunch" : "") +
        " — the stage launch is wedged"
    );
    this.name = "SentinelTimeoutError";
    this.code = "STAGE_SENTINEL_TIMEOUT";
  }
}

export function isSentinelTimeout(error) {
  return error?.code === "STAGE_SENTINEL_TIMEOUT";
}

/** The real poll interval; tests inject a no-op sleep to run the loop instantly. */
export function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Poll `readPlaceText` for the standalone sentinel. On timeout, close the place,
 * open another, inject once, and poll again. The constants are 250 ms, 5000 ms,
 * and one relaunch. `injectedLine` is set for a reused place: only a start line
 * below it counts (see `sentinelSeenAfter`).
 */
export async function confirmStarted({
  place,
  readPlaceText,
  close,
  openPlace,
  inject,
  sentinel,
  injectedLine,
  sleepImpl = sleep,
  timeoutMs = VERIFY_TIMEOUT_MS,
  pollIntervalMs = VERIFY_POLL_INTERVAL_MS,
  maxRelaunches = VERIFY_MAX_RELAUNCHES,
}) {
  let current = place;
  for (let relaunches = 0; ; relaunches += 1) {
    try {
      const polls = Math.max(1, Math.ceil(timeoutMs / pollIntervalMs));
      const id = current.terminalId ?? current.placeId;
      let seen = false;
      for (let poll = 0; poll < polls; poll += 1) {
        if (poll > 0) await sleepImpl(pollIntervalMs);
        const text = stripAnsi(await readPlaceText(current));
        const matched =
          injectedLine !== undefined
            ? sentinelSeenAfter(text, sentinel, injectedLine)
            : sentinelSeen(text, sentinel);
        if (matched) {
          seen = true;
          break;
        }
      }
      if (!seen) {
        throw new SentinelTimeoutError({
          terminalId: id,
          sentinel,
          timeoutMs,
          relaunched: relaunches > 0,
        });
      }
      return current;
    } catch (error) {
      if (!isSentinelTimeout(error) || relaunches >= maxRelaunches) throw error;
      await close(current);
      current = await openPlace();
      await inject(current);
    }
  }
}

/**
 * The shared hard-error report for the session routes: the route's tool name
 * and the error's message, plus the created session's id when the failure
 * happened after the session existed — so nothing is lost silently.
 */
export function failureLines(toolName, error) {
  const lines = [`${toolName}: ${error.message}`];
  if (error.sessionId) {
    lines.push(`${toolName}: session ${error.sessionId} was already created — terminate it or reuse it`);
  }
  return lines;
}

/**
 * The shared CLI boot for the session routes: when the route module is the
 * invoked script, run `main` and report a hard error through `failureLines`,
 * so the catch shape exists once. `moduleUrl` is the route's own
 * `import.meta.url` — this module's URL is never the invoked one.
 */
export function runSessionCli({ toolName, moduleUrl, main }) {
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

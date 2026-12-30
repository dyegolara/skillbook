/**
 * host-place.mjs — the host contract's shared place-text utilities: foreground
 * classification, sentinel polling, ANSI handling, place names, place-name
 * preparation and place-text failure matching.
 *
 * Every multiplexer host fills the same contract (see host-registry.mjs); the
 * started-check below is shared by the stage launch so each multiplexer host
 * polls its own read operation with the same sentinel rule and one relaunch.
 */
import { basename } from "node:path";
import { AGENT_COMMANDS, buildAgentCommandInteractive } from "./agent-commands.mjs";
import { PROVIDER_AGENTS, resolveProviderSlots } from "./env-defaults.mjs";
import { writeStalledMarker } from "./stalled-marker.mjs";
import {
  VERIFY_MAX_RELAUNCHES,
  VERIFY_POLL_INTERVAL_MS,
  VERIFY_TIMEOUT_MS,
  missingProviderError,
  specNumber,
  stageLabel,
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
 * trimmed to 32 characters. Shared by every multiplexer host whose places are
 * named.
 */
export function placeName(label) {
  const cleaned = String(label)
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");
  return (cleaned || "chain-place").slice(0, 32);
}

/**
 * Classify a foreground process by its argv (ADR-0025): a bare shell has no
 * argument and no agent; a launch script is a shell running one; an agent is
 * one of the roster's binaries; anything else is blocked. A foreground that
 * could not be confirmed (`confirmed: false`) is blocked too.
 */
export function classifyForeground(foreground) {
  if (foreground?.confirmed === false) return "blocked";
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
 * Before opening a place named after a chain label, free a finished bare shell
 * (ADR-0025); an agent or running launch script writes the stalled marker and
 * is a hard error. The multiplexer host supplies its lookup and bare-shell free
 * operations.
 */
export async function preparePlaceName({
  label,
  spec,
  stage,
  worktreePath,
  deps = {},
  nameTakenError,
  lookupPlace,
  freeBareShell,
}) {
  const name = placeName(label);
  const holder = await lookupPlace(name, deps);
  if (!holder) return name;
  if (classifyForeground(holder.foreground) === "bare-shell") {
    await freeBareShell(holder, name, deps);
    return name;
  }
  const reason = nameTakenError(name);
  recordStalledPlace({ worktreePath, spec, stage, reason, deps });
  throw new Error(reason);
}

/** Write the stalled-place marker when the place names a spec and stage. */
export function recordStalledPlace({ worktreePath, spec, stage, reason, deps = {} }) {
  if (spec === undefined || spec === null || !stage) return null;
  return writeStalledMarker({
    worktreePath: worktreePath ?? deps.worktreePath ?? process.cwd(),
    spec,
    stage,
    reason,
    resumeCommand: deps.stallResumeCommand,
    handoffPath: deps.stallHandoffPath,
  });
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
  constructor({ placeId, sentinel, timeoutMs, relaunched }) {
    super(
      `place ${placeId} did not show "${sentinel}" within ${timeoutMs}ms` +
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
      const id = current.placeId;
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
          placeId: id,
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

function printedLines(text) {
  return stripAnsi(text)
    .split(/\r?\n/)
    .map((line) => line.replace(/^\r+/, ""));
}

function failedMarker(text, spec) {
  const prefix = `FAILED: chain #${specNumber(spec)} `;
  let line = null;
  for (const candidate of printedLines(text)) {
    if (!candidate.startsWith(prefix)) continue;
    line ??= candidate;
    const match = /^([\w-]+) gave up\b/.exec(candidate.slice(prefix.length));
    if (match) return { line: candidate, stage: match[1] };
  }
  return line === null ? null : { line, stage: null };
}

/**
 * True when `text` carries the wrapper's printed FAILED marker, not a quoted,
 * echoed or transcript copy: the marker opens the line after ANSI stripping,
 * as the wrapper's `printf` puts it.
 */
export function hasFailedMarker(text, spec) {
  return failedMarker(text, spec) !== null;
}

/** The stage named by a printed FAILED marker line for `spec`, or null. */
export function printedFailedStage(text, spec) {
  return failedMarker(text, spec)?.stage ?? null;
}

/**
 * Failed stages reported from a multiplexer host's places: list the chain
 * places, read each non-status place's text together, and return the labels
 * whose text carries the spec's FAILED marker. An unreadable list returns
 * null; an unreadable place reports `<label> (unreadable)`.
 */
export async function failedStagesFromPlaces({ spec, host, worktreePath, deps = {} }) {
  let places;
  try {
    places = await host.listPlaces({ worktreePath, deps });
  } catch {
    return null;
  }
  if (!Array.isArray(places)) return null;
  const statusLabel = stageLabel(spec, "status");
  const checked = await Promise.all(
    places
      .filter((place) => place.label !== statusLabel && String(place.label ?? "").startsWith("chain #"))
      .map(async (place) => {
        try {
          const text = await host.readPlaceText(place, deps);
          return hasFailedMarker(text, spec) ? place.label : null;
        } catch {
          return `${place.label} (unreadable)`;
        }
      })
  );
  return checked.filter(Boolean).sort();
}

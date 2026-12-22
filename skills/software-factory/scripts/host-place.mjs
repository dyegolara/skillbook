/**
 * host-place.mjs — which multiplexer is hosting this conversation, and the
 * one started-check every host uses.
 *
 * Detection order is the hosting process: hc when `HC_TERMINAL_ID` names a
 * terminal `hc get` accepts, otherwise Kepler when its host and port files
 * are readable, otherwise none. An injected `apiBase`, `dataDir`, or
 * `fetchImpl` selects Kepler before that check. An injected `host` is the
 * only host the call uses.
 */
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { hcExec } from "./host-hc.mjs";
import {
  VERIFY_MAX_RELAUNCHES,
  VERIFY_POLL_INTERVAL_MS,
  VERIFY_TIMEOUT_MS,
} from "./chain-wrapper.mjs";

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

function keplerFilesReadable() {
  try {
    const dir = join(homedir(), ".kepler-server", "data");
    const host = readFileSync(join(dir, "server.host"), "utf8").trim();
    const port = readFileSync(join(dir, "server.port"), "utf8").trim();
    return host !== "" && port !== "";
  } catch {
    return false;
  }
}

/** `"hc"`, `"kepler"`, or `"none"` from the process that is already running. */
export async function detectHost(env = process.env, deps = {}) {
  const id = env?.HC_TERMINAL_ID;
  if (id) {
    try {
      const got = await hcExec(["get", id, "--json"], deps);
      if (got.status === 0) return "hc";
    } catch {
      // hc is not on PATH. Fall through to the next host.
    }
  }
  const readable = deps.keplerReadable ? await deps.keplerReadable() : keplerFilesReadable();
  return readable ? "kepler" : "none";
}

/**
 * The host for this call. Injected Kepler seams win before detection so a
 * suite running inside hc still records the Kepler transcript. An injected
 * `host` wins before both.
 */
export async function chooseHost(deps = {}) {
  if (deps.host) return "injected";
  if (deps.apiBase !== undefined || deps.dataDir !== undefined || deps.fetchImpl !== undefined) return "kepler";
  return detectHost(deps.env ?? process.env, deps);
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

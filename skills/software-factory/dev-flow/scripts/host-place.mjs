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
 * Like `sentinelSeen`, but only on text appended after `priorBuffer`. An
 * identical sentinel already in the scrollback does not count as this injection
 * having run. Both reads are compared without ANSI escapes and with the prior
 * read's trailing blank rows dropped: Kepler replays the screen padded to its
 * height, so a later read extends the prior text, not its padding.
 */
export function sentinelSeenSince(buffer, sentinel, priorBuffer) {
  const prior = stripAnsi(priorBuffer ?? "").trimEnd();
  const current = stripAnsi(buffer);
  if (prior === "") return sentinelSeen(current, sentinel);
  if (current.length < prior.length) return false;
  if (current.startsWith(prior)) {
    return sentinelSeen(current.slice(prior.length), sentinel);
  }
  return false;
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
 * Poll `readBuffer` for the standalone sentinel. On timeout, close the place,
 * open another, inject once, and poll again. The constants are 250 ms, 5000 ms,
 * and one relaunch.
 */
export async function confirmStarted({
  place,
  readBuffer,
  close,
  openPlace,
  inject,
  sentinel,
  bufferBaseline,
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
        const buffer = stripAnsi(await readBuffer(current));
        const matched =
          bufferBaseline !== undefined
            ? sentinelSeenSince(buffer, sentinel, bufferBaseline)
            : sentinelSeen(buffer, sentinel);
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

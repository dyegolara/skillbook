/**
 * host-none.mjs — the host when no multiplexer is hosting this conversation.
 * A stage runs detached with its output in a log; the same retry wrapper runs
 * inside the detached process, so the 60 second clock still steps slots.
 */
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, openSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { agentEnvironment } from "./chain-wrapper.mjs";
import { chainFilesDir, chainFilesRelPath } from "./chain-files.mjs";
import { personPauseLines } from "./host-place.mjs";

/**
 * Where none stage logs live: a stage-logs folder under the shared worktree's
 * chain files, so callers read the location only here.
 */
export function noneStageLogsDir(worktreePath = process.cwd()) {
  return join(chainFilesDir(worktreePath), "stage-logs");
}

function noneResultLine(tool, result) {
  if (tool === "launch-stage") {
    return [`launch-stage: this conversation started ${result.label}; log ${result.log}`];
  }
  if (tool === "open-status-place") {
    return [
      `open-status-place: status view: ${result.command}`,
      `open-status-place: stage logs: ${result.stageLogs}`,
    ];
  }
  return [];
}

async function openNonePlace({ kind, label, worktreePath, statusCommand, deps = {} }) {
  const worktree = worktreePath ?? deps.worktreePath ?? process.cwd();
  if (kind === "status") {
    return {
      path: "none",
      label,
      command: statusCommand,
      stageLogs: noneStageLogsDir(worktree),
    };
  }
  const root = noneStageLogsDir(worktree);
  mkdirSync(root, { recursive: true });
  const dir = mkdtempSync(join(root, "launch-"));
  const logPath = join(dir, "stage.log");
  writeFileSync(logPath, "");
  return {
    path: "none",
    label,
    placeId: logPath,
    terminalId: logPath,
    logPath,
    log: logPath,
    worktreePath: worktree,
  };
}

async function sendNoneText(place, _text, deps = {}) {
  const env = deps.env ?? process.env;
  const spawnImpl = deps.spawnImpl ?? spawn;
  const scriptPath = deps.scriptPath;
  if (!scriptPath) throw new Error("host-none: sendText requires the launch script path");
  const fd = openSync(place.logPath, "a");
  let child;
  try {
    child = spawnImpl("bash", [scriptPath], {
      detached: true,
      stdio: ["ignore", fd, fd],
      env: agentEnvironment(env),
      logPath: place.logPath,
    });
  } catch (error) {
    throw new Error(`this conversation could not start the next assistant: ${error.message}`);
  }
  place.child = child;
  child?.unref?.();
}

async function closeNonePlace(place) {
  const child = place?.child;
  if (!child?.pid) return;
  try {
    process.kill(-child.pid, "SIGTERM");
  } catch {
    try {
      child.kill?.("SIGTERM");
    } catch {}
  }
}

/** The no-multiplexer host on the shared host contract. */
export const host = Object.freeze({
  name: "none",
  detect: () => true,
  detectReason: () => "no multiplexer host matched (fallback)",
  installedReason: () => null,
  usable: () => true,
  validateArgs: () => {},
  openPlace: openNonePlace,
  sendText: sendNoneText,
  readPlaceText: (place) => readFileSync(place.logPath, "utf8"),
  close: closeNonePlace,
  findPlaceByLabel: () => null,
  listPlaces: () => [],
  freeFinishedPlaceName: ({ label }) => label,
  openAgent: async ({ kind, label, resumeCommand }) => ({
    path: kind === "grill" ? "pause" : "fallback",
    label,
    reason: "no multiplexer is hosting this conversation",
    ...(kind === "wake" ? { resumeCommand } : {}),
  }),
  reachPlace: () => null,
  reachGuidance: () =>
    `No multiplexer hosts this conversation: stages run detached with logs under ${chainFilesRelPath("stage-logs")}; a decision-forcing pause or wake prints in the launching conversation with the resume command.`,
  operateGuidance: () =>
    "Run launch, status, grill and wake helpers from the shared worktree; stages run detached, and pauses and wakes print here with the exact resume command.",
  placeEnv: () => ({ SKILLBOOK_HOST: "none" }),
  resultLine: noneResultLine,
  pauseLines: (context) => personPauseLines(context),
});

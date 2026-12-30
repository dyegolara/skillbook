/**
 * host-none.mjs — the none multiplexer host when no multiplexer is hosting
 * this conversation.
 * A stage runs detached with its output in a log; the same retry wrapper runs
 * inside the detached process, so the 60 second clock still steps slots.
 */
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { agentEnvironment, specNumber } from "./chain-wrapper.mjs";
import { chainFilesDir, chainFilesRelPath } from "./chain-files.mjs";
import { hasFailedMarker, stripAnsi } from "./host-place.mjs";
import { HOST_ENV_VAR, keepFinishedPlaceName, personPauseLines } from "./host-shared.mjs";

/**
 * Where none stage logs live: a stage-logs folder under the shared worktree's
 * chain files, so callers read the location only here.
 */
export function noneStageLogsDir(worktreePath = process.cwd()) {
  return join(chainFilesDir(worktreePath), "stage-logs");
}

function stageLogFiles(root) {
  const files = [];
  const visit = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) visit(full);
      else if (entry.isFile() && entry.name === "stage.log") files.push(full);
    }
  };
  visit(root);
  return files;
}

function stageLabelFromLog(text, spec) {
  const clean = stripAnsi(text);
  const sentinel = new RegExp(`CHAIN-STAGE-START:\\s*chain #${spec}\\s+([\\w-]+)`).exec(clean);
  if (sentinel) return `chain #${spec}: ${sentinel[1]}`;
  const marker = new RegExp(`FAILED: chain #${spec} ([\\w-]+) gave up`).exec(clean);
  return marker ? `chain #${spec}: ${marker[1]}` : null;
}

/**
 * Failed stages reported from the stage logs under the worktree's chain files
 * folder: a log whose printed FAILED marker matches the spec, labelled from
 * its wrapper sentinel. A missing folder has none; an unreadable folder
 * returns null and an unreadable log reports its path.
 */
function failedStagesFromStageLogs({ spec, worktreePath = process.cwd() }) {
  const root = noneStageLogsDir(worktreePath);
  let files;
  try {
    files = stageLogFiles(root);
  } catch (error) {
    if (error?.code === "ENOENT") return [];
    return null;
  }
  const number = specNumber(spec);
  const failed = [];
  for (const file of files) {
    let text;
    try {
      text = readFileSync(file, "utf8");
    } catch {
      failed.push(`${relative(root, file)} (unreadable)`);
      continue;
    }
    if (!hasFailedMarker(text, number)) continue;
    const label = stageLabelFromLog(text, number);
    if (label) failed.push(label);
  }
  return [...new Set(failed)].sort();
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
      kind: "none",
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
    kind: "none",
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

/** The none multiplexer host on the shared host contract. */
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
  failedStages: (options) => failedStagesFromStageLogs(options),
  freeFinishedPlaceName: keepFinishedPlaceName,
  openAgent: async ({ kind, label, resumeCommand }) => ({
    kind: kind === "grill" ? "pause" : "fallback",
    label,
    reason: "no multiplexer is hosting this conversation",
    ...(kind === "wake" ? { resumeCommand } : {}),
  }),
  reachPlace: () => null,
  reachGuidance: () =>
    `No multiplexer hosts this conversation: stages run detached with logs under ${chainFilesRelPath("stage-logs")}; a decision-forcing pause or wake prints in the launching conversation with the resume command.`,
  operateGuidance: () =>
    "Run launch, status, grill and wake helpers from the shared worktree; stages run detached, and pauses and wakes print here with the exact resume command.",
  placeEnv: () => ({ [HOST_ENV_VAR]: "none" }),
  resultLine: noneResultLine,
  pauseLines: (context) => personPauseLines(context),
});

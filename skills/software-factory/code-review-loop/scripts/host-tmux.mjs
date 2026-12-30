/**
 * host-tmux.mjs — the tmux peer on the shared host contract.
 *
 * A place is a tmux window named after the chain label (the same name rule as
 * hc). Inside a tmux session the window opens in that session; outside one the
 * host creates a detached session named after the chain and prints the attach
 * command. Every tmux interaction goes through the tmux command line, so the
 * host works with no TTY.
 */
import { spawn, spawnSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { shellQuote } from "./chain-wrapper.mjs";
import {
  classifyForeground,
  interactiveAgentProgram,
  personPauseLines,
  placeName,
  sleep,
} from "./host-place.mjs";
import { writeStalledMarker } from "./stalled-marker.mjs";

const WINDOW_FORMAT =
  "#{window_id}|#{session_name}|#{window_name}|#{@skillbook_label}|#{@skillbook_worktree}|#{pane_id}|#{pane_pid}|#{pane_current_command}|#{pane_tty}";

/** The detached session for a chain, named after its spec. */
export function tmuxSessionName(spec) {
  const safe = String(spec ?? "")
    .trim()
    .replace(/[^a-zA-Z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return safe ? `skillbook-chain-${safe}` : "skillbook-chain";
}

/** How a person attaches to the detached session holding a place. */
export function tmuxAttachCommand(sessionName) {
  return `tmux attach -t ${sessionName}`;
}

/** The window name for a chain label: the shared place-name rule. */
export function tmuxPlaceName(label) {
  return placeName(label);
}

export function nameTakenError(name) {
  return `name_taken: a live tmux window is already named "${name}"`;
}

export function tmuxExec(argv, deps = {}) {
  if (deps.tmuxRunner) return Promise.resolve().then(() => deps.tmuxRunner(argv, deps));
  return new Promise((resolve, reject) => {
    const child = spawn("tmux", argv, { env: deps.env ?? process.env });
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

export function tmuxOnPath(env = process.env) {
  try {
    const ran = spawnSync("tmux", ["-V"], { env, stdio: "ignore" });
    return !ran.error && ran.status === 0;
  } catch {
    return false;
  }
}

function psExec(argv, deps = {}) {
  if (deps.psRunner) return Promise.resolve().then(() => deps.psRunner(argv, deps));
  return new Promise((resolve, reject) => {
    const child = spawn("ps", argv, { env: deps.env ?? process.env });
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

async function tmuxUsable(deps = {}) {
  if (typeof deps.tmuxOnPath === "function") return Boolean(await deps.tmuxOnPath(deps.env ?? process.env));
  if (deps.tmuxRunner) return true;
  return tmuxOnPath(deps.env ?? process.env);
}

function insideSession(deps = {}) {
  const env = deps.env ?? process.env;
  return typeof env?.TMUX === "string" && env.TMUX.trim() !== "";
}

async function tmuxDetectReason(deps = {}) {
  if (!insideSession(deps)) return null;
  return (await tmuxUsable(deps)) ? "the process runs inside a tmux session" : null;
}

async function tmuxInstalledReason(deps = {}) {
  return (await tmuxUsable(deps)) ? "the tmux binary is on PATH" : null;
}

async function tmuxMust(argv, deps = {}, what = "tmux") {
  const got = await tmuxExec(argv, deps);
  if (got.status !== 0) {
    throw new Error(got.stderr.trim() || got.stdout.trim() || `${what} failed`);
  }
  return got;
}

async function listSessions(deps = {}) {
  const got = await tmuxExec(["list-sessions", "-F", "#{session_name}"], deps);
  if (got.status !== 0) return [];
  return got.stdout
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
}

async function currentSessionName(deps = {}) {
  const got = await tmuxMust(["display-message", "-p", "#{session_name}"], deps, "tmux display-message");
  return got.stdout.trim();
}

function decodeOption(value) {
  if (!value) return "";
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

async function listWindows(deps = {}, { strict = false } = {}) {
  const got = await tmuxExec(["list-windows", "-a", "-F", WINDOW_FORMAT], deps);
  if (got.status !== 0) {
    if (strict) throw new Error(got.stderr.trim() || got.stdout.trim() || "tmux list-windows failed");
    return [];
  }
  return got.stdout
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      const [windowId, sessionName, windowName, label, worktreePath, paneId, panePid, paneCurrentCommand, paneTty] =
        line.split("|");
      return {
        windowId,
        sessionName,
        windowName,
        label: decodeOption(label),
        worktreePath: decodeOption(worktreePath),
        paneId,
        panePid,
        paneCurrentCommand: paneCurrentCommand ?? "",
        paneTty: paneTty ?? "",
      };
    });
}

async function tmuxWindowForeground(row, deps = {}) {
  if (row.paneTty) {
    try {
      const got = await psExec(["-t", row.paneTty, "-o", "pid=,tpgid=,args="], deps);
      if (got.status === 0) {
        const rows = got.stdout
          .split("\n")
          .map((line) => line.trim())
          .filter(Boolean)
          .map((line) => {
            const match = /^(\d+)\s+(\d+)\s+(.*)$/.exec(line);
            return match ? { pid: Number(match[1]), tpgid: Number(match[2]), args: match[3].trim() } : null;
          })
          .filter(Boolean);
        const foreground = rows.find((entry) => entry.pid === entry.tpgid) ?? null;
        if (foreground) return { argv: foreground.args.split(/\s+/) };
      }
    } catch {
      // Fall through to tmux's own command name when ps is unavailable.
    }
  }
  const command = String(row.paneCurrentCommand ?? "").trim();
  return { argv: command ? [command] : [] };
}

/** The current view of one window by id, or null when it is gone. */
export async function tmuxWindowInfo(windowId, deps = {}) {
  const row = (await listWindows(deps)).find((entry) => entry.windowId === windowId);
  if (!row) return null;
  const foreground = await tmuxWindowForeground(row, deps);
  return { ...row, foreground, foregroundKind: classifyForeground(foreground) };
}

function pathsMatch(a, b) {
  if (!a || !b) return false;
  if (a === b) return true;
  try {
    return realpathSync(a) === realpathSync(b);
  } catch {
    return false;
  }
}

async function placeFromRow(row, deps = {}) {
  const foreground = await tmuxWindowForeground(row, deps);
  return {
    path: "tmux",
    placeId: row.windowId,
    terminalId: row.windowId,
    paneId: row.paneId,
    sessionName: row.sessionName,
    windowName: row.windowName,
    label: row.label,
    worktreePath: row.worktreePath,
    detachedSession: !insideSession(deps),
    foreground,
    foregroundKind: classifyForeground(foreground),
  };
}

async function createTmuxWindow({ sessionName, windowName, worktreePath, deps = {} }) {
  const format = "#{window_id}|#{pane_id}";
  let got;
  if (insideSession(deps)) {
    got = await tmuxExec(
      ["new-window", "-d", "-t", `=${sessionName}`, "-n", windowName, "-c", worktreePath, "-P", "-F", format, "--", "bash"],
      deps
    );
  } else {
    const sessions = await listSessions(deps);
    if (sessions.includes(sessionName)) {
      got = await tmuxExec(
        ["new-window", "-d", "-t", `=${sessionName}`, "-n", windowName, "-c", worktreePath, "-P", "-F", format, "--", "bash"],
        deps
      );
    } else {
      got = await tmuxExec(
        ["new-session", "-d", "-s", sessionName, "-n", windowName, "-c", worktreePath, "-P", "-F", format, "--", "bash"],
        deps
      );
    }
  }
  if (got.status !== 0) {
    throw new Error(got.stderr.trim() || got.stdout.trim() || `tmux could not open window ${windowName}`);
  }
  const [windowId, paneId] = got.stdout.trim().split("|");
  if (!windowId || !paneId) throw new Error("tmux new window returned no window id");
  return { windowId, paneId };
}

async function configureTmuxWindow({ windowId, label, worktreePath, deps = {} }) {
  for (const argv of [
    ["set-option", "-w", "-t", windowId, "automatic-rename", "off"],
    ["set-option", "-w", "-t", windowId, "allow-rename", "off"],
    ["set-option", "-w", "-t", windowId, "@skillbook_label", encodeURIComponent(String(label))],
    ["set-option", "-w", "-t", windowId, "@skillbook_worktree", encodeURIComponent(String(worktreePath))],
  ]) {
    await tmuxMust(argv, deps, "tmux set-option");
  }
}

export async function waitUntilTmuxWindowGone(windowId, deps = {}, { timeoutMs = 10_000, pollMs = 100 } = {}) {
  const sleepImpl = deps.sleepImpl ?? sleep;
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const rows = await listWindows(deps);
    if (!rows.some((row) => row.windowId === windowId)) return;
    await sleepImpl(pollMs);
  }
  throw new Error(`tmux window ${windowId} did not finish within ${timeoutMs}ms`);
}

async function freeBareShellWindow(windowId, deps = {}) {
  await sendTmuxText({ placeId: windowId, terminalId: windowId }, "exit", deps);
  await waitUntilTmuxWindowGone(windowId, deps);
}

/**
 * Before opening a window with a chain label's name, free a finished bare
 * shell (ADR-0025); an agent or running launch script is a hard error.
 */
export async function prepareTmuxPlaceName({ label, spec, stage, worktreePath, deps = {} }) {
  const name = tmuxPlaceName(label);
  const sessionName = insideSession(deps) ? await currentSessionName(deps) : tmuxSessionName(spec);
  const rows = (await listWindows(deps)).filter(
    (row) => row.sessionName === sessionName && row.windowName === name
  );
  if (rows.length === 0) return name;
  const row = rows.find((entry) => entry.label === label) ?? rows[0];
  const foreground = await tmuxWindowForeground(row, deps);
  const kind = classifyForeground(foreground);
  if (kind === "bare-shell") {
    await freeBareShellWindow(row.windowId, deps);
    return name;
  }
  const reason = nameTakenError(name);
  if (spec !== undefined && spec !== null && stage) {
    writeStalledMarker({
      worktreePath: worktreePath ?? deps.worktreePath ?? process.cwd(),
      spec,
      stage,
      reason,
      resumeCommand: deps.stallResumeCommand,
      handoffPath: deps.stallHandoffPath,
    });
  }
  throw new Error(reason);
}

async function openTmuxPlace({ kind, label, spec, stage, existing, worktreePath, deps = {} }) {
  const env = deps.env ?? process.env;
  const worktree = worktreePath ?? deps.worktreePath ?? process.cwd();
  const merged = { ...deps, env, worktreePath: worktree };
  if (existing) {
    return {
      ...existing,
      path: "tmux",
      label,
      reused: true,
      detachedSession: existing.detachedSession ?? !insideSession(merged),
    };
  }
  const windowName = await prepareTmuxPlaceName({
    label,
    spec,
    stage: kind === "status" ? undefined : stage,
    worktreePath: worktree,
    deps: merged,
  });
  const sessionName = insideSession(merged) ? await currentSessionName(merged) : tmuxSessionName(spec);
  const created = await createTmuxWindow({ sessionName, windowName, worktreePath: worktree, deps: merged });
  await configureTmuxWindow({ windowId: created.windowId, label, worktreePath: worktree, deps: merged });
  return {
    path: "tmux",
    placeId: created.windowId,
    terminalId: created.windowId,
    paneId: created.paneId,
    sessionName,
    windowName,
    label,
    worktreePath: worktree,
    detachedSession: !insideSession(merged),
    spec,
    stage,
  };
}

export async function sendTmuxText(place, text, deps = {}) {
  const target = place.paneId ?? place.terminalId ?? place.placeId;
  const line = String(text).replace(/\r?\n$/, "");
  if (line !== "") {
    await tmuxMust(["send-keys", "-t", target, "-l", "--", line], deps, "tmux send-keys");
  }
  await tmuxMust(["send-keys", "-t", target, "Enter"], deps, "tmux send-keys");
}

export async function readTmuxPlaceText(place, deps = {}) {
  const target = place.paneId ?? place.terminalId ?? place.placeId;
  const got = await tmuxMust(["capture-pane", "-p", "-J", "-S", "-", "-t", target], deps, "tmux capture-pane");
  return got.stdout;
}

export async function closeTmuxPlace(place, deps = {}) {
  const target = place.placeId ?? place.terminalId;
  await tmuxMust(["kill-window", "-t", target], deps, "tmux kill-window");
}

export async function findTmuxPlaceByLabel({ label, worktreePath, deps = {} }) {
  const rows = (await listWindows(deps)).filter(
    (row) => row.label === label && pathsMatch(row.worktreePath, worktreePath)
  );
  if (rows.length === 0) return null;
  return placeFromRow(rows[0], deps);
}

/** Live chain-labeled windows on the worktree, read through tmux's own list. */
async function listTmuxPlaces({ worktreePath, deps = {} }) {
  const rows = await listWindows(deps, { strict: true });
  return rows
    .filter((row) => row.label.startsWith("chain #") && pathsMatch(row.worktreePath, worktreePath))
    .map((row) => ({
      path: "tmux",
      placeId: row.windowId,
      terminalId: row.windowId,
      paneId: row.paneId,
      sessionName: row.sessionName,
      windowName: row.windowName,
      label: row.label,
      worktreePath: row.worktreePath,
    }));
}

/** The environment a command inside a tmux window uses to select tmux. */
function tmuxPlaceEnv() {
  return { SKILLBOOK_HOST: "tmux" };
}

async function openTmuxNotice({ kind, spec, stage, label, prompt, agent, env, worktreePath, deps = {} }) {
  const mergedEnv = env ?? deps.env ?? process.env;
  const program = interactiveAgentProgram({ kind, prompt, agent, env: mergedEnv });
  const merged = { ...deps, env: mergedEnv, worktreePath: worktreePath ?? deps.worktreePath };
  const noticeStage = stage ?? (kind === "grill" ? "grill-with-spec" : "wake");
  const place = await openTmuxPlace({
    kind,
    label,
    spec,
    stage: noticeStage,
    worktreePath: merged.worktreePath,
    deps: merged,
  });
  const command = program.map(shellQuote).join(" ");
  await sendTmuxText(place, `${command}\n`, merged);
  return { ...place, spec, stage: noticeStage };
}

/**
 * Decision-forcing grill on tmux: deliver into a live agent grill, or free a
 * bare shell and open a new interactive grill place.
 */
export async function deliverTmuxGrillSession({ spec, label, prompt, deps = {} }) {
  const worktreePath = deps.worktreePath ?? process.cwd();
  const existing = await findTmuxPlaceByLabel({ label, worktreePath, deps: { ...deps, worktreePath } });
  if (existing?.foregroundKind === "agent") {
    await sendTmuxText(existing, prompt, deps);
    return { ...existing, path: "tmux", spec, delivered: true };
  }
  if (existing?.foregroundKind === "bare-shell") {
    await freeBareShellWindow(existing.placeId, deps);
  }
  return openTmuxNotice({
    kind: "grill",
    label,
    spec,
    stage: "grill-with-spec",
    prompt,
    deps: { ...deps, worktreePath },
  });
}

function tmuxReach(place) {
  if (!place?.detachedSession || !place?.sessionName) return null;
  return tmuxAttachCommand(place.sessionName);
}

function tmuxResultLine(tool, result) {
  if (!result || result.path !== "tmux") return [];
  const reach =
    result.reach ?? (result.detachedSession && result.sessionName ? tmuxAttachCommand(result.sessionName) : null);
  const suffix = reach ? `; attach with ${reach}` : "";
  const windowName = result.windowName ?? tmuxPlaceName(result.label);
  const windowRef = `${windowName} (${result.terminalId})`;
  if (tool === "launch-stage") {
    return [
      result.reused
        ? `launch-stage: delivered ${result.label} into tmux window ${windowRef}${suffix}`
        : `launch-stage: launched ${result.label} in tmux window ${windowRef}${suffix}`,
    ];
  }
  if (tool === "open-grill-session") {
    return [
      result.delivered
        ? `open-grill-session: delivered ${result.label} into tmux window ${windowRef}${suffix}`
        : `open-grill-session: opened ${result.label} in tmux window ${windowRef}${suffix}`,
    ];
  }
  if (tool === "open-wake-session") {
    return [`open-wake-session: woke ${result.label} in tmux window ${windowRef}${suffix}`];
  }
  if (tool === "open-status-place") {
    return [
      result.reused
        ? `open-status-place: reused ${result.label} in tmux window ${windowRef}${suffix}`
        : `open-status-place: opened ${result.label} in tmux window ${windowRef}${suffix}`,
    ];
  }
  return [];
}

/** The tmux host on the shared host contract. */
export const host = Object.freeze({
  name: "tmux",
  detect: async (deps = {}) => (await tmuxDetectReason(deps)) !== null,
  detectReason: (deps = {}) => tmuxDetectReason(deps),
  // Weaker signal: checked by the registry after every host's own detect.
  installed: (deps = {}) => tmuxUsable(deps),
  installedReason: (deps = {}) => tmuxInstalledReason(deps),
  usable: (deps = {}) => tmuxUsable(deps),
  validateArgs: () => {},
  openPlace: openTmuxPlace,
  sendText: sendTmuxText,
  readPlaceText: readTmuxPlaceText,
  close: closeTmuxPlace,
  findPlaceByLabel: findTmuxPlaceByLabel,
  listPlaces: listTmuxPlaces,
  freeFinishedPlaceName: ({ label, spec, stage, worktreePath, deps = {} }) =>
    prepareTmuxPlaceName({ label, spec, stage, worktreePath, deps: { ...deps, worktreePath } }),
  async openAgent({ kind, label, spec, stage, prompt, agent, env, worktreePath, deps = {} }) {
    const merged = {
      ...deps,
      env: env ?? deps.env,
      worktreePath: worktreePath ?? deps.worktreePath,
    };
    if (kind === "grill") return deliverTmuxGrillSession({ spec, label, prompt, deps: merged });
    return openTmuxNotice({ kind, spec, stage, label, prompt, agent, deps: merged });
  },
  reachPlace: tmuxReach,
  reachGuidance: ({ spec, env } = {}) => {
    if (insideSession({ env: env ?? process.env })) {
      return "Places open as windows in the current tmux session; list them with `tmux list-windows -a`.";
    }
    const session = spec === undefined || spec === null || String(spec).trim() === ""
      ? "skillbook-chain-<spec>"
      : tmuxSessionName(spec);
    return `Attach with \`${tmuxAttachCommand(session)}\`; each stage is a tmux window named after its chain label.`;
  },
  operateGuidance: () =>
    "Run launch, status, grill and wake helpers from the shared worktree; each stage opens in a tmux window, and a decision-forcing pause or wake also prints in the launching conversation with the resume command.",
  placeEnv: tmuxPlaceEnv,
  resultLine: tmuxResultLine,
  pauseLines: (context) => personPauseLines(context),
});

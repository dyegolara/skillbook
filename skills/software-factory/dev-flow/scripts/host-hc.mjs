/**
 * host-hc.mjs — the hc peer of the Kepler adapter.
 *
 * The place keeps the hosting terminal as its parent and passes
 * `--outlive-parent`. It copies `herdr.space` from `hc get` of
 * `HC_TERMINAL_ID` and does not copy `herdr.tab`.
 */
import { spawn } from "node:child_process";
import { realpathSync } from "node:fs";
import { classifyForeground, interactiveAgentProgram, placeName } from "./host-place.mjs";
import { writeStalledMarker } from "./stalled-marker.mjs";

export const MISSING_SPACE_LINE = "launch-stage: hosting terminal has no herdr.space label";
export const HC_FREE_WAIT_MS = 10_000;
export const HC_FREE_POLL_MS = 100;

export function nameTakenError(name) {
  return `name_taken: a live terminal is already named "${name}"`;
}

/** @typedef {"bare-shell"|"agent"|"launch"|"blocked"} HcForegroundKind */

/**
 * @param {{ argv?: string[] }|null|undefined} foreground
 * @returns {HcForegroundKind}
 */
export function classifyHcForeground(foreground) {
  return classifyForeground(foreground);
}

function parseHcTerminal(stdout) {
  return JSON.parse(stdout || "{}");
}

export async function hcGetTerminal(id, deps = {}) {
  const got = await hcExec(["get", id, "--json"], deps);
  if (got.status !== 0) return { status: got.status, terminal: null, stderr: got.stderr };
  return { status: 0, terminal: parseHcTerminal(got.stdout), stderr: got.stderr };
}

function cwdMatches(entryCwd, worktreePath) {
  if (!entryCwd || !worktreePath) return false;
  if (entryCwd === worktreePath) return true;
  try {
    return realpathSync(entryCwd) === realpathSync(worktreePath);
  } catch {
    return false;
  }
}

/**
 * A live hc place on the worktree with the chain stage title label, or null.
 * Delivers a later `code-review-loop` round into the reviewer place (ADR-0024).
 */
export async function findHcPlaceByTitle({ label, worktreePath, deps = {} }) {
  const listed = await hcExec(["ls", "--json", "--label", `title=${label}`], deps);
  if (listed.status !== 0) return null;
  const body = JSON.parse(listed.stdout || "{}");
  const entries = Array.isArray(body) ? body : body.terminals ?? [];
  const match = entries.find(
    (entry) => entry && entry.state === "live" && cwdMatches(entry.cwd, worktreePath) && entry.address
  );
  if (!match) return null;
  const got = await hcGetTerminal(match.address, deps);
  const foreground = got.terminal?.foreground ?? null;
  return {
    placeId: match.address,
    terminalId: match.address,
    label,
    foreground,
    foregroundKind: classifyHcForeground(foreground),
  };
}

export function hcPlaceName(label) {
  return placeName(label);
}

/** Live chain-labeled places on the worktree, read from `hc ls --json`. */
async function listHcPlaces({ worktreePath, deps = {} }) {
  const listed = await hcExec(["ls", "--json"], deps);
  if (listed.status !== 0) {
    throw new Error(listed.stderr.trim() || "hc ls failed");
  }
  const body = JSON.parse(listed.stdout || "{}");
  const entries = Array.isArray(body) ? body : body.terminals ?? [];
  return entries
    .filter((entry) => entry && entry.state === "live" && cwdMatches(entry.cwd, worktreePath))
    .map((entry) => ({
      path: "hc",
      placeId: entry.address,
      terminalId: entry.address,
      label: entry.labels?.title ?? "",
      worktreePath: entry.cwd,
      foreground: entry.foreground ?? null,
    }))
    .filter((place) => place.label.startsWith("chain #"));
}

/** The environment a command inside an hc place uses to select and reach hc. */
function hcPlaceEnv({ env = process.env } = {}) {
  const placeEnv = { SKILLBOOK_HOST: "hc" };
  for (const name of ["HC_TERMINAL_ID", "HC_SOCKET", "HC_SESSION", "HC_SCOPE", "HC_TERMINAL_SOCKET"]) {
    if (env?.[name] !== undefined) placeEnv[name] = env[name];
  }
  return placeEnv;
}

export function hcExec(argv, deps = {}) {
  if (deps.hcRunner) return deps.hcRunner(argv);
  return new Promise((resolve, reject) => {
    const child = spawn("hc", argv, { env: deps.env ?? process.env });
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

function labelsFrom(stdout) {
  const body = JSON.parse(stdout || "{}");
  return body.labels ?? body.terminal?.labels ?? {};
}

async function hostingSpace(deps) {
  const id = (deps.env ?? process.env).HC_TERMINAL_ID;
  const got = await hcExec(["get", id, "--json"], deps);
  if (got.status !== 0) {
    throw new Error(got.stderr.trim() || `hc get ${id} failed`);
  }
  const labels = labelsFrom(got.stdout);
  return labels["herdr.space"] || null;
}

export async function waitUntilHcFinished(id, deps = {}, { timeoutMs = HC_FREE_WAIT_MS, pollMs = HC_FREE_POLL_MS } = {}) {
  const sleep = deps.sleepImpl ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const got = await hcGetTerminal(id, deps);
    if (got.status !== 0) return got;
    const state = got.terminal?.state;
    if (state && state !== "live") return got;
    await sleep(pollMs);
  }
  throw new Error(`hc terminal ${id} did not finish within ${timeoutMs}ms`);
}

export async function freeBareShellHcPlace({ name, deps = {} }) {
  const got = await hcGetTerminal(name, deps);
  if (got.status !== 0 || !got.terminal) return false;
  if (got.terminal.state !== "live") return false;
  const kind = classifyHcForeground(got.terminal.foreground);
  if (kind !== "bare-shell") return false;
  await hcSend(got.terminal.address ?? name, "exit", deps);
  await waitUntilHcFinished(got.terminal.address ?? name, deps);
  return true;
}

/**
 * Before `hc run`, reuse the name when a finished stage left a bare shell (ADR-0025).
 * @param {{ label: string, spec?: string|number, stage?: string, deps?: object }} options
 */
export async function prepareHcPlaceName({ label, spec, stage, deps = {} }) {
  const name = hcPlaceName(label);
  const got = await hcGetTerminal(name, deps);
  if (got.status !== 0 || !got.terminal) return name;
  if (got.terminal.state !== "live") return name;
  const kind = classifyHcForeground(got.terminal.foreground);
  if (kind === "bare-shell") {
    await freeBareShellHcPlace({ name, deps });
    return name;
  }
  const worktreePath = deps.worktreePath ?? process.cwd();
  if (spec !== undefined && stage) {
    writeStalledMarker({
      worktreePath,
      spec,
      stage,
      reason: nameTakenError(name),
      resumeCommand: deps.stallResumeCommand,
      handoffPath: deps.stallHandoffPath,
    });
  }
  throw new Error(nameTakenError(name));
}

/** Open a place. `program` is the argv after `--`. */
export async function openHcPlace({ label, program, spec, stage, deps = {} }) {
  const space = await hostingSpace(deps);
  const name = await prepareHcPlaceName({ label, spec, stage, deps });
  const argv = [
    "run",
    "--bg",
    "--json",
    "--name",
    name,
    "--cwd",
    deps.worktreePath ?? process.cwd(),
    "--outlive-parent",
    "--label",
    `title=${label}`,
  ];
  if (space) argv.push("--label", `herdr.space=${space}`);
  argv.push("--", ...program.filter((arg) => arg !== ""));
  let started = await hcExec(argv, deps);
  if (started.status !== 0) {
    const stderr = started.stderr.trim();
    if (/name.*taken|name in use/i.test(stderr)) {
      const worktreePath = deps.worktreePath ?? process.cwd();
      if (spec !== undefined && stage) {
        writeStalledMarker({
          worktreePath,
          spec,
          stage,
          reason: stderr || nameTakenError(name),
          resumeCommand: deps.stallResumeCommand,
          handoffPath: deps.stallHandoffPath,
        });
      }
    }
    throw new Error(stderr || `hc run ${name} failed`);
  }
  const body = JSON.parse(started.stdout || "{}");
  const placeId = body.address;
  if (!placeId) throw new Error("hc run returned no address");
  return { placeId, terminalId: placeId, label, missingSpace: !space };
}

export async function hcSend(placeId, text, deps = {}) {
  const line = String(text).replace(/\n$/, "");
  const sent = await hcExec(["send", ...(deps.force ? ["--force"] : []), placeId, line], deps);
  if (sent.status !== 0) throw new Error(sent.stderr.trim() || "hc send failed");
}

export async function hcRead(placeId, deps = {}) {
  const read = await hcExec(["read", placeId, "--json"], deps);
  if (read.status !== 0) throw new Error(read.stderr.trim() || "hc read failed");
  const body = JSON.parse(read.stdout || "{}");
  return body.text ?? "";
}

export async function hcClose(placeId, deps = {}) {
  const killed = await hcExec(["kill", placeId], deps);
  if (killed.status !== 0) throw new Error(killed.stderr.trim() || "hc kill failed");
  const removed = await hcExec(["rm", placeId], deps);
  if (removed.status !== 0) throw new Error(removed.stderr.trim() || "hc rm failed");
}

/**
 * Start the notice place and send its prompt.
 * hc starts the program where Kepler leaves an unread session.
 */
export async function openHcNotice({ kind, spec, stage, label, prompt, agent, deps = {} }) {
  const env = deps.env ?? process.env;
  const program = interactiveAgentProgram({ kind, prompt, agent, env });
  const place = await openHcPlace({
    label,
    program,
    spec,
    stage: stage ?? (kind === "grill" ? "grill-with-spec" : "wake"),
    deps: { ...deps, env },
  });
  return { path: "hc", ...place, spec, stage };
}

/**
 * Decision-forcing grill on hc: deliver into a live agent grill or free a bare shell (spec #367).
 */
export async function deliverHcGrillSession({ spec, label, prompt, deps = {} }) {
  const worktreePath = deps.worktreePath ?? process.cwd();
  const existing = await findHcPlaceByTitle({ label, worktreePath, deps });
  if (existing?.foregroundKind === "agent") {
    await hcSend(existing.placeId, prompt, { ...deps, force: true });
    return { path: "hc", ...existing, spec, delivered: true };
  }
  if (existing?.foregroundKind === "bare-shell") {
    await freeBareShellHcPlace({ name: hcPlaceName(label), deps });
  }
  return openHcNotice({ kind: "grill", spec, label, prompt, deps });
}

async function hcDetectReason(deps = {}) {
  const id = (deps.env ?? process.env)?.HC_TERMINAL_ID;
  if (!id) return null;
  try {
    const got = await hcExec(["get", id, "--json"], deps);
    return got.status === 0 ? "HC_TERMINAL_ID names a live hc terminal" : null;
  } catch {
    return null;
  }
}

async function openHcContractPlace({ kind, label, spec, stage, existing, worktreePath, deps = {} }) {
  if (existing) return { ...existing, path: "hc", label, reused: true };
  const merged = { ...deps, worktreePath: worktreePath ?? deps.worktreePath };
  const place = await openHcPlace({
    label,
    program: ["bash"],
    spec: kind === "status" ? undefined : spec,
    stage: kind === "status" ? undefined : stage,
    deps: merged,
  });
  return { path: "hc", ...place };
}

function hcResultLine(tool, result) {
  const lines = [];
  if (result?.missingSpace && !result?.reused) lines.push(MISSING_SPACE_LINE);
  if (tool === "launch-stage" && result?.path === "hc") {
    lines.push(
      result.reused
        ? `launch-stage: delivered ${result.label} into hc terminal ${result.terminalId}`
        : `launch-stage: launched ${result.label} in hc terminal ${result.terminalId}`
    );
  }
  if (tool === "open-grill-session" && result?.path === "hc") {
    lines.push(
      result.delivered
        ? `open-grill-session: delivered ${result.label} into hc terminal ${result.terminalId}`
        : `open-grill-session: opened ${result.label} in hc terminal ${result.terminalId}`
    );
  }
  return lines;
}

/** The hc host on the shared host contract. */
export const host = Object.freeze({
  name: "hc",
  detect: async (deps) => (await hcDetectReason(deps)) !== null,
  detectReason: (deps) => hcDetectReason(deps),
  installedReason: () => null,
  usable: async (deps) => (await hcDetectReason(deps)) !== null,
  validateArgs: () => {},
  openPlace: openHcContractPlace,
  sendText: (place, text, deps = {}) => hcSend(place.placeId ?? place.terminalId, text, deps),
  readPlaceText: (place, deps = {}) => hcRead(place.placeId ?? place.terminalId, deps),
  close: (place, deps = {}) => hcClose(place.placeId ?? place.terminalId, deps),
  findPlaceByLabel: ({ label, worktreePath, deps = {} }) =>
    findHcPlaceByTitle({ label, worktreePath, deps }),
  listPlaces: listHcPlaces,
  freeFinishedPlaceName: ({ label, spec, stage, worktreePath, deps = {} }) =>
    prepareHcPlaceName({ label, spec, stage, deps: { ...deps, worktreePath } }),
  async openAgent({ kind, label, spec, stage, prompt, agent, env, worktreePath, deps = {} }) {
    const merged = {
      ...deps,
      env: env ?? deps.env,
      worktreePath: worktreePath ?? deps.worktreePath,
    };
    if (kind === "grill") return deliverHcGrillSession({ spec, label, prompt, deps: merged });
    return openHcNotice({ kind, spec, stage, label, prompt, agent, deps: merged });
  },
  reachPlace: () => null,
  reachGuidance: () =>
    "hc places open in the hosting application; list them with `hc ls --json` and read one with `hc read <address> --json`.",
  operateGuidance: () =>
    "Run launch, status, grill and wake helpers from the shared worktree; stages open as hc places in the hosting application, and the status place refreshes every 30 seconds.",
  placeEnv: hcPlaceEnv,
  resultLine: (tool, result) => hcResultLine(tool, result),
  pauseLines: () => [],
});

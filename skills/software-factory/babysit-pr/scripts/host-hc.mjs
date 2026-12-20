/**
 * host-hc.mjs — the hc peer of the Kepler adapter.
 *
 * The place keeps the hosting terminal as its parent and passes
 * `--outlive-parent`. It copies `herdr.space` from `hc get` of
 * `HC_TERMINAL_ID` and does not copy `herdr.tab`.
 */
import { spawn } from "node:child_process";
import { basename } from "node:path";
import { realpathSync } from "node:fs";
import { AGENT_COMMANDS, buildAgentCommandInteractive } from "./agent-commands.mjs";
import { PROVIDER_AGENTS, resolveProviderSlots } from "./env-defaults.mjs";
import { writeStalledMarker } from "./stalled-marker.mjs";

export const MISSING_SPACE_LINE = "launch-stage: hosting terminal has no herdr.space label";
export const HC_FREE_WAIT_MS = 10_000;
export const HC_FREE_POLL_MS = 100;

const SHELL_BASES = new Set(["bash", "sh", "zsh"]);
const AGENT_BINARIES = new Set(Object.values(AGENT_COMMANDS).map((row) => row.binary));
const LAUNCH_SCRIPT = /skillbook-chain-[^/]*\/launch\.sh$/;

export function nameTakenError(name) {
  return `name_taken: a live terminal is already named "${name}"`;
}

/** @typedef {"bare-shell"|"agent"|"launch"|"blocked"} HcForegroundKind */

/**
 * @param {{ argv?: string[] }|null|undefined} foreground
 * @returns {HcForegroundKind}
 */
export function classifyHcForeground(foreground) {
  const argv = Array.isArray(foreground?.argv) ? foreground.argv : [];
  if (argv.some((part) => LAUNCH_SCRIPT.test(String(part)))) return "launch";
  const base = basename(String(argv[0] ?? ""));
  if (AGENT_BINARIES.has(base)) return "agent";
  if (SHELL_BASES.has(base)) return argv.length <= 1 ? "bare-shell" : "launch";
  return "blocked";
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
  const cleaned = String(label)
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");
  return (cleaned || "chain-place").slice(0, 32);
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

function providerForAgent(agent) {
  return Object.keys(PROVIDER_AGENTS).find((provider) => PROVIDER_AGENTS[provider] === agent);
}

function writeLine(deps, line) {
  const write = deps.write ?? ((text) => process.stdout.write(`${text}\n`));
  write(line);
}

/**
 * Start the notice place and send its prompt.
 * hc starts the program where Kepler leaves an unread session.
 */
export async function openHcNotice({ kind, spec, stage, label, prompt, agent, deps = {} }) {
  const env = deps.env ?? process.env;
  let program;
  if (kind === "grill") {
    const slots = resolveProviderSlots("GRILL", env);
    const slot = slots[0];
    if (!slot) {
      const { missingProviderError } = await import("./launch-stage.mjs");
      throw missingProviderError("grill-with-spec");
    }
    program = buildAgentCommandInteractive(slot.agent, {
      provider: slot.provider,
      ...(slot.model ? { model: slot.model } : {}),
      ...(slot.effort ? { effort: slot.effort } : {}),
      pointers: prompt,
    });
  } else {
    program = buildAgentCommandInteractive(agent, {
      provider: providerForAgent(agent),
      pointers: prompt,
    });
  }
  const place = await openHcPlace({
    label,
    program,
    spec,
    stage: stage ?? (kind === "grill" ? "grill-with-spec" : "wake"),
    deps: { ...deps, env },
  });
  if (place.missingSpace) writeLine(deps, MISSING_SPACE_LINE);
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
    writeLine(deps, `open-grill-session: delivered ${label} into hc terminal ${existing.placeId}`);
    return { path: "hc", ...existing, spec, delivered: true };
  }
  if (existing?.foregroundKind === "bare-shell") {
    await freeBareShellHcPlace({ name: hcPlaceName(label), deps });
  }
  const opened = await openHcNotice({ kind: "grill", spec, label, prompt, deps });
  writeLine(deps, `open-grill-session: opened ${label} in hc terminal ${opened.placeId}`);
  return opened;
}

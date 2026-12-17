/**
 * host-hc.mjs — the hc peer of the Kepler adapter.
 *
 * The place keeps the hosting terminal as its parent and passes
 * `--outlive-parent`. It copies `herdr.space` from `hc get` of
 * `HC_TERMINAL_ID` and does not copy `herdr.tab`.
 */
import { spawn } from "node:child_process";
import { realpathSync } from "node:fs";
import { buildAgentCommand } from "./agent-commands.mjs";
import { PROVIDER_AGENTS, resolveEffort, resolveModel, resolveProviderSlots } from "./env-defaults.mjs";

export const MISSING_SPACE_LINE = "launch-stage: hosting terminal has no herdr.space label";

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
  return { placeId: match.address, terminalId: match.address, label };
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

/** Open a place. `program` is the argv after `--`. */
export async function openHcPlace({ label, program, deps = {} }) {
  const space = await hostingSpace(deps);
  const name = hcPlaceName(label);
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
  const started = await hcExec(argv, deps);
  if (started.status !== 0) {
    throw new Error(started.stderr.trim() || `hc run ${name} failed`);
  }
  const body = JSON.parse(started.stdout || "{}");
  const placeId = body.address;
  if (!placeId) throw new Error("hc run returned no address");
  return { placeId, terminalId: placeId, label, missingSpace: !space };
}

export async function hcSend(placeId, text, deps = {}) {
  const line = String(text).replace(/\n$/, "");
  const sent = await hcExec(["send", placeId, line], deps);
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
    program = buildAgentCommand(slot.agent, {
      provider: slot.provider,
      model: resolveModel("GRILL", env),
      effort: resolveEffort("GRILL", env),
      pointers: "",
    });
  } else {
    program = buildAgentCommand(agent, {
      provider: providerForAgent(agent),
      pointers: "",
    });
  }
  const place = await openHcPlace({ label, program, deps: { ...deps, env } });
  if (place.missingSpace) writeLine(deps, MISSING_SPACE_LINE);
  await hcSend(place.placeId, prompt, deps);
  return { path: "hc", ...place, spec, stage };
}

#!/usr/bin/env node
/**
 * preflight.mjs — report the environment the chain will run in, before the
 * first launch.
 *
 * Prints the detected multiplexer host and why, how a person reaches a place
 * there and how to operate the chain in this environment, every stage's
 * filled Provider slots and Agent binaries on PATH, the packs the chain calls
 * and their install commands, whether the chain files folder is writable,
 * whether the issue tracker read command works, and the per-stage permissions table
 * plus the Claude Code settings block. It exits non-zero and lists every
 * missing item when anything is missing.
 *
 * It makes no model call, starts no Agent, and executes no Agent binary: an
 * Agent binary is only looked up on PATH.
 *
 * Usage:
 *   node <skill-dir>/scripts/preflight.mjs [spec]
 */
import { spawnSync } from "node:child_process";
import {
  accessSync,
  constants,
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmdirSync,
  rmSync,
  statSync,
} from "node:fs";
import { homedir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { AGENT_COMMANDS } from "./agent-commands.mjs";
import { chainFilesDir } from "./chain-files.mjs";
import { DEFAULTS, resolveProviderSlots } from "./env-defaults.mjs";
import { resolveHost } from "./host-registry.mjs";
import { renderClaudeCodeSettings, renderPermissionsTable } from "./permissions.mjs";

export const SKILLS_INSTALL_FLAGS = "-g -a <agent> -s '*' -y";

export const CHAIN_PACKS = Object.freeze([
  Object.freeze({
    id: "skillbook",
    label: "skillbook pack (own chain skills and agent steps)",
    source: "dyegolara/skillbook",
    skills: Object.freeze([
      "grill-with-spec",
      "untangle-with-spec",
      "dev-flow",
      "code-review-loop",
      "create-pr",
      "babysit-pr",
      "handoff-step",
      "to-tickets-step",
      "to-spec-step",
      "grill-with-docs-step",
    ]),
    installCommand: `npx skills@latest add dyegolara/skillbook ${SKILLS_INSTALL_FLAGS}`,
  }),
  Object.freeze({
    id: "mattpocock",
    label: "Matt Pocock pack",
    source: "mattpocock/skills",
    skills: Object.freeze([
      "grill-with-docs",
      "grilling",
      "domain-modeling",
      "to-spec",
      "to-tickets",
      "handoff",
      "implement-spec",
      "tdd",
      "code-review",
      "pr",
    ]),
    installCommand: `npx skills@latest add mattpocock/skills ${SKILLS_INSTALL_FLAGS}`,
  }),
  Object.freeze({
    id: "caldoai",
    label: "caldoai/skills",
    source: "caldoai/skills",
    skills: Object.freeze(["untangle-codebase"]),
    installCommand: `npx skills@latest add caldoai/skills ${SKILLS_INSTALL_FLAGS}`,
  }),
]);

export const STAGE_LABELS = Object.freeze({
  GRILL: "GRILL (grill-with-spec, untangle-with-spec)",
  DEV_FLOW: "DEV_FLOW (dev-flow)",
  IMPLEMENT_SPEC: "IMPLEMENT_SPEC (implement-spec)",
  CODE_REVIEW_LOOP: "CODE_REVIEW_LOOP (code-review-loop)",
  CREATE_PR: "CREATE_PR (create-pr)",
  BABYSIT_PR: "BABYSIT_PR (babysit-pr)",
});

/** The binary's full path on PATH when it is an executable file, or null. Does not run it. */
export function findExecutableOnPath(binary, env = process.env, cwd = process.cwd()) {
  const pathValue = String(env?.PATH ?? "");
  for (const dir of pathValue.split(delimiter)) {
    const base = dir === "" ? cwd : dir;
    const candidate = join(base, binary);
    try {
      if (!statSync(candidate).isFile()) continue;
      accessSync(candidate, constants.X_OK);
      return candidate;
    } catch {
      // Not this directory.
    }
  }
  return null;
}

function skillInstalled(home, name) {
  return [
    join(home, ".claude", "skills", name, "SKILL.md"),
    join(home, ".agents", "skills", name, "SKILL.md"),
  ].some((path) => existsSync(path));
}

/** The three packs and whether their skills are installed under HOME. */
export function checkPacks(env = process.env, home = env?.HOME || homedir()) {
  return CHAIN_PACKS.map((pack) => {
    const missingSkills = pack.skills.filter((skill) => !skillInstalled(home, skill));
    return { ...pack, installed: missingSkills.length === 0, missingSkills };
  });
}

function removeEmptyDirs(hadDir, hadParent, dir, parent) {
  if (hadDir) return;
  try {
    rmdirSync(dir);
  } catch {
    // Not empty or already gone.
  }
  if (!hadParent) {
    try {
      rmdirSync(parent);
    } catch {
      // Not empty or already gone.
    }
  }
}

/** Create, write and remove a safe probe in the chain files folder. */
export function probeChainFilesDir(worktreePath) {
  const dir = chainFilesDir(worktreePath);
  const parent = dirname(dir);
  const hadDir = existsSync(dir);
  const hadParent = existsSync(parent);
  try {
    mkdirSync(dir, { recursive: true });
    const probe = mkdtempSync(join(dir, ".preflight-"));
    rmSync(probe, { recursive: true, force: true });
    removeEmptyDirs(hadDir, hadParent, dir, parent);
    return { dir, writable: true, error: null };
  } catch (error) {
    removeEmptyDirs(hadDir, hadParent, dir, parent);
    return { dir, writable: false, error: error.message };
  }
}

function firstLine(text) {
  return String(text ?? "").trim().split(/\r?\n/)[0] ?? "";
}

const TRACKER_COMMAND = ["issue", "list", "--limit", "1", "--json", "number"];

/** Check the issue tracker with the read-only issue-list command the stages use. */
export function checkIssueTracker({ env = process.env, cwd = process.cwd() } = {}) {
  const command = `gh ${TRACKER_COMMAND.join(" ")}`;
  let ran;
  try {
    ran = spawnSync("gh", TRACKER_COMMAND, { cwd, env, encoding: "utf8", timeout: 15000 });
  } catch (error) {
    return { ok: false, reason: error.message };
  }
  if (ran.error) {
    const reason = ran.error.code === "ENOENT" ? "gh CLI not found on PATH" : ran.error.message;
    return { ok: false, reason };
  }
  if (ran.status !== 0) {
    const detail = firstLine(ran.stderr) || firstLine(ran.stdout);
    return {
      ok: false,
      reason: `${command} exited ${ran.status}${detail ? `: ${detail}` : ""}`,
    };
  }
  let issues;
  try {
    issues = JSON.parse(ran.stdout);
  } catch {
    issues = null;
  }
  if (!Array.isArray(issues)) {
    const detail = firstLine(ran.stdout);
    return {
      ok: false,
      reason: `${command} returned unusable output${detail ? `: ${detail}` : " (empty)"}`,
    };
  }
  return { ok: true, command, count: issues.length };
}

function evaluateStages(env) {
  return Object.keys(DEFAULTS.stages).map((stage) => {
    try {
      return { stage, slots: resolveProviderSlots(stage, env), error: null };
    } catch (error) {
      return { stage, slots: [], error: error.message };
    }
  });
}

function stageSlotLines(row) {
  const label = STAGE_LABELS[row.stage] ?? row.stage;
  if (row.error) return [`${label}: ERROR: ${row.error}`];
  if (row.slots.length === 0) {
    return [
      `${label}:`,
      "  MISSING Provider order — set DEV_ENV_PROVIDER, DEV_ENV_PROVIDER_FALLBACK_1 or DEV_ENV_PROVIDER_FALLBACK_2",
    ];
  }
  const lines = [`${label}:`];
  for (const slot of row.renderedSlots) {
    const binary = slot.binaryPath ?? `${slot.binary} (MISSING on PATH)`;
    lines.push(
      `  slot ${slot.key} (${slot.providerVar}): provider=${slot.provider} agent=${slot.agent} binary=${binary}`
    );
    lines.push(`    model: ${slot.modelVar}=${slot.model ?? "(unset; Agent default)"}`);
    lines.push(`    effort: ${slot.effortVar}=${slot.effort ?? "(unset; Agent default)"}`);
    if (slot.problem) lines.push(`    problem: ${slot.problem}`);
  }
  return lines;
}

/**
 * Run all checks and return the lines and the full missing list. Pure except
 * for the chain-files write probe (which cleans up), host detection probes
 * and the read-only issue tracker command.
 */
export async function runPreflight({ spec, deps = {} } = {}) {
  const env = deps.env ?? process.env;
  const worktreePath = deps.worktreePath ?? process.cwd();
  const home = deps.home ?? env?.HOME ?? homedir();
  const missingOrders = [];
  const providerProblems = [];
  const binaryIssues = new Map();
  const stageRows = [];

  for (const check of evaluateStages(env)) {
    const row = { ...check, renderedSlots: [] };
    if (check.error) {
      providerProblems.push(`stage ${check.stage}: ${check.error}`);
    } else if (check.slots.length === 0) {
      missingOrders.push(
        `no provider slot is filled for ${STAGE_LABELS[check.stage] ?? check.stage} — set DEV_ENV_PROVIDER, DEV_ENV_PROVIDER_FALLBACK_1 or DEV_ENV_PROVIDER_FALLBACK_2`
      );
    } else {
      for (const slot of check.slots) {
        if (slot.problem) {
          providerProblems.push(`stage ${check.stage} slot ${slot.providerVar}: ${slot.problem}`);
        }
        const binary = AGENT_COMMANDS[slot.agent]?.binary ?? slot.agent;
        const binaryPath = findExecutableOnPath(binary, env, worktreePath);
        row.renderedSlots.push({ ...slot, binary, binaryPath });
        if (!binaryPath) {
          if (!binaryIssues.has(binary)) {
            binaryIssues.set(binary, {
              binary,
              agent: slot.agent,
              provider: slot.provider,
              stages: [],
            });
          }
          binaryIssues.get(binary).stages.push(check.stage);
        }
      }
    }
    stageRows.push(row);
  }

  const missing = [...missingOrders, ...providerProblems];
  let hostSelection = null;
  let hostError = null;
  try {
    hostSelection = await resolveHost({ ...deps, env });
  } catch (error) {
    hostError = error;
    missing.push(`host: ${error.message}`);
  }
  let reach = "unavailable until the host selection error is fixed";
  let operate = reach;
  if (hostSelection) {
    const context = { spec, env, deps, worktreePath };
    reach = (await hostSelection.host.reachGuidance?.(context)) ?? "The host supplied no reach guidance.";
    operate =
      (await hostSelection.host.operateGuidance?.(context)) ?? "The host supplied no operation guidance.";
  }
  for (const issue of binaryIssues.values()) {
    missing.push(
      `Agent binary "${issue.binary}" for ${issue.agent} (${issue.provider}) is not on PATH — needed by ${issue.stages.join(", ")}`
    );
  }
  const packs = checkPacks(env, home);
  for (const pack of packs) {
    if (!pack.installed) {
      missing.push(
        `pack ${pack.source} is not installed — missing skills: ${pack.missingSkills.join(", ")}`
      );
    }
  }
  const chainFolder = probeChainFilesDir(worktreePath);
  if (!chainFolder.writable) {
    missing.push(
      `chain files folder is not writable: ${chainFolder.dir} (${chainFolder.error})`
    );
  }
  const tracker = checkIssueTracker({ env, cwd: worktreePath });
  if (!tracker.ok) missing.push(`issue tracker: ${tracker.reason}`);

  const lines = [
    "== software-factory preflight ==",
    `worktree: ${worktreePath}`,
    "",
    "-- host:",
    `host: ${hostSelection?.host?.name ?? "unavailable"}`,
    `reason: ${hostSelection?.reason ?? hostError?.message ?? "unknown"}`,
    `reach: ${reach}`,
    `operate: ${operate}`,
    "",
    "-- Provider slots and Agent binaries:",
    ...stageRows.flatMap(stageSlotLines),
    "",
    "-- packs:",
    ...packs.map((pack) =>
      pack.installed
        ? `- ${pack.label} (${pack.source}): installed (${pack.skills.length}/${pack.skills.length})`
        : `- ${pack.label} (${pack.source}): MISSING (${pack.missingSkills.length} missing: ${pack.missingSkills.join(", ")})`
    ),
    "install commands (replace <agent> with the skills CLI agent id):",
    ...packs.map((pack) => `  ${pack.installCommand}`),
    "",
    "-- chain files:",
    `folder: ${chainFolder.dir}`,
    `writable: ${chainFolder.writable ? "yes" : `no (${chainFolder.error})`}`,
    "",
    "-- issue tracker (gh):",
    `gh: ${tracker.ok ? `working — ${tracker.command} returned ${tracker.count} issue(s)` : `MISSING — ${tracker.reason}`}`,
    "",
    "-- permissions (headless Agent permissions cannot be checked by preflight; generated from permissions.mjs):",
    ...renderPermissionsTable().split("\n"),
    "",
    "-- Claude Code settings (Claude Code only; generated from the same permissions source):",
    "```json",
    ...renderClaudeCodeSettings().split("\n"),
    "```",
    "",
    ...(missing.length === 0 ? ["-- missing: none"] : ["-- missing:", ...missing.map((entry) => `- ${entry}`)]),
  ];
  return { lines, missing, host: hostSelection?.host?.name ?? null, reason: hostSelection?.reason ?? hostError?.message ?? null };
}

export async function main(argv = process.argv.slice(2), deps = {}) {
  const [spec] = argv;
  if (spec !== undefined && !/^\d+$/.test(String(spec))) {
    throw new Error("usage: preflight.mjs [spec]");
  }
  const result = await runPreflight({ spec, deps });
  const write = deps.write ?? ((line) => process.stdout.write(`${line}\n`));
  for (const line of result.lines) write(line);
  process.exitCode = result.missing.length === 0 ? 0 : 1;
  return result;
}

if (
  process.argv[1] &&
  realpathSync(fileURLToPath(import.meta.url)) === realpathSync(process.argv[1])
) {
  main().catch((error) => {
    console.error(`preflight: ${error.message}`);
    process.exitCode = 1;
  });
}

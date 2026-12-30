#!/usr/bin/env node
/**
 * stage-ending.mjs — the stage ending record under .scratch/software-factory/
 *
 * A launched stage attempt leaves its ending here through the helper it ends
 * through. The retry wrapper checks the record for the current attempt only
 * (ADR-0033); a helper run outside a launched stage writes none.
 *
 * Usage:
 *   node stage-ending.mjs check --worktree <path> --spec <n> --stage <stage> --attempt <id>
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { specNumber } from "./chain-wrapper.mjs";
import { chainFilesRelPath } from "./chain-files.mjs";

/**
 * The environment a launched stage attempt carries: the shared worktree and
 * its spec, stage and per-attempt identity. The wrapper exports these for the
 * stage program; helpers that end the stage read them.
 */
export const STAGE_ENDING_ENV = Object.freeze({
  spec: "SKILLBOOK_CHAIN_SPEC",
  stage: "SKILLBOOK_CHAIN_STAGE",
  attempt: "SKILLBOOK_CHAIN_ATTEMPT",
  worktree: "SKILLBOOK_CHAIN_WORKTREE",
});

/** The stage ending record's path relative to the shared worktree. */
export function stageEndingRelPath(spec) {
  return chainFilesRelPath(`stage-ending-${specNumber(spec)}.json`);
}

/** The stage ending record file of the shared worktree for one spec. */
export function stageEndingPath(worktreePath, spec) {
  return join(worktreePath, stageEndingRelPath(spec));
}

/** The running stage attempt identity from the environment, or null outside a stage. */
export function attemptIdentityFromEnv(env = process.env) {
  const spec = String(env?.[STAGE_ENDING_ENV.spec] ?? "").trim();
  const stage = String(env?.[STAGE_ENDING_ENV.stage] ?? "").trim();
  const attempt = String(env?.[STAGE_ENDING_ENV.attempt] ?? "").trim();
  if (!spec || !stage || !attempt) return null;
  try {
    specNumber(spec);
  } catch {
    return null;
  }
  const worktree = String(env?.[STAGE_ENDING_ENV.worktree] ?? "").trim();
  return { spec, stage, attempt, ...(worktree ? { worktreePath: worktree } : {}) };
}

/**
 * Write the stage ending record for one attempt. `ending` names the helper
 * route that ended the stage (`next-stage` here; pause and done later).
 */
export function writeStageEnding({
  worktreePath,
  spec,
  stage,
  attempt,
  ending = "next-stage",
  ...details
}) {
  if (!worktreePath || !spec || !stage || !attempt) {
    throw new Error("writeStageEnding requires worktreePath, spec, stage and attempt");
  }
  const number = specNumber(spec);
  const path = stageEndingPath(worktreePath, number);
  const body = {
    spec: String(number),
    stage: String(stage),
    attempt: String(attempt),
    ending: String(ending),
    at: new Date().toISOString(),
    ...details,
  };
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(body, null, 2)}\n`, "utf8");
  return path;
}

/**
 * Write the stage ending for the running attempt read from `env`. A helper
 * run outside a launched stage has no attempt identity and writes no record.
 */
export function writeStageEndingForEnv({ env = process.env, worktreePath, ending = "next-stage", ...details } = {}) {
  const identity = attemptIdentityFromEnv(env);
  if (!identity) return null;
  const target = identity.worktreePath ?? worktreePath;
  if (!target) return null;
  return writeStageEnding({ ...identity, worktreePath: target, ending, ...details });
}

/** Whether the record on disk belongs to this exact spec, stage and attempt. */
export function hasStageEnding({ worktreePath, spec, stage, attempt }) {
  let body;
  try {
    body = JSON.parse(readFileSync(stageEndingPath(worktreePath, spec), "utf8"));
  } catch {
    return false;
  }
  return (
    body !== null &&
    typeof body === "object" &&
    String(body.spec) === String(spec) &&
    body.stage === stage &&
    body.attempt === attempt
  );
}

function parseFlag(argv, name) {
  const index = argv.indexOf(name);
  if (index === -1) return undefined;
  const value = argv[index + 1];
  if (value === undefined || value.startsWith("--")) return "";
  return value;
}

export function main(argv = process.argv.slice(2)) {
  const command = argv[0];
  if (command !== "check") {
    throw new Error("usage: stage-ending.mjs check --worktree <path> --spec <n> --stage <stage> --attempt <id>");
  }
  const worktreePath = parseFlag(argv, "--worktree");
  const spec = parseFlag(argv, "--spec");
  const stage = parseFlag(argv, "--stage");
  const attempt = parseFlag(argv, "--attempt");
  if (!worktreePath || !spec || !stage || !attempt) {
    throw new Error("check requires --worktree, --spec, --stage, and --attempt");
  }
  process.exitCode = hasStageEnding({ worktreePath, spec, stage, attempt }) ? 0 : 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    main();
  } catch (error) {
    process.stderr.write(`${error.message}\n`);
    process.exit(1);
  }
}

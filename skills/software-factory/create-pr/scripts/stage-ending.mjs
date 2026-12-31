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
 *   node stage-ending.mjs write --ending <ending>
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { chainFilesRelPath } from "./chain-files.mjs";
import { parseFlag, runCli } from "./cli.mjs";
import { specNumber } from "./spec-number.mjs";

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

/** The three ending values a stage ending record may carry. */
export const STAGE_ENDINGS = Object.freeze(["next-stage", "pause", "done"]);

function isStageEnding(value) {
  return STAGE_ENDINGS.includes(value);
}

/** Validate one ending against `STAGE_ENDINGS`, throwing `message`, and return it. */
function requireStageEnding(ending, message) {
  if (!isStageEnding(ending)) throw new Error(message);
  return ending;
}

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
 * The environment variables a launched attempt identity exports to its stage
 * program. The identity is `{ worktreePath, spec, stage, attempt }`.
 */
export function stageEndingEnvironment(identity) {
  const { worktreePath, spec, stage, attempt } = identity ?? {};
  if (!worktreePath || !spec || !stage || !attempt) {
    throw new Error("stage ending identity requires worktreePath, spec, stage and attempt");
  }
  return {
    [STAGE_ENDING_ENV.spec]: specNumber(spec),
    [STAGE_ENDING_ENV.stage]: String(stage),
    [STAGE_ENDING_ENV.attempt]: String(attempt),
    [STAGE_ENDING_ENV.worktree]: String(worktreePath),
  };
}

/**
 * Write the stage ending record for one attempt identity
 * `{ worktreePath, spec, stage, attempt }`. `ending` names the helper route
 * that ended the stage and must be one of `STAGE_ENDINGS`.
 */
export function writeStageEnding(identity, { ending, ...details } = {}) {
  const { worktreePath, spec, stage, attempt } = identity ?? {};
  if (!worktreePath || !spec || !stage || !attempt) {
    throw new Error("writeStageEnding requires worktreePath, spec, stage and attempt");
  }
  requireStageEnding(
    ending,
    `writeStageEnding requires ending to be one of: ${STAGE_ENDINGS.join(", ")}`
  );
  const number = specNumber(spec);
  const path = stageEndingPath(worktreePath, number);
  const body = {
    ...details,
    spec: String(number),
    stage: String(stage),
    attempt: String(attempt),
    ending,
    at: new Date().toISOString(),
  };
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(body, null, 2)}\n`, "utf8");
  return path;
}

/**
 * Write the stage ending for the running attempt read from `env`. The
 * environment identity's worktree wins when `SKILLBOOK_CHAIN_WORKTREE` is set;
 * `fallbackWorktreePath` is used only when the identity carries none. A helper
 * run outside a launched stage has no attempt identity and writes no record.
 */
export function writeStageEndingForEnv({
  env = process.env,
  fallbackWorktreePath,
  ending,
  ...details
} = {}) {
  const identity = attemptIdentityFromEnv(env);
  if (!identity) return null;
  const target = identity.worktreePath ?? fallbackWorktreePath;
  if (!target) return null;
  return writeStageEnding({ ...identity, worktreePath: target }, { ending, ...details });
}

/** The stage ending record on disk for one spec, or null when unreadable. */
export function readStageEnding(worktreePath, spec) {
  try {
    const body = JSON.parse(readFileSync(stageEndingPath(worktreePath, spec), "utf8"));
    return body !== null && typeof body === "object" && !Array.isArray(body) ? body : null;
  } catch {
    return null;
  }
}

/** Whether the record on disk belongs to this exact attempt identity and carries a valid ending. */
export function hasStageEnding(identity) {
  const { worktreePath, spec, stage, attempt } = identity ?? {};
  const body = readStageEnding(worktreePath, spec);
  return (
    body !== null &&
    String(body.spec) === String(spec) &&
    body.stage === stage &&
    body.attempt === attempt &&
    isStageEnding(body.ending)
  );
}

export function main(argv = process.argv.slice(2)) {
  const command = argv[0];
  if (command === "write") {
    const ending = parseFlag(argv, "--ending");
    if (!ending) throw new Error("write requires --ending");
    requireStageEnding(ending, `write requires --ending to be one of: ${STAGE_ENDINGS.join(", ")}`);
    writeStageEndingForEnv({ ending });
    return;
  }
  if (command !== "check") {
    throw new Error(
      "usage: stage-ending.mjs check --worktree <path> --spec <n> --stage <stage> --attempt <id> | write --ending <ending>"
    );
  }
  const identity = {
    worktreePath: parseFlag(argv, "--worktree"),
    spec: parseFlag(argv, "--spec"),
    stage: parseFlag(argv, "--stage"),
    attempt: parseFlag(argv, "--attempt"),
  };
  if (!identity.worktreePath || !identity.spec || !identity.stage || !identity.attempt) {
    throw new Error("check requires --worktree, --spec, --stage, and --attempt");
  }
  process.exitCode = hasStageEnding(identity) ? 0 : 1;
}

runCli(import.meta.url, main);

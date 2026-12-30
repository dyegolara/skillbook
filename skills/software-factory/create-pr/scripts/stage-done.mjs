#!/usr/bin/env node
/**
 * stage-done.mjs — the last chain stage declares itself done.
 *
 * Reads the launched stage attempt's identity from the environment and writes
 * that attempt's stage ending record. Run outside a launched stage there is no
 * attempt identity and no record is written.
 *
 * Usage:
 *   node stage-done.mjs
 */
import { pathToFileURL } from "node:url";
import { writeStageEndingForEnv } from "./stage-ending.mjs";

export function markStageDone({ env = process.env, worktreePath = process.cwd() } = {}) {
  return writeStageEndingForEnv({ env, worktreePath, ending: "done" });
}

export function main(argv = process.argv.slice(2), deps = {}) {
  if (argv.length > 0) throw new Error("usage: stage-done.mjs");
  return markStageDone(deps);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    main();
  } catch (error) {
    process.stderr.write(`${error.message}\n`);
    process.exit(1);
  }
}

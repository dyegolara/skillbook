/**
 * chain-files.mjs — the one definition of where the chain keeps its own files.
 *
 * The launch script and the none multiplexer host's stage logs live under
 * `.scratch/software-factory/` of the shared worktree, not the OS temp
 * directory (spec #444 decision 20). The stalled marker uses the same folder.
 */
import { join } from "node:path";

/** A path inside the chain files folder, relative to the shared worktree. */
export function chainFilesRelPath(...segments) {
  return join(".scratch", "software-factory", ...segments);
}

/** The chain files folder of the shared worktree. */
export function chainFilesDir(worktreePath) {
  return join(worktreePath, chainFilesRelPath());
}

/**
 * stage_ending_env.mjs — the stage-ending identity environment for tests.
 *
 * Tests build the four identity variables through the shared
 * `stageEndingEnvironment` helper, so a change to the identity shape touches
 * one helper.
 */
import { stageEndingEnvironment } from "../scripts/stage-ending.mjs";

/** The four stage-ending identity variables for `{ worktree, spec, stage, attempt }`. */
export function stageEndingEnv({ worktree, spec, stage, attempt }) {
  return stageEndingEnvironment({ worktreePath: worktree, spec, stage, attempt });
}

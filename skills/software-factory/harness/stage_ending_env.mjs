/**
 * stage_ending_env.mjs — the stage-ending identity environment for tests.
 *
 * Tests build the four identity variables from the shared `STAGE_ENDING_ENV`
 * names here, so a change to the identity shape touches one helper.
 */
import { STAGE_ENDING_ENV } from "../scripts/stage-ending.mjs";

/** The four stage-ending identity variables for `{ worktree, spec, stage, attempt }`. */
export function stageEndingEnv({ worktree, spec, stage, attempt }) {
  return {
    [STAGE_ENDING_ENV.spec]: spec,
    [STAGE_ENDING_ENV.stage]: stage,
    [STAGE_ENDING_ENV.attempt]: attempt,
    [STAGE_ENDING_ENV.worktree]: worktree,
  };
}

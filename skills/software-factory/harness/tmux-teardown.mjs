/**
 * tmux-teardown.mjs — stop a throwaway tmux server the same way in every test
 * and integration scenario.
 */
import { rmSync } from "node:fs";
import { tmuxExec } from "../scripts/host-tmux.mjs";
import { waitForProcessesUnder } from "./isolated_env.mjs";

/**
 * Kill the throwaway tmux server for `env`, wait for processes under `root` to
 * exit, then remove `root`. A server that is already gone is tolerated.
 */
export async function stopTmuxServer(root, env) {
  await tmuxExec(["kill-server"], { env }).catch(() => {});
  await waitForProcessesUnder(root);
  rmSync(root, { recursive: true, force: true });
}

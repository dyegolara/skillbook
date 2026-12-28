/**
 * host-none.mjs — the place ADR-0022 uses when no multiplexer is hosting
 * this conversation. The same wrapper runs detached, so the 60 second clock
 * still steps slots. This conversation says the log path.
 */
import { openSync, readFileSync, writeFileSync } from "node:fs";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { confirmStarted } from "./host-place.mjs";

export async function launchOnNone({ stage, spec, pointers, deps = {} }) {
  const { agentEnvironment, stageLabel, stageSentinel, writeLaunchScript } = await import("./launch-stage.mjs");
  const env = deps.env ?? process.env;
  const worktreePath = deps.worktreePath ?? process.cwd();
  const label = stageLabel(spec, stage);
  const spawnImpl = deps.spawnImpl ?? (await import("node:child_process")).spawn;
  const dir = mkdtempSync(join(tmpdir(), "skillbook-none-"));
  const logPath = join(dir, "stage.log");
  writeFileSync(logPath, "");
  const sentinel = stageSentinel(spec, stage);

  const openPlace = async () => ({ placeId: logPath, logPath, terminalId: logPath });
  const inject = async () => {
    const scriptPath = writeLaunchScript(stage, spec, pointers, worktreePath, env, {
      workBegunSeconds: deps.workBegunSeconds,
    });
    const fd = openSync(logPath, "a");
    let child;
    try {
      child = spawnImpl("bash", [scriptPath], {
        detached: true,
        stdio: ["ignore", fd, fd],
        env: agentEnvironment(env),
        logPath,
      });
    } catch (error) {
      throw new Error(`this conversation could not start the next assistant: ${error.message}`);
    }
    child?.unref?.();
  };

  const place = await openPlace();
  await inject();
  const current = await confirmStarted({
    place,
    sentinel,
    sleepImpl: deps.sleepImpl,
    readPlaceText: async (currentPlace) => readFileSync(currentPlace.logPath, "utf8"),
    close: async () => {},
    openPlace,
    inject,
  });
  return { path: "none", label, log: current.logPath, terminalId: current.logPath };
}

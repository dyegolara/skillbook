/**
 * hc_lab.mjs — a throwaway hc core from the binary in HC_LAB_BIN (ADR-0029).
 * The core runs in a throwaway HOME with its own HC_SESSION and none of the
 * variables that point at the operator's core. `stop` stops that core, kills
 * every process that still names the home in its argv or environment (a core
 * that did not stop, or one a timed-out start left), then removes the home, on
 * failure too. A call still running after `timeoutMs` is killed.
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HC_OUTSIDE_VARS, killProcessesUnder } from "../harness/isolated_env.mjs";
import { throwawayHcHome } from "./mux_hosts.mjs";

const HC_TIMEOUT_MS = 60_000;

/**
 * @param {string} bin the hc binary
 * @param {{ env?: Object, timeoutMs?: number }} [options] `env`: extra variables for the core, and so for
 *   every place it opens (the stub agent's `PATH` travels this way)
 * @returns {{ env: Object, worktreePath: string, hostAddress: string, hc: (argv: string[]) => Object, stop: () => void }}
 */
export function startThrowawayHc(bin, { env: extra = {}, timeoutMs = HC_TIMEOUT_MS } = {}) {
  const home = throwawayHcHome();
  const { root } = home;
  const hcDir = join(root, "hc-bin");
  mkdirSync(hcDir);
  symlinkSync(bin, join(hcDir, "hc"));
  const worktreePath = join(root, "worktree");
  mkdirSync(worktreePath);
  const env = home.isolate({ ...process.env, ...extra, PATH: `${hcDir}:${extra.PATH ?? process.env.PATH}` });
  for (const name of HC_OUTSIDE_VARS.filter((name) => name !== "HC_SESSION")) {
    assert.equal(env[name], undefined, `${name} must not reach the throwaway core`);
  }
  const run = (argv, cwd) =>
    spawnSync(join(hcDir, "hc"), argv, { env, cwd, encoding: "utf8", timeout: timeoutMs, killSignal: "SIGKILL" });
  const timedOut = (ran) => ran.error?.code === "ETIMEDOUT";
  const hc = (argv) => {
    const out = run(argv, root);
    assert.ok(!timedOut(out), `hc ${argv[0]}: timed out after ${timeoutMs} ms`);
    assert.equal(out.status, 0, `hc ${argv[0]}: ${out.stderr}`);
    return out.stdout.trim() ? JSON.parse(out.stdout) : {};
  };
  const stop = () => {
    // A started core outlives the test unless stopped; end it before the dir goes.
    // Reported, not thrown: the home still goes, and a start that failed keeps its own error.
    if (existsSync(home.socket) && timedOut(run(["server", "stop", "--json"], tmpdir()))) {
      console.error(`hc server stop: timed out after ${timeoutMs} ms`);
    }
    killProcessesUnder(root);
    rmSync(root, { recursive: true, force: true });
  };
  try {
    // Explicit start: the core and its terminals take this env (stub agent on PATH).
    const core = hc(["server", "start", "--json"]);
    assert.ok(existsSync(home.socket), "the core listens inside the throwaway home");
    assert.equal(core.live, 0, "a fresh core, not one with live terminals");
    assert.equal(core.finished, 0);
    // The host terminal the chain runs in: detection and the space copy read it.
    const host = hc(["run", "--bg", "--json", "--name", "probe-host", "--label", "herdr.space=probe", "--", "bash"]);
    return { env, worktreePath, hostAddress: host.address, hc, stop };
  } catch (error) {
    stop();
    throw error;
  }
}

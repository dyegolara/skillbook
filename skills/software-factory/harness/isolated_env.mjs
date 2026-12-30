/**
 * isolated_env.mjs — the one way the harness, the integration suite, and the
 * script tests build a child process's environment.
 *
 * A stage that fails runs the wake helper, and that helper finds its
 * multiplexer host from the environment: `HC_TERMINAL_ID` names a live hc
 * core, `HOME` the installed Kepler's data directory (Node falls back to the
 * login home when `HOME` is unset). An environment that skips `isolateEnv` can
 * open a place on the operator's multiplexer host and start a real agent
 * there.
 */
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * Inherited variables that would point hc or tmux at a core/server outside the
 * throwaway home: an explicit socket, the hosting terminal and its socket, a
 * session, the tmux session and socket dir, and the runtime and bus dirs a
 * systemd user start reads.
 */
export const HC_OUTSIDE_VARS = Object.freeze([
  "HC_SOCKET",
  "HC_SESSION",
  "HC_SCOPE",
  "HC_TERMINAL_ID",
  "HC_TERMINAL_SOCKET",
  "TMUX",
  "TMUX_PANE",
  "TMUX_TMPDIR",
  "XDG_RUNTIME_DIR",
  "DBUS_SESSION_BUS_ADDRESS",
]);

/**
 * Pids, other than this one, whose argv or environment names `root`: the Linux
 * /proc scan plus the `pgrep -f` fallback for a system with no readable /proc.
 */
export function processesUnder(root) {
  let entries = [];
  try {
    entries = readdirSync("/proc").filter((name) => /^\d+$/.test(name) && Number(name) !== process.pid);
  } catch {}
  const fromProc = entries.filter((pid) => {
    try {
      return ["cmdline", "environ"].some((file) => readFileSync(`/proc/${pid}/${file}`, "latin1").includes(root));
    } catch {
      return false;
    }
  });
  const listed = spawnSync("pgrep", ["-f", root], { env: isolateEnv(process.env), encoding: "utf8" }).stdout ?? "";
  const pids = new Set([...fromProc, ...listed.split("\n")]);
  return [...pids].filter((pid) => pid && Number(pid) !== process.pid);
}

/**
 * Kill every process but this one that names the throwaway directory `root`,
 * until none is left. Synchronous, so an exit handler can run it. Detection is
 * `processesUnder`, including its `pgrep` fallback; `pkill` would also kill a
 * parent that names `root`, and this process is `pkill`'s parent.
 */
export function killProcessesUnder(root) {
  for (let round = 0; round < 10; round += 1) {
    const left = processesUnder(root);
    if (left.length === 0) break;
    for (const pid of left) {
      try {
        process.kill(Number(pid), "SIGKILL");
      } catch {}
    }
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
  }
}

/**
 * Wait until no process but this one names `root`, for at most `timeoutMs`.
 * Detection is `processesUnder`, the same path as `killProcessesUnder`. A
 * process still alive at the limit is killed with `killProcessesUnder`; the
 * wait then polls for at most `Math.max(timeoutMs, 1_000)` ms. A process that
 * survives that bound is left to the caller: this does not promise it is gone
 * when it returns. Async, so a teardown awaits it before removing the
 * directory. Processes that name another directory are left alone.
 */
export async function waitForProcessesUnder(root, { timeoutMs = 2_000, pollMs = 20 } = {}) {
  const pause = () => new Promise((resolve) => setTimeout(resolve, pollMs));
  const deadline = Date.now() + timeoutMs;
  while (processesUnder(root).length > 0 && Date.now() < deadline) await pause();
  if (processesUnder(root).length === 0) return;
  killProcessesUnder(root);
  const killDeadline = Date.now() + Math.max(timeoutMs, 1_000);
  while (processesUnder(root).length > 0 && Date.now() < killDeadline) await pause();
}

/**
 * Give this process, and every child it starts, a temp directory of its own.
 * When the process exits, passing, failing, on SIGINT or SIGTERM, or because
 * nobody reads its output any more, every process still running under that
 * directory is killed and the directory is removed. The suite's worktrees,
 * roots, stub roots, test handoffs, and the labs' roots all live under it, so
 * nothing needs its own cleanup.
 * Call it before the first temp file is made. The name is short because the
 * labs' Unix socket paths sit below it.
 */
export function ownTempRoot() {
  // A signal's default action ends the process without its `exit` event. The
  // handlers stay on, so a second signal cannot end the cleanup.
  process.on("SIGINT", () => process.exit(130));
  process.on("SIGTERM", () => process.exit(143));
  // An interrupted test runner exits first. The next write to its closed pipe
  // would end this process with code 7 and, again, no `exit` event.
  for (const stream of [process.stdout, process.stderr]) stream.on("error", () => process.exit(1));
  const root = mkdtempSync(join(tmpdir(), "mux-"));
  process.env.TMPDIR = root;
  process.once("exit", () => {
    killProcessesUnder(root);
    rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  });
  // The kill above runs with this process's home. Made now, not in that handler:
  // a removed `root` would fail it there. Its own removal runs after the handler.
  processHome();
}

/** `HOME` and the XDG dirs under `home`, created. The caller owns removing `home`. */
export function homeVars(home) {
  const vars = {
    HOME: home,
    XDG_CONFIG_HOME: join(home, ".config"),
    XDG_STATE_HOME: join(home, ".local", "state"),
    XDG_DATA_HOME: join(home, ".local", "share"),
  };
  for (const dir of Object.values(vars)) mkdirSync(dir, { recursive: true });
  return vars;
}

let sharedHome;

/** This process's throwaway home, created on first use and removed at exit. */
function processHome() {
  if (sharedHome === undefined) {
    sharedHome = mkdtempSync(join(tmpdir(), "skillbook-home-"));
    process.once("exit", () => rmSync(sharedHome, { recursive: true, force: true }));
  }
  return sharedHome;
}

/**
 * `base` without `HC_OUTSIDE_VARS` and with a throwaway home laid over it. A
 * `base` that names no `TMPDIR` gets this process's.
 * Lay a child's own variables into `base` (`{ ...process.env, PATH }`); a
 * variable that names a fake or throwaway hc multiplexer host goes on the
 * result.
 *
 * @param {Object} base
 * @param {string} [home] a throwaway directory the caller owns; by default one shared by the process
 */
export function isolateEnv(base, home = processHome()) {
  const env = { TMPDIR: tmpdir(), ...base, ...homeVars(home) };
  for (const name of HC_OUTSIDE_VARS) delete env[name];
  return env;
}

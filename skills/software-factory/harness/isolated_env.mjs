/**
 * isolated_env.mjs — the one way the harness, the integration suite, and the
 * script tests build a child process's environment.
 *
 * A stage that fails runs the wake helper, and that helper finds its host from
 * the environment: `HC_TERMINAL_ID` names a live hc core, `HOME` the installed
 * Kepler's data directory (Node falls back to the login home when `HOME` is
 * unset). An environment that skips `isolateEnv` can open a place on the
 * operator's host and start a real agent there.
 */
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * Inherited variables that would point hc at a core outside the throwaway
 * home: an explicit socket, the hosting terminal and its socket, a session,
 * and the runtime and bus dirs a systemd user start reads.
 */
export const HC_OUTSIDE_VARS = Object.freeze([
  "HC_SOCKET",
  "HC_SESSION",
  "HC_SCOPE",
  "HC_TERMINAL_ID",
  "HC_TERMINAL_SOCKET",
  "XDG_RUNTIME_DIR",
  "DBUS_SESSION_BUS_ADDRESS",
]);

/**
 * Give this process, and every child it starts, a temp directory of its own,
 * removed when the process exits, passing or failing. Launch scripts, logs,
 * stub roots, and handoffs all land there, so nothing needs its own cleanup.
 * Call it before the first temp file is made. The name is short because the
 * labs' Unix socket paths sit below it.
 */
export function ownTempRoot() {
  const root = mkdtempSync(join(tmpdir(), "mux-"));
  process.env.TMPDIR = root;
  process.once("exit", () => rmSync(root, { recursive: true, force: true, maxRetries: 5 }));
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
 * variable that names a fake or throwaway hc host goes on the result.
 *
 * @param {Object} base
 * @param {string} [home] a throwaway directory the caller owns; by default one shared by the process
 */
export function isolateEnv(base, home = processHome()) {
  const env = { TMPDIR: tmpdir(), ...base, ...homeVars(home) };
  for (const name of HC_OUTSIDE_VARS) delete env[name];
  return env;
}

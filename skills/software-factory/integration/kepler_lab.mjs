/**
 * kepler_lab.mjs — a throwaway Kepler server from the tree in KEPLER_SERVER_ROOT
 * (ADR-0029). Data directory, HOME, and XDG directories live under one temp
 * root; `stop` kills the server and every process that names that root in its
 * argv or environment (the place runtimes and their shells' children outlive
 * the server), then removes the root.
 *
 * The agent adapters find each agent's home through its own variable and fall
 * back to the login home from the password database, not `HOME`: an adapter
 * left unpointed reads the operator's agent sessions and can write into
 * that home. Every agent-home variable the server honors points into the root.
 */
import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { sleep } from "../scripts/host-place.mjs";
import { requestJson } from "../scripts/host-kepler.mjs";

const READY_TIMEOUT_MS = 60_000;

/** The agent-home variables the server reads, one directory each under `home`. */
const AGENT_HOME_VARS = Object.freeze([
  "CLAUDE_CONFIG_DIR",
  "CODEX_HOME",
  "COPILOT_HOME",
  "CURSOR_CONFIG_DIR",
  "GEMINI_HOME",
  "GROK_HOME",
  "PI_CODING_AGENT_DIR",
]);

/** Pids whose argv or environment names `root` (Linux /proc; empty elsewhere). */
function processesUnder(root) {
  let entries;
  try {
    entries = readdirSync("/proc").filter((name) => /^\d+$/.test(name) && Number(name) !== process.pid);
  } catch {
    return [];
  }
  return entries.filter((pid) => {
    try {
      return ["cmdline", "environ"].some((file) => readFileSync(`/proc/${pid}/${file}`, "latin1").includes(root));
    } catch {
      return false;
    }
  });
}

/**
 * @param {string} serverRoot the lab tree
 * @param {{ env?: Object }} [options] extra variables for the server, and so for
 *   every place it opens (a flow passes the stub agent's `PATH` this way)
 * @returns {Promise<{ root: string, dataDir: string, ready: { host: string, port: number }, stop: () => Promise<void> }>}
 */
export async function startThrowawayKepler(serverRoot, { env = {} } = {}) {
  const root = mkdtempSync(join(tmpdir(), "skillbook-kepler-lab-"));
  const dataDir = join(root, "data");
  const home = join(root, "home");
  const agentHomes = Object.fromEntries(AGENT_HOME_VARS.map((name) => [name, join(home, "agents", name.toLowerCase())]));
  for (const dir of [
    home,
    join(home, ".config"),
    join(home, ".local", "state"),
    join(home, ".local", "share"),
    ...Object.values(agentHomes),
  ]) {
    mkdirSync(dir, { recursive: true });
  }
  // The server refuses an agent launch whose env names its install tree.
  const { KEPLER_SERVER_ROOT: _tree, ...inherited } = { ...process.env, ...env };
  const child = spawn(
    join(serverRoot, "bin/node"),
    [
      join(serverRoot, "server/index.js"),
      "--data-dir",
      dataDir,
      "--host",
      "127.0.0.1",
      "--port",
      "0",
      "--json-ready",
      "--isolated",
    ],
    {
      // The server unpacks its place runtime under $HOME; a throwaway HOME keeps
      // it out of the operator's home.
      env: {
        ...inherited,
        ...agentHomes,
        HOME: home,
        XDG_CONFIG_HOME: join(home, ".config"),
        XDG_STATE_HOME: join(home, ".local", "state"),
        XDG_DATA_HOME: join(home, ".local", "share"),
      },
      stdio: ["ignore", "pipe", "pipe"],
    }
  );
  child.stderr.on("data", () => {});
  const exited = new Promise((resolve) => child.once("exit", resolve));

  const stop = async () => {
    child.kill("SIGTERM");
    if ((await Promise.race([exited.then(() => true), sleep(5_000).then(() => false)])) === false) {
      child.kill("SIGKILL");
      await exited;
    }
    for (let round = 0; round < 10; round += 1) {
      spawnSync("pkill", ["-KILL", "-f", root]);
      const left = processesUnder(root);
      if (left.length === 0) break;
      for (const pid of left) {
        try {
          process.kill(Number(pid), "SIGKILL");
        } catch {}
      }
      await sleep(300);
    }
    rmSync(root, { recursive: true, force: true });
  };

  try {
    const ready = await new Promise((resolve, reject) => {
      const rl = createInterface({ input: child.stdout });
      const timer = setTimeout(() => reject(new Error("KEPLER_READY timeout")), READY_TIMEOUT_MS);
      exited.then((code) => reject(new Error(`server exited ${code} before KEPLER_READY`)));
      rl.on("line", (line) => {
        if (!line.startsWith("KEPLER_READY ")) return;
        clearTimeout(timer);
        rl.close();
        const { host, port } = JSON.parse(line.slice("KEPLER_READY ".length));
        resolve({ host, port });
      });
    });
    return { root, dataDir, ready, stop };
  } catch (error) {
    await stop();
    throw error;
  }
}

/**
 * Create a task on a fresh server: an empty data directory has none, so a
 * place needs one first (ADR-0028). Returns the id flags a launch takes and
 * the task's folder, which is the worktree its places run in.
 */
export async function createKeplerTask(apiBase, name) {
  const task = await requestJson(fetch, `${apiBase}/api/tasks`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ name, prompt: "", projectId: null, worktrees: [] }),
  });
  return { flags: { taskId: task.id, worktreeId: "", repoId: "" }, worktreePath: task.folderPath };
}

/** `POST /terminal/close` for one place; resolves the raw response. */
export function closeKeplerTerminal(apiBase, terminalId) {
  return fetch(`${apiBase}/terminal/close`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ terminalId }),
  });
}

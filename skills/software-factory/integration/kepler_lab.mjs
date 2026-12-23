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
 * The server also runs the agent CLIs it finds on `PATH`, for their version at
 * least, so stubs for all of them come first there.
 */
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { isolateEnv, killProcessesUnder } from "../harness/isolated_env.mjs";
import { writeExitStub, writeStubGrok } from "../harness/stub-grok.mjs";
import { sleep } from "../scripts/host-place.mjs";
import { requestJson } from "../scripts/host-kepler.mjs";

const READY_TIMEOUT_MS = 60_000;
const GIT_TIMEOUT_MS = 60_000;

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

/** The agent CLIs the server looks for on `PATH`, by binary name (0.28.0). */
export const AGENT_BINARIES = Object.freeze([
  "agy",
  "auggie",
  "claude",
  "codex",
  "copilot",
  "cursor-agent",
  "grok",
  "opencode",
  "pi",
]);

/** A directory with a stub for each of those: the suite's own `grok`, and one that fails for the rest. */
function writeAgentStubs(root) {
  for (const name of AGENT_BINARIES) writeExitStub(root, name);
  return writeStubGrok(root);
}

/**
 * @param {string} serverRoot the lab tree
 * @param {{ env?: Object }} [options] extra variables for the server, and so for
 *   every place it opens (a flow passes its stub `gh` and handoff path this way)
 * @returns {Promise<{ root: string, dataDir: string, ready: { host: string, port: number }, stop: () => Promise<void> }>}
 */
export async function startThrowawayKepler(serverRoot, { env = {} } = {}) {
  const root = mkdtempSync(join(tmpdir(), "kepler-"));
  const dataDir = join(root, "data");
  const home = join(root, "home");
  const agentHomes = Object.fromEntries(AGENT_HOME_VARS.map((name) => [name, join(home, "agents", name.toLowerCase())]));
  for (const dir of Object.values(agentHomes)) mkdirSync(dir, { recursive: true });
  // The server refuses an agent launch whose env names its install tree.
  const { KEPLER_SERVER_ROOT: _tree, ...inherited } = { ...process.env, ...env };
  const path = `${writeAgentStubs(root)}:${inherited.PATH}`;
  const node = join(serverRoot, "bin/node");
  let child;
  try {
    child = spawn(
      node,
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
        env: isolateEnv({ ...inherited, ...agentHomes, PATH: path }, home),
        stdio: ["ignore", "pipe", "pipe"],
      }
    );
    // A spawn that fails says so in an `error` event, or by throwing.
    if (child.pid === undefined) throw (await once(child, "error"))[0];
  } catch (error) {
    rmSync(root, { recursive: true, force: true });
    throw new Error(`cannot start the Kepler server: spawn ${node}: ${error.code ?? error.message}`);
  }
  child.stderr.on("data", () => {});
  const exited = new Promise((resolve) => child.once("exit", resolve));

  const stop = async () => {
    child.kill("SIGTERM");
    if ((await Promise.race([exited.then(() => true), sleep(5_000).then(() => false)])) === false) {
      child.kill("SIGKILL");
      await exited;
    }
    killProcessesUnder(root);
    rmSync(root, { recursive: true, force: true });
  };

  let timer;
  try {
    const ready = await new Promise((resolve, reject) => {
      const rl = createInterface({ input: child.stdout });
      timer = setTimeout(() => reject(new Error("KEPLER_READY timeout")), READY_TIMEOUT_MS);
      exited.then((code) => reject(new Error(`server exited ${code} before KEPLER_READY`)));
      rl.on("line", (line) => {
        if (!line.startsWith("KEPLER_READY ")) return;
        rl.close();
        child.stdout.resume(); // `close` pauses it; an unread pipe blocks a server that logs on.
        const { host, port } = JSON.parse(line.slice("KEPLER_READY ".length));
        resolve({ host, port });
      });
    });
    return { root, dataDir, ready, stop };
  } catch (error) {
    await stop();
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

function postJson(url, body) {
  return requestJson(fetch, url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

/**
 * Create a task on a fresh server: an empty data directory has none, so a
 * place needs one first (ADR-0028). Returns the id flags a launch takes and
 * the task's folder, which is the worktree its places run in.
 */
export async function createKeplerTask(apiBase, name) {
  const task = await postJson(`${apiBase}/api/tasks`, { name, prompt: "", projectId: null, worktrees: [] });
  return { flags: { taskId: task.id, worktreeId: "", repoId: "" }, worktreePath: task.folderPath };
}

/**
 * `createKeplerTask` on a worktree, the way a chain's task is: makes a git repo
 * with one commit at `repoPath`, registers it, and creates the task on its
 * checkout (ADR-0028). All three id flags are filled. A `git` call still running
 * after `timeoutMs` is killed.
 */
export async function createKeplerRepoTask(apiBase, name, repoPath, { timeoutMs = GIT_TIMEOUT_MS } = {}) {
  const identity = ["-c", "user.name=lab", "-c", "user.email=lab@example.com"];
  for (const args of [["init", "-q", repoPath], ["-C", repoPath, ...identity, "commit", "-q", "--allow-empty", "-m", "lab"]]) {
    const env = isolateEnv(process.env);
    const ran = spawnSync("git", args, { env, encoding: "utf8", timeout: timeoutMs, killSignal: "SIGKILL" });
    if (ran.error?.code === "ETIMEDOUT") throw new Error(`git ${args.join(" ")}: timed out after ${timeoutMs} ms`);
    if (ran.status !== 0) throw new Error(`git ${args.join(" ")}: ${ran.stderr}`);
  }
  const { id: repoId } = await postJson(`${apiBase}/api/repos`, { path: repoPath, name: "lab" });
  const query = new URLSearchParams({ repoPath, repoId });
  const [{ id: worktreeId, path: worktreePath }] = await requestJson(fetch, `${apiBase}/git/worktrees?${query}`);
  const task = await postJson(`${apiBase}/api/tasks`, {
    name,
    prompt: "",
    projectId: null,
    worktrees: [{ repoId, worktreeId }],
  });
  return { flags: { taskId: task.id, worktreeId, repoId }, worktreePath };
}

/** `POST /terminal/close` for one place; resolves the raw response. */
export function closeKeplerTerminal(apiBase, terminalId) {
  return fetch(`${apiBase}/terminal/close`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ terminalId }),
  });
}

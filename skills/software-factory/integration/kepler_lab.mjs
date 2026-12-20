/**
 * kepler_lab.mjs — a throwaway Kepler server from the tree in KEPLER_SERVER_ROOT
 * (ADR-0029). Data directory, HOME, and XDG directories live under one temp
 * root; `stop` kills the server and every process that names that root in its
 * argv or environment (the place runtimes and their shells' children outlive
 * the server), then removes the root.
 */
import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { sleep } from "../scripts/host-place.mjs";

const READY_TIMEOUT_MS = 60_000;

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
 * @returns {Promise<{ dataDir: string, ready: { host: string, port: number }, stop: () => Promise<void> }>}
 */
export async function startThrowawayKepler(serverRoot) {
  const root = mkdtempSync(join(tmpdir(), "skillbook-kepler-lab-"));
  const dataDir = join(root, "data");
  const home = join(root, "home");
  for (const dir of [home, join(home, ".config"), join(home, ".local", "state"), join(home, ".local", "share")]) {
    mkdirSync(dir, { recursive: true });
  }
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
        ...process.env,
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
    return { dataDir, ready, stop };
  } catch (error) {
    await stop();
    throw error;
  }
}

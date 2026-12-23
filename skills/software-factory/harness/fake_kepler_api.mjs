#!/usr/bin/env node
/**
 * fake_kepler_api.mjs — a loopback-only fake of the Kepler HTTP surface the
 * software-factory helpers use.
 *
 * It binds `127.0.0.1` on an ephemeral port and answers exactly the endpoints
 * a stage launch and a grill session touch: the terminal routes
 * (`GET /terminal/list`, `POST /terminal/start`, `POST /terminal/input`,
 * `POST /terminal/close`), the `/ws` view attach, and the agent routes
 * (`POST /agent/sessions`, `POST /agent/rename-session`,
 * `POST /agent/session-config-option`, `POST /agent/send-prompt`). Every
 * request is recorded, so a test can assert what the real helper sent without
 * stubbing `fetch`. Nothing leaves the machine and no provider CLI runs.
 *
 * `POST /terminal/input` simulates the executed retry wrapper: the injected
 * `bash <file>` line lands in the terminal's scrollback, and the wrapper's
 * first action — the `CHAIN-STAGE-START:` sentinel line — follows it, so the
 * helper's post-injection check passes. With `execute: true` the fake runs the
 * script with `terminalEnv`, the way a Kepler place runs it, and the script's
 * own output (sentinel included) is what follows the injected line; a typed
 * loop (the status place's) runs for one pass the same way; a sent
 * prompt likewise runs the session's agent over ACP (the `grok` adapter is the
 * one the suite's stub agent speaks).
 * The scrollback is read only over `/ws`: the attach result carries it, the
 * shape Kepler returns (ADR-0028), cut to one padded 30-row screen, which is
 * stricter than the server (`screenReplay`).
 * An attach to a terminal that was never opened, or was closed, gets the
 * server's `data.error` result. Like Kepler 0.27.0 and 0.28.0, the fake has
 * no buffer route, so `GET /terminal/buffer` falls through to the 404 every
 * unknown route gets.
 *
 * `GET /terminal/list` and `GET /agent/sessions` list what the fake opened —
 * the label it was started or renamed with, its worktree and id triple — so an
 * observer reads labels and reuse back the way it does on a real server. A
 * closed terminal leaves the list.
 *
 * Plain ESM per ADR-0002, zero dependencies beyond Node.
 */
import http from "node:http";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { spawn, spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isolateEnv } from "./isolated_env.mjs";
import { attachKeplerFakeWebSocket } from "./kepler_fake_ws.mjs";
import { stripAnsi } from "../scripts/host-place.mjs";

const SCREEN = Object.freeze({ cols: 100, rows: 30 });

/** The default limit for every child process the fake runs. */
const CHILD_TIMEOUT_MS = 120_000;

/**
 * The text an attach replays: the last 30 lines, blank rows up to the screen's
 * height, then the cursor position, in the bytes a 0.28.0 server sends.
 *
 * The bound is stricter than that server, which also replays thousands of lines
 * above the screen. The fake drops them so a test can show a start line that is
 * no longer in the replay. A line counts as one row however wide it is: the
 * server replays a wrapped line whole, but pads less after it.
 */
function screenReplay(text) {
  const lines = text.split(/\r?\n/).slice(-SCREEN.rows);
  const padding = "\r\n".repeat(SCREEN.rows - lines.length);
  const column = Math.min(stripAnsi(lines.at(-1)).length + 1, SCREEN.cols);
  return `${lines.join("\r\n")}${padding}\u001b[${lines.length};${column}H\u001b[0m`;
}

/** The `data.error` a 0.28.0 server answers an attach to a missing terminal with. */
function terminalNotFound(terminalId) {
  return `KEPLER_TYPED_ERROR:${JSON.stringify({
    code: "TERMINAL_NOT_FOUND",
    message: "No terminal: this terminal no longer exists.",
    data: { terminalId },
  })}`;
}

/** The script file an injected `bash '<path>'` line names, shell-unquoted, or null. */
export function injectedScriptPath(input) {
  const match = /^bash '((?:[^']|'\\'')*)'\r?\n?$/.exec(String(input));
  return match ? match[1].replaceAll("'\\''", "'") : null;
}

/**
 * Run an injected launch script with `env` laid over this process's
 * environment and the operator's hosts stripped (`isolateEnv`), as a place's
 * shell would, and return its output with the terminal's CRLF line ends. The
 * script has ended before anyone reads the place, so its waits show nothing:
 * `CHAIN_SLEEP` makes them no-ops unless `env` sets it.
 */
export function runInjectedScript(scriptPath, env) {
  const ran = spawnSync("bash", [scriptPath], {
    env: isolateEnv({ ...process.env, CHAIN_SLEEP: ":", ...env }),
    encoding: "utf8",
    timeout: CHILD_TIMEOUT_MS,
  });
  return `${ran.stdout ?? ""}${ran.stderr ?? ""}`.replace(/\r?\n/g, "\r\n");
}

/**
 * A `statusSpawn` that runs the real status script against the fake or a
 * throwaway server: a throwaway HOME names that server's address the way the
 * installed one's data directory does, and a session of this conversation
 * carries the id triple. It spawns asynchronously because the fake answers from
 * this same process. A script still running after `timeoutMs` is ended with
 * everything it started, and the spawn rejects.
 */
export function statusSpawnOn({ apiBase, ids, worktreePath, timeoutMs = CHILD_TIMEOUT_MS }) {
  return async (command, args, options) => {
    const home = mkdtempSync(join(tmpdir(), "skillbook-kepler-home-"));
    try {
      const { hostname, port } = new URL(apiBase);
      const data = join(home, ".kepler-server", "data");
      mkdirSync(data, { recursive: true });
      writeFileSync(join(data, "server.host"), hostname);
      writeFileSync(join(data, "server.port"), port);
      const response = await fetch(`${apiBase}/agent/sessions`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ adapterId: "grok", ...ids, worktreePath }),
      });
      const { sessionId } = await response.json();
      const env = isolateEnv({ ...process.env, ...options.env, WORKTREE: worktreePath, KEPLER_SESSION_ID: sessionId }, home);
      const { timedOut, ...result } = await spawnGroup(command, args, env, timeoutMs).ended;
      if (timedOut) throw new Error(`the status script ran past its ${timeoutMs} ms limit and was ended: ${result.stderr}`);
      return result;
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  };
}

/**
 * Spawn a child that leads its own process group, so `stop`, which also runs
 * after `timeoutMs`, ends everything it started with it. `ended` resolves, once
 * the child and every process holding its output are gone, with its status, its
 * output, and whether the limit ended it.
 */
export function spawnGroup(command, args, env, timeoutMs) {
  const child = spawn(command, args, { env, stdio: ["ignore", "pipe", "pipe"], detached: true });
  const stop = () => {
    try {
      process.kill(-child.pid, "SIGKILL");
    } catch {} // It ended first.
  };
  let timedOut = false;
  const limit = setTimeout(() => {
    timedOut = true;
    stop();
  }, timeoutMs);
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (chunk) => (stdout += chunk));
  child.stderr.on("data", (chunk) => (stderr += chunk));
  const ended = new Promise((resolve, reject) => {
    child.on("error", reject);
    child.on("close", (status) => {
      clearTimeout(limit);
      resolve({ status, stdout, stderr, timedOut });
    });
  });
  return { stop, ended };
}

/**
 * Run one pass of a typed shell loop (the status script's) with `env`, as a
 * place's shell would: its closing `sleep` ends the shell. Asynchronous,
 * because the loop asks this same process for the terminal list.
 */
function runLoopPass(loop, env, timeoutMs, onOutput) {
  const pass = spawnGroup("bash", ["-c", `sleep() { exit 0; }\n${loop}`], isolateEnv({ ...process.env, ...env }), timeoutMs);
  const ended = pass.ended.then(({ stdout, stderr }) => onOutput(`${stdout}${stderr}`.replace(/\r?\n/g, "\r\n")));
  return { stop: pass.stop, ended };
}

/** Extract the standalone sentinel line the wrapper prints from an injected input. */
function sentinelOf(input) {
  const scriptPath = injectedScriptPath(input);
  if (scriptPath === null) return null;
  return /CHAIN-STAGE-START: chain #\d+ [\w-]+/.exec(readFileSync(scriptPath, "utf8"))?.[0] ?? null;
}

/** The argv each Kepler adapter launches in ACP mode, for the adapters the fake runs. */
const ACP_ADAPTER_ARGV = Object.freeze({ grok: ["grok", "agent", "stdio"] });

/** One ACP turn against the adapter's agent: initialize, open a session, send the prompt. */
function runAcpTurn(adapterId, { cwd, prompt }, env) {
  const argv = ACP_ADAPTER_ARGV[adapterId];
  if (!argv) return;
  const lines = [
    { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: 1 } },
    { jsonrpc: "2.0", id: 2, method: "session/new", params: { cwd, mcpServers: [] } },
    { jsonrpc: "2.0", id: 3, method: "session/prompt", params: { sessionId: "acp", prompt: [{ type: "text", text: prompt }] } },
  ];
  spawnSync(argv[0], argv.slice(1), {
    env: isolateEnv({ ...process.env, ...env }),
    input: lines.map((line) => JSON.stringify(line)).join("\n") + "\n",
    encoding: "utf8",
    timeout: CHILD_TIMEOUT_MS,
  });
}

/**
 * Start the fake on loopback and resolve once it is listening.
 *
 * `replayFor(scrollback)` maps a terminal's scrollback to the text the attach
 * result replays on its screen; a test passes `() => ""` to keep the sentinel unseen.
 * `execute` runs injected scripts and prompted agents with `terminalEnv`.
 * A typed loop's pass is ended after `passTimeoutMs`, and by `close`.
 *
 * @param {{ terminalId?: string, sessionId?: string, anchor?: Object|null, terminalEnv?: Object, execute?: boolean, passTimeoutMs?: number, replayFor?: (scrollback: string) => string }} options
 * @returns {Promise<{ apiBase: string, calls: Array<Object>, inputs: Array<Object>, attaches: Array<string>, close: () => Promise<void> }>}
 */
export async function startFakeKeplerApi({
  terminalId = "term-fixture",
  sessionId = "sess-fixture",
  anchor = null,
  terminalEnv = {},
  execute = false,
  passTimeoutMs = CHILD_TIMEOUT_MS,
  replayFor = (scrollback) => scrollback,
} = {}) {
  const calls = [];
  const inputs = [];
  const attaches = [];
  const scrollback = new Map();
  const terminals = [];
  const sessions = [];
  const passes = new Set();
  let starts = 0;

  const server = http.createServer((request, response) => {
    const chunks = [];
    request.on("data", (chunk) => chunks.push(chunk));
    request.on("end", () => {
      try {
        const raw = Buffer.concat(chunks).toString("utf8");
        const url = new URL(request.url, "http://127.0.0.1");
        const method = request.method ?? "GET";
        const body = raw === "" ? undefined : JSON.parse(raw);
        calls.push({ method, path: url.pathname, url: request.url, host: request.headers.host, body });

        const send = (value) => {
          response.writeHead(200, { "content-type": "application/json" });
          response.end(JSON.stringify(value));
        };

        const route = `${method} ${url.pathname}`;
        if (route === "GET /terminal/list") return send([...(anchor ? [anchor] : []), ...terminals]);
        if (route === "POST /terminal/start") {
          starts += 1;
          const id = starts === 1 ? terminalId : `${terminalId}-${starts}`;
          const { repoId, worktreeId, taskId, worktreePath, label } = body ?? {};
          terminals.push({ id, label, worktreePath, repoId, worktreeId, taskId, exited: false });
          return send({ terminalId: id });
        }
        if (route === "POST /terminal/input") {
          inputs.push(body);
          const injected = String(body?.input ?? "");
          const previous = scrollback.get(body?.terminalId) ?? "";
          const scriptPath = injectedScriptPath(injected);
          let next = previous + injected;
          if (scriptPath !== null && execute) {
            next = `${previous}${injected.replace(/\r?\n$/, "")}\r\n${runInjectedScript(scriptPath, terminalEnv)}`;
          } else {
            const sentinel = sentinelOf(injected);
            if (sentinel) next = `${previous}${injected}\r\n${sentinel}\r\n`;
          }
          scrollback.set(body?.terminalId, next);
          if (execute && injected.includes("while true; do")) {
            const pass = runLoopPass(injected, terminalEnv, passTimeoutMs, (output) =>
              scrollback.set(body.terminalId, scrollback.get(body.terminalId) + output)
            );
            passes.add(pass);
            pass.ended.then(() => passes.delete(pass));
          }
          return send(null);
        }
        if (route === "POST /terminal/close") {
          const index = terminals.findIndex((entry) => entry.id === body?.terminalId);
          if (index >= 0) terminals.splice(index, 1);
          return send(null);
        }
        if (route === "GET /agent/sessions") return send(sessions);
        if (route === "POST /agent/sessions") {
          const id = sessions.length === 0 ? sessionId : `${sessionId}-${sessions.length + 1}`;
          const { adapterId, worktreePath, repoId, worktreeId, taskId } = body ?? {};
          sessions.push({ id, label: "", adapterId, worktreePath, repoId, worktreeId, taskId });
          return send({ sessionId: id });
        }
        if (route === "POST /agent/rename-session") {
          const session = sessions.find((entry) => entry.id === body?.sessionId);
          if (session) session.label = String(body?.name ?? "");
          return send(null);
        }
        if (route === "POST /agent/send-prompt") {
          const session = sessions.find((entry) => entry.id === body?.sessionId);
          if (session && execute) {
            runAcpTurn(session.adapterId, { cwd: session.worktreePath, prompt: String(body?.prompt ?? "") }, terminalEnv);
          }
          return send(null);
        }
        if (route === "POST /agent/session-config-option") return send(null);
        response.writeHead(404, { "content-type": "application/json" });
        response.end(JSON.stringify({ error: `unexpected ${route}` }));
      } catch (error) {
        response.writeHead(500, { "content-type": "application/json" });
        response.end(JSON.stringify({ error: error.message }));
      }
    });
  });

  attachKeplerFakeWebSocket(server, {
    onConnection(send, onMessage) {
      send({
        type: "_hello",
        data: { build: { buildId: "fake", version: "fake" }, credentialEpoch: "fake:0", accepted: {} },
      });
      onMessage((raw) => {
        let msg;
        try {
          msg = JSON.parse(raw);
        } catch {
          return;
        }
        if (msg?.type !== "terminal.attachView") return;
        const { requestId, terminalId, request } = msg.data ?? {};
        if (typeof requestId !== "string" || typeof terminalId !== "string") return;
        attaches.push(terminalId);
        // The recorded shape (ADR-0028): the replayed scrollback rides inside
        // the attach result, and that result is the end of the replay.
        if (![anchor, ...terminals].some((entry) => entry?.id === terminalId)) {
          send({ type: "terminal.attachView.result", data: { requestId, error: terminalNotFound(terminalId) } });
          return;
        }
        const text = replayFor(scrollback.get(terminalId) ?? "");
        const throughSeq = text === "" ? 0 : 1;
        send({
          type: "terminal.attachView.result",
          data: {
            requestId,
            attachment: {
              binding: { terminalId, viewId: request?.viewId, nextSeq: throughSeq + 1 },
              replay: { terminalId, fromSeq: 1, throughSeq, data: screenReplay(text), reset: true, truncated: false, ...SCREEN },
            },
          },
        });
      });
    },
  });

  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const { port } = server.address();

  return {
    apiBase: `http://127.0.0.1:${port}`,
    calls,
    inputs,
    attaches,
    close: async () => {
      await new Promise((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
        // Undici keeps sockets alive; destroy them so close() resolves.
        server.closeAllConnections?.();
      });
      for (const pass of passes) pass.stop();
      await Promise.all([...passes].map((pass) => pass.ended));
    },
  };
}

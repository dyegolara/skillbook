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
 * `bash <file>` line lands in the terminal's scrollback, the fake reads the
 * temp script and the wrapper's first action — the `CHAIN-STAGE-START:`
 * sentinel line — follows it, so the helper's post-injection check passes.
 * The scrollback is read only over `/ws`: the attach result carries it, the
 * shape Kepler returns (ADR-0028). Like Kepler 0.27.0 and 0.28.0, the fake has
 * no buffer route, so `GET /terminal/buffer` falls through to the 404 every
 * unknown route gets.
 *
 * Plain ESM per ADR-0002, zero dependencies beyond Node.
 */
import http from "node:http";
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { attachKeplerFakeWebSocket } from "./kepler_fake_ws.mjs";

/** The script file an injected `bash '<path>'` line names, shell-unquoted. */
function injectedScriptPath(input) {
  const match = /^bash '((?:[^']|'\\'')*)'\n?$/.exec(String(input));
  return match ? match[1].replaceAll("'\\''", "'") : null;
}

/** Extract the standalone sentinel line the wrapper prints from an injected input. */
function sentinelOf(input) {
  const scriptPath = injectedScriptPath(input);
  if (scriptPath === null) return null;
  return /CHAIN-STAGE-START: chain #\d+ [\w-]+/.exec(readFileSync(scriptPath, "utf8"))?.[0] ?? null;
}

/**
 * Start the fake on loopback and resolve once it is listening.
 *
 * `replayFor(scrollback)` maps a terminal's scrollback to the text the attach
 * result replays; a test passes `() => ""` to keep the sentinel unseen.
 *
 * @param {{ terminalId?: string, sessionId?: string, anchor?: Object|null, replayFor?: (scrollback: string) => string }} options
 * @returns {Promise<{ apiBase: string, calls: Array<Object>, inputs: Array<Object>, attaches: Array<string>, close: () => Promise<void> }>}
 */
export async function startFakeKeplerApi({
  terminalId = "term-fixture",
  sessionId = "sess-fixture",
  anchor = null,
  terminalEnv = {},
  replayFor = (scrollback) => scrollback,
} = {}) {
  const calls = [];
  const inputs = [];
  const attaches = [];
  const scrollback = new Map();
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
        if (route === "GET /terminal/list") return send(anchor ? [anchor] : []);
        if (route === "POST /terminal/start") {
          starts += 1;
          return send({ terminalId: starts === 1 ? terminalId : `${terminalId}-${starts}` });
        }
        if (route === "POST /terminal/input") {
          inputs.push(body);
          const injected = String(body?.input ?? "");
          const previous = scrollback.get(body?.terminalId) ?? "";
          const sentinel = sentinelOf(injected);
          const scriptPath = injectedScriptPath(injected);
          if (scriptPath !== null && terminalEnv.INTEGRATION_EXECUTE_SCRIPT === "1") {
            spawnSync("bash", [scriptPath], {
              env: { ...process.env, ...terminalEnv },
              encoding: "utf8",
              timeout: 120_000,
            });
          }
          if (scriptPath !== null) {
            scrollback.set(body?.terminalId, sentinel ? `${previous}${injected}\r\n${sentinel}\r\n` : previous + injected);
          } else {
            scrollback.set(body?.terminalId, sentinel ? `${previous}${injected}\r\n${sentinel}\r\n` : previous + injected);
          }
          return send(null);
        }
        if (route === "POST /terminal/close") return send(null);
        if (route === "POST /agent/sessions") return send({ sessionId });
        if (
          route === "POST /agent/rename-session" ||
          route === "POST /agent/session-config-option" ||
          route === "POST /agent/send-prompt"
        ) {
          return send(null);
        }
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
        const text = replayFor(scrollback.get(terminalId) ?? "");
        const throughSeq = text === "" ? 0 : 1;
        send({
          type: "terminal.attachView.result",
          data: {
            requestId,
            attachment: {
              binding: { terminalId, viewId: request?.viewId, nextSeq: throughSeq + 1 },
              replay: { terminalId, fromSeq: 1, throughSeq, data: text, reset: true, truncated: false, cols: 100, rows: 30 },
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
    close: () =>
      new Promise((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
        // Undici keeps sockets alive; destroy them so close() resolves.
        server.closeAllConnections?.();
      }),
  };
}

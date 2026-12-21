/**
 * kepler-ws-place-text.mjs — read terminal place text over Kepler's /ws view attach.
 * Speaks only `terminal.attachView` (ADR-0028). No geometry, answering, or renew.
 *
 * The server answers the attach with one `terminal.attachView.result` frame
 * whose `attachment.replay.data` holds the replayed scrollback. That frame is
 * the end of the replay, so the read stops on it: live `terminal-output-v2`
 * frames that follow are not part of the read.
 *
 * Run directly, `node kepler-ws-place-text.mjs <apiBase> <terminalId>` prints
 * the stripped place text; the Kepler status loop reads chain places this way.
 */
import { randomUUID } from "node:crypto";
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { stripAnsi } from "./host-place.mjs";

function wsBaseUrl(apiBase) {
  const url = new URL(apiBase);
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  url.pathname = "/ws";
  url.search = "";
  url.hash = "";
  return url.toString();
}

function parseMessage(data) {
  try {
    return JSON.parse(typeof data === "string" ? data : String(data));
  } catch {
    return null;
  }
}

/**
 * @param {{ apiBase: string, terminalId: string, WebSocketImpl?: typeof WebSocket, timeoutMs?: number }} options
 */
export async function readTerminalPlaceText({
  apiBase,
  terminalId,
  WebSocketImpl = globalThis.WebSocket,
  timeoutMs = 5_000,
}) {
  if (!WebSocketImpl) {
    throw new Error("WebSocket is not available in this runtime");
  }
  const wsUrl = wsBaseUrl(apiBase);
  const requestId = randomUUID();
  const viewId = `skillbook-view-${randomUUID()}`;

  const replay = await new Promise((resolve, reject) => {
    const ws = new WebSocketImpl(wsUrl);
    let settled = false;
    const settle = (fn, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        ws.close();
      } catch {}
      fn(value);
    };
    // A guard for a server that never answers, not a poll: the attach result ends the read.
    const timer = setTimeout(
      () => settle(reject, new Error(`Timed out reading place text for terminal ${terminalId} within ${timeoutMs}ms`)),
      timeoutMs
    );

    ws.addEventListener("open", () => {
      ws.send(
        JSON.stringify({
          type: "terminal.attachView",
          data: { requestId, terminalId, request: { viewId, lifecycleBound: true } },
        })
      );
    });

    ws.addEventListener("message", (event) => {
      const msg = parseMessage(event.data);
      if (msg?.type !== "terminal.attachView.result" || msg.data?.requestId !== requestId) return;
      if (msg.data.error) return settle(reject, new Error(String(msg.data.error)));
      const data = msg.data.attachment?.replay?.data;
      if (typeof data !== "string") {
        return settle(reject, new Error(`Kepler attach result for ${terminalId} carried no replay text`));
      }
      settle(resolve, data);
    });

    ws.addEventListener("error", () => settle(reject, new Error(`WebSocket error connecting to ${wsUrl}`)));
    ws.addEventListener("close", () =>
      settle(reject, new Error(`WebSocket closed before the attach result for terminal ${terminalId}`))
    );
  });

  return stripAnsi(replay);
}

async function main(argv) {
  const [apiBase, terminalId] = argv;
  if (!apiBase || !terminalId) {
    process.stderr.write("usage: kepler-ws-place-text.mjs <apiBase> <terminalId>\n");
    return 1;
  }
  try {
    process.stdout.write(await readTerminalPlaceText({ apiBase, terminalId }));
    return 0;
  } catch (error) {
    process.stderr.write(`kepler-ws-place-text: ${error.message}\n`);
    return 1;
  }
}

if (process.argv[1] && realpathSync(fileURLToPath(import.meta.url)) === realpathSync(process.argv[1])) {
  process.exitCode = await main(process.argv.slice(2));
}

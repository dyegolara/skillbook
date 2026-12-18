/**
 * kepler-ws-place-text.mjs — read terminal place text over Kepler's /ws view attach.
 * Speaks only attach + terminal-output-v2 (ADR-0027). No geometry, answering, or renew.
 */
import { randomUUID } from "node:crypto";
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
 * @param {{ apiBase: string, terminalId: string, WebSocketImpl?: typeof WebSocket, timeoutMs?: number, sleepImpl?: (ms: number) => Promise<void>, pollIntervalMs?: number }} options
 */
export async function readTerminalPlaceText({
  apiBase,
  terminalId,
  WebSocketImpl = globalThis.WebSocket,
  timeoutMs = 5_000,
  sleepImpl = (ms) => new Promise((r) => setTimeout(r, ms)),
  pollIntervalMs = 50,
}) {
  if (!WebSocketImpl) {
    throw new Error("WebSocket is not available in this runtime");
  }
  const wsUrl = wsBaseUrl(apiBase);
  const requestId = randomUUID();
  const viewId = `skillbook-view-${randomUUID()}`;

  let scrollback = "";
  let attachError = null;
  let attachDone = false;

  await new Promise((resolve, reject) => {
    const ws = new WebSocketImpl(wsUrl);
    const deadline = Date.now() + timeoutMs;
    const fail = (error) => {
      try {
        ws.close();
      } catch {}
      reject(error);
    };

    ws.addEventListener("open", () => {
      ws.send(
        JSON.stringify({
          type: "terminal.attachView",
          data: {
            requestId,
            terminalId,
            request: {
              viewId,
              lifecycleBound: true,
              claim: { cols: 80, rows: 24, ifVacant: true },
            },
          },
        })
      );
    });

    ws.addEventListener("message", (event) => {
      const msg = parseMessage(event.data);
      if (!msg || typeof msg.type !== "string") return;

      if (msg.type === "terminal.attachView.result" || msg.type === "terminal.view.result") {
        const payload = msg.data ?? msg;
        if (payload.requestId === requestId) {
          if (payload.error) attachError = new Error(String(payload.error));
          attachDone = true;
        }
        return;
      }

      if (msg.type === "terminal-output-v2") {
        const data = msg.data ?? {};
        if (data.terminalId !== undefined && data.terminalId !== terminalId) return;
        const chunk =
          typeof data.text === "string"
            ? data.text
            : typeof data.delta === "string"
              ? data.delta
              : typeof data.chunk === "string"
                ? data.chunk
                : "";
        if (chunk) scrollback += chunk;
      }
    });

    ws.addEventListener("error", () => fail(new Error(`WebSocket error connecting to ${wsUrl}`)));

    (async () => {
      while (Date.now() < deadline) {
        if (attachError) {
          fail(attachError);
          return;
        }
        if (attachDone) {
          try {
            ws.close();
          } catch {}
          resolve();
          return;
        }
        await sleepImpl(pollIntervalMs);
      }
      if (attachDone) {
        try {
          ws.close();
        } catch {}
        resolve();
        return;
      }
      fail(new Error(`Timed out reading place text for terminal ${terminalId} within ${timeoutMs}ms`));
    })().catch(fail);
  });

  return stripAnsi(scrollback);
}
/**
 * kepler-ws-place-text.mjs — read terminal place text over Kepler's /ws view attach.
 * Speaks only `terminal.attachView` (ADR-0028). No geometry, answering, or renew.
 *
 * The server answers the attach with one `terminal.attachView.result` frame
 * whose `attachment.replay.data` holds the replayed scrollback. That frame is
 * the end of the replay, so the read stops on it: live `terminal-output-v2`
 * frames that follow are not part of the read.
 *
 * The WebSocket client is the one below, over Node's own HTTP modules: the
 * global `WebSocket` is on by default only from Node 22, and the floor is 18
 * (ADR-0002).
 *
 * Run directly, `node kepler-ws-place-text.mjs <apiBase> <terminalId>` prints
 * the stripped place text; the Kepler status loop reads chain places this way.
 */
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import { realpathSync } from "node:fs";
import http from "node:http";
import https from "node:https";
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
 * The part of the WebSocket client API this read uses (RFC 6455): `open`,
 * `message` (text only), `error` and `close` events, `send` and `close`.
 * Unlike the standard one, `close()` drops the socket at once and does not wait
 * for the server's close frame, so a silent server cannot keep the process alive.
 */
class NodeWebSocket extends EventEmitter {
  #request;
  #socket;
  #closed = false;
  #chunks = [];
  #size = 0;
  /** Bytes the next frame needs, as far as its header is known. */
  #need = 2;
  #opcode = 0;
  #fragments = [];

  constructor(wsUrl) {
    super();
    const url = new URL(wsUrl);
    const secure = url.protocol === "wss:";
    url.protocol = secure ? "https:" : "http:";
    const key = randomBytes(16).toString("base64");
    const accept = createHash("sha1").update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest("base64");
    this.#request = (secure ? https : http).request(url, {
      agent: false,
      headers: { Connection: "Upgrade", Upgrade: "websocket", "Sec-WebSocket-Key": key, "Sec-WebSocket-Version": "13" },
    });
    this.#request.on("error", (error) => this.#fail(error.message));
    this.#request.on("response", (response) => this.#fail(`upgrade refused with HTTP ${response.statusCode}`));
    this.#request.on("upgrade", (response, socket, head) => {
      this.#socket = socket;
      socket.on("error", (error) => this.#fail(error.message));
      if (this.#closed) return socket.destroy();
      if (response.headers["sec-websocket-accept"] !== accept) return this.#fail("wrong Sec-WebSocket-Accept");
      socket.on("close", () => this.#drop("close"));
      socket.on("data", (chunk) => this.#receive(chunk));
      this.emit("open", {});
      if (head.length > 0) this.#receive(head);
    });
    this.#request.end();
  }

  addEventListener(type, listener) {
    this.on(type, listener);
  }

  send(text) {
    this.#write(0x1, Buffer.from(text, "utf8"));
  }

  close() {
    this.#drop();
  }

  /** End the connection once, however it ends, and tell the listeners about `event`. */
  #drop(event, detail = {}) {
    if (this.#closed) return;
    this.#closed = true;
    if (this.#socket?.writable) this.#write(0x8, Buffer.from([0x03, 0xe8]));
    this.#socket?.destroy();
    this.#request.destroy();
    if (event) this.emit(event, detail);
  }

  #fail(message) {
    this.#drop("error", { message });
  }

  /** One whole frame, masked as a client's frames must be. */
  #write(opcode, payload) {
    const length = payload.length;
    const header = Buffer.alloc(length < 126 ? 2 : length < 0x10000 ? 4 : 10);
    header[0] = 0x80 | opcode;
    if (header.length === 2) header[1] = 0x80 | length;
    else if (header.length === 4) {
      header[1] = 0x80 | 126;
      header.writeUInt16BE(length, 2);
    } else {
      header[1] = 0x80 | 127;
      header.writeBigUInt64BE(BigInt(length), 2);
    }
    const mask = randomBytes(4);
    this.#socket.write(Buffer.concat([header, mask, payload.map((byte, i) => byte ^ mask[i % 4])]));
  }

  #receive(chunk) {
    this.#chunks.push(chunk);
    this.#size += chunk.length;
    while (!this.#closed && this.#size >= this.#need) {
      const buffer = Buffer.concat(this.#chunks);
      this.#chunks = [buffer];
      const short = buffer[1] & 0x7f;
      const start = short === 127 ? 10 : short === 126 ? 4 : 2;
      if (buffer.length < start) {
        this.#need = start;
        continue;
      }
      const length = start === 10 ? Number(buffer.readBigUInt64BE(2)) : start === 4 ? buffer.readUInt16BE(2) : short;
      this.#need = start + length;
      if (buffer.length < this.#need) continue;
      const payload = buffer.subarray(start, this.#need);
      this.#chunks = [buffer.subarray(this.#need)];
      this.#size -= this.#need;
      this.#need = 2;
      this.#frame(buffer[0], (buffer[1] & 0x80) !== 0, payload);
    }
  }

  #frame(first, masked, payload) {
    // No extension was offered, and a server never masks.
    if ((first & 0x70) !== 0 || masked) return this.#fail("invalid WebSocket frame");
    const opcode = first & 0x0f;
    if (opcode === 0x8) return this.#drop("close");
    if (opcode === 0x9) return this.#write(0xa, payload);
    if (opcode > 0x2) return;
    if (opcode !== 0) {
      this.#opcode = opcode;
      this.#fragments = [];
    }
    this.#fragments.push(payload);
    if ((first & 0x80) === 0 || this.#opcode !== 0x1) return;
    const data = Buffer.concat(this.#fragments).toString("utf8");
    this.#fragments = [];
    this.emit("message", { data });
  }
}

/** The `code` of the error a read rejects with when its own `timeoutMs` runs out. */
export const PLACE_TEXT_TIMEOUT = "PLACE_TEXT_TIMEOUT";

/**
 * @param {{ apiBase: string, terminalId: string, WebSocketImpl?: typeof NodeWebSocket, timeoutMs?: number }} options
 */
export async function readTerminalPlaceText({
  apiBase,
  terminalId,
  WebSocketImpl = NodeWebSocket,
  timeoutMs = 5_000,
}) {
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
      () =>
        settle(
          reject,
          Object.assign(new Error(`Timed out reading place text for terminal ${terminalId} within ${timeoutMs}ms`), {
            code: PLACE_TEXT_TIMEOUT,
          })
        ),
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

    ws.addEventListener("error", (event) =>
      settle(reject, new Error(`WebSocket error connecting to ${wsUrl}${event?.message ? `: ${event.message}` : ""}`))
    );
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

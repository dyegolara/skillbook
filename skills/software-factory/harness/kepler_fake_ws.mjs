/**
 * Minimal WebSocket server hooks for fake_kepler_api.mjs (RFC 6455 text frames only),
 * and an in-process client stand-in for unit tests that inject `WebSocketImpl`.
 */
import { createHash } from "node:crypto";

function acceptKey(secKey) {
  return createHash("sha1").update(`${secKey}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest("base64");
}

function encodeTextFrame(text) {
  const payload = Buffer.from(text, "utf8");
  const len = payload.length;
  if (len < 126) {
    const header = Buffer.alloc(2);
    header[0] = 0x81;
    header[1] = len;
    return Buffer.concat([header, payload]);
  }
  const header = Buffer.alloc(4);
  header[0] = 0x81;
  header[1] = 126;
  header.writeUInt16BE(len, 2);
  return Buffer.concat([header, payload]);
}

function decodeOneTextFrame(buffer) {
  if (buffer.length < 2) return null;
  const opcode = buffer[0] & 0x0f;
  if (opcode !== 0x1) return null;
  const masked = (buffer[1] & 0x80) !== 0;
  let len = buffer[1] & 0x7f;
  let offset = 2;
  if (len === 126) {
    if (buffer.length < 4) return null;
    len = buffer.readUInt16BE(2);
    offset = 4;
  } else if (len === 127) {
    return null;
  }
  let mask;
  if (masked) {
    if (buffer.length < offset + 4) return null;
    mask = buffer.subarray(offset, offset + 4);
    offset += 4;
  }
  if (buffer.length < offset + len) return null;
  let payload = buffer.subarray(offset, offset + len);
  if (mask) {
    const unmasked = Buffer.alloc(len);
    for (let i = 0; i < len; i += 1) unmasked[i] = payload[i] ^ mask[i % 4];
    payload = unmasked;
  }
  return {
    text: payload.toString("utf8"),
    total: offset + len,
  };
}

/**
 * @param {import("node:http").Server} server
 * @param {{ onConnection: (send: (obj: object) => void, onMessage: (handler: (text: string) => void) => void) => void }} hooks
 */
export function attachKeplerFakeWebSocket(server, hooks) {
  const sockets = new Set();
  const priorClose = server.close.bind(server);
  server.close = (callback) => {
    for (const sock of sockets) {
      try {
        sock.destroy();
      } catch {}
    }
    sockets.clear();
    return priorClose(callback);
  };
  server.on("upgrade", (request, socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
    try {
      const url = new URL(request.url ?? "/", "http://127.0.0.1");
      if (url.pathname !== "/ws") {
        socket.destroy();
        return;
      }
      const secKey = request.headers["sec-websocket-key"];
      if (!secKey) {
        socket.destroy();
        return;
      }
      socket.write(
        "HTTP/1.1 101 Switching Protocols\r\n" +
          "Upgrade: websocket\r\n" +
          "Connection: Upgrade\r\n" +
          `Sec-WebSocket-Accept: ${acceptKey(secKey)}\r\n\r\n`
      );
      let buffer = Buffer.alloc(0);
      const send = (obj) => {
        socket.write(encodeTextFrame(JSON.stringify(obj)));
      };
      let messageHandler = () => {};
      hooks.onConnection(send, (handler) => {
        messageHandler = handler;
      });
      socket.on("data", (chunk) => {
        buffer = Buffer.concat([buffer, chunk]);
        for (;;) {
          const frame = decodeOneTextFrame(buffer);
          if (frame === null) break;
          buffer = buffer.subarray(frame.total);
          messageHandler(frame.text);
        }
      });
    } catch {
      socket.destroy();
    }
  });
}

/**
 * A WebSocket stand-in that answers each `terminal.attachView` the way Kepler
 * does: the replayed scrollback rides in the attach result (ADR-0028).
 * `replayFor(terminalId)` returns the replay text, an `{ error }` result, or an
 * Error to raise a socket error.
 */
export function fakeKeplerSocket(replayFor) {
  return class FakeKeplerSocket {
    constructor(url) {
      this.url = url;
      this.listeners = {};
      queueMicrotask(() => this.emit("open", {}));
    }
    addEventListener(type, listener) {
      (this.listeners[type] ??= []).push(listener);
    }
    emit(type, event) {
      for (const listener of this.listeners[type] ?? []) listener(event);
    }
    send(raw) {
      const { requestId, terminalId } = JSON.parse(raw).data;
      queueMicrotask(() => {
        const replay = replayFor(terminalId);
        if (replay instanceof Error) return this.emit("error", {});
        const data =
          typeof replay === "string"
            ? { requestId, attachment: { replay: { terminalId, fromSeq: 1, throughSeq: 1, data: replay } } }
            : { requestId, ...replay };
        this.emit("message", { data: JSON.stringify({ type: "terminal.attachView.result", data }) });
      });
    }
    close() {}
  };
}

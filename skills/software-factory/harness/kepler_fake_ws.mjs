/**
 * Minimal WebSocket server hooks for fake_kepler_api.mjs (RFC 6455 text frames, plus
 * the close and ping control frames),
 * and an in-process client stand-in for unit tests that inject `WebSocketImpl`.
 */
import { createHash } from "node:crypto";

/** The server's handshake answer; the client computes its own, so a wrong one still shows. */
export function acceptKey(secKey) {
  return createHash("sha1").update(`${secKey}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest("base64");
}

function encodeFrame(opcode, payload) {
  const len = payload.length;
  let header;
  if (len < 126) {
    header = Buffer.alloc(2);
    header[1] = len;
  } else if (len < 0x10000) {
    header = Buffer.alloc(4);
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.alloc(10);
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }
  header[0] = 0x80 | opcode;
  return Buffer.concat([header, payload]);
}

export function encodeTextFrame(text) {
  return encodeFrame(0x1, Buffer.from(text, "utf8"));
}

/**
 * One whole frame off the front of `buffer`, or null while it is incomplete.
 * Every opcode is decoded so a close or ping frame is consumed, not left at
 * the head of the buffer stalling the text frames behind it.
 */
export function decodeOneFrame(buffer) {
  if (buffer.length < 2) return null;
  const opcode = buffer[0] & 0x0f;
  const masked = (buffer[1] & 0x80) !== 0;
  let len = buffer[1] & 0x7f;
  let offset = 2;
  if (len === 126) {
    if (buffer.length < 4) return null;
    len = buffer.readUInt16BE(2);
    offset = 4;
  } else if (len === 127) {
    if (buffer.length < 10) return null;
    len = Number(buffer.readBigUInt64BE(2));
    offset = 10;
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
  return { opcode, payload, total: offset + len };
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
    // A client may drop its socket without waiting for an answer; that never stops a server.
    socket.on("error", () => {});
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
          const frame = decodeOneFrame(buffer);
          if (frame === null) break;
          buffer = buffer.subarray(frame.total);
          if (frame.opcode === 0x1) messageHandler(frame.payload.toString("utf8"));
          else if (frame.opcode === 0x8) {
            socket.end(encodeFrame(0x8, frame.payload.subarray(0, 2)));
            return;
          } else if (frame.opcode === 0x9) socket.write(encodeFrame(0xa, frame.payload));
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
 * `replayFor(terminalId, message)` returns the replay text, an `{ error }` (or
 * any other) result body, an Error to raise a socket error, `{ close: true }`
 * to close before answering, or `{ frames: [...] }` to send those raw frames.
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
      const message = JSON.parse(raw);
      const { requestId, terminalId } = message.data;
      queueMicrotask(() => {
        const replay = replayFor(terminalId, message);
        if (replay instanceof Error) return this.emit("error", {});
        if (replay?.close) return this.emit("close", { code: 1006 });
        if (Array.isArray(replay?.frames)) {
          for (const frame of replay.frames) this.emit("message", { data: JSON.stringify(frame) });
          return;
        }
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

#!/usr/bin/env node
/**
 * The `/ws` place-text read against the recorded wire shape (ADR-0028): the
 * scrollback is the attach result's `attachment.replay.data`, and that result
 * is the end of the replay.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { createServer } from "node:http";
import { setImmediate as nextTurn } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { startFakeKeplerApi } from "../harness/fake_kepler_api.mjs";
import { isolateEnv } from "../harness/isolated_env.mjs";
import { decodeOneFrame, encodeTextFrame, fakeKeplerSocket } from "../harness/kepler_fake_ws.mjs";
import { readTerminalPlaceText } from "./kepler-ws-place-text.mjs";

// Node 18 has no global WebSocket: every read in this file runs without one.
delete globalThis.WebSocket;

/** A 30-row screen, ANSI stripped: `lines`, then the blank rows that pad it. */
function screenOf(...lines) {
  return lines.join("\r\n") + "\r\n".repeat(30 - lines.length);
}

async function post(api, path, body) {
  const response = await fetch(`${api.apiBase}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return response.json();
}

/** Open the fake's first terminal, which takes the id the fake was given. */
async function openWith(api, terminalId, input) {
  assert.deepEqual(await post(api, "/terminal/start", {}), { terminalId });
  if (input !== undefined) await post(api, "/terminal/input", { terminalId, input });
}

function attachResult(requestId, replayData) {
  return {
    type: "terminal.attachView.result",
    data: {
      requestId,
      attachment: {
        binding: { terminalId: "t1", viewId: "v", nextSeq: 1 },
        replay: { terminalId: "t1", fromSeq: 1, throughSeq: 3, data: replayData, reset: true, truncated: false },
      },
    },
  };
}

test("the read returns the fake's replayed scrollback, ANSI stripped", async () => {
  const api = await startFakeKeplerApi({ terminalId: "t-ws" });
  try {
    await openWith(api, "t-ws", "\u001b[1mLAB-START-LINE\u001b[0m\r\n");
    const text = await readTerminalPlaceText({ apiBase: api.apiBase, terminalId: "t-ws" });
    assert.equal(text, screenOf("LAB-START-LINE"));
  } finally {
    await api.close();
  }
});

test("an empty place reads as a blank screen", async () => {
  const api = await startFakeKeplerApi({ terminalId: "t-empty" });
  try {
    await openWith(api, "t-empty");
    assert.equal(await readTerminalPlaceText({ apiBase: api.apiBase, terminalId: "t-empty" }), screenOf(""));
  } finally {
    await api.close();
  }
});

test("the fake replays one 30-row screen: longer scrollback loses its earliest lines", async () => {
  const api = await startFakeKeplerApi({ terminalId: "t-long" });
  try {
    const lines = Array.from({ length: 40 }, (_, i) => `line ${i + 1}`);
    await openWith(api, "t-long", `START\r\n${lines.join("\r\n")}\r\n$ `);
    const text = await readTerminalPlaceText({ apiBase: api.apiBase, terminalId: "t-long" });
    const rows = text.split("\r\n");
    assert.equal(rows.length, 30);
    assert.equal(rows[0], "line 12");
    assert.equal(rows[28], "line 40");
    assert.equal(rows[29], "$ ");
  } finally {
    await api.close();
  }
});

test("the fake answers an attach to an unknown or closed terminal with the recorded error", async () => {
  const api = await startFakeKeplerApi({ terminalId: "t-gone" });
  const read = (terminalId) => readTerminalPlaceText({ apiBase: api.apiBase, terminalId });
  const recorded = (terminalId) => ({
    message: `KEPLER_TYPED_ERROR:{"code":"TERMINAL_NOT_FOUND","message":"No terminal: this terminal no longer exists.","data":{"terminalId":"${terminalId}"}}`,
  });
  try {
    await assert.rejects(read("nope"), recorded("nope"));
    await openWith(api, "t-gone", "text\r\n");
    await read("t-gone");
    await post(api, "/terminal/close", { terminalId: "t-gone" });
    await assert.rejects(read("t-gone"), recorded("t-gone"));
  } finally {
    await api.close();
  }
});

test("the attach result for this request is the stop: later live frames are not read", async () => {
  let sent;
  const WebSocketImpl = fakeKeplerSocket((_terminalId, message) => {
    sent = message;
    return {
      frames: [
        { type: "_hello", data: {} },
        attachResult("someone-else", "OTHER\r\n"),
        attachResult(message.data.requestId, "START\r\n"),
        { type: "terminal-output-v2", data: { terminalId: "t1", fromSeq: 4, throughSeq: 4, data: "LIVE\r\n" } },
      ],
    };
  });
  const text = await readTerminalPlaceText({ apiBase: "http://127.0.0.1:1", terminalId: "t1", WebSocketImpl });
  assert.equal(text, "START\r\n");
  assert.deepEqual(sent.data.request, { viewId: sent.data.request.viewId, lifecycleBound: true });
  assert.equal(sent.type, "terminal.attachView");
  assert.equal(sent.data.terminalId, "t1");
});

test("an attach error is a hard error", async () => {
  const WebSocketImpl = fakeKeplerSocket(() => ({ error: "TERMINAL_NOT_FOUND" }));
  await assert.rejects(
    readTerminalPlaceText({ apiBase: "http://127.0.0.1:1", terminalId: "t1", WebSocketImpl }),
    /TERMINAL_NOT_FOUND/
  );
});

test("an attach result without replay text is a hard error, never empty text", async () => {
  const WebSocketImpl = fakeKeplerSocket(() => ({}));
  await assert.rejects(
    readTerminalPlaceText({ apiBase: "http://127.0.0.1:1", terminalId: "t1", WebSocketImpl }),
    /replay/
  );
});

test("a socket that closes before the attach result is a hard error", async () => {
  const WebSocketImpl = fakeKeplerSocket(() => ({ close: true }));
  await assert.rejects(
    readTerminalPlaceText({ apiBase: "http://127.0.0.1:1", terminalId: "t1", WebSocketImpl }),
    /closed before/
  );
});

/** The reader as the status loop runs it. `killed` means it was still alive after 10 s. */
function runReader(apiBase, terminalId) {
  const script = fileURLToPath(new URL("./kepler-ws-place-text.mjs", import.meta.url));
  return new Promise((resolve) => {
    execFile(
      process.execPath,
      [script, apiBase, terminalId],
      { env: isolateEnv(process.env), timeout: 10_000 },
      (error, stdout, stderr) => resolve({ code: error?.code ?? 0, killed: error?.killed ?? false, stdout, stderr })
    );
  });
}

test("run directly, the reader prints the place text for the status loop", async () => {
  const api = await startFakeKeplerApi({ terminalId: "t-cli" });
  try {
    await openWith(api, "t-cli", "\u001b[31mFAILED: chain #55 dev-flow gave up\u001b[0m\r\n");
    const result = await runReader(api.apiBase, "t-cli");
    assert.equal(result.code, 0, result.stderr);
    assert.equal(result.stdout, screenOf("FAILED: chain #55 dev-flow gave up"));
  } finally {
    await api.close();
  }
});

/**
 * A server that upgrades `/ws` and leaves every byte after that to the test:
 * `onFrame(frame, socket)` gets each frame the client sends. `accept` overrides
 * the handshake answer.
 */
async function startRawServer(t, onFrame, { accept } = {}) {
  const sockets = new Set();
  const server = createServer();
  server.on("connection", (socket) => sockets.add(socket));
  server.on("upgrade", (request, socket) => {
    socket.on("error", () => {});
    const key = `${request.headers["sec-websocket-key"]}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`;
    socket.write(
      "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n" +
        `Sec-WebSocket-Accept: ${accept ?? createHash("sha1").update(key).digest("base64")}\r\n\r\n`
    );
    let buffer = Buffer.alloc(0);
    socket.on("data", (chunk) => {
      buffer = Buffer.concat([buffer, chunk]);
      for (let frame; (frame = decodeOneFrame(buffer)); buffer = buffer.subarray(frame.total)) onFrame(frame, socket);
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => {
    for (const socket of sockets) socket.destroy();
    server.close();
  });
  return { apiBase: `http://127.0.0.1:${server.address().port}`, server };
}

const replyTo = (frame, text) =>
  Buffer.from(JSON.stringify(attachResult(JSON.parse(frame.payload.toString("utf8")).data.requestId, text)), "utf8");

test("a reply in fragments, with a ping between them, reads as one text and the ping is answered", async (t) => {
  let reply;
  const { apiBase } = await startRawServer(t, (frame, socket) => {
    if (frame.opcode === 0x1) {
      reply = replyTo(frame, "caf\u00e9 START\r\n");
      // The cut falls inside the two-byte character.
      const cut = reply.indexOf(0xc3) + 1;
      const first = reply.subarray(0, cut);
      socket.write(Buffer.concat([Buffer.from([0x01, 126, cut >> 8, cut & 0xff]), first]));
      socket.write(Buffer.from([0x89, 2, 0x68, 0x69]));
      reply = reply.subarray(cut);
    } else if (frame.opcode === 0xa) {
      assert.equal(frame.payload.toString(), "hi");
      socket.write(Buffer.concat([Buffer.from([0x00, 1]), reply.subarray(0, 1)]));
      socket.write(Buffer.concat([Buffer.from([0x80, reply.length - 1]), reply.subarray(1)]));
    }
  });
  assert.equal(await readTerminalPlaceText({ apiBase, terminalId: "t1" }), "caf\u00e9 START\r\n");
});

test("a reply split across TCP chunks, header included, reads whole", async (t) => {
  const { apiBase } = await startRawServer(t, async (frame, socket) => {
    if (frame.opcode !== 0x1) return;
    socket.setNoDelay(true);
    for (const byte of encodeTextFrame(replyTo(frame, "SPLIT\r\n").toString())) {
      socket.write(Buffer.from([byte]));
      await nextTurn();
    }
  });
  assert.equal(await readTerminalPlaceText({ apiBase, terminalId: "t1" }), "SPLIT\r\n");
});

test("a reply over 64 KiB, in the 64-bit length form, reads whole", async (t) => {
  const long = "x".repeat(300_000);
  const { apiBase } = await startRawServer(t, (frame, socket) => {
    if (frame.opcode === 0x1) socket.write(encodeTextFrame(replyTo(frame, long).toString()));
  });
  assert.equal((await readTerminalPlaceText({ apiBase, terminalId: "t1" })).length, 300_000);
});

test("a refused upgrade is a hard error that names the HTTP status", async (t) => {
  const { apiBase, server } = await startRawServer(t, () => {});
  server.removeAllListeners("upgrade");
  server.on("request", (_request, response) => response.writeHead(403).end("no"));
  await assert.rejects(readTerminalPlaceText({ apiBase, terminalId: "t1" }), /WebSocket error connecting to ws:.*HTTP 403/);
});

test("an upgrade with the wrong accept key is a hard error", async (t) => {
  const { apiBase } = await startRawServer(t, () => {}, { accept: "bogus" });
  await assert.rejects(readTerminalPlaceText({ apiBase, terminalId: "t1" }), /Sec-WebSocket-Accept/);
});

test("a server that sends a close frame before the attach result is a hard error", async (t) => {
  const { apiBase } = await startRawServer(t, (frame, socket) => {
    if (frame.opcode === 0x1) socket.write(Buffer.from([0x88, 2, 0x03, 0xe8]));
  });
  await assert.rejects(readTerminalPlaceText({ apiBase, terminalId: "t1" }), /closed before/);
});

test("a timed-out read drops its socket: nothing keeps the process alive when the server never closes", async (t) => {
  const { apiBase } = await startRawServer(t, () => {});
  const reader = new URL("./kepler-ws-place-text.mjs", import.meta.url).href;
  const code = `import { readTerminalPlaceText } from ${JSON.stringify(reader)};
    await readTerminalPlaceText({ apiBase: ${JSON.stringify(apiBase)}, terminalId: "t1", timeoutMs: 200 }).catch((e) => console.log(e.message));`;
  const result = await new Promise((resolve) => {
    execFile(
      process.execPath,
      ["--input-type=module", "-e", code],
      { env: isolateEnv(process.env), timeout: 5_000 },
      (error, stdout) => resolve({ killed: error?.killed ?? false, stdout })
    );
  });
  assert.match(result.stdout, /Timed out reading place text/);
  assert.equal(result.killed, false, "the process ended by itself");
});

test("run directly against a server that upgrades and stays silent, the reader exits nonzero at its timeout", async (t) => {
  const { apiBase } = await startRawServer(t, () => {});
  const result = await runReader(apiBase, "t1");
  assert.equal(result.killed, false, "the process ended by itself");
  assert.equal(result.code, 1);
  assert.match(result.stderr, /Timed out reading place text for terminal t1 within 5000ms/);
  assert.equal(result.stdout, "");
});

#!/usr/bin/env node
/**
 * The `/ws` place-text read against the recorded wire shape (ADR-0028): the
 * scrollback is the attach result's `attachment.replay.data`, and that result
 * is the end of the replay.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { startFakeKeplerApi } from "../harness/fake_kepler_api.mjs";
import { isolateEnv } from "../harness/isolated_env.mjs";
import { fakeKeplerSocket } from "../harness/kepler_fake_ws.mjs";
import { readTerminalPlaceText } from "./kepler-ws-place-text.mjs";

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
    await fetch(`${api.apiBase}/terminal/input`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ terminalId: "t-ws", input: "\u001b[1mLAB-START-LINE\u001b[0m\r\n" }),
    });
    const text = await readTerminalPlaceText({ apiBase: api.apiBase, terminalId: "t-ws" });
    assert.equal(text, "LAB-START-LINE\r\n");
  } finally {
    await api.close();
  }
});

test("an empty place reads as empty text", async () => {
  const api = await startFakeKeplerApi({ terminalId: "t-empty" });
  try {
    assert.equal(await readTerminalPlaceText({ apiBase: api.apiBase, terminalId: "t-empty" }), "");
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

test("run directly, the reader prints the place text for the status loop", async () => {
  const api = await startFakeKeplerApi({ terminalId: "t-cli" });
  try {
    await fetch(`${api.apiBase}/terminal/input`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ terminalId: "t-cli", input: "\u001b[31mFAILED: chain #55 dev-flow gave up\u001b[0m\r\n" }),
    });
    const script = fileURLToPath(new URL("./kepler-ws-place-text.mjs", import.meta.url));
    const result = await new Promise((resolve) => {
      execFile(process.execPath, [script, api.apiBase, "t-cli"], { env: isolateEnv(process.env) }, (error, stdout, stderr) =>
        resolve({ code: error?.code ?? 0, stdout, stderr })
      );
    });
    assert.equal(result.code, 0, result.stderr);
    assert.equal(result.stdout, "FAILED: chain #55 dev-flow gave up\r\n");
  } finally {
    await api.close();
  }
});

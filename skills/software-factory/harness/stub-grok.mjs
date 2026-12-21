#!/usr/bin/env node
/**
 * stub-grok.mjs — PATH stub for the xai slot's `grok` binary (ADR-0027).
 * Exits 0 and writes the handoff path from STUB_AGENT_HANDOFF_PATH when set.
 *
 * Kepler's grok adapter runs `grok agent stdio` and speaks ACP (JSON-RPC, one
 * message per line). In that mode the stub answers `initialize` and
 * `session/new`, writes the handoff when a `session/prompt` arrives, ends the
 * turn, and answers every other request with an empty result. It never calls
 * a model.
 */
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** Write an executable named `grok` that writes the handoff file and exits 0. */
export function writeStubGrok(dir, { handoffPathEnv = "STUB_AGENT_HANDOFF_PATH" } = {}) {
  const bin = join(dir, "bin");
  mkdirSync(bin, { recursive: true });
  const grok = join(bin, "grok");
  writeFileSync(
    grok,
    `#!/usr/bin/env node
import { writeFileSync } from "node:fs";
const path = process.env[${JSON.stringify(handoffPathEnv)}];
const handoff = () => path && writeFileSync(path, "# stub agent handoff\\n", "utf8");
if (process.argv[2] !== "agent" || process.argv[3] !== "stdio") {
  handoff();
  process.exit(0);
}
const reply = (id, result) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, result }) + "\\n");
let pending = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  pending += chunk;
  for (let end = pending.indexOf("\\n"); end >= 0; end = pending.indexOf("\\n")) {
    const line = pending.slice(0, end).trim();
    pending = pending.slice(end + 1);
    if (line === "") continue;
    const message = JSON.parse(line);
    if (message.id === undefined || message.method === undefined) continue;
    if (message.method === "initialize") reply(message.id, { protocolVersion: 1, agentCapabilities: {}, authMethods: [] });
    else if (message.method === "session/new") reply(message.id, { sessionId: "stub-session" });
    else if (message.method === "session/prompt") {
      handoff();
      reply(message.id, { stopReason: "end_turn" });
    } else reply(message.id, {});
  }
});
process.stdin.on("end", () => process.exit(0));
`
  );
  chmodSync(grok, 0o755);
  return bin;
}

/** Write a CLI that exits with the given status immediately (first-minute slot step). */
export function writeExitStub(dir, name, exitCode = 1) {
  const bin = join(dir, "bin");
  mkdirSync(bin, { recursive: true });
  const exe = join(bin, name);
  writeFileSync(exe, `#!/usr/bin/env sh\nexit ${Number(exitCode)}\n`);
  chmodSync(exe, 0o755);
  return bin;
}

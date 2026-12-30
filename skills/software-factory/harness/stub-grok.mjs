#!/usr/bin/env node
/**
 * stub-grok.mjs — PATH stub for the xai slot's `grok` binary (ADR-0027).
 * Exits 0 and writes the handoff path from STUB_AGENT_HANDOFF_PATH when set:
 * a heading, then what it was given (its arguments, or the ACP prompt's text),
 * so a test can see that a prompt reached the agent.
 *
 * With STUB_AGENT_NO_STAGE_ENDING=1 it exits 0 without writing the stage
 * ending record even when the wrapper's identity variables are present.
 * STUB_AGENT_INVOCATION_LOG, when set, appends one JSON line per prompt with
 * the stage, attempt and prompt so a test can observe every launch.
 *
 * The stub has no file extension, so Node 18 loads it as CommonJS: it uses
 * `require`.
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
export function writeStubGrok(dir) {
  const bin = join(dir, "bin");
  mkdirSync(bin, { recursive: true });
  const grok = join(bin, "grok");
  writeFileSync(
    grok,
    `#!/usr/bin/env node
const { appendFileSync, mkdirSync, writeFileSync } = require("node:fs");
const { join } = require("node:path");
const path = process.env.STUB_AGENT_HANDOFF_PATH;
const invocationLog = process.env.STUB_AGENT_INVOCATION_LOG;
const recordInvocation = (prompt) => {
  if (!invocationLog) return;
  appendFileSync(
    invocationLog,
    JSON.stringify({
      stage: process.env.SKILLBOOK_CHAIN_STAGE ?? null,
      attempt: process.env.SKILLBOOK_CHAIN_ATTEMPT ?? null,
      prompt,
    }) + "\\n",
    "utf8"
  );
};
const recordStageEnding = () => {
  if (process.env.STUB_AGENT_NO_STAGE_ENDING === "1") return;
  const spec = process.env.SKILLBOOK_CHAIN_SPEC;
  const stage = process.env.SKILLBOOK_CHAIN_STAGE;
  const attempt = process.env.SKILLBOOK_CHAIN_ATTEMPT;
  const worktree = process.env.SKILLBOOK_CHAIN_WORKTREE;
  if (!spec || !stage || !attempt || !worktree) return;
  const dir = join(worktree, ".scratch", "software-factory");
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, "stage-ending-" + spec + ".json"),
    JSON.stringify({ spec, stage, attempt, ending: "next-stage", at: new Date().toISOString() }, null, 2) + "\\n",
    "utf8"
  );
};
const handoff = (prompt) => {
  recordInvocation(prompt);
  recordStageEnding();
  if (path) writeFileSync(path, "# stub agent handoff\\n" + prompt + "\\n", "utf8");
};
if (process.argv[2] !== "agent" || process.argv[3] !== "stdio") {
  handoff(process.argv.slice(2).join("\\n"));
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
      handoff(message.params.prompt.map((block) => block.text ?? "").join("\\n"));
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

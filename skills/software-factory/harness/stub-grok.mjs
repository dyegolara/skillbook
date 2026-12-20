#!/usr/bin/env node
/**
 * stub-grok.mjs — PATH stub for the xai slot's `grok` binary (ADR-0027).
 * Exits 0 and writes the handoff path from STUB_AGENT_HANDOFF_PATH when set.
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
if (path) writeFileSync(path, "# stub agent handoff\\n", "utf8");
process.exit(0);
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
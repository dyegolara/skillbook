/**
 * Temp leftovers — each run gets its own TMPDIR, which must end empty whether
 * the run passes or fails.
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { isolateEnv } from "../harness/isolated_env.mjs";

const PACK = fileURLToPath(new URL("..", import.meta.url));
const SUITE = "integration/mux-integration.test.mjs";

/** Run `node <args>` with an empty TMPDIR; resolves its exit code, output, and what it left there. */
async function runWithOwnTmp(t, args, vars = {}) {
  const root = mkdtempSync(join(tmpdir(), "leftovers-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const own = join(root, "t");
  mkdirSync(own);
  // This runner's own context would make a nested `node --test` skip its files.
  const { NODE_TEST_CONTEXT: _context, KEPLER_SERVER_ROOT: _tree, HC_LAB_BIN: _hc, MUX_HOSTS: _hosts, ...inherited } = process.env;
  const child = spawn(process.execPath, args, {
    cwd: PACK,
    env: isolateEnv({ ...inherited, TMPDIR: own, ...vars }),
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  for (const stream of [child.stdout, child.stderr]) stream.on("data", (chunk) => (output += chunk));
  const code = await new Promise((resolve, reject) => {
    child.on("error", reject);
    child.on("close", resolve);
  });
  return { code, output, left: readdirSync(own) };
}

describe("temp leftovers", { concurrency: true }, () => {
  for (const args of [
    ["--test", SUITE],
    ["--test", "harness.test.mjs"],
    ["--test", "scripts/launch-stage.test.mjs"],
    ["--test", "scripts/host-place.test.mjs"],
    ["--test", "scripts/host-hc.test.mjs"],
    ["harness/run_fixture.mjs"],
  ]) {
    test(`a passing ${args.at(-1)} leaves nothing`, async (t) => {
      const { code, output, left } = await runWithOwnTmp(t, args);
      assert.equal(code, 0, output);
      assert.deepEqual(left, []);
    });
  }

  test("a suite whose lab hosts cannot start fails and leaves nothing", async (t) => {
    const { code, output, left } = await runWithOwnTmp(t, ["--test", SUITE], {
      MUX_HOSTS: "hc,kepler",
      KEPLER_SERVER_ROOT: "/nonexistent/kepler",
      HC_LAB_BIN: "/nonexistent/hc",
    });
    assert.equal(code, 1, output);
    assert.match(output, /not ok|✖/);
    assert.deepEqual(left, []);
  });

  test("a suite whose stages die after the start line fails and leaves nothing", async (t) => {
    const bin = mkdtempSync(join(tmpdir(), "broken-bash-"));
    t.after(() => rmSync(bin, { recursive: true, force: true }));
    const bash = join(bin, "bash");
    writeFileSync(bash, `#!/bin/sh\ngrep -ho 'CHAIN-STAGE-START: chain #[0-9]* [a-z-]*' "$1" | head -n 1\nexit 1\n`);
    chmodSync(bash, 0o755);
    const pattern = "^(kepler fake|hc fake|none host|flow chainStart on none)";
    const { code, output, left } = await runWithOwnTmp(t, ["--test", `--test-name-pattern=${pattern}`, SUITE], {
      PATH: `${bin}:${process.env.PATH}`,
    });
    assert.equal(code, 1, output);
    assert.match(output, /stub agent handoff at .* not observed/, "a flow got as far as its handoff");
    assert.deepEqual(left, []);
  });
});

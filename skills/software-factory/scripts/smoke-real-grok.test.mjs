import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { isolateEnv, ownTempRoot } from "../harness/isolated_env.mjs";

ownTempRoot();

const SMOKE = fileURLToPath(new URL("./smoke-real-grok.mjs", import.meta.url));

/** Run the command with `PATH` as its whole search path, so no installed `grok` is reachable. */
function smoke(PATH, env = {}) {
  return spawnSync(process.execPath, [SMOKE, "hello"], {
    encoding: "utf8",
    env: isolateEnv({ PATH, DEV_ENV_MODEL_DEV_FLOW: "xai/stub-model", ...env }),
  });
}

test("smoke:grok says why grok could not start and exits 1", () => {
  const result = smoke(mkdtempSync(join(tmpdir(), "no-grok-")));
  assert.equal(result.stderr, "spawnSync grok ENOENT\n");
  assert.equal(result.status, 1);
});

test("smoke:grok passes on the exit status of a grok that started and adds no output", () => {
  const bin = mkdtempSync(join(tmpdir(), "stub-grok-"));
  writeFileSync(join(bin, "grok"), "#!/bin/sh\nexit 7\n", { mode: 0o755 });
  const result = smoke(bin);
  assert.equal(result.status, 7);
  assert.equal(result.stdout, "");
  assert.equal(result.stderr, "");
});

test("smoke:grok ignores inherited per-stage Provider variables", () => {
  const bin = mkdtempSync(join(tmpdir(), "stub-grok-"));
  writeFileSync(join(bin, "grok"), "#!/bin/sh\nexit 7\n", { mode: 0o755 });
  for (const name of [
    "DEV_ENV_PROVIDER_DEV_FLOW",
    "DEV_ENV_PROVIDER_FALLBACK_1_DEV_FLOW",
    "DEV_ENV_PROVIDER_FALLBACK_2_DEV_FLOW",
  ]) {
    const result = smoke(bin, { [name]: "anthropic" });
    assert.equal(result.status, 7, name);
    assert.equal(result.stderr, "", name);
  }
});

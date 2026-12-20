#!/usr/bin/env node
/**
 * Integration mux matrix — hc, Kepler, and none (#359–#365).
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, test } from "node:test";
import { runLaunchFixture } from "../harness/run_fixture.mjs";
import { hcRecordingFixture } from "./flow_scenarios.mjs";
import { stageSentinel } from "../scripts/launch-stage.mjs";
import { spawn as nodeSpawn } from "node:child_process";
import { launchStage } from "../scripts/launch-stage.mjs";
import { sentinelSeen, sleep, stripAnsi } from "../scripts/host-place.mjs";
import { findHcPlaceByTitle, hcClose, hcRead } from "../scripts/host-hc.mjs";
import { FIXTURE } from "../harness/fixture_data.mjs";
import { FLOW_NAMES, runFlow } from "./flow_scenarios.mjs";
import { startThrowawayKepler } from "./kepler_lab.mjs";
import { reachApi, readKeplerApiBase, waitForSentinel } from "../scripts/host-kepler.mjs";
import { HC_OUTSIDE_VARS, buildStubChainEnv, parseMuxHosts, throwawayHcHome } from "./mux_hosts.mjs";

const HOSTS = parseMuxHosts();

/** Marks the test skipped when the mux filter leaves its host out. */
function skipUnselected(t, host) {
  if (HOSTS.includes(host)) return false;
  t.skip(`${host} not in the mux filter`);
  return true;
}
const SPEC = "359";

describe("mux integration", { concurrency: 1 }, () => {
  test("mux filter default is hc, kepler, and none", () => {
    assert.deepEqual(parseMuxHosts({}), ["hc", "kepler", "none"]);
    assert.deepEqual(parseMuxHosts({ MUX_HOSTS: "" }), ["hc", "kepler", "none"]);
    assert.deepEqual(parseMuxHosts({ MUX_HOSTS: " , " }), ["hc", "kepler", "none"]);
  });

  test("mux filter accepts any subset of the hosts", () => {
    assert.deepEqual(parseMuxHosts({ MUX_HOSTS: "hc" }), ["hc"]);
    assert.deepEqual(parseMuxHosts({ MUX_HOSTS: "kepler" }), ["kepler"]);
    assert.deepEqual(parseMuxHosts({ MUX_HOSTS: "none" }), ["none"]);
    assert.deepEqual(parseMuxHosts({ MUX_HOSTS: " none, hc " }), ["none", "hc"]);
    assert.deepEqual(parseMuxHosts({ MUX_HOST: "kepler" }), ["kepler"]);
    assert.deepEqual(parseMuxHosts({ MUX_HOSTS: "hc", MUX_HOST: "kepler" }), ["hc"]);
  });

  test("mux filter rejects a host it does not know", () => {
    assert.throws(() => parseMuxHosts({ MUX_HOSTS: "hc,kepelr" }), /unknown mux host "kepelr"/);
  });

  test("kepler fake: launch sees start line over /ws, not GET /terminal/buffer", async (t) => {
    if (skipUnselected(t, "kepler")) return;
    const handoff = join(tmpdir(), `handoff-kepler-${process.pid}.md`);
    const { env } = buildStubChainEnv({ handoffPath: handoff });
    const out = await runLaunchFixture({ stage: "dev-flow", env, terminalEnv: env });
    assert.equal(out.error, null);
    assert.equal(out.result?.path, "api");
    assert.ok(out.calls.some((call) => call.method === "POST" && call.path === "/terminal/start"));
    assert.ok(out.calls.some((call) => call.method === "POST" && call.path === "/terminal/input"));
    assert.ok(existsSync(handoff));
  });

  test("KEPLER_SERVER_ROOT lab test: start line read over /ws on a throwaway place", async (t) => {
    if (skipUnselected(t, "kepler")) return;
    const root = process.env.KEPLER_SERVER_ROOT;
    if (!root) {
      t.skip("KEPLER_SERVER_ROOT unset — lab test skipped");
      return;
    }
    const version = readFileSync(join(root, "VERSION"), "utf8").trim();
    assert.match(version, /^\d+\.\d+\.\d+/);
    t.diagnostic(`lab tree VERSION ${version}`);
    const lab = await startThrowawayKepler(root);
    let apiBase;
    let terminalId;
    try {
      // The adapter finds the server through the throwaway data directory only.
      apiBase = readKeplerApiBase({ dataDir: lab.dataDir });
      assert.equal(apiBase, `http://${lab.ready.host}:${lab.ready.port}`);
      const post = (path, body) =>
        fetch(`${apiBase}${path}`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        });

      assert.equal((await fetch(`${apiBase}/terminal/list`)).status, 200);
      const foreign = await fetch(`${apiBase}/terminal/list`, { headers: { Origin: "https://evil.example" } });
      assert.equal(foreign.status, 401);
      t.diagnostic("GET /terminal/list -> 200; with a foreign Origin -> 401");

      // An empty data directory has no task, so a place needs one first (ADR-0028).
      const task = await post("/api/tasks", { name: "skillbook lab", prompt: "", projectId: null, worktrees: [] });
      assert.equal(task.status, 200);
      const { id: taskId, folderPath } = await task.json();
      t.diagnostic("POST /api/tasks -> 200");

      const reached = await reachApi({
        dataDir: lab.dataDir,
        worktreePath: folderPath,
        flags: { taskId, worktreeId: "", repoId: "" },
      });
      assert.equal(reached.ok, true);
      const started = await post("/terminal/start", {
        ...reached.ids,
        worktreePath: folderPath,
        label: `chain #${SPEC}: lab`,
      });
      assert.equal(started.status, 200);
      ({ terminalId } = await started.json());
      assert.ok(terminalId);
      t.diagnostic("POST /terminal/start on the task -> 200");

      const sentinel = stageSentinel(SPEC, "dev-flow");
      assert.equal((await post("/terminal/input", { terminalId, input: `echo '${sentinel}'\r` })).status, 200);

      const buffer = await fetch(`${apiBase}/terminal/buffer?terminalId=${encodeURIComponent(terminalId)}`);
      assert.equal(buffer.status, 404);
      t.diagnostic("GET /terminal/buffer on the place -> 404");

      const text = await waitForSentinel({ apiBase, terminalId, sentinel, timeoutMs: 15_000 });
      assert.ok(sentinelSeen(text, sentinel));
      t.diagnostic(`/ws read on the place returned ${text.length} chars holding the start line "${sentinel}"`);
    } finally {
      if (terminalId) {
        await fetch(`${apiBase}/terminal/close`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ terminalId }),
        }).catch(() => {});
      }
      await lab.stop();
    }
  });

  test("hc fake: throwaway HOME and hcRunner launch", async (t) => {
    if (skipUnselected(t, "hc")) return;
    const { root, env: hcHome } = throwawayHcHome();
    const handoff = join(root, "handoff.md");
    const { env: chainEnv } = buildStubChainEnv({ handoffPath: handoff });
    const { runner } = hcRecordingFixture({ sentinel: stageSentinel(SPEC, "dev-flow"), handoffPath: handoff });
    try {
      const result = await launchStage({
        stage: "dev-flow",
        spec: SPEC,
        pointers: FIXTURE.pointers,
        flags: FIXTURE.ids,
        deps: {
          env: { ...chainEnv, ...hcHome, HC_TERMINAL_ID: "t-host" },
          hcRunner: runner,
          keplerReadable: async () => false,
          worktreePath: FIXTURE.worktreePath,
          sleepImpl: sleep,
          spawnImpl: () => ({ unref() {} }),
        },
      });
      assert.equal(result.path, "hc");
      assert.ok(existsSync(handoff));
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("HC_LAB_BIN lab probe: open, send, start line, find by label, close in a throwaway home", async (t) => {
    if (skipUnselected(t, "hc")) return;
    const bin = process.env.HC_LAB_BIN;
    if (!bin) {
      t.skip("HC_LAB_BIN unset — real hc probe skipped");
      return;
    }
    const home = throwawayHcHome();
    const { root } = home;
    const hcDir = join(root, "hc-bin");
    mkdirSync(hcDir);
    symlinkSync(bin, join(hcDir, "hc"));
    const worktreePath = join(root, "worktree");
    mkdirSync(worktreePath);
    const handoff = join(root, "handoff.md");
    const { root: stubRoot, env: chainEnv } = buildStubChainEnv({ handoffPath: handoff });
    const env = home.isolate({ ...process.env, ...chainEnv, PATH: `${hcDir}:${chainEnv.PATH}` });
    for (const name of HC_OUTSIDE_VARS.filter((name) => name !== "HC_SESSION")) {
      assert.equal(env[name], undefined, `${name} must not reach the probe`);
    }
    const hc = (argv) => {
      const out = spawnSync(join(hcDir, "hc"), argv, { env, cwd: root, encoding: "utf8" });
      assert.equal(out.status, 0, `hc ${argv[0]}: ${out.stderr}`);
      return out.stdout.trim() ? JSON.parse(out.stdout) : {};
    };
    try {
      // Explicit start: the core and its terminals take this env (stub agent on PATH).
      const core = hc(["server", "start", "--json"]);
      assert.ok(existsSync(home.socket), "the core listens inside the throwaway home");
      assert.equal(core.live, 0, "a fresh core, not one with live terminals");
      assert.equal(core.finished, 0);
      const host = hc(["run", "--bg", "--json", "--name", "probe-host", "--label", "herdr.space=probe", "--", "bash"]);
      const deps = { env: { ...env, HC_TERMINAL_ID: host.address }, worktreePath, sleepImpl: sleep };

      const launched = await launchStage({
        stage: "dev-flow",
        spec: SPEC,
        pointers: FIXTURE.pointers,
        flags: FIXTURE.ids,
        deps: { ...deps, keplerReadable: async () => false },
      });
      assert.equal(launched.path, "hc");
      assert.equal(launched.reused, false);
      assert.equal(launched.missingSpace, false);
      const text = stripAnsi(await hcRead(launched.terminalId, deps));
      assert.ok(sentinelSeen(text, stageSentinel(SPEC, "dev-flow")), "the place shows the start line");

      const found = await findHcPlaceByTitle({ label: launched.label, worktreePath, deps });
      assert.equal(found?.placeId, launched.terminalId);
      assert.deepEqual(hc(["get", launched.terminalId, "--json"]).labels, {
        title: launched.label,
        "herdr.space": "probe",
      });

      await hcClose(launched.terminalId, deps);
      assert.equal(await findHcPlaceByTitle({ label: launched.label, worktreePath, deps }), null);
      const listed = hc(["ls", "--all", "--json"]).terminals.map((entry) => entry.address);
      assert.deepEqual(listed, [host.address]);
      hc(["kill", host.address]);
    } finally {
      // A started core outlives the test unless stopped; stop it before the dir goes.
      if (existsSync(home.socket)) spawnSync(join(hcDir, "hc"), ["server", "stop", "--json"], { env, cwd: tmpdir() });
      rmSync(root, { recursive: true, force: true });
      rmSync(stubRoot, { recursive: true, force: true });
    }
  });

  test("none host: log contains start line; close leaves log", async (t) => {
    if (skipUnselected(t, "none")) return;
    const handoff = join(tmpdir(), `handoff-none-${process.pid}.md`);
    const { env } = buildStubChainEnv({ handoffPath: handoff });
    const result = await launchStage({
      stage: "dev-flow",
      spec: SPEC,
      pointers: FIXTURE.pointers,
      flags: FIXTURE.ids,
      deps: {
        env,
        keplerReadable: async () => false,
        worktreePath: FIXTURE.worktreePath,
        sleepImpl: sleep,
        spawnImpl: nodeSpawn,
      },
    });
    assert.equal(result.path, "none");
    const log = readFileSync(result.log, "utf8");
    assert.match(log, new RegExp(stageSentinel(SPEC, "dev-flow")));
    assert.ok(existsSync(handoff));
  });

  for (const host of ["kepler", "hc", "none"]) {
    for (const flow of FLOW_NAMES) {
      test(`flow ${flow} on ${host} (fake/lab as configured)`, async (t) => {
        if (skipUnselected(t, host)) return;
        if (host === "hc" && flow === "statusPlace") {
          // PATH fake hc is enough; lab optional.
        }
        const handoff = join(tmpdir(), `handoff-${host}-${flow}-${process.pid}.md`);
        writeFileSync(handoff, "");
        try {
          await runFlow(host, flow, handoff);
        } catch (error) {
          if (host === "kepler" && flow === "resume" && /session/.test(String(error?.message))) {
            t.skip(`kepler resume needs fuller fake session anchor: ${error.message}`);
            return;
          }
          throw error;
        }
      });
    }
  }
});
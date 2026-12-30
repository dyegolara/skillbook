#!/usr/bin/env node
/**
 * Integration mux matrix — hc, Kepler, and none (#359–#365).
 */
import assert from "node:assert/strict";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, test } from "node:test";
import { ownTempRoot } from "../harness/isolated_env.mjs";
import { runLaunchFixture } from "../harness/run_fixture.mjs";
import { stageSentinel } from "../scripts/chain-wrapper.mjs";
import { launchStage } from "../scripts/launch-stage.mjs";
import { sentinelSeen, sleep, stripAnsi } from "../scripts/host-place.mjs";
import { findHcPlaceByTitle, hcClose, hcGetTerminal, hcRead, openHcPlace } from "../scripts/host-hc.mjs";
import { FIXTURE } from "../harness/fixture_data.mjs";
import { tmuxOnPath } from "../scripts/host-tmux.mjs";
import {
  FLOW_NAMES,
  assertResumes,
  deliveredResumeCommand,
  eventually,
  fakeHcRunner,
  flowHostKind,
  keplerStartLine,
  runFlow,
  startFlowHost,
} from "./flow_scenarios.mjs";
import { AGENT_BINARIES, closeKeplerTerminal, createKeplerTask, startThrowawayKepler } from "./kepler_lab.mjs";
import { reachApi, readKeplerApiBase } from "../scripts/kepler-ids.mjs";
import { providerAgent } from "../scripts/env-defaults.mjs";
import { openWakeSession } from "../scripts/open-wake-session.mjs";
import { ALL_MUX_HOSTS, INTEGRATION_SPEC, buildStubChainEnv, parseMuxHosts, throwawayHcHome } from "./mux_hosts.mjs";
import { startThrowawayHc } from "./hc_lab.mjs";

ownTempRoot();

const HOSTS = parseMuxHosts();

/** Marks the test skipped when the mux filter leaves its multiplexer host out. */
function skipUnselected(t, host) {
  if (HOSTS.includes(host)) return false;
  t.skip(`${host} not in the mux filter`);
  return true;
}

/** Marks a tmux case skipped with its note when the tmux binary is missing. */
function skipMissingTmux(t, host) {
  if (host !== "tmux" || tmuxOnPath(process.env)) return false;
  t.skip("tmux binary not on PATH — tmux cases skipped");
  return true;
}

/** What an environment must never carry into a harness process: the operator's multiplexer hosts and mux. */
const OPERATOR_VARS = Object.freeze({
  HC_SOCKET: "/operator/hc.sock",
  HC_SESSION: "operator",
  HC_SCOPE: "operator",
  HC_TERMINAL_ID: "t-operator",
  HC_TERMINAL_SOCKET: "/operator/terminal.sock",
  TMUX: "/operator/tmux.sock,1,0",
  TMUX_PANE: "%99",
  TMUX_TMPDIR: "/operator/tmux",
  XDG_RUNTIME_DIR: "/operator/run",
  DBUS_SESSION_BUS_ADDRESS: "unix:path=/operator/bus",
});

function writeExecutable(path, body) {
  writeFileSync(path, body);
  chmodSync(path, 0o755);
}

/**
 * Stand in for an operator who runs the suite inside a live hc terminal with
 * Kepler installed: this process gets their variables, a HOME that names a
 * recording Kepler, and a recording `hc` and agents first on PATH. `hits`
 * returns every call that reached one of them. Undone when the test ends.
 */
async function asOperator(t) {
  const root = mkdtempSync(join(tmpdir(), "skillbook-operator-"));
  const log = join(root, "hits.log");
  const requests = [];
  const kepler = http.createServer((request, response) => {
    requests.push(`kepler ${request.method} ${request.url}`);
    response.writeHead(500).end();
  });
  await new Promise((resolve) => kepler.listen(0, "127.0.0.1", resolve));
  const home = join(root, "home");
  const data = join(home, ".kepler-server", "data");
  const bin = join(root, "bin");
  for (const dir of [data, bin]) mkdirSync(dir, { recursive: true });
  writeFileSync(join(data, "server.host"), "127.0.0.1");
  writeFileSync(join(data, "server.port"), String(kepler.address().port));
  for (const name of ["hc", ...AGENT_BINARIES]) {
    writeExecutable(join(bin, name), `#!/bin/sh\necho "${name} $*" >> '${log}'\necho '{}'\n`);
  }
  const saved = { ...process.env };
  Object.assign(process.env, OPERATOR_VARS, { HOME: home, PATH: `${bin}:${process.env.PATH}` });
  for (const name of ["XDG_CONFIG_HOME", "XDG_STATE_HOME", "XDG_DATA_HOME"]) process.env[name] = join(home, name);
  t.after(async () => {
    for (const name of Object.keys(process.env)) if (!(name in saved)) delete process.env[name];
    Object.assign(process.env, saved);
    kepler.closeAllConnections?.();
    await new Promise((resolve) => kepler.close(resolve));
    rmSync(root, { recursive: true, force: true });
  });
  return {
    root,
    home,
    hits: () => [...(existsSync(log) ? readFileSync(log, "utf8").trim().split("\n") : []), ...requests],
  };
}

const TMUX_PANE_VARS = new Set(["TMUX", "TMUX_PANE", "TMUX_TMPDIR"]);

/** Assert that `env` (a `NAME=value` dump) is cut off from the operator. */
function assertIsolated(dump, operatorHome, what) {
  const env = Object.fromEntries(
    dump.split("\n").filter((line) => line.includes("=")).map((line) => [line.slice(0, line.indexOf("=")), line.slice(line.indexOf("=") + 1)])
  );
  for (const name of Object.keys(OPERATOR_VARS)) {
    if (TMUX_PANE_VARS.has(name)) {
      // A tmux place gets its own throwaway TMUX/TMUX_PANE, never the operator's.
      assert.notEqual(env[name], OPERATOR_VARS[name], `${what}: ${name} is the operator's`);
      if (env[name] !== undefined && name !== "TMUX_PANE") {
        assert.ok(env[name].startsWith(tmpdir()), `${what}: ${name} ${env[name]} is not throwaway`);
      }
      if (name === "TMUX_PANE" && env[name] !== undefined) assert.match(env[name], /^%\d+$/);
      continue;
    }
    assert.equal(env[name], undefined, `${what}: ${name} leaked`);
  }
  assert.ok(env.HOME, `${what}: HOME is set, so nothing falls back to the login home`);
  assert.notEqual(env.HOME, operatorHome, `${what}: HOME is the operator's`);
  assert.ok(env.HOME.startsWith(tmpdir()), `${what}: HOME ${env.HOME} is not throwaway`);
  assert.equal(env.XDG_CONFIG_HOME, join(env.HOME, ".config"), what);
  assert.equal(env.XDG_STATE_HOME, join(env.HOME, ".local", "state"), what);
  assert.equal(env.XDG_DATA_HOME, join(env.HOME, ".local", "share"), what);
}

describe("mux integration", { concurrency: 1 }, () => {
  test("mux filter default is hc, kepler, tmux, and none", () => {
    assert.deepEqual(parseMuxHosts({}), ["hc", "kepler", "tmux", "none"]);
    assert.deepEqual(parseMuxHosts({ MUX_HOSTS: "" }), ["hc", "kepler", "tmux", "none"]);
    assert.deepEqual(parseMuxHosts({ MUX_HOSTS: " , " }), ["hc", "kepler", "tmux", "none"]);
  });

  test("mux filter accepts any subset of the multiplexer hosts", () => {
    assert.deepEqual(parseMuxHosts({ MUX_HOSTS: "hc" }), ["hc"]);
    assert.deepEqual(parseMuxHosts({ MUX_HOSTS: "kepler" }), ["kepler"]);
    assert.deepEqual(parseMuxHosts({ MUX_HOSTS: "tmux" }), ["tmux"]);
    assert.deepEqual(parseMuxHosts({ MUX_HOSTS: "none" }), ["none"]);
    assert.deepEqual(parseMuxHosts({ MUX_HOSTS: " none, hc " }), ["none", "hc"]);
  });

  test("mux filter rejects a multiplexer host it does not know", () => {
    assert.throws(() => parseMuxHosts({ MUX_HOSTS: "hc,kepelr" }), /unknown multiplexer host "kepelr"/);
  });

  test("flows run on the real multiplexer host when its lab env is set, on the fake otherwise", () => {
    assert.equal(flowHostKind("kepler", {}), "fake");
    assert.equal(flowHostKind("kepler", { KEPLER_SERVER_ROOT: "" }), "fake");
    assert.equal(flowHostKind("kepler", { KEPLER_SERVER_ROOT: "/lab/kepler" }), "lab");
    assert.equal(flowHostKind("kepler", { HC_LAB_BIN: "/lab/hc" }), "fake");
    assert.equal(flowHostKind("hc", {}), "fake");
    assert.equal(flowHostKind("hc", { HC_LAB_BIN: "/lab/hc" }), "lab");
    assert.equal(flowHostKind("hc", { KEPLER_SERVER_ROOT: "/lab/kepler" }), "fake");
    assert.equal(flowHostKind("tmux", {}), "real");
    assert.equal(flowHostKind("tmux", { HC_LAB_BIN: "/lab/hc", KEPLER_SERVER_ROOT: "/lab/kepler" }), "real");
    assert.equal(flowHostKind("none", { KEPLER_SERVER_ROOT: "/lab/kepler", HC_LAB_BIN: "/lab/hc" }), "none");
  });

  test("kepler fake: launch sees start line over /ws, not GET /terminal/buffer", async (t) => {
    if (skipUnselected(t, "kepler")) return;
    const handoff = join(tmpdir(), `handoff-kepler-${process.pid}.md`);
    const { env } = buildStubChainEnv({ handoffPath: handoff });
    const out = await runLaunchFixture({ stage: "dev-flow", env, terminalEnv: env, execute: true });
    assert.equal(out.error, null);
    assert.equal(out.result?.kind, "api");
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

      const { flags, worktreePath: folderPath } = await createKeplerTask(apiBase, "skillbook lab");
      t.diagnostic("POST /api/tasks -> 200");

      const reached = await reachApi({ dataDir: lab.dataDir, worktreePath: folderPath, flags });
      assert.equal(reached.ok, true);
      const started = await post("/terminal/start", {
        ...reached.ids,
        worktreePath: folderPath,
        label: `chain #${INTEGRATION_SPEC}: lab`,
      });
      assert.equal(started.status, 200);
      ({ terminalId } = await started.json());
      assert.ok(terminalId);
      t.diagnostic("POST /terminal/start on the task -> 200");

      const sentinel = stageSentinel(INTEGRATION_SPEC, "dev-flow");
      assert.equal((await post("/terminal/input", { terminalId, input: `echo '${sentinel}'\r` })).status, 200);

      const buffer = await fetch(`${apiBase}/terminal/buffer?terminalId=${encodeURIComponent(terminalId)}`);
      assert.equal(buffer.status, 404);
      t.diagnostic("GET /terminal/buffer on the place -> 404");

      const text = await keplerStartLine({ apiBase, terminalId, sentinel, timeoutMs: 15_000 });
      assert.ok(sentinelSeen(text, sentinel));
      t.diagnostic(`/ws read on the place returned ${text.length} chars holding the start line "${sentinel}"`);
    } finally {
      if (terminalId) await closeKeplerTerminal(apiBase, terminalId).catch(() => {});
      await lab.stop();
    }
  });

  test("hc fake: throwaway HOME and hcRunner launch", async (t) => {
    if (skipUnselected(t, "hc")) return;
    const { root, env: hcHome } = throwawayHcHome();
    const handoff = join(root, "handoff.md");
    const { env: chainEnv } = buildStubChainEnv({ handoffPath: handoff });
    const hcRunner = fakeHcRunner({ env: { ...chainEnv, ...hcHome } });
    try {
      const result = await launchStage({
        stage: "dev-flow",
        spec: INTEGRATION_SPEC,
        pointers: FIXTURE.pointers,
        flags: FIXTURE.ids,
        deps: {
          env: { ...chainEnv, ...hcHome, HC_TERMINAL_ID: "t-host" },
          hcRunner,
          keplerReadable: async () => false,
          worktreePath: FIXTURE.worktreePath,
          sleepImpl: sleep,
          spawnImpl: () => ({ unref() {} }),
        },
      });
      assert.equal(result.kind, "place");
      assert.match(readFileSync(handoff, "utf8"), /stub agent handoff/);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("hc fake: a place is live on a bare shell and finished once its program exits", async (t) => {
    if (skipUnselected(t, "hc")) return;
    const deps = { env: { HC_TERMINAL_ID: "t-host" }, hcRunner: fakeHcRunner({ env: {} }), worktreePath: FIXTURE.worktreePath };
    const stateOn = async (label, program) => {
      const { placeId } = await openHcPlace({ label, program, deps });
      return (await hcGetTerminal(placeId, deps)).terminal.state;
    };
    assert.equal(await stateOn("shell", ["bash"]), "live");
    assert.equal(await stateOn("program", ["true"]), "finished");
    assert.equal(await stateOn("shell command", ["bash", "-c", "true"]), "finished");
  });

  test("HC_LAB_BIN lab probe: open, send, start line, find by label, close in a throwaway home", async (t) => {
    if (skipUnselected(t, "hc")) return;
    const bin = process.env.HC_LAB_BIN;
    if (!bin) {
      t.skip("HC_LAB_BIN unset — real hc probe skipped");
      return;
    }
    const handoff = join(tmpdir(), `handoff-hc-probe-${process.pid}.md`);
    const { root: stubRoot, env: chainEnv } = buildStubChainEnv({ handoffPath: handoff });
    const lab = startThrowawayHc(bin, { env: chainEnv });
    const { hc, worktreePath } = lab;
    try {
      const deps = { ...lab.deps, sleepImpl: sleep };

      const launched = await launchStage({
        stage: "dev-flow",
        spec: INTEGRATION_SPEC,
        pointers: FIXTURE.pointers,
        flags: FIXTURE.ids,
        deps: { ...deps, keplerReadable: async () => false },
      });
      assert.equal(launched.kind, "place");
      assert.equal(launched.reused, false);
      assert.equal(launched.missingSpace, false);
      const text = stripAnsi(await hcRead(launched.terminalId, deps));
      assert.ok(sentinelSeen(text, stageSentinel(INTEGRATION_SPEC, "dev-flow")), "the place shows the start line");

      const found = await findHcPlaceByTitle({ label: launched.label, worktreePath, deps });
      assert.equal(found?.placeId, launched.terminalId);
      assert.deepEqual(hc(["get", launched.terminalId, "--json"]).labels, {
        title: launched.label,
        "herdr.space": "probe",
      });

      await hcClose(launched.terminalId, deps);
      assert.equal(await findHcPlaceByTitle({ label: launched.label, worktreePath, deps }), null);
      const listed = hc(["ls", "--all", "--json"]).terminals.map((entry) => entry.address);
      assert.deepEqual(listed, [lab.hostAddress]);
      hc(["kill", lab.hostAddress]);
    } finally {
      try {
        lab.stop();
      } finally {
        rmSync(stubRoot, { recursive: true, force: true });
        rmSync(handoff, { force: true });
      }
    }
  });

  test("none multiplexer host: log contains start line", async (t) => {
    if (skipUnselected(t, "none")) return;
    const handoff = join(tmpdir(), `handoff-none-${process.pid}.md`);
    const { env } = buildStubChainEnv({ handoffPath: handoff });
    const observer = await startFlowHost("none", { env });
    try {
      const result = await launchStage({
        stage: "dev-flow",
        spec: INTEGRATION_SPEC,
        pointers: FIXTURE.pointers,
        flags: observer.flags,
        deps: observer.deps,
      });
      assert.equal(result.kind, "none");
      const chainFiles = join(observer.worktreePath, ".scratch", "software-factory");
      assert.ok(result.log.startsWith(join(chainFiles, "stage-logs")), `the none log lives under the worktree chain files: ${result.log}`);
      assert.ok(
        readdirSync(chainFiles).some((name) => name.startsWith("skillbook-chain-")),
        "the launch script lives under the worktree chain files"
      );
      const log = readFileSync(result.log, "utf8");
      assert.match(log, new RegExp(stageSentinel(INTEGRATION_SPEC, "dev-flow")));
      assert.equal(await observer.stageExit(result), 0);
      assert.ok(existsSync(handoff));
    } finally {
      await observer.stop();
    }
  });

  for (const host of ALL_MUX_HOSTS) {
    test(`a failing stub agent on ${host} reaches no operator hc, Kepler, or agent`, async (t) => {
      if (skipUnselected(t, host)) return;
      if (skipMissingTmux(t, host)) return;
      if (flowHostKind(host) === "lab") {
        t.skip(`${host} is a lab here; this test covers the fake`);
        return;
      }
      const operator = await asOperator(t);
      const dumps = join(operator.root, "dumps");
      const worktreePath = join(operator.root, "worktree");
      for (const dir of [dumps, worktreePath]) mkdirSync(dir);
      const { root, env, bin } = buildStubChainEnv();
      t.after(() => rmSync(root, { recursive: true, force: true }));
      // Before any launch: without a HOME here, the stage would read the login home.
      assert.ok(host !== "none" || env.HOME, "the none multiplexer host stage env carries a HOME");
      writeExecutable(
        join(bin, "grok"),
        `#!/bin/sh\nenv > '${operator.root}'/dump.$$\nmv '${operator.root}'/dump.$$ '${dumps}'/$$\nexit 1\n`
      );

      const observer = await startFlowHost(host, { env });
      // The give-up path writes its stalled marker in the worktree.
      const deps = { ...observer.deps, worktreePath };
      const wake = {
        stage: "dev-flow",
        spec: INTEGRATION_SPEC,
        resumeCommand: "resume-command-fixture",
        agent: providerAgent("xai"),
        route: "slotStep",
        flags: observer.flags,
        deps,
      };
      try {
        const launched = await launchStage({
          stage: "dev-flow",
          spec: INTEGRATION_SPEC,
          pointers: FIXTURE.pointers,
          flags: observer.flags,
          deps,
        });
        if (host === "none") await observer.stageExit(launched);
        if (host === "tmux") {
          // Inside a tmux window the wrapper's wake opens a real wake place and
          // runs the stub agent there too; the place keeps the FAILED marker.
          const text = await eventually(async () => {
            const current = stripAnsi(await observer.placeText(launched));
            return /FAILED: chain #359 dev-flow gave up/.test(current) && current;
          }, "the FAILED marker in the tmux stage place");
          assert.deepEqual(operator.hits(), []);
          await eventually(async () => {
            const current = stripAnsi(await observer.placeText(launched));
            return /open-wake-session: woke chain #359: wake/.test(current) && current;
          }, "the wake result in the tmux stage place");
          const resume = /FAILED: resume with: ([^\r\n]+)/.exec(text)?.[1];
          assert.ok(resume, `no resume command in: ${text}`);
          await eventually(() => readdirSync(dumps).length >= 2, "the stage and its wake agent ran");
          assert.equal(readdirSync(dumps).length, 2, "the stub agent ran for the stage and the wake");
          // The command the wrapper itself built and printed starts the stage again.
          await assertResumes(resume, worktreePath);
          const opened = await openWakeSession(wake);
          assert.equal(opened.kind, "place");
          await eventually(() => readdirSync(dumps).length >= 3, "the explicit wake agent ran");
          assert.equal(readdirSync(dumps).length, 3, "the stub agent ran for the explicit wake");
        } else {
          const text = stripAnsi(await observer.placeText(launched));
          assert.deepEqual(operator.hits(), []);
          assert.match(text, /FAILED: chain #359 dev-flow gave up/);
          // The wake helper ran, found no multiplexer host, and printed its person pause.
          assert.match(text, /open-wake-session: no multiplexer is hosting this conversation/);
          assert.match(text, /open-wake-session: handoff: none named in the resume command/);
          assert.match(text, /open-wake-session: resume with this exact command:/);
          assert.equal(readdirSync(dumps).length, 1, "the stub agent ran once, for the stage");
          // The command the wrapper itself built and printed starts the stage again.
          await assertResumes(deliveredResumeCommand(text), worktreePath);

          // A place opened on the agent itself: Kepler's ACP turn, hc's program launch.
          if (host !== "none") {
            await openWakeSession(wake);
            assert.equal(readdirSync(dumps).length, 2, "the stub agent ran for the wake");
          }
        }
        for (const name of readdirSync(dumps)) assertIsolated(readFileSync(join(dumps, name), "utf8"), operator.home, host);
        assert.deepEqual(operator.hits(), []);
      } finally {
        await observer.stop();
      }
    });
  }

  test("the throwaway Kepler server env is cut off from the operator", async (t) => {
    if (skipUnselected(t, "kepler")) return;
    const operator = await asOperator(t);
    // A server tree whose `bin/node` dumps its env, asks each agent CLI on its
    // PATH for a version as the real one does, and reports ready.
    const tree = join(operator.root, "tree");
    const dump = join(operator.root, "server.env");
    mkdirSync(join(tree, "bin"), { recursive: true });
    writeExecutable(
      join(tree, "bin", "node"),
      `#!/bin/sh\nenv > '${dump}'\nfor cli in ${AGENT_BINARIES.join(" ")}; do "$cli" --version; done\necho 'KEPLER_READY {"host":"127.0.0.1","port":1}'\nexec sleep 60\n`
    );
    const lab = await startThrowawayKepler(tree);
    try {
      assertIsolated(readFileSync(dump, "utf8"), operator.home, "kepler lab");
      assert.deepEqual(operator.hits(), []);
    } finally {
      await lab.stop();
    }
  });

  test("a Kepler tree that cannot start rejects with its path and leaves no temp root", async () => {
    const dir = mkdtempSync(join(tmpdir(), "bad-tree-"));
    const file = join(dir, "file");
    writeFileSync(file, "");
    const before = readdirSync(tmpdir());
    try {
      // A missing tree fails as an `error` event, a file in its place as a throw.
      for (const tree of [join(dir, "missing"), file]) {
        await assert.rejects(startThrowawayKepler(tree), (error) => {
          assert.match(error.message, /^cannot start the Kepler server: spawn /);
          assert.ok(error.message.includes(join(tree, "bin/node")), error.message);
          return true;
        });
        assert.deepEqual(readdirSync(tmpdir()), before);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  for (const host of ALL_MUX_HOSTS) {
    for (const flow of FLOW_NAMES) {
      test(`flow ${flow} on ${host} (fake/lab as configured)`, async (t) => {
        if (skipUnselected(t, host)) return;
        if (skipMissingTmux(t, host)) return;
        const handoff = join(tmpdir(), `handoff-${host}-${flow}-${process.pid}.md`);
        try {
          t.diagnostic(`ran on ${await runFlow(host, flow, handoff)}`);
        } finally {
          rmSync(handoff, { force: true });
        }
      });
    }
  }
});
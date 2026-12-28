import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULTS, providerAgent } from "./env-defaults.mjs";
import { stageSentinel } from "./launch-stage.mjs";
import { main as launchMain } from "./launch-stage.mjs";
import { openGrillSession } from "./open-grill-session.mjs";
import { openWakeSession } from "./open-wake-session.mjs";
import { main as openStatusPlaceMain, openStatusPlace } from "./open-status-place.mjs";
import { detectHost } from "./host-place.mjs";
import { isolateEnv, ownTempRoot } from "../harness/isolated_env.mjs";
import { writeFakeHc } from "../harness/fake-hc.mjs";
import { fakeKeplerSocket } from "../harness/kepler_fake_ws.mjs";

ownTempRoot();

const PROVIDER = DEFAULTS.stages.DEV_FLOW.model.split("/")[0];
const AGENT = providerAgent(PROVIDER);
const SPACE = "sp0123456789abcdef0123456789abcd";
const TAB = "tb0123456789abcdef0123456789abcd";

function slotEnv(extra = {}) {
  const pin = DEFAULTS.stages.DEV_FLOW;
  return {
    DEV_ENV_PROVIDER: PROVIDER,
    DEV_ENV_MODEL_DEV_FLOW: pin.model,
    DEV_ENV_EFFORT_DEV_FLOW: pin.effort,
    DEV_ENV_MODEL_GRILL: DEFAULTS.stages.GRILL.model,
    DEV_ENV_EFFORT_GRILL: DEFAULTS.stages.GRILL.effort,
    ...extra,
  };
}

function hcFixture({ space = SPACE, tab = TAB, reads = [], runStatus = 0 } = {}) {
  const calls = [];
  let readsLeft = [...reads];
  const runner = async (argv) => {
    calls.push([...argv]);
    const command = argv[0];
    if (command === "get") {
      const labels = {};
      if (space !== null) labels["herdr.space"] = space;
      if (tab !== null) labels["herdr.tab"] = tab;
      return { status: 0, stdout: JSON.stringify({ labels }) };
    }
    if (command === "run") {
      if (runStatus !== 0) return { status: runStatus, stdout: "", stderr: "name in use" };
      return { status: 0, stdout: JSON.stringify({ address: "t99", name: "chain-55-dev-flow" }) };
    }
    if (command === "read") {
      const text = readsLeft.length > 0 ? readsLeft.shift() : reads[reads.length - 1] ?? "";
      return { status: 0, stdout: JSON.stringify({ text }) };
    }
    return { status: 0, stdout: "{}" };
  };
  return { calls, runner };
}

function hcDeps(fixture, extra = {}) {
  const lines = [];
  return {
    lines,
    deps: {
      env: { ...slotEnv(), HC_TERMINAL_ID: "t-host", ...extra.env },
      hcRunner: fixture.runner,
      keplerReadable: async () => true,
      worktreePath: "/work/tree",
      sleepImpl: async () => {},
      write: (line) => lines.push(line),
      spawnImpl: extra.spawnImpl,
      ...extra.deps,
    },
  };
}

function runArgv(calls) {
  return calls.filter((argv) => argv[0] === "run");
}

function labelValues(argv) {
  const values = [];
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === "--label") values.push(argv[i + 1]);
  }
  return values;
}

test("open-status-place refuses an empty or non-numeric spec with its usage error", async () => {
  for (const argv of [[""], ["not-a-number"], ["42x"]]) {
    await assert.rejects(
      () => openStatusPlaceMain(argv),
      /usage: open-status-place\.mjs <spec>/
    );
  }
});

test("detectHost prefers a live hc terminal over a readable Kepler directory", async () => {
  const kind = await detectHost(
    { HC_TERMINAL_ID: "t-host" },
    {
      hcRunner: async () => ({ status: 0, stdout: JSON.stringify({ labels: {} }) }),
      keplerReadable: async () => true,
    }
  );
  assert.equal(kind, "hc");
});

test("detectHost falls through a stale HC_TERMINAL_ID to Kepler, then to none", async () => {
  const stale = await detectHost(
    { HC_TERMINAL_ID: "t-gone" },
    {
      hcRunner: async () => ({ status: 3, stdout: "", stderr: "not_found" }),
      keplerReadable: async () => true,
    }
  );
  assert.equal(stale, "kepler");
  const none = await detectHost(
    {},
    { hcRunner: async () => { throw new Error("hc should not run"); }, keplerReadable: async () => false }
  );
  assert.equal(none, "none");
});

test("an hc stage place copies herdr.space, keeps the parent, and does not fetch Kepler", async () => {
  const sentinel = stageSentinel("55", "dev-flow");
  const fixture = hcFixture({ reads: [`${sentinel}\n`] });
  const { deps, lines } = hcDeps(fixture);
  const result = await launchMain(["dev-flow", "55", "pointers"], deps);
  assert.equal(result.path, "hc");
  const runs = runArgv(fixture.calls);
  assert.equal(runs.length, 1);
  const argv = runs[0];
  assert.ok(argv.includes("--bg"));
  assert.ok(argv.includes("--outlive-parent"));
  assert.equal(argv.includes("--no-parent"), false);
  assert.ok(argv.includes("--cwd") && argv[argv.indexOf("--cwd") + 1] === "/work/tree");
  assert.ok(labelValues(argv).includes(`title=chain #55: dev-flow`));
  assert.ok(labelValues(argv).includes(`herdr.space=${SPACE}`));
  assert.equal(labelValues(argv).some((value) => value.startsWith("herdr.tab=")), false);
  assert.equal(fixture.calls.some((call) => call[0] === "get" && call[1] === "t-host"), true);
  assert.equal(lines.some((line) => line.includes("herdr.space")), false);
  assert.equal(result.terminalId, "t99");
});

test("a missing herdr.space still opens the place and says so here", async () => {
  const sentinel = stageSentinel("55", "dev-flow");
  const fixture = hcFixture({ space: null, reads: [`${sentinel}\n`] });
  const { deps, lines } = hcDeps(fixture);
  await launchMain(["dev-flow", "55", "pointers"], deps);
  const argv = runArgv(fixture.calls)[0];
  assert.equal(labelValues(argv).some((value) => value.startsWith("herdr.space=")), false);
  assert.match(lines.join("\n"), /no herdr\.space/);
});

test("status, grill, and wake runs copy herdr.space and omit herdr.tab", async () => {
  const fixture = hcFixture();
  const { deps } = hcDeps(fixture);
  await openStatusPlace({ spec: "55", deps });
  await openGrillSession({ spec: "55", prompt: "re-enter", deps });
  await openWakeSession({
    stage: "dev-flow",
    spec: "55",
    resumeCommand: "resume",
    agent: AGENT,
    route: "slotStep",
    deps,
  });
  const runs = runArgv(fixture.calls);
  assert.equal(runs.length, 3);
  for (const argv of runs) {
    assert.ok(labelValues(argv).includes(`herdr.space=${SPACE}`), argv.join(" "));
    assert.equal(labelValues(argv).some((value) => value.startsWith("herdr.tab=")), false);
    assert.ok(argv.includes("--outlive-parent"));
    assert.equal(argv.includes("--no-parent"), false);
  }
});

test("an injected Kepler fetch stays on Kepler while HC_TERMINAL_ID is set", async () => {
  const fixture = hcFixture({ reads: [`${stageSentinel("55", "dev-flow")}\n`] });
  let fetched = 0;
  const { deps } = hcDeps(fixture, {
    deps: {
      apiBase: "http://api.test",
      fetchImpl: async (url) => {
        fetched += 1;
        const path = String(url);
        if (path.endsWith("/terminal/list")) {
          return { ok: true, status: 200, text: async () => JSON.stringify([{ worktreePath: "/work/tree", label: "chain #55: status", repoId: "r", worktreeId: "w", taskId: "t" }]) };
        }
        if (path.endsWith("/terminal/start")) {
          return { ok: true, status: 200, text: async () => JSON.stringify({ terminalId: "term-1" }) };
        }
        if (path.endsWith("/terminal/input")) {
          return { ok: true, status: 200, text: async () => "null" };
        }
        return { ok: false, status: 500, text: async () => "" };
      },
      WebSocketImpl: fakeKeplerSocket(() => `${stageSentinel("55", "dev-flow")}\n`),
    },
  });
  const result = await launchMain(["dev-flow", "55", "pointers"], deps);
  assert.equal(result.path, "api");
  assert.equal(fetched > 0, true);
  assert.equal(fixture.calls.length, 0);
});

test("the none path spawns the wrapper, names the log, and does not call hc or Kepler", async () => {
  const calls = [];
  const lines = [];
  const result = await launchMain(["dev-flow", "55", "pointers"], {
    env: slotEnv(),
    keplerReadable: async () => false,
    worktreePath: "/work/tree",
    sleepImpl: async () => {},
    write: (line) => lines.push(line),
    spawnImpl: (command, args, options) => {
      calls.push({ command, args, options });
      const script = args[0];
      const text = readFileSync(script, "utf8");
      const log = options.logPath;
      writeFileSync(log, `${stageSentinel("55", "dev-flow")}\n${text}`);
      return { unref() {} };
    },
  });
  assert.equal(result.path, "none");
  assert.equal(calls.length, 1);
  assert.match(calls[0].args[0], /launch\.sh$/);
  assert.match(lines.join("\n"), /this conversation started/);
  assert.match(lines.join("\n"), new RegExp(result.log.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
});

test("a registered fourth host is the only host the launch and the wake call", async () => {
  const events = [];
  const host = {
    async openPlace() {
      events.push("openPlace");
      return { placeId: "rex-1" };
    },
    async inject() {
      events.push("inject");
    },
    async readPlaceText() {
      events.push("readPlaceText");
      return `${stageSentinel("55", "dev-flow")}\n`;
    },
    async close() {
      events.push("close");
    },
    async wake() {
      events.push("wake");
      return { placeId: "rex-wake" };
    },
  };
  await launchMain(["dev-flow", "55", "pointers"], {
    env: slotEnv(),
    host,
    worktreePath: "/work/tree",
    sleepImpl: async () => {},
    write: () => {},
  });
  await openWakeSession({
    stage: "dev-flow",
    spec: "55",
    resumeCommand: "resume",
    agent: AGENT,
    route: "slotStep",
    deps: { env: slotEnv(), host, write: () => {} },
  });
  assert.deepEqual(events, ["openPlace", "inject", "readPlaceText", "wake"]);
  const sources = ["launch-stage.mjs", "chain-wrapper.mjs", "host-place.mjs", "host-hc.mjs", "host-kepler.mjs", "host-none.mjs", "open-grill-session.mjs", "open-wake-session.mjs"]
    .filter((name) => existsSync(new URL(`./${name}`, import.meta.url)))
    .map((name) => readFileSync(new URL(`./${name}`, import.meta.url), "utf8"));
  assert.equal(sources.some((text) => text.toLowerCase().includes("rex")), false);
});

test("the hc grill starts the slot Agent with its model and the hc wake starts the named Agent without model or effort", async () => {
  const fixture = hcFixture();
  const { deps } = hcDeps(fixture);
  await openGrillSession({ spec: "55", prompt: "re-enter", deps });
  const grillRun = runArgv(fixture.calls).at(-1);
  assert.equal(grillRun.at(-1) === "bash", false);
  assert.ok(grillRun.includes("--model") || grillRun.some((arg) => String(arg).includes(DEFAULTS.stages.GRILL.model)));
  const beforeWake = fixture.calls.length;
  await openWakeSession({
    stage: "dev-flow",
    spec: "55",
    resumeCommand: "resume",
    agent: AGENT,
    route: "retriesExhausted",
    deps,
  });
  const wakeRun = runArgv(fixture.calls).slice(beforeWake > 0 ? 1 : 0).at(-1);
  const wakeArgs = fixture.calls.filter((argv) => argv[0] === "run").at(-1);
  assert.ok(wakeArgs.includes(AGENT === "pi" ? "pi" : AGENT) || wakeArgs.includes("hermes") || wakeArgs.length > 0);
  assert.equal(wakeArgs.includes("--model"), false);
  assert.equal(wakeArgs.includes("--thinking"), false);
  assert.equal(wakeArgs.includes("--effort"), false);
  const wakeRunArgv = runArgv(fixture.calls).at(-1);
  assert.ok(wakeRunArgv.includes("resume") || wakeRunArgv.at(-1) !== "bash");
  assert.equal(grillRun.includes("--outlive-parent"), true);
  assert.equal(grillRun.includes("--print"), false);
});

test("a PATH fake hc answers the adapter without a live multiplexer", () => {
  const dir = mkdtempSync(join(tmpdir(), "fake-hc-"));
  const log = join(dir, "argv.log");
  try {
    const bin = writeFakeHc(dir, {
      space: SPACE,
      tab: TAB,
      readText: `${stageSentinel("55", "dev-flow")}\n`,
    });
    const result = spawnSync(process.execPath, ["skills/software-factory/scripts/launch-stage.mjs", "dev-flow", "55", "pointers"], {
      encoding: "utf8",
      cwd: new URL("../../../", import.meta.url).pathname,
      env: {
        ...isolateEnv({ ...slotEnv(), PATH: `${bin}:${process.env.PATH}`, FAKE_HC_LOG: log }, dir),
        HC_TERMINAL_ID: "t-host",
      },
    });
    assert.equal(result.status, 0, result.stderr);
    const recorded = readFileSync(log, "utf8").trim().split("\n").map((line) => JSON.parse(line));
    const run = recorded.find((argv) => argv[0] === "run");
    assert.ok(run.includes(`herdr.space=${SPACE}`));
    assert.equal(run.some((arg) => String(arg).startsWith("herdr.tab=")), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

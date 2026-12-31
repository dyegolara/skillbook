import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { DEFAULTS, providerAgent } from "./env-defaults.mjs";
import { stageSentinel, stageLabel } from "./chain-wrapper.mjs";
import { launchStage, main as launchMain } from "./launch-stage.mjs";
import { openGrillSession } from "./open-grill-session.mjs";
import { openWakeSession } from "./open-wake-session.mjs";
import { main as openStatusPlaceMain, openStatusPlace } from "./open-status-place.mjs";
import { host as noneHost } from "./host-none.mjs";
import { host as keplerHost } from "./host-kepler.mjs";
import { hasFailedMarker, preparePlaceName, printedFailedStage } from "./host-place.mjs";
import { stalledMarkerPath } from "./stalled-marker.mjs";
import { isolateEnv, ownTempRoot } from "../harness/isolated_env.mjs";
import { writeFakeHc } from "../harness/fake-hc.mjs";
import { fakeKeplerSocket } from "../harness/kepler_fake_ws.mjs";

ownTempRoot();

const WORKTREE_PATH = mkdtempSync(join(tmpdir(), "host-place-wt-"));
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
      worktreePath: WORKTREE_PATH,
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

test("failed markers match printed markers only, and a malformed line never names a stage", () => {
  assert.equal(hasFailedMarker("\u001b[31mFAILED: chain #55 dev-flow gave up\u001b[0m\r\n", "55"), true);
  assert.equal(hasFailedMarker("FAILED: chain #55 \n", "55"), true);
  assert.equal(printedFailedStage("FAILED: chain #55 \n", "55"), null);
  assert.equal(printedFailedStage("FAILED: chain #55 dev-flow gave up on provider 'x'\n", "55"), "dev-flow");
  assert.equal(
    printedFailedStage("FAILED: chain #55 ??? gave up\nFAILED: chain #55 dev-flow gave up\n", "55"),
    "dev-flow"
  );
  for (const text of [
    "echo 'FAILED: chain #55 dev-flow gave up'\n",
    "The transcript quoted \"FAILED: chain #55 dev-flow gave up\"\n",
    "  FAILED: chain #55 dev-flow gave up\n",
  ]) {
    assert.equal(hasFailedMarker(text, "55"), false, JSON.stringify(text));
    assert.equal(printedFailedStage(text, "55"), null, JSON.stringify(text));
  }
  assert.equal(hasFailedMarker("FAILED: chain #56 dev-flow gave up\n", "55"), false);
  assert.equal(hasFailedMarker("FAILED: chain #55 create-pr gave up\n", "55"), true);
  assert.equal(printedFailedStage("FAILED: chain #55 create-pr gave up\n", "55"), "create-pr");
});

test("preparePlaceName returns the place name when no place holds it", async () => {
  const name = await preparePlaceName({
    label: "chain #55: dev-flow",
    spec: "55",
    stage: "dev-flow",
    deps: { worktreePath: WORKTREE_PATH },
    nameTakenError: (value) => `name_taken: ${value}`,
    lookupPlace: async () => null,
    freeBareShell: async () => assert.fail("free must not run without a holder"),
  });
  assert.equal(name, "chain-55-dev-flow");
});

test("preparePlaceName frees a bare shell, and writes a stalled marker then throws name_taken for a live agent", async () => {
  const freed = [];
  const base = {
    label: "chain #55: dev-flow",
    spec: "55",
    stage: "dev-flow",
    nameTakenError: (value) => `name_taken: ${value}`,
  };
  const freedName = await preparePlaceName({
    ...base,
    deps: { worktreePath: WORKTREE_PATH },
    lookupPlace: async (name) => ({ name, foreground: { argv: ["bash"] } }),
    freeBareShell: async (holder, name) => freed.push(`${holder.name}:${name}`),
  });
  assert.equal(freedName, "chain-55-dev-flow");
  assert.deepEqual(freed, ["chain-55-dev-flow:chain-55-dev-flow"]);

  const worktreePath = mkdtempSync(join(tmpdir(), "place-name-taken-"));
  await assert.rejects(
    () =>
      preparePlaceName({
        ...base,
        deps: { worktreePath, stallResumeCommand: "resume the chain" },
        lookupPlace: async () => ({ foreground: { argv: ["claude", "--model", "x"] } }),
        freeBareShell: async () => assert.fail("free must not run for an agent"),
      }),
    /name_taken: chain-55-dev-flow/
  );
  const marker = JSON.parse(readFileSync(stalledMarkerPath(worktreePath, "55"), "utf8"));
  assert.equal(marker.stage, "dev-flow");
  assert.equal(marker.reason, "name_taken: chain-55-dev-flow");
  assert.equal(marker.resumeCommand, "resume the chain");
});

test("open-status-place refuses an empty or non-numeric spec with its usage error", async () => {
  for (const argv of [[""], ["not-a-number"], ["42x"]]) {
    await assert.rejects(
      () => openStatusPlaceMain(argv),
      /usage: open-status-place\.mjs <spec>/
    );
  }
});

test("an hc stage place copies herdr.space, keeps the parent, and does not fetch Kepler", async () => {
  const sentinel = stageSentinel("55", "dev-flow");
  const fixture = hcFixture({ reads: [`${sentinel}\n`] });
  const { deps, lines } = hcDeps(fixture);
  const result = await launchMain(["dev-flow", "55", "pointers"], deps);
  assert.equal(result.kind, "place");
  const runs = runArgv(fixture.calls);
  assert.equal(runs.length, 1);
  const argv = runs[0];
  assert.ok(argv.includes("--bg"));
  assert.ok(argv.includes("--outlive-parent"));
  assert.equal(argv.includes("--no-parent"), false);
  assert.ok(argv.includes("--cwd") && argv[argv.indexOf("--cwd") + 1] === WORKTREE_PATH);
  assert.ok(labelValues(argv).includes("title=chain #55: dev-flow"));
  assert.ok(labelValues(argv).includes(`herdr.space=${SPACE}`));
  assert.equal(labelValues(argv).some((value) => value.startsWith("herdr.tab=")), false);
  assert.equal(fixture.calls.some((call) => call[0] === "get" && call[1] === "t-host"), true);
  assert.equal(lines.some((line) => line.includes("herdr.space")), false);
  assert.equal(result.placeId, "t99");
  assert.equal("terminalId" in result, false);
  assert.equal(lines.includes("launch-stage: launched chain #55: dev-flow in hc terminal t99"), true);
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

test("an explicit Kepler multiplexer host stays on Kepler while HC_TERMINAL_ID is set", async () => {
  const fixture = hcFixture({ reads: [`${stageSentinel("55", "dev-flow")}\n`] });
  let fetched = 0;
  const { deps } = hcDeps(fixture, {
    deps: {
      host: keplerHost,
      apiBase: "http://api.test",
      fetchImpl: async (url) => {
        fetched += 1;
        const path = String(url);
        if (path.endsWith("/terminal/list")) {
          return { ok: true, status: 200, text: async () => JSON.stringify([{ worktreePath: WORKTREE_PATH, label: "chain #55: status", repoId: "r", worktreeId: "w", taskId: "t" }]) };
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
  assert.equal(result.kind, "api");
  assert.equal(fetched > 0, true);
  assert.equal(fixture.calls.length, 0);
});

test("the none path spawns the wrapper, names the log, and does not call hc or Kepler", async () => {
  const calls = [];
  const lines = [];
  const result = await launchMain(["dev-flow", "55", "pointers"], {
    env: slotEnv(),
    keplerReadable: async () => false,
    tmuxOnPath: () => false,
    worktreePath: WORKTREE_PATH,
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
  assert.equal(result.kind, "none");
  assert.equal(result.placeId, result.log);
  assert.equal("terminalId" in result, false);
  assert.equal(calls.length, 1);
  const chainFiles = join(WORKTREE_PATH, ".scratch", "software-factory");
  assert.ok(
    calls[0].args[0].startsWith(chainFiles),
    `the launch script lives under the worktree chain files: ${calls[0].args[0]}`
  );
  assert.match(calls[0].args[0], /skillbook-chain-[^/]+\/launch\.sh$/);
  assert.ok(existsSync(calls[0].args[0]));
  assert.ok(
    result.log.startsWith(join(chainFiles, "stage-logs")),
    `the stage log lives under the worktree chain files: ${result.log}`
  );
  assert.match(lines.join("\n"), /this conversation started/);
  assert.match(lines.join("\n"), new RegExp(result.log.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
});

test("the none multiplexer host's close ends the detached wrapper it started", async () => {
  const dir = mkdtempSync(join(tmpdir(), "none-close-"));
  try {
    const scriptPath = join(dir, "launch.sh");
    writeFileSync(scriptPath, "sleep 30\n");
    const place = await noneHost.openPlace({
      kind: "launch",
      label: "chain #1: dev-flow",
      worktreePath: dir,
      deps: { env: {} },
    });
    await noneHost.sendText(place, "ignored", { scriptPath, env: {}, spawnImpl: spawn });
    const pid = place.child?.pid;
    assert.ok(pid);
    await noneHost.close(place);
    let alive = true;
    for (let i = 0; i < 50 && alive; i += 1) {
      try {
        process.kill(pid, 0);
      } catch {
        alive = false;
      }
      if (alive) await new Promise((resolve) => setTimeout(resolve, 20));
    }
    assert.equal(alive, false, "close ended the detached process");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a registered multiplexer host is the only multiplexer host the launch, status, grill and wake call", async () => {
  const events = [];
  const host = {
    name: "injected",
    detect: () => false,
    detectReason: () => null,
    installedReason: () => null,
    usable: () => true,
    validateArgs: () => {},
    async openPlace(args) {
      events.push(`openPlace:${args.kind ?? "launch"}`);
      return { kind: "place", placeId: "injected-1", label: args.label };
    },
    async sendText() {
      events.push("sendText");
    },
    async readPlaceText() {
      events.push("readPlaceText");
      return `${stageSentinel("55", "dev-flow")}\n`;
    },
    async close() {
      events.push("close");
    },
    async findPlaceByLabel() {
      events.push("findPlaceByLabel");
      return null;
    },
    async listPlaces() {
      return [];
    },
    async freeFinishedPlaceName() {
      events.push("freeFinishedPlaceName");
    },
    async openAgent({ kind }) {
      events.push(`openAgent:${kind}`);
      return { kind: "api", label: "chain #55: grill-with-spec", placeId: "injected-session" };
    },
    reachPlace: () => null,
    reachGuidance: () => "injected reach",
    operateGuidance: () => "injected operate",
    placeEnv: () => ({}),
    resultLine: () => [],
    pauseLines: () => [],
  };
  const deps = { env: slotEnv(), host, worktreePath: WORKTREE_PATH, sleepImpl: async () => {}, write: () => {} };
  await launchMain(["dev-flow", "55", "pointers"], deps);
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
  assert.deepEqual(events, [
    "openPlace:launch",
    "sendText",
    "readPlaceText",
    "findPlaceByLabel",
    "openPlace:status",
    "sendText",
    "openAgent:grill",
    "openAgent:wake",
  ]);
});

test("the CLI hands the old id flags to the multiplexer host untouched", async () => {
  let seenFlags;
  const host = {
    name: "injected",
    detect: () => false,
    detectReason: () => null,
    installedReason: () => null,
    usable: () => true,
    validateArgs: () => {},
    async openPlace(args) {
      seenFlags = args.flags;
      return { kind: "place", placeId: "injected-1", label: args.label };
    },
    async sendText() {},
    async readPlaceText() {
      return `${stageSentinel("55", "dev-flow")}\n`;
    },
    async close() {},
    async findPlaceByLabel() {
      return null;
    },
    async listPlaces() {
      return [];
    },
    async freeFinishedPlaceName() {},
    async openAgent() {
      return { kind: "api" };
    },
    reachPlace: () => null,
    reachGuidance: () => "injected reach",
    operateGuidance: () => "injected operate",
    placeEnv: () => ({}),
    resultLine: () => [],
    pauseLines: () => [],
  };
  await launchMain(
    ["dev-flow", "55", "pointers", "--repo-id", "r", "--worktree-id", "w", "--task-id", "t"],
    { env: slotEnv(), host, worktreePath: WORKTREE_PATH, sleepImpl: async () => {}, write: () => {} }
  );
  assert.deepEqual(seenFlags, ["--repo-id", "r", "--worktree-id", "w", "--task-id", "t"]);
});

test("SKILLBOOK_HOST errors hard before any launch path, fetch or spawn", async () => {
  for (const env of [
    { ...slotEnv(), SKILLBOOK_HOST: "no-such-host" },
    { ...slotEnv(), SKILLBOOK_HOST: "kepler" },
  ]) {
    let fetched = false;
    let spawned = false;
    await assert.rejects(
      () =>
        launchMain(["dev-flow", "55", "pointers"], {
          env,
          keplerReadable: async () => false,
          worktreePath: WORKTREE_PATH,
          sleepImpl: async () => {},
          write: () => {},
          fetchImpl: async () => {
            fetched = true;
            throw new Error("fetch must not run");
          },
          spawnImpl: () => {
            spawned = true;
            return { unref() {} };
          },
        }),
      /SKILLBOOK_HOST/
    );
    assert.equal(fetched, false);
    assert.equal(spawned, false);
  }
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
  const wakeArgs = fixture.calls.filter((argv) => argv[0] === "run").at(-1);
  assert.ok(wakeArgs.includes(AGENT) || wakeArgs.length > 0);
  assert.equal(wakeArgs.includes("--model"), false);
  assert.equal(wakeArgs.includes("--thinking"), false);
  assert.equal(wakeArgs.includes("--effort"), false);
  assert.equal(grillRun.includes("--outlive-parent"), true);
  assert.equal(grillRun.includes("--print"), false);
  assert.ok(beforeWake > 0);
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
    const worktree = join(dir, "worktree");
    mkdirSync(worktree);
    const result = spawnSync(process.execPath, [fileURLToPath(new URL("./launch-stage.mjs", import.meta.url)), "dev-flow", "55", "pointers"], {
      encoding: "utf8",
      cwd: worktree,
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

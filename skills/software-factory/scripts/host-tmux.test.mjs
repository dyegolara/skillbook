import test from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { DEFAULTS, providerAgent } from "./env-defaults.mjs";
import { launchStage } from "./launch-stage.mjs";
import { openGrillSession } from "./open-grill-session.mjs";
import { openWakeSession } from "./open-wake-session.mjs";
import { runPinEnvironment, shellQuote, stageSentinel } from "./chain-wrapper.mjs";
import {
  host,
  tmuxExec,
  tmuxOnPath,
  tmuxPlace,
  tmuxSessionName,
  tmuxWindowInfo,
} from "./host-tmux.mjs";
import { stalledMarkerPath } from "./stalled-marker.mjs";
import { isolateEnv, ownTempRoot, waitForProcessesUnder } from "../harness/isolated_env.mjs";

ownTempRoot();

const HAS_TMUX = tmuxOnPath(process.env);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function requireTmux(t) {
  if (HAS_TMUX) return true;
  t.skip("tmux binary not on PATH — tmux multiplexer host tests skipped");
  return false;
}

async function eventually(probe, what, timeoutMs = 10_000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await probe();
    if (value) return value;
    if (Date.now() >= deadline) assert.fail(`${what} not observed within ${timeoutMs}ms`);
    await sleep(50);
  }
}

function writeExecutable(path, body) {
  writeFileSync(path, body);
  chmodSync(path, 0o755);
}

function tmuxFixture(t, extraEnv = {}) {
  const root = mkdtempSync(join(tmpdir(), "host-tmux-"));
  const tmuxDir = join(root, "tmux");
  const worktreePath = join(root, "worktree");
  for (const dir of [tmuxDir, worktreePath]) mkdirSync(dir);
  const base = isolateEnv({ PATH: process.env.PATH, ...extraEnv }, join(root, "home"));
  const env = { ...base, TMUX_TMPDIR: tmuxDir };
  const deps = { env, worktreePath, sleepImpl: sleep, keplerReadable: async () => false };
  t.after(async () => {
    await tmuxExec(["kill-server"], { env }).catch(() => {});
    await waitForProcessesUnder(root);
    rmSync(root, { recursive: true, force: true });
  });
  return { root, tmuxDir, worktreePath, env, deps };
}

test("a tmux place is a window named after the label, opens in a detached session outside tmux, and prints the attach command", async (t) => {
  if (!requireTmux(t)) return;
  const fx = tmuxFixture(t);
  const label = "chain #55: dev-flow";
  const place = await host.openPlace({
    kind: "launch",
    label,
    spec: "55",
    stage: "dev-flow",
    worktreePath: fx.worktreePath,
    deps: fx.deps,
  });
  assert.equal(place.kind, "place");
  assert.equal("terminalId" in place, false);
  assert.equal(place.windowName, "chain-55-dev-flow");
  assert.equal(place.windowName, "chain #55: dev-flow".toLowerCase().replace(/[^a-z0-9_-]+/g, "-"));
  assert.equal(place.sessionName, tmuxSessionName("55"));
  assert.equal(place.sessionName, "skillbook-chain-55");
  assert.equal(place.detachedSession, true);
  assert.equal(await host.reachPlace(place), "tmux attach -t skillbook-chain-55");

  const info = await tmuxWindowInfo(place.placeId, fx.deps);
  assert.ok(info, "the window is open");
  assert.equal(info.windowName, "chain-55-dev-flow");
  assert.equal(info.label, label);
  assert.equal(info.sessionName, "skillbook-chain-55");
  assert.equal(info.worktreePath, fx.worktreePath);

  const found = await host.findPlaceByLabel({ label, worktreePath: fx.worktreePath, deps: fx.deps });
  assert.equal(found?.placeId, place.placeId);
  assert.equal("terminalId" in found, false);
  assert.equal(await host.findPlaceByLabel({ label, worktreePath: "/elsewhere", deps: fx.deps }), null);

  const lines = host.resultLine("launch-stage", { ...place, reused: false });
  assert.equal(lines.length, 1);
  assert.match(lines[0], /in tmux window chain-55-dev-flow/);
  assert.match(lines[0], /attach with tmux attach -t skillbook-chain-55/);

  await host.close(place, fx.deps);
  assert.equal(await tmuxWindowInfo(place.placeId, fx.deps), null);
});

test("inside a tmux session a place opens in that session and prints no attach command", async (t) => {
  if (!requireTmux(t)) return;
  const fx = tmuxFixture(t);
  const marker = join(fx.root, "inside-env");
  const writer = join(fx.root, "writer.sh");
  writeFileSync(writer, `printf '%s\\n%s\\n' "$TMUX" "$TMUX_PANE" > '${marker}'\nsleep 30\n`);
  const created = await tmuxExec(
    ["new-session", "-d", "-s", "work-session", "-n", "host", "--", "bash", writer],
    fx.deps
  );
  assert.equal(created.status, 0, created.stderr);
  const [tmuxValue, pane] = (
    await eventually(() => existsSync(marker) && readFileSync(marker, "utf8").trim(), "the inside-session env")
  ).split("\n");
  const insideEnv = { ...fx.env, TMUX: tmuxValue, TMUX_PANE: pane };
  const insideDeps = { ...fx.deps, env: insideEnv };

  const place = await host.openPlace({
    kind: "launch",
    label: "chain #55: dev-flow",
    spec: "55",
    stage: "dev-flow",
    worktreePath: fx.worktreePath,
    deps: insideDeps,
  });
  assert.equal(place.sessionName, "work-session");
  assert.equal(place.detachedSession, false);
  const info = await tmuxWindowInfo(place.placeId, fx.deps);
  assert.equal(info?.sessionName, "work-session");
  const sessions = (await tmuxExec(["list-sessions", "-F", "#{session_name}"], fx.deps)).stdout
    .split("\n")
    .filter(Boolean);
  assert.deepEqual(sessions, ["work-session"]);
  const lines = host.resultLine("launch-stage", { ...place, reused: false });
  assert.equal(lines.some((line) => line.includes("attach with")), false);
  await host.close(place, insideDeps);
});

test("a tmux window opened by tmux sees the forced multiplexer host variable and stays a bare shell", async (t) => {
  if (!requireTmux(t)) return;
  const fx = tmuxFixture(t, { SKILLBOOK_HOST: "tmux" });
  const place = await host.openPlace({
    kind: "launch",
    label: "chain #55: dev-flow",
    spec: "55",
    stage: "dev-flow",
    worktreePath: fx.worktreePath,
    deps: fx.deps,
  });
  await eventually(
    async () => (await tmuxWindowInfo(place.placeId, fx.deps))?.foregroundKind === "bare-shell",
    "the tmux window is a bare shell"
  );
  const marker = join(fx.root, "host-env");
  await host.sendText(place, `printf '%s' "$SKILLBOOK_HOST" > '${marker}'\n`, fx.deps);
  const seen = await eventually(
    () => existsSync(marker) && readFileSync(marker, "utf8"),
    "the window environment"
  );
  assert.equal(seen, "tmux");
  await host.close(place, fx.deps);
});

test("a stage launch on tmux shows the start line and runs the stub agent with no TTY", async (t) => {
  if (!requireTmux(t)) return;
  const fx = tmuxFixture(t);
  const bin = join(fx.root, "bin");
  mkdirSync(bin);
  const handoff = join(fx.root, "handoff.md");
  writeExecutable(
    join(bin, "grok"),
    `#!/usr/bin/env node
const { writeFileSync } = require("node:fs");
const path = process.env.STUB_AGENT_HANDOFF_PATH;
if (path) writeFileSync(path, "# stub agent handoff\\n" + process.argv.slice(2).join("\\n") + "\\n");
`
  );
  const env = {
    ...fx.env,
    PATH: `${bin}:${process.env.PATH}`,
    STUB_AGENT_HANDOFF_PATH: handoff,
    DEV_ENV_PROVIDER: "xai",
    DEV_ENV_MODEL_DEV_FLOW: "xai/grok-4.7",
    DEV_ENV_EFFORT_DEV_FLOW: DEFAULTS.stages.DEV_FLOW.effort,
  };
  const deps = { ...fx.deps, env };
  const result = await launchStage({
    stage: "dev-flow",
    spec: "55",
    pointers: "pointers for stage launch",
    flags: [],
    deps,
  });
  assert.equal(result.kind, "place");
  assert.equal(result.label, "chain #55: dev-flow");
  assert.equal(result.reused, false);
  assert.equal(result.reach, "tmux attach -t skillbook-chain-55");
  const text = await host.readPlaceText({ placeId: result.placeId }, deps);
  assert.ok(stageSentinel("55", "dev-flow").split("\n").every((line) => text.includes(line.trim())));
  const written = await eventually(() => existsSync(handoff) && readFileSync(handoff, "utf8"), "the stub agent handoff");
  assert.match(written, /pointers for stage launch/);
});

test("a finished tmux bare-shell window frees its name; an agent or running launch script is a hard error", async (t) => {
  if (!requireTmux(t)) return;
  const fx = tmuxFixture(t);
  const label = "chain #55: dev-flow";
  const first = await host.openPlace({
    kind: "launch",
    label,
    spec: "55",
    stage: "dev-flow",
    worktreePath: fx.worktreePath,
    deps: fx.deps,
  });
  await eventually(
    async () => (await tmuxWindowInfo(first.placeId, fx.deps))?.foregroundKind === "bare-shell",
    "the first place is a bare shell"
  );
  // A keeper window keeps the detached session and its window-id counter.
  const keeper = await tmuxExec(
    ["new-window", "-d", "-t", "=skillbook-chain-55", "-n", "keeper", "-c", fx.worktreePath, "-P", "-F", "#{window_id}", "--", "bash"],
    fx.deps
  );
  assert.equal(keeper.status, 0, keeper.stderr);
  const second = await host.openPlace({
    kind: "launch",
    label,
    spec: "55",
    stage: "dev-flow",
    worktreePath: fx.worktreePath,
    deps: fx.deps,
  });
  assert.notEqual(second.placeId, first.placeId);
  assert.equal(await tmuxWindowInfo(first.placeId, fx.deps), null, "the bare shell was freed");
  const rows = (await tmuxExec(["list-windows", "-a", "-F", "#{window_name}"], fx.deps)).stdout
    .split("\n")
    .filter((name) => name === "chain-55-dev-flow");
  assert.equal(rows.length, 1, "one live window holds the place name");

  const script = join(fx.root, "hold.sh");
  writeFileSync(script, "sleep 30\n");
  await host.sendText(second, `bash '${script}'\n`, fx.deps);
  await eventually(
    async () => (await tmuxWindowInfo(second.placeId, fx.deps))?.foregroundKind === "launch",
    "the running launch script foreground"
  );
  await assert.rejects(
    () =>
      host.openPlace({
        kind: "launch",
        label,
        spec: "55",
        stage: "dev-flow",
        worktreePath: fx.worktreePath,
        deps: { ...fx.deps, stallResumeCommand: "resume the chain" },
      }),
    /name_taken/
  );
  const marker = JSON.parse(readFileSync(stalledMarkerPath(fx.worktreePath, "55"), "utf8"));
  assert.equal(marker.resumeCommand, "resume the chain");

  // An agent holder is also a hard error; the window stays untouched.
  await host.close(second, fx.deps);
  const bin = join(fx.root, "bin-agent");
  mkdirSync(bin);
  writeExecutable(join(bin, "grok"), "#!/usr/bin/env node\nsetTimeout(() => {}, 30000);\n");
  const env = { ...fx.env, PATH: `${bin}:${process.env.PATH}` };
  const agentLabel = "chain #55: wake — dev-flow";
  const wake = await host.openAgent({
    kind: "wake",
    stage: "dev-flow",
    spec: "55",
    label: agentLabel,
    prompt: "wake notice",
    agent: providerAgent("xai"),
    env,
    worktreePath: fx.worktreePath,
    deps: { ...fx.deps, env },
  });
  assert.equal(wake.kind, "place");
  await eventually(
    async () => (await tmuxWindowInfo(wake.placeId, fx.deps))?.foregroundKind === "agent",
    "the wake agent foreground"
  );
  await assert.rejects(
    () =>
      host.openPlace({
        kind: "launch",
        label: agentLabel,
        spec: "55",
        stage: "dev-flow",
        worktreePath: fx.worktreePath,
        deps: { ...fx.deps, env },
      }),
    /name_taken/
  );
});

test("a live agent grill receives the re-entry prompt through the tmux multiplexer host", async (t) => {
  if (!requireTmux(t)) return;
  const fx = tmuxFixture(t);
  const bin = join(fx.root, "bin");
  mkdirSync(bin);
  const received = join(fx.root, "received.log");
  writeExecutable(
    join(bin, "grok"),
    `#!/usr/bin/env node
const { writeFileSync, appendFileSync } = require("node:fs");
writeFileSync(${JSON.stringify(received)}, "started\\n");
process.stdin.setEncoding("utf8");
let buf = "";
process.stdin.on("data", (chunk) => {
  buf += chunk;
  if (buf.includes("\\n")) {
    appendFileSync(${JSON.stringify(received)}, "prompt:" + buf.trim() + "\\n");
    buf = "";
  }
});
setInterval(() => {}, 1000);
`
  );
  const env = {
    ...fx.env,
    PATH: `${bin}:${process.env.PATH}`,
    DEV_ENV_PROVIDER: "xai",
    DEV_ENV_MODEL_GRILL: "xai/grok-4.7",
    DEV_ENV_EFFORT_GRILL: DEFAULTS.stages.GRILL.effort,
  };
  const deps = { ...fx.deps, env };
  const label = "chain #55: grill-with-spec";
  const first = await host.openAgent({
    kind: "grill",
    spec: "55",
    stage: "grill-with-spec",
    label,
    prompt: "initial grill",
    env,
    worktreePath: fx.worktreePath,
    deps,
  });
  assert.equal(first.kind, "place");
  await eventually(
    async () => (await tmuxWindowInfo(first.placeId, deps))?.foregroundKind === "agent",
    "the grill agent foreground"
  );
  const again = await host.openAgent({
    kind: "grill",
    spec: "55",
    stage: "grill-with-spec",
    label,
    prompt: "re-enter grill",
    env,
    worktreePath: fx.worktreePath,
    deps,
  });
  assert.equal(again.delivered, true);
  assert.equal(again.placeId, first.placeId);
  const log = await eventually(() => {
    if (!existsSync(received)) return false;
    const text = readFileSync(received, "utf8");
    return text.includes("prompt:re-enter grill") && text;
  }, "the re-entry prompt reached the live grill");
  assert.match(log, /prompt:re-enter grill/);
});

test("the grill decision-forcing route on tmux opens the place and prints the pause in the launching conversation", async (t) => {
  if (!requireTmux(t)) return;
  const fx = tmuxFixture(t);
  const bin = join(fx.root, "bin");
  mkdirSync(bin);
  writeExecutable(join(bin, "grok"), "#!/bin/sh\nsleep 5\n");
  const env = {
    ...fx.env,
    PATH: `${bin}:${process.env.PATH}`,
    SKILLBOOK_HOST: "tmux",
    DEV_ENV_PROVIDER: "xai",
    DEV_ENV_MODEL_GRILL: "xai/grok-4.7",
    DEV_ENV_EFFORT_GRILL: DEFAULTS.stages.GRILL.effort,
  };
  const prompt =
    "Re-enter the grill for spec #55: Read the handoff doc at /tmp/grill-handoff-55.md and the review report at /r/review.md.";
  const lines = [];
  const result = await openGrillSession({
    spec: "55",
    prompt,
    deps: { ...fx.deps, env, worktreePath: fx.worktreePath, write: (line) => lines.push(line) },
  });

  assert.equal(result.kind, "place");
  const info = await tmuxWindowInfo(result.placeId, fx.deps);
  assert.ok(info, "the grill window is open");
  assert.equal(info.label, "chain #55: grill-with-spec");
  assert.match(lines[0], /^open-grill-session: opened chain #55: grill-with-spec in tmux window chain-55-grill-with-spec/);
  assert.match(lines[0], /attach with tmux attach -t skillbook-chain-55/);
  assert.deepEqual(lines.slice(1, 5), [
    "open-grill-session: paused chain #55: grill-with-spec for the person",
    "open-grill-session: finding:",
    prompt,
    "open-grill-session: handoff: /tmp/grill-handoff-55.md",
  ]);
  assert.equal(lines[5], "open-grill-session: resume with this exact command:");
  const script = fileURLToPath(new URL("./open-grill-session.mjs", import.meta.url));
  const assignments = Object.entries(runPinEnvironment(env))
    .map(([name, value]) => `${name}=${shellQuote(value)}`)
    .join(" ");
  assert.equal(
    lines[6],
    `cd ${shellQuote(fx.worktreePath)} && export ${assignments} && node ${shellQuote(script)} 55 ${shellQuote(prompt)}`
  );
  assert.equal(lines.length, 7);
});

test("the wake on tmux opens the place and prints the pause in the launching conversation", async (t) => {
  if (!requireTmux(t)) return;
  const fx = tmuxFixture(t);
  const bin = join(fx.root, "bin");
  mkdirSync(bin);
  writeExecutable(join(bin, "grok"), "#!/bin/sh\nsleep 5\n");
  const env = { ...fx.env, PATH: `${bin}:${process.env.PATH}`, SKILLBOOK_HOST: "tmux" };
  const resumeCommand =
    "cd /work/tree && node /skill/open-wake-session.mjs dev-flow 55 'Read the handoff doc at /tmp/wake-handoff-55.md and the review report.'";
  const lines = [];
  const result = await openWakeSession({
    stage: "dev-flow",
    spec: "55",
    resumeCommand,
    agent: providerAgent("xai"),
    route: "slotStep",
    deps: { ...fx.deps, env, worktreePath: fx.worktreePath, write: (line) => lines.push(line) },
  });

  assert.equal(result.kind, "place");
  const info = await tmuxWindowInfo(result.placeId, fx.deps);
  assert.ok(info, "the wake window is open");
  assert.equal(info.label, "chain #55: wake — dev-flow");
  assert.match(lines[0], /^open-wake-session: woke chain #55: wake — dev-flow in tmux window chain-55-wake-dev-flow/);
  assert.match(lines[0], /attach with tmux attach -t skillbook-chain-55/);
  assert.deepEqual(lines.slice(1), [
    "open-wake-session: paused chain #55: wake — dev-flow for the person",
    "open-wake-session: failure:",
    "The chain parked: the dev-flow stage gave up on spec #55 — the chain tried the filled Provider slots in order, and the last failure stopped it.",
    "open-wake-session: handoff: /tmp/wake-handoff-55.md",
    "open-wake-session: resume with this exact command:",
    resumeCommand,
  ]);
});

test("the tmux place constructor builds one place record shape with the window fields plus path extras", () => {
  const row = {
    windowId: "%7",
    paneId: "%8",
    sessionName: "skillbook-chain-55",
    windowName: "chain-55-dev-flow",
    label: "chain #55: dev-flow",
    worktreePath: "/work/tree",
    paneTty: "/dev/pts/9",
  };
  assert.deepEqual(tmuxPlace(row), {
    kind: "place",
    placeId: "%7",
    paneId: "%8",
    sessionName: "skillbook-chain-55",
    windowName: "chain-55-dev-flow",
    label: "chain #55: dev-flow",
    worktreePath: "/work/tree",
  });
  assert.deepEqual(
    tmuxPlace(
      { windowId: "%7", paneId: "%8", sessionName: "s", windowName: "w", label: "l", worktreePath: "/wt" },
      { detachedSession: true, spec: "55", stage: "dev-flow" }
    ),
    {
      kind: "place",
      placeId: "%7",
      paneId: "%8",
      sessionName: "s",
      windowName: "w",
      label: "l",
      worktreePath: "/wt",
      detachedSession: true,
      spec: "55",
      stage: "dev-flow",
    }
  );
  assert.equal("terminalId" in tmuxPlace(row), false);
});

test("the result line takes its attach command from tmuxReach, not a copied reach field", () => {
  const place = {
    kind: "place",
    label: "chain #55: dev-flow",
    windowName: "chain-55-dev-flow",
    placeId: "%1",
    detachedSession: true,
    sessionName: "skillbook-chain-55",
  };
  assert.equal(
    host.resultLine("launch-stage", place)[0],
    "launch-stage: launched chain #55: dev-flow in tmux window chain-55-dev-flow (%1); attach with tmux attach -t skillbook-chain-55"
  );
  assert.equal(
    host.resultLine("launch-stage", { ...place, detachedSession: false, reach: "tmux attach -t stale" })[0],
    "launch-stage: launched chain #55: dev-flow in tmux window chain-55-dev-flow (%1)"
  );
});

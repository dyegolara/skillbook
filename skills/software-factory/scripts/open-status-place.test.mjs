import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isolateEnv, ownTempRoot, waitForProcessesUnder } from "../harness/isolated_env.mjs";
import { startFakeKeplerApi } from "../harness/fake_kepler_api.mjs";
import { host as noneHost, noneStageLogsDir } from "./host-none.mjs";
import { host as keplerHost } from "./host-kepler.mjs";
import { tmuxExec, tmuxOnPath } from "./host-tmux.mjs";
import { buildStatusLoop, openStatusPlace } from "./open-status-place.mjs";

ownTempRoot();

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function eventually(probe, what, timeoutMs = 10_000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await probe();
    if (value) return value;
    if (Date.now() >= deadline) assert.fail(`${what} not observed within ${timeoutMs}ms`);
    await sleep(50);
  }
}

function worktree() {
  const root = mkdtempSync(join(tmpdir(), "open-status-wt-"));
  const path = join(root, "worktree");
  mkdirSync(path);
  const git = (args) =>
    spawnSync("git", ["-c", "user.name=test", "-c", "user.email=test@example.com", ...args], {
      cwd: path,
      env: isolateEnv(process.env),
      encoding: "utf8",
    });
  assert.equal(git(["init", "-q"]).status, 0);
  assert.equal(git(["commit", "-q", "--allow-empty", "-m", "initial work"]).status, 0);
  const bin = join(root, "bin");
  mkdirSync(bin, { recursive: true });
  const issues = [{ number: 1, state: "OPEN", title: "Stub ticket", parent: { number: 55 } }];
  writeFileSync(join(bin, "gh"), `#!/bin/sh\necho '${JSON.stringify(issues)}'\n`, { mode: 0o755 });
  chmodSync(join(bin, "gh"), 0o755);
  return {
    root,
    path,
    env: isolateEnv({ ...process.env, PATH: `${bin}:${process.env.PATH}` }),
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  };
}

test("the status loop runs the one status command every 30 seconds with quoted environment", () => {
  const loop = buildStatusLoop({
    command: "node '/skills/it is/status-view.mjs' 55",
    worktreePath: "/work/a tree",
    env: { SKILLBOOK_HOST: "injected", VALUE: "x'y" },
  });
  assert.match(loop, /^cd '\/work\/a tree' && while true; do /);
  assert.ok(loop.includes("SKILLBOOK_HOST='injected'"), loop);
  assert.ok(loop.includes("VALUE='x'\\''y'"), loop);
  assert.ok(loop.includes("node '/skills/it is/status-view.mjs' 55; sleep 30; done"), loop);
  assert.deepEqual(loop.split("\n").filter((line) => line.trimStart().startsWith("#")), []);
});

test("opening the status place on none prints the status command and stage logs path", async () => {
  const wt = worktree();
  try {
    const lines = [];
    const result = await openStatusPlace({
      spec: "55",
      deps: {
        env: { SKILLBOOK_HOST: "none" },
        worktreePath: wt.path,
        write: (line) => lines.push(line),
      },
    });
    assert.equal(result.kind, "none");
    assert.equal(result.label, "chain #55: status");
    assert.match(result.command, /^node '.*\/status-view\.mjs' 55$/);
    const chainFiles = join(wt.path, ".scratch", "software-factory");
    assert.equal(result.stageLogs, noneStageLogsDir(wt.path));
    assert.ok(result.stageLogs.startsWith(chainFiles), result.stageLogs);
    assert.deepEqual(lines, [
      `open-status-place: status view: ${result.command}`,
      `open-status-place: stage logs: ${noneStageLogsDir(wt.path)}`,
    ]);

    const place = await noneHost.openPlace({ kind: "launch", label: "chain #55: dev-flow", worktreePath: wt.path, deps: { env: {} } });
    assert.ok(place.logPath.startsWith(noneStageLogsDir(wt.path)), place.logPath);
    assert.ok(place.logPath.startsWith(chainFiles), place.logPath);
    assert.equal(existsSync(place.logPath), true);
  } finally {
    wt.cleanup();
  }
});

test("the status helper runs the loop for place and api kinds without place fields", async () => {
  for (const kind of ["place", "api"]) {
    const sent = [];
    const host = {
      name: "injected",
      async findPlaceByLabel() {
        return null;
      },
      async openPlace() {
        return { kind, label: "chain #55: status" };
      },
      placeEnv: () => ({ SKILLBOOK_HOST: "injected" }),
      async sendText(place, text) {
        sent.push(text);
      },
      resultLine: () => [],
    };
    const wt = worktree();
    try {
      const result = await openStatusPlace({
        spec: "55",
        deps: { host, env: {}, worktreePath: wt.path, write: () => {} },
      });
      assert.equal(result.kind, kind);
      assert.equal(sent.length, 1, `${kind} ran the status loop`);
      assert.match(sent[0], /status-view\.mjs/);
      assert.match(sent[0], /sleep 30/);
      assert.match(result.command, /^node '.*\/status-view\.mjs' 55$/);
    } finally {
      wt.cleanup();
    }
  }
});

test("the status helper trusts an existing place's kind instead of synthesizing one", async () => {
  const host = {
    name: "injected",
    async findPlaceByLabel() {
      return { label: "chain #55: status", placeId: "existing-1" };
    },
    resultLine: () => [],
  };
  const wt = worktree();
  try {
    const result = await openStatusPlace({
      spec: "55",
      deps: { host, env: {}, worktreePath: wt.path, write: () => {} },
    });
    assert.equal(result.kind, undefined);
    assert.equal(result.reused, true);
  } finally {
    wt.cleanup();
  }
});

test("opening the status place on hc types the 30 second loop once and reuses the live place", async () => {
  const places = new Map();
  const calls = [];
  const runner = async (argv) => {
    calls.push(argv);
    if (argv[0] === "get") {
      const id = argv[1];
      if (id === "t-host") return { status: 0, stdout: JSON.stringify({ labels: { "herdr.space": "space-1" } }) };
      const entry = [...places.values()].find((place) => place.address === id || place.name === id);
      if (!entry) return { status: 1, stdout: "", stderr: "not_found" };
      return { status: 0, stdout: JSON.stringify(entry), stderr: "" };
    }
    if (argv[0] === "ls") {
      const labelIdx = argv.indexOf("--label");
      const title = labelIdx >= 0 ? argv[labelIdx + 1].replace(/^title=/, "") : null;
      return {
        status: 0,
        stdout: JSON.stringify({
          terminals: [...places.values()].filter((place) => !title || place.labels.title === title),
        }),
        stderr: "",
      };
    }
    if (argv[0] === "run") {
      const dash = argv.indexOf("--");
      const flags = argv.slice(0, dash);
      const name = flags[flags.indexOf("--name") + 1];
      const labels = {};
      flags.forEach((part, index) => {
        if (part !== "--label") return;
        const [key, ...value] = flags[index + 1].split("=");
        labels[key] = value.join("=");
      });
      const address = "t-status";
      places.set(address, {
        address,
        name,
        cwd: flags[flags.indexOf("--cwd") + 1],
        state: "live",
        labels,
        foreground: { argv: argv.slice(dash + 1) },
        text: "",
      });
      return { status: 0, stdout: JSON.stringify({ address, name }), stderr: "" };
    }
    if (argv[0] === "send") {
      const id = argv.at(-2);
      const line = argv.at(-1);
      const entry = [...places.values()].find((place) => place.address === id || place.name === id);
      if (!entry) return { status: 1, stdout: "", stderr: "not_found" };
      entry.text += `${line}\n`;
      return { status: 0, stdout: "{}", stderr: "" };
    }
    return { status: 0, stdout: "{}", stderr: "" };
  };
  const wt = worktree();
  try {
    const deps = {
      env: { ...wt.env, HC_TERMINAL_ID: "t-host", SKILLBOOK_HOST: "hc" },
      hcRunner: runner,
      worktreePath: wt.path,
      write: () => {},
    };
    const result = await openStatusPlace({ spec: "55", deps });
    assert.equal(result.kind, "place");
    assert.equal(result.label, "chain #55: status");
    assert.equal(result.placeId, "t-status");
    const place = places.get("t-status");
    assert.equal(place.labels.title, "chain #55: status");
    assert.ok(place.text.includes("status-view.mjs"), place.text);
    assert.ok(place.text.includes("sleep 30"), place.text);
    assert.ok(place.text.includes("SKILLBOOK_HOST='hc'"), place.text);
    assert.ok(place.text.includes("HC_TERMINAL_ID='t-host'"), place.text);

    const runsBefore = calls.filter((argv) => argv[0] === "run").length;
    const again = await openStatusPlace({ spec: "55", deps });
    assert.equal(again.reused, true);
    assert.equal(again.placeId, "t-status");
    assert.equal(calls.filter((argv) => argv[0] === "run").length, runsBefore);
  } finally {
    wt.cleanup();
  }
});

test("opening the status place on Kepler starts one labelled place, types the loop, and reuses it", async () => {
  const wt = worktree();
  const ids = { repoId: "r", worktreeId: "w", taskId: "t" };
  const api = await startFakeKeplerApi({
    anchor: { ...ids, worktreePath: wt.path, label: "chain #55: dev-flow" },
  });
  try {
    const deps = { env: wt.env, host: keplerHost, apiBase: api.apiBase, worktreePath: wt.path, write: () => {} };
    const result = await openStatusPlace({ spec: "55", deps });
    assert.equal(result.kind, "api");
    assert.equal(result.label, "chain #55: status");
    assert.ok(result.placeId);
    assert.equal("terminalId" in result, false);
    const started = api.calls.filter((call) => call.method === "POST" && call.path === "/terminal/start");
    assert.equal(started.length, 1);
    assert.deepEqual(started[0].body, { ...ids, worktreePath: wt.path, label: "chain #55: status" });
    const input = api.inputs.find((entry) => entry.terminalId === result.placeId).input;
    assert.ok(input.includes("status-view.mjs"), input);
    assert.ok(input.includes("sleep 30"), input);
    assert.ok(input.includes("SKILLBOOK_HOST='kepler'"), input);
    assert.ok(input.includes(`SKILLBOOK_KEPLER_API_BASE='${api.apiBase}'`), input);

    const again = await openStatusPlace({ spec: "55", deps });
    assert.equal(again.reused, true);
    assert.equal(again.placeId, result.placeId);
    assert.equal(api.calls.filter((call) => call.method === "POST" && call.path === "/terminal/start").length, 1);
  } finally {
    await api.close();
    wt.cleanup();
  }
});

test("opening a fresh status place on Kepler resolves its ids from KEPLER_SESSION_ID", async () => {
  const wt = worktree();
  const ids = { repoId: "r", worktreeId: "w", taskId: "t" };
  const api = await startFakeKeplerApi({
    sessions: [{ id: "sess-fresh", worktreePath: wt.path, ...ids }],
  });
  try {
    const deps = {
      env: { ...wt.env, KEPLER_SESSION_ID: "sess-fresh" },
      host: keplerHost,
      apiBase: api.apiBase,
      worktreePath: wt.path,
      write: () => {},
    };
    const result = await openStatusPlace({ spec: "55", deps });
    assert.equal(result.kind, "api");
    assert.equal(result.label, "chain #55: status");
    const started = api.calls.filter((call) => call.method === "POST" && call.path === "/terminal/start");
    assert.equal(started.length, 1);
    assert.deepEqual(started[0].body, { ...ids, worktreePath: wt.path, label: "chain #55: status" });
    assert.deepEqual(
      api.calls.filter((call) => call.path === "/agent/sessions").map((call) => call.method),
      ["GET"]
    );
  } finally {
    await api.close();
    wt.cleanup();
  }
});

test("opening the status place on Kepler with no anchor place fails hard instead of falling back", async () => {
  const wt = worktree();
  const api = await startFakeKeplerApi();
  try {
    let spawned = false;
    await assert.rejects(
      () =>
        openStatusPlace({
          spec: "55",
          deps: {
            env: wt.env,
            host: keplerHost,
            apiBase: api.apiBase,
            worktreePath: wt.path,
            write: () => {},
            spawnImpl: () => {
              spawned = true;
              return { unref() {} };
            },
          },
        }),
      /no terminal.*cannot derive ids/
    );
    assert.equal(spawned, false);
    assert.equal(api.calls.some((call) => call.path === "/terminal/start"), false);
  } finally {
    await api.close();
    wt.cleanup();
  }
});

test("opening the status place on tmux opens a window whose loop prints the status view and reuses it", async (t) => {
  if (!tmuxOnPath(process.env)) {
    t.skip("tmux binary not on PATH — tmux status place test skipped");
    return;
  }
  const wt = worktree();
  const tmuxDir = join(wt.root, "tmux");
  mkdirSync(tmuxDir);
  const env = { ...wt.env, TMUX_TMPDIR: tmuxDir };
  const deps = {
    env,
    worktreePath: wt.path,
    keplerReadable: async () => false,
    write: () => {},
  };
  t.after(async () => {
    await tmuxExec(["kill-server"], { env }).catch(() => {});
    await waitForProcessesUnder(wt.root);
    wt.cleanup();
  });
  const result = await openStatusPlace({ spec: "55", deps });
  assert.equal(result.kind, "place");
  assert.equal(result.label, "chain #55: status");
  const text = await eventually(async () => {
    const captured = await tmuxExec(["capture-pane", "-p", "-J", "-S", "-", "-t", result.placeId], { env });
    return captured.stdout.includes("== chain #55 (software-factory) ==") && captured.stdout;
  }, "the status view in the tmux status window");
  assert.match(text, /-- chain places:\n {2}chain #55: status/);
  assert.match(text, /-- failed stages:\n {2}\(none\)/);
  assert.match(text, /#1 OPEN Stub ticket/);

  const again = await openStatusPlace({ spec: "55", deps });
  assert.equal(again.reused, true);
  assert.equal(again.placeId, result.placeId);
  const windows = (await tmuxExec(["list-windows", "-a", "-F", "#{@skillbook_label}"], { env })).stdout
    .split("\n")
    .filter((label) => decodeURIComponent(label) === "chain #55: status");
  assert.equal(windows.length, 1);
});

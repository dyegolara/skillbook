import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isolateEnv, ownTempRoot, waitForProcessesUnder } from "../harness/isolated_env.mjs";
import { startFakeKeplerApi } from "../harness/fake_kepler_api.mjs";
import { host as hcHost } from "./host-hc.mjs";
import { host as keplerHost } from "./host-kepler.mjs";
import { host as tmuxHost, tmuxExec, tmuxOnPath } from "./host-tmux.mjs";
import { host as noneHost } from "./host-none.mjs";
import { hasFailedMarker } from "./host-place.mjs";
import { statusViewLines, main } from "./status-view.mjs";

ownTempRoot();

function git(args, cwd) {
  const ran = spawnSync("git", ["-c", "user.name=test", "-c", "user.email=test@example.com", ...args], {
    cwd,
    env: isolateEnv(process.env),
    encoding: "utf8",
  });
  assert.equal(ran.status, 0, ran.stderr);
}

function worktree() {
  const root = mkdtempSync(join(tmpdir(), "status-view-wt-"));
  const path = join(root, "worktree");
  mkdirSync(path);
  git(["init", "-q"], path);
  git(["commit", "-q", "--allow-empty", "-m", "initial work"], path);
  return { root, path, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

function ghBin(root) {
  const bin = join(root, "bin");
  mkdirSync(bin, { recursive: true });
  const issues = [
    { number: 61, state: "OPEN", title: "First ticket", parent: { number: 55 } },
    { number: 62, state: "OPEN", title: "Ticket of another spec", parent: { number: 555 } },
    { number: 63, state: "OPEN", title: "Issue with no parent", parent: null },
    { number: 64, state: "OPEN", title: "Second ticket", parent: { number: 55 } },
  ];
  const path = join(bin, "gh");
  writeFileSync(path, `#!/bin/sh\necho '${JSON.stringify(issues)}'\n`, { mode: 0o755 });
  chmodSync(path, 0o755);
  return bin;
}

function envWith(bin) {
  return isolateEnv({ ...process.env, PATH: `${bin}:${process.env.PATH}` });
}

function viewText(lines) {
  return lines.join("\n");
}

test("hasFailedMarker matches the printed marker and ignores the wrapper's quoted echo", () => {
  assert.equal(hasFailedMarker("FAILED: chain #55 dev-flow gave up after 5 attempts\n", "55"), true);
  assert.equal(hasFailedMarker("\rFAILED: chain #55 dev-flow gave up after 5 attempts\r\n", "55"), true);
  assert.equal(
    hasFailedMarker(
      "$ printf '%s\\n' 'FAILED: chain #55 dev-flow gave up after 5 attempts' 'FAILED: resume with: pi --print ...'\n",
      "55"
    ),
    false
  );
  assert.equal(hasFailedMarker("FAILED: resume with: pi --print ...\n", "55"), false);
  assert.equal(hasFailedMarker("FAILED: chain #555 dev-flow gave up\n", "55"), false);
});

test("one line of the status view covers branch log, fix tickets, chain places and failed stages on hc", async () => {
  const wt = worktree();
  const bin = ghBin(wt.root);
  try {
    const calls = [];
    const runner = async (argv) => {
      calls.push(argv);
      if (argv[0] === "ls") {
        return {
          status: 0,
          stdout: JSON.stringify({
            terminals: [
              { address: "t-dev", cwd: wt.path, state: "live", labels: { title: "chain #55: dev-flow" } },
              { address: "t-status", cwd: wt.path, state: "live", labels: { title: "chain #55: status" } },
              { address: "t-other", cwd: "/elsewhere", state: "live", labels: { title: "chain #55: other" } },
              { address: "t-done", cwd: wt.path, state: "finished", labels: { title: "chain #55: finished" } },
            ],
          }),
        };
      }
      if (argv[0] === "read") {
        return {
          status: 0,
          stdout: JSON.stringify({
            text: argv[1] === "t-dev" ? "FAILED: chain #55 dev-flow gave up after 5 attempts\n" : "working\n",
          }),
        };
      }
      return { status: 0, stdout: "{}" };
    };
    const lines = await statusViewLines({
      spec: "55",
      deps: { host: hcHost, hcRunner: runner, worktreePath: wt.path, env: envWith(bin) },
    });
    const text = viewText(lines);
    assert.match(text, /^== chain #55 \(software-factory\) ==\n-- branch:\n[0-9a-f]{7,} initial work\n/);
    assert.match(text, /\n-- fix tickets:\n#61 OPEN First ticket\n#64 OPEN Second ticket\n\n-- chain places:\n/);
    assert.ok(text.includes("  chain #55: dev-flow"), text);
    assert.ok(text.includes("  chain #55: status"), text);
    assert.equal(text.includes("chain #55: other"), false);
    assert.equal(text.includes("chain #55: finished"), false);
    assert.match(text, /-- failed stages:\n {2}chain #55: dev-flow$/);
    assert.ok(calls.some((argv) => argv[0] === "read" && argv[1] === "t-dev"));
  } finally {
    wt.cleanup();
  }
});

test("the status view lists chain places and failed stages on Kepler through its multiplexer host", async () => {
  const wt = worktree();
  const bin = ghBin(wt.root);
  const api = await startFakeKeplerApi();
  try {
    const post = async (path, body) =>
      (await fetch(`${api.apiBase}${path}`, { method: "POST", body: JSON.stringify(body) })).json();
    const ids = { repoId: "r", worktreeId: "w", taskId: "t" };
    await post("/terminal/start", { ...ids, worktreePath: wt.path, label: "chain #55: dev-flow" });
    await post("/terminal/start", { ...ids, worktreePath: wt.path, label: "chain #55: status" });
    const listed = await (await fetch(`${api.apiBase}/terminal/list`)).json();
    const dev = listed.find((entry) => entry.label === "chain #55: dev-flow");
    await post("/terminal/input", {
      terminalId: dev.id,
      input: "\r\nFAILED: chain #55 dev-flow gave up after 5 attempts\r\n",
    });
    const lines = await statusViewLines({
      spec: "55",
      deps: { host: keplerHost, apiBase: api.apiBase, worktreePath: wt.path, env: envWith(bin) },
    });
    const text = viewText(lines);
    assert.match(text, /^== chain #55 \(software-factory\) ==/);
    assert.match(text, /\n-- fix tickets:\n#61 OPEN First ticket\n#64 OPEN Second ticket\n/);
    assert.ok(text.includes("  chain #55: dev-flow"), text);
    assert.ok(text.includes("  chain #55: status"), text);
    assert.match(text, /-- failed stages:\n {2}chain #55: dev-flow$/);
  } finally {
    await api.close();
    wt.cleanup();
  }
});

test("the status view reads tmux places through the tmux multiplexer host and the real program", async (t) => {
  if (!tmuxOnPath(process.env)) {
    t.skip("tmux binary not on PATH — tmux status view test skipped");
    return;
  }
  const wt = worktree();
  const bin = ghBin(wt.root);
  const tmuxDir = join(wt.root, "tmux");
  mkdirSync(tmuxDir);
  const env = { ...envWith(bin), TMUX_TMPDIR: tmuxDir };
  const deps = { env, worktreePath: wt.path, sleepImpl: async () => {} };
  t.after(async () => {
    await tmuxExec(["kill-server"], { env }).catch(() => {});
    await waitForProcessesUnder(wt.root);
    wt.cleanup();
  });
  const dev = await tmuxHost.openPlace({
    kind: "launch",
    label: "chain #55: dev-flow",
    spec: "55",
    stage: "dev-flow",
    worktreePath: wt.path,
    deps,
  });
  await tmuxHost.openPlace({
    kind: "status",
    label: "chain #55: status",
    spec: "55",
    worktreePath: wt.path,
    deps,
  });
  await tmuxHost.sendText(dev, "printf 'FAILED: chain #55 dev-flow gave up after 5 attempts\\n'\n", deps);
  for (const deadline = Date.now() + 5_000; Date.now() < deadline; ) {
    if ((await tmuxHost.readPlaceText(dev, deps)).includes("FAILED: chain #55")) break;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  const lines = await statusViewLines({
    spec: "55",
    deps: { host: tmuxHost, env, worktreePath: wt.path, sleepImpl: async () => {} },
  });
  const text = viewText(lines);
  assert.match(text, /^== chain #55 \(software-factory\) ==/);
  assert.match(text, /\n-- fix tickets:\n#61 OPEN First ticket\n#64 OPEN Second ticket\n/);
  assert.ok(text.includes("  chain #55: dev-flow"), text);
  assert.ok(text.includes("  chain #55: status"), text);
  // The fake shell prints before the capture: the FAILED line lands on the pane.
  assert.match(text, /-- failed stages:\n {2}chain #55: dev-flow$/);
});

test("the status view on none prints the branch log and tickets with no chain places", async () => {
  const wt = worktree();
  const bin = ghBin(wt.root);
  try {
    const lines = await statusViewLines({
      spec: "55",
      deps: { host: noneHost, worktreePath: wt.path, env: envWith(bin) },
    });
    const text = viewText(lines);
    assert.match(text, /^== chain #55 \(software-factory\) ==\n-- branch:\n[0-9a-f]{7,} initial work\n/);
    assert.match(text, /\n-- fix tickets:\n#61 OPEN First ticket\n#64 OPEN Second ticket\n/);
    assert.match(text, /\n-- chain places:\n {2}\(none\)\n/);
    assert.match(text, /-- failed stages:\n {2}\(none\)$/);
  } finally {
    wt.cleanup();
  }
});

test("the status view on none reports failed stages from its stage logs", async () => {
  const wt = worktree();
  const bin = ghBin(wt.root);
  try {
    const logs = join(wt.path, ".scratch", "software-factory", "stage-logs");
    const failedDir = join(logs, "launch-failed");
    mkdirSync(failedDir, { recursive: true });
    writeFileSync(
      join(failedDir, "stage.log"),
      [
        "CHAIN-STAGE-START: chain #55 dev-flow",
        "FAILED: chain #55 dev-flow gave up on provider 'openrouter'",
        "FAILED: resume with: node launch-stage.mjs dev-flow 55 pointers",
      ].join("\n")
    );
    const otherDir = join(logs, "launch-other-spec");
    mkdirSync(otherDir, { recursive: true });
    writeFileSync(
      join(otherDir, "stage.log"),
      "CHAIN-STAGE-START: chain #56 code-review-loop\nFAILED: chain #56 code-review-loop gave up\n"
    );
    const quotedDir = join(logs, "launch-quoted");
    mkdirSync(quotedDir, { recursive: true });
    writeFileSync(
      join(quotedDir, "stage.log"),
      "CHAIN-STAGE-START: chain #55 create-pr\n$ printf '%s\\n' 'FAILED: chain #55 create-pr gave up'\n"
    );
    const lines = await statusViewLines({
      spec: "55",
      deps: { host: noneHost, worktreePath: wt.path, env: envWith(bin) },
    });
    const text = viewText(lines);
    assert.match(text, /-- chain places:\n {2}\(none\)/);
    assert.match(text, /-- failed stages:\n {2}chain #55: dev-flow$/);
    assert.equal(text.includes("create-pr"), false);
    assert.equal(text.includes("chain #56"), false);
  } finally {
    wt.cleanup();
  }
});

test("an unreadable stage-logs path on none is reported as unreadable", async () => {
  const wt = worktree();
  const bin = ghBin(wt.root);
  try {
    const chainFiles = join(wt.path, ".scratch", "software-factory");
    mkdirSync(chainFiles, { recursive: true });
    writeFileSync(join(chainFiles, "stage-logs"), "not a directory");
    const lines = await statusViewLines({
      spec: "55",
      deps: { host: noneHost, worktreePath: wt.path, env: envWith(bin) },
    });
    assert.match(viewText(lines), /-- failed stages:\n {2}\(unreadable\)$/);
  } finally {
    wt.cleanup();
  }
});

test("unreadable places and an unreadable place list are reported, not skipped", async () => {
  const wt = worktree();
  const bin = ghBin(wt.root);
  try {
    const runner = async (argv) => {
      if (argv[0] === "ls") {
        return {
          status: 0,
          stdout: JSON.stringify({
            terminals: [
              { address: "t-review", cwd: wt.path, state: "live", labels: { title: "chain #55: code-review-loop" } },
              { address: "t-dev", cwd: wt.path, state: "live", labels: { title: "chain #55: dev-flow" } },
              { address: "t-status", cwd: wt.path, state: "live", labels: { title: "chain #55: status" } },
            ],
          }),
        };
      }
      if (argv[0] === "read") {
        if (argv[1] === "t-review") return { status: 1, stdout: "", stderr: "Timed out reading place text" };
        return { status: 0, stdout: JSON.stringify({ text: "FAILED: chain #55 dev-flow gave up\n" }) };
      }
      return { status: 0, stdout: "{}" };
    };
    const lines = await statusViewLines({
      spec: "55",
      deps: { host: hcHost, hcRunner: runner, worktreePath: wt.path, env: envWith(bin) },
    });
    assert.match(
      viewText(lines),
      /-- failed stages:\n {2}chain #55: code-review-loop \(unreadable\)\n {2}chain #55: dev-flow$/
    );

    const unreadableList = await statusViewLines({
      spec: "55",
      deps: {
        host: hcHost,
        hcRunner: async (argv) => ({ status: 1, stdout: "", stderr: `${argv[0]} failed` }),
        worktreePath: wt.path,
        env: envWith(bin),
      },
    });
    assert.match(viewText(unreadableList), /-- chain places:\n {2}\(unreadable\)\n\n-- failed stages:\n {2}\(unreadable\)$/);
  } finally {
    wt.cleanup();
  }
});

test("the status view reads its places at the same time, so several silent ones cost one timeout", async () => {
  const wt = worktree();
  const bin = ghBin(wt.root);
  const labels = ["chain #55: a", "chain #55: b", "chain #55: c"];
  let started = 0;
  let release;
  const barrier = new Promise((resolve) => {
    release = resolve;
  });
  try {
    const runner = async (argv) => {
      if (argv[0] === "ls") {
        return {
          status: 0,
          stdout: JSON.stringify({
            terminals: labels.map((label, index) => ({
              address: `t-${index}`,
              cwd: wt.path,
              state: "live",
              labels: { title: label },
            })),
          }),
        };
      }
      if (argv[0] === "read") {
        started += 1;
        if (started === labels.length) release();
        await barrier;
        return { status: 0, stdout: JSON.stringify({ text: "FAILED: chain #55 read together\n" }) };
      }
      return { status: 0, stdout: "{}" };
    };
    const lines = await statusViewLines({
      spec: "55",
      deps: { host: hcHost, hcRunner: runner, worktreePath: wt.path, env: envWith(bin) },
    });
    assert.match(
      viewText(lines),
      /-- failed stages:\n {2}chain #55: a\n {2}chain #55: b\n {2}chain #55: c$/
    );
    assert.equal(started, labels.length);
  } finally {
    wt.cleanup();
  }
});

test("the status view CLI prints the view once and refuses a bad spec", async () => {
  const wt = worktree();
  const bin = ghBin(wt.root);
  try {
    const env = { ...envWith(bin), SKILLBOOK_HOST: "none" };
    const ran = spawnSync(
      process.execPath,
      [new URL("./status-view.mjs", import.meta.url).pathname, "55"],
      { cwd: wt.path, env, encoding: "utf8" }
    );
    assert.equal(ran.status, 0, ran.stderr);
    assert.match(ran.stdout, /^== chain #55 \(software-factory\) ==/);
    assert.match(ran.stdout, /-- failed stages:\n {2}\(none\)\n$/);
    const bad = spawnSync(
      process.execPath,
      [new URL("./status-view.mjs", import.meta.url).pathname],
      { cwd: wt.path, env, encoding: "utf8" }
    );
    assert.equal(bad.status, 1);
    assert.match(bad.stderr, /usage: status-view\.mjs <spec>/);
    const out = [];
    await main(["55"], {
      host: noneHost,
      worktreePath: wt.path,
      env,
      write: (line) => out.push(line),
    });
    assert.equal(out[0], "== chain #55 (software-factory) ==");
    assert.ok(out.includes("  (none)"));
  } finally {
    wt.cleanup();
  }
});

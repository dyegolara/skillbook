import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isolateEnv, ownTempRoot } from "../harness/isolated_env.mjs";
import { stopTmuxServer } from "../harness/tmux-teardown.mjs";
import { startFakeKeplerApi } from "../harness/fake_kepler_api.mjs";
import { host as hcHost } from "./host-hc.mjs";
import { host as keplerHost } from "./host-kepler.mjs";
import { host as tmuxHost, tmuxExec, tmuxOnPath } from "./host-tmux.mjs";
import { host as noneHost } from "./host-none.mjs";
import { hasFailedMarker } from "./host-place.mjs";
import { stalledMarkerPath, writeStalledMarker } from "./stalled-marker.mjs";
import {
  ENDED_WITHOUT_HANDOFF_MARKER_REASON,
  ENDED_WITHOUT_HANDOFF_REASON,
} from "./chain-wrapper.mjs";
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

test("hasFailedMarker counts only printed markers, not quoted, echoed or transcript ones, and keeps spec and stage behavior", () => {
  assert.equal(hasFailedMarker("\u001b[31mFAILED: chain #55 dev-flow gave up\u001b[0m\r\n", "55"), true);
  const ignored = [
    "echo \"FAILED: chain #55 dev-flow gave up on provider 'openrouter'\"\n",
    "echo 'FAILED: chain #55 dev-flow gave up'\n",
    "The transcript quoted \"FAILED: chain #55 dev-flow gave up\"\n",
    "Transcript: FAILED: chain #55 dev-flow gave up\n",
    "> FAILED: chain #55 dev-flow gave up\n",
    "  FAILED: chain #55 dev-flow gave up\n",
  ];
  for (const text of ignored) assert.equal(hasFailedMarker(text, "55"), false, JSON.stringify(text));
  assert.equal(hasFailedMarker("FAILED: chain #56 dev-flow gave up\n", "55"), false);
  assert.equal(hasFailedMarker("FAILED: chain #55 create-pr gave up\n", "55"), true);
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
    await stopTmuxServer(wt.root, env);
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

const ENDED_LINES = [
  "FAILED: chain #55 dev-flow gave up on provider 'openrouter'",
  "FAILED: launch error: ended without a handoff",
  "FAILED: resume with: node launch-stage.mjs dev-flow 55 pointers",
].join("\n");

test("the status view shows the ended-without-handoff reason on hc", async () => {
  const wt = worktree();
  const bin = ghBin(wt.root);
  try {
    writeStalledMarker({
      worktreePath: wt.path,
      spec: "55",
      stage: "dev-flow",
      reason: ENDED_WITHOUT_HANDOFF_MARKER_REASON,
    });
    const runner = async (argv) => {
      if (argv[0] === "ls") {
        return {
          status: 0,
          stdout: JSON.stringify({
            terminals: [
              { address: "t-dev", cwd: wt.path, state: "live", labels: { title: "chain #55: dev-flow" } },
            ],
          }),
        };
      }
      if (argv[0] === "read") {
        return { status: 0, stdout: JSON.stringify({ text: `${ENDED_LINES}\n` }) };
      }
      return { status: 0, stdout: "{}" };
    };
    const lines = await statusViewLines({
      spec: "55",
      deps: { host: hcHost, hcRunner: runner, worktreePath: wt.path, env: envWith(bin) },
    });
    assert.match(
      viewText(lines),
      /-- failed stages:\n {2}chain #55: dev-flow \(ended without a handoff\)$/
    );
  } finally {
    wt.cleanup();
  }
});

test("the status view shows the ended-without-handoff reason on Kepler", async () => {
  const wt = worktree();
  const bin = ghBin(wt.root);
  const api = await startFakeKeplerApi();
  try {
    writeStalledMarker({
      worktreePath: wt.path,
      spec: "55",
      stage: "dev-flow",
      reason: ENDED_WITHOUT_HANDOFF_MARKER_REASON,
    });
    const post = async (path, body) =>
      (await fetch(`${api.apiBase}${path}`, { method: "POST", body: JSON.stringify(body) })).json();
    const ids = { repoId: "r", worktreeId: "w", taskId: "t" };
    await post("/terminal/start", { ...ids, worktreePath: wt.path, label: "chain #55: dev-flow" });
    const listed = await (await fetch(`${api.apiBase}/terminal/list`)).json();
    const dev = listed.find((entry) => entry.label === "chain #55: dev-flow");
    await post("/terminal/input", {
      terminalId: dev.id,
      input: `\r\n${ENDED_LINES.replaceAll("\n", "\r\n")}\r\n`,
    });
    const lines = await statusViewLines({
      spec: "55",
      deps: { host: keplerHost, apiBase: api.apiBase, worktreePath: wt.path, env: envWith(bin) },
    });
    assert.match(
      viewText(lines),
      /-- failed stages:\n {2}chain #55: dev-flow \(ended without a handoff\)$/
    );
  } finally {
    await api.close();
    wt.cleanup();
  }
});

test("the status view shows the ended-without-handoff reason in tmux", async (t) => {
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
    await stopTmuxServer(wt.root, env);
  });
  writeStalledMarker({
    worktreePath: wt.path,
    spec: "55",
    stage: "dev-flow",
    reason: ENDED_WITHOUT_HANDOFF_MARKER_REASON,
  });
  const dev = await tmuxHost.openPlace({
    kind: "launch",
    label: "chain #55: dev-flow",
    spec: "55",
    stage: "dev-flow",
    worktreePath: wt.path,
    deps,
  });
  await tmuxHost.sendText(
    dev,
    "printf 'FAILED: chain #55 dev-flow gave up on provider %s\\nFAILED: launch error: ended without a handoff\\n' openrouter\n",
    deps
  );
  for (const deadline = Date.now() + 5_000; Date.now() < deadline; ) {
    if ((await tmuxHost.readPlaceText(dev, deps)).includes("ended without a handoff")) break;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  const lines = await statusViewLines({
    spec: "55",
    deps: { host: tmuxHost, env, worktreePath: wt.path, sleepImpl: async () => {} },
  });
  assert.match(
    viewText(lines),
    /-- failed stages:\n {2}chain #55: dev-flow \(ended without a handoff\)$/
  );
});

test("the status view on none shows the ended-without-handoff reason from its stage logs", async () => {
  const wt = worktree();
  const bin = ghBin(wt.root);
  try {
    writeStalledMarker({
      worktreePath: wt.path,
      spec: "55",
      stage: "dev-flow",
      reason: ENDED_WITHOUT_HANDOFF_MARKER_REASON,
    });
    const logs = join(wt.path, ".scratch", "software-factory", "stage-logs");
    const dir = join(logs, "launch-ended");
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(dir, "stage.log"),
      `CHAIN-STAGE-START: chain #55 dev-flow\n${ENDED_LINES}\n`
    );
    const lines = await statusViewLines({
      spec: "55",
      deps: { host: noneHost, worktreePath: wt.path, env: envWith(bin) },
    });
    assert.match(
      viewText(lines),
      /-- failed stages:\n {2}chain #55: dev-flow \(ended without a handoff\)$/
    );
  } finally {
    wt.cleanup();
  }
});

test("the status view ignores quoted, echoed and transcript FAILED markers on places and stage logs", async () => {
  const wt = worktree();
  const bin = ghBin(wt.root);
  try {
    const places = [
      {
        address: "t-echo",
        label: "chain #55: dev-flow",
        text: "echo \"FAILED: chain #55 dev-flow gave up on provider 'openrouter'\"\n",
      },
      {
        address: "t-printf",
        label: "chain #55: create-pr",
        text: "$ printf '%s\\n' 'FAILED: chain #55 create-pr gave up'\n",
      },
      {
        address: "t-transcript",
        label: "chain #55: code-review-loop",
        text: "The transcript quoted FAILED: chain #55 code-review-loop gave up\n",
      },
      {
        address: "t-other-spec",
        label: "chain #55: babysit-pr",
        text: "FAILED: chain #56 babysit-pr gave up on provider 'openrouter'\n",
      },
    ];
    const runner = async (argv) => {
      if (argv[0] === "ls") {
        return {
          status: 0,
          stdout: JSON.stringify({
            terminals: places.map((place) => ({
              address: place.address,
              cwd: wt.path,
              state: "live",
              labels: { title: place.label },
            })),
          }),
        };
      }
      if (argv[0] === "read") {
        const place = places.find((entry) => entry.address === argv[1]);
        return { status: 0, stdout: JSON.stringify({ text: place?.text ?? "" }) };
      }
      return { status: 0, stdout: "{}" };
    };
    const hcLines = await statusViewLines({
      spec: "55",
      deps: { host: hcHost, hcRunner: runner, worktreePath: wt.path, env: envWith(bin) },
    });
    assert.match(viewText(hcLines), /-- failed stages:\n {2}\(none\)$/);

    const logs = join(wt.path, ".scratch", "software-factory", "stage-logs");
    const writeLog = (name, lines) => {
      mkdirSync(join(logs, name), { recursive: true });
      writeFileSync(join(logs, name, "stage.log"), lines.join("\n"));
    };
    writeLog("launch-echo", [
      "CHAIN-STAGE-START: chain #55 dev-flow",
      "echo \"FAILED: chain #55 dev-flow gave up on provider 'openrouter'\"",
    ]);
    writeLog("launch-transcript", [
      "CHAIN-STAGE-START: chain #55 create-pr",
      "Transcript: FAILED: chain #55 create-pr gave up",
    ]);
    writeLog("launch-other-spec", [
      "CHAIN-STAGE-START: chain #55 code-review-loop",
      "FAILED: chain #56 code-review-loop gave up",
    ]);
    const noneLines = await statusViewLines({
      spec: "55",
      deps: { host: noneHost, worktreePath: wt.path, env: envWith(bin) },
    });
    assert.match(viewText(noneLines), /-- failed stages:\n {2}\(none\)$/);
  } finally {
    wt.cleanup();
  }
});

test("the stalled reason attaches only to its own stage and other marker reasons stay as they are", async () => {
  const wt = worktree();
  const bin = ghBin(wt.root);
  try {
    writeStalledMarker({
      worktreePath: wt.path,
      spec: "55",
      stage: "code-review-loop",
      reason: ENDED_WITHOUT_HANDOFF_MARKER_REASON,
    });
    const places = [
      {
        address: "t-dev",
        label: "chain #55: dev-flow",
        text: "FAILED: chain #55 create-pr gave up on provider 'openrouter'\n",
      },
      {
        address: "t-review",
        label: "chain #55: code-review-loop",
        text: `FAILED: chain #55 code-review-loop gave up on provider 'openrouter'\nFAILED: launch error: ${ENDED_WITHOUT_HANDOFF_REASON}\n`,
      },
    ];
    const runner = async (argv) => {
      if (argv[0] === "ls") {
        return {
          status: 0,
          stdout: JSON.stringify({
            terminals: places.map((place) => ({
              address: place.address,
              cwd: wt.path,
              state: "live",
              labels: { title: place.label },
            })),
          }),
        };
      }
      if (argv[0] === "read") {
        const place = places.find((entry) => entry.address === argv[1]);
        return { status: 0, stdout: JSON.stringify({ text: place?.text ?? "" }) };
      }
      return { status: 0, stdout: "{}" };
    };
    const deps = { host: hcHost, hcRunner: runner, worktreePath: wt.path, env: envWith(bin) };
    const lines = await statusViewLines({ spec: "55", deps });
    assert.match(
      viewText(lines),
      /-- failed stages:\n {2}chain #55: code-review-loop \(ended without a handoff\)\n {2}chain #55: dev-flow$/
    );

    writeStalledMarker({
      worktreePath: wt.path,
      spec: "55",
      stage: "dev-flow",
      reason: "retries-exhausted",
    });
    const otherReason = await statusViewLines({ spec: "55", deps });
    assert.match(
      viewText(otherReason),
      /-- failed stages:\n {2}chain #55: code-review-loop\n {2}chain #55: dev-flow$/
    );
  } finally {
    wt.cleanup();
  }
});

test("unreadable places stay unreadable beside the reason and a corrupt stalled marker adds none", async () => {
  const wt = worktree();
  const bin = ghBin(wt.root);
  try {
    writeStalledMarker({
      worktreePath: wt.path,
      spec: "55",
      stage: "dev-flow",
      reason: ENDED_WITHOUT_HANDOFF_MARKER_REASON,
    });
    const runner = async (argv) => {
      if (argv[0] === "ls") {
        return {
          status: 0,
          stdout: JSON.stringify({
            terminals: [
              { address: "t-dev", cwd: wt.path, state: "live", labels: { title: "chain #55: dev-flow" } },
              { address: "t-review", cwd: wt.path, state: "live", labels: { title: "chain #55: code-review-loop" } },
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
    const deps = { host: hcHost, hcRunner: runner, worktreePath: wt.path, env: envWith(bin) };
    const lines = await statusViewLines({ spec: "55", deps });
    assert.match(
      viewText(lines),
      /-- failed stages:\n {2}chain #55: code-review-loop \(unreadable\)\n {2}chain #55: dev-flow \(ended without a handoff\)$/
    );

    writeFileSync(stalledMarkerPath(wt.path, "55"), "not json");
    const corrupt = await statusViewLines({ spec: "55", deps });
    assert.match(
      viewText(corrupt),
      /-- failed stages:\n {2}chain #55: code-review-loop \(unreadable\)\n {2}chain #55: dev-flow$/
    );
  } finally {
    wt.cleanup();
  }
});

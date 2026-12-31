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
  RETRIES_EXHAUSTED_MARKER_REASON,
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

function viewFixture() {
  const wt = worktree();
  const bin = ghBin(wt.root);
  return {
    root: wt.root,
    path: wt.path,
    env: envWith(bin),
    cleanup: () => wt.cleanup(),
  };
}

function hcRunner(fixture, hcPlaces, calls = []) {
  const byAddress = new Map(hcPlaces.map((place) => [place.address, place]));
  return async (argv) => {
    calls.push(argv);
    if (argv[0] === "ls") {
      return {
        status: 0,
        stdout: JSON.stringify({
          terminals: hcPlaces.map((place) => ({
            address: place.address,
            cwd: place.cwd ?? fixture.path,
            state: place.state ?? "live",
            labels: { title: place.label },
          })),
        }),
      };
    }
    if (argv[0] === "read") {
      const place = byAddress.get(argv[1]);
      if (place?.unreadable) {
        return { status: 1, stdout: "", stderr: "Timed out reading place text" };
      }
      return { status: 0, stdout: JSON.stringify({ text: place?.text ?? "" }) };
    }
    return { status: 0, stdout: "{}" };
  };
}

async function hcStatusView(fixture, { places = [], runner, calls } = {}) {
  return statusViewLines({
    spec: "55",
    deps: {
      host: hcHost,
      hcRunner: runner ?? hcRunner(fixture, places, calls),
      worktreePath: fixture.path,
      env: fixture.env,
    },
  });
}

async function keplerStatusView(fixture, places) {
  const api = await startFakeKeplerApi();
  try {
    const post = async (path, body) =>
      (await fetch(`${api.apiBase}${path}`, { method: "POST", body: JSON.stringify(body) })).json();
    const ids = { repoId: "r", worktreeId: "w", taskId: "t" };
    for (const place of places) {
      await post("/terminal/start", { ...ids, worktreePath: fixture.path, label: place.label });
    }
    const listed = await (await fetch(`${api.apiBase}/terminal/list`)).json();
    for (const place of places) {
      if (place.text === undefined) continue;
      const target = listed.find((entry) => entry.label === place.label);
      const text = place.text.replace(/\n+$/, "").replaceAll("\n", "\r\n");
      await post("/terminal/input", { terminalId: target.id, input: `\r\n${text}\r\n` });
    }
    return await statusViewLines({
      spec: "55",
      deps: { host: keplerHost, apiBase: api.apiBase, worktreePath: fixture.path, env: fixture.env },
    });
  } finally {
    await api.close();
  }
}

async function tmuxStatusView(t, fixture, places) {
  if (!tmuxOnPath(process.env)) {
    t.skip("tmux binary not on PATH — tmux status view test skipped");
    fixture.cleanup();
    return null;
  }
  const tmuxDir = join(fixture.root, "tmux");
  mkdirSync(tmuxDir);
  const env = { ...fixture.env, TMUX_TMPDIR: tmuxDir };
  const deps = { env, worktreePath: fixture.path, sleepImpl: async () => {} };
  t.after(async () => {
    await stopTmuxServer(fixture.root, env);
  });
  for (const place of places) {
    if (place.kind === "status") {
      await tmuxHost.openPlace({
        kind: "status",
        label: place.label,
        spec: "55",
        worktreePath: fixture.path,
        deps,
      });
      continue;
    }
    const opened = await tmuxHost.openPlace({
      kind: "launch",
      label: place.label,
      spec: "55",
      stage: place.stage ?? "dev-flow",
      worktreePath: fixture.path,
      deps,
    });
    if (!place.send) continue;
    await tmuxHost.sendText(opened, place.send, deps);
    for (const deadline = Date.now() + 5_000; Date.now() < deadline; ) {
      if ((await tmuxHost.readPlaceText(opened, deps)).includes(place.waitFor)) break;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  }
  return statusViewLines({
    spec: "55",
    deps: { host: tmuxHost, env, worktreePath: fixture.path, sleepImpl: async () => {} },
  });
}

function noneStatusView(fixture) {
  return statusViewLines({
    spec: "55",
    deps: { host: noneHost, worktreePath: fixture.path, env: fixture.env },
  });
}

function writeStageLog(fixture, name, lines) {
  const logs = join(fixture.path, ".scratch", "software-factory", "stage-logs");
  mkdirSync(join(logs, name), { recursive: true });
  writeFileSync(join(logs, name, "stage.log"), Array.isArray(lines) ? lines.join("\n") : lines);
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
  const fixture = viewFixture();
  try {
    const calls = [];
    const lines = await hcStatusView(fixture, {
      calls,
      places: [
        {
          address: "t-dev",
          label: "chain #55: dev-flow",
          text: "FAILED: chain #55 dev-flow gave up after 5 attempts\n",
        },
        { address: "t-status", label: "chain #55: status", text: "working\n" },
        { address: "t-other", label: "chain #55: other", cwd: "/elsewhere" },
        { address: "t-done", label: "chain #55: finished", state: "finished" },
      ],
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
    fixture.cleanup();
  }
});

test("the status view lists chain places and failed stages on Kepler through its multiplexer host", async () => {
  const fixture = viewFixture();
  try {
    const lines = await keplerStatusView(fixture, [
      { label: "chain #55: dev-flow", text: "FAILED: chain #55 dev-flow gave up after 5 attempts" },
      { label: "chain #55: status" },
    ]);
    const text = viewText(lines);
    assert.match(text, /^== chain #55 \(software-factory\) ==/);
    assert.match(text, /\n-- fix tickets:\n#61 OPEN First ticket\n#64 OPEN Second ticket\n/);
    assert.ok(text.includes("  chain #55: dev-flow"), text);
    assert.ok(text.includes("  chain #55: status"), text);
    assert.match(text, /-- failed stages:\n {2}chain #55: dev-flow$/);
  } finally {
    fixture.cleanup();
  }
});

test("the status view reads tmux places through the tmux multiplexer host and the real program", async (t) => {
  const fixture = viewFixture();
  const lines = await tmuxStatusView(t, fixture, [
    {
      label: "chain #55: dev-flow",
      kind: "launch",
      stage: "dev-flow",
      send: "printf 'FAILED: chain #55 dev-flow gave up after 5 attempts\\n'\n",
      waitFor: "FAILED: chain #55",
    },
    { label: "chain #55: status", kind: "status" },
  ]);
  if (!lines) return;
  const text = viewText(lines);
  assert.match(text, /^== chain #55 \(software-factory\) ==/);
  assert.match(text, /\n-- fix tickets:\n#61 OPEN First ticket\n#64 OPEN Second ticket\n/);
  assert.ok(text.includes("  chain #55: dev-flow"), text);
  assert.ok(text.includes("  chain #55: status"), text);
  // The fake shell prints before the capture: the FAILED line lands on the pane.
  assert.match(text, /-- failed stages:\n {2}chain #55: dev-flow$/);
});

test("the status view on none prints the branch log and tickets with no chain places", async () => {
  const fixture = viewFixture();
  try {
    const lines = await noneStatusView(fixture);
    const text = viewText(lines);
    assert.match(text, /^== chain #55 \(software-factory\) ==\n-- branch:\n[0-9a-f]{7,} initial work\n/);
    assert.match(text, /\n-- fix tickets:\n#61 OPEN First ticket\n#64 OPEN Second ticket\n/);
    assert.match(text, /\n-- chain places:\n {2}\(none\)\n/);
    assert.match(text, /-- failed stages:\n {2}\(none\)$/);
  } finally {
    fixture.cleanup();
  }
});

test("the status view on none reports failed stages from its stage logs", async () => {
  const fixture = viewFixture();
  try {
    writeStageLog(fixture, "launch-failed", [
      "CHAIN-STAGE-START: chain #55 dev-flow",
      "FAILED: chain #55 dev-flow gave up on provider 'openrouter'",
      "FAILED: resume with: node launch-stage.mjs dev-flow 55 pointers",
    ]);
    writeStageLog(
      fixture,
      "launch-other-spec",
      "CHAIN-STAGE-START: chain #56 code-review-loop\nFAILED: chain #56 code-review-loop gave up\n"
    );
    writeStageLog(
      fixture,
      "launch-quoted",
      "CHAIN-STAGE-START: chain #55 create-pr\n$ printf '%s\\n' 'FAILED: chain #55 create-pr gave up'\n"
    );
    const lines = await noneStatusView(fixture);
    const text = viewText(lines);
    assert.match(text, /-- chain places:\n {2}\(none\)/);
    assert.match(text, /-- failed stages:\n {2}chain #55: dev-flow$/);
    assert.equal(text.includes("create-pr"), false);
    assert.equal(text.includes("chain #56"), false);
  } finally {
    fixture.cleanup();
  }
});

test("an unreadable stage-logs path on none is reported as unreadable", async () => {
  const fixture = viewFixture();
  try {
    const chainFiles = join(fixture.path, ".scratch", "software-factory");
    mkdirSync(chainFiles, { recursive: true });
    writeFileSync(join(chainFiles, "stage-logs"), "not a directory");
    const lines = await noneStatusView(fixture);
    assert.match(viewText(lines), /-- failed stages:\n {2}\(unreadable\)$/);
  } finally {
    fixture.cleanup();
  }
});

test("unreadable places and an unreadable place list are reported, not skipped", async () => {
  const fixture = viewFixture();
  try {
    const lines = await hcStatusView(fixture, {
      places: [
        { address: "t-review", label: "chain #55: code-review-loop", unreadable: true },
        { address: "t-dev", label: "chain #55: dev-flow", text: "FAILED: chain #55 dev-flow gave up\n" },
        { address: "t-status", label: "chain #55: status" },
      ],
    });
    assert.match(
      viewText(lines),
      /-- failed stages:\n {2}chain #55: code-review-loop \(unreadable\)\n {2}chain #55: dev-flow$/
    );

    const unreadableList = await hcStatusView(fixture, {
      runner: async (argv) => ({ status: 1, stdout: "", stderr: `${argv[0]} failed` }),
    });
    assert.match(viewText(unreadableList), /-- chain places:\n {2}\(unreadable\)\n\n-- failed stages:\n {2}\(unreadable\)$/);
  } finally {
    fixture.cleanup();
  }
});

test("the status view reads its places at the same time, so several silent ones cost one timeout", async () => {
  const fixture = viewFixture();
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
              cwd: fixture.path,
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
    const lines = await hcStatusView(fixture, { runner });
    assert.match(
      viewText(lines),
      /-- failed stages:\n {2}chain #55: a\n {2}chain #55: b\n {2}chain #55: c$/
    );
    assert.equal(started, labels.length);
  } finally {
    fixture.cleanup();
  }
});

test("the status view CLI prints the view once and refuses a bad spec", async () => {
  const fixture = viewFixture();
  try {
    const env = { ...fixture.env, SKILLBOOK_HOST: "none" };
    const ran = spawnSync(
      process.execPath,
      [new URL("./status-view.mjs", import.meta.url).pathname, "55"],
      { cwd: fixture.path, env, encoding: "utf8" }
    );
    assert.equal(ran.status, 0, ran.stderr);
    assert.match(ran.stdout, /^== chain #55 \(software-factory\) ==/);
    assert.match(ran.stdout, /-- failed stages:\n {2}\(none\)\n$/);
    const bad = spawnSync(
      process.execPath,
      [new URL("./status-view.mjs", import.meta.url).pathname],
      { cwd: fixture.path, env, encoding: "utf8" }
    );
    assert.equal(bad.status, 1);
    assert.match(bad.stderr, /usage: status-view\.mjs <spec>/);
    const out = [];
    await main(["55"], {
      host: noneHost,
      worktreePath: fixture.path,
      env,
      write: (line) => out.push(line),
    });
    assert.equal(out[0], "== chain #55 (software-factory) ==");
    assert.ok(out.includes("  (none)"));
  } finally {
    fixture.cleanup();
  }
});

const ENDED_LINES = [
  "FAILED: chain #55 dev-flow gave up on provider 'openrouter'",
  "FAILED: launch error: ended without a handoff",
  "FAILED: resume with: node launch-stage.mjs dev-flow 55 pointers",
].join("\n");

test("the status view shows the ended-without-handoff reason on hc", async () => {
  const fixture = viewFixture();
  try {
    writeStalledMarker({
      worktreePath: fixture.path,
      spec: "55",
      stage: "dev-flow",
      reason: ENDED_WITHOUT_HANDOFF_MARKER_REASON,
    });
    const lines = await hcStatusView(fixture, {
      places: [{ address: "t-dev", label: "chain #55: dev-flow", text: `${ENDED_LINES}\n` }],
    });
    assert.match(
      viewText(lines),
      /-- failed stages:\n {2}chain #55: dev-flow \(ended without a handoff\)$/
    );
  } finally {
    fixture.cleanup();
  }
});

test("the status view shows the ended-without-handoff reason on Kepler", async () => {
  const fixture = viewFixture();
  try {
    writeStalledMarker({
      worktreePath: fixture.path,
      spec: "55",
      stage: "dev-flow",
      reason: ENDED_WITHOUT_HANDOFF_MARKER_REASON,
    });
    const lines = await keplerStatusView(fixture, [
      { label: "chain #55: dev-flow", text: ENDED_LINES },
    ]);
    assert.match(
      viewText(lines),
      /-- failed stages:\n {2}chain #55: dev-flow \(ended without a handoff\)$/
    );
  } finally {
    fixture.cleanup();
  }
});

test("the status view shows the ended-without-handoff reason in tmux", async (t) => {
  const fixture = viewFixture();
  writeStalledMarker({
    worktreePath: fixture.path,
    spec: "55",
    stage: "dev-flow",
    reason: ENDED_WITHOUT_HANDOFF_MARKER_REASON,
  });
  const lines = await tmuxStatusView(t, fixture, [
    {
      label: "chain #55: dev-flow",
      kind: "launch",
      stage: "dev-flow",
      send: "printf 'FAILED: chain #55 dev-flow gave up on provider %s\\nFAILED: launch error: ended without a handoff\\n' openrouter\n",
      waitFor: "ended without a handoff",
    },
  ]);
  if (!lines) return;
  assert.match(
    viewText(lines),
    /-- failed stages:\n {2}chain #55: dev-flow \(ended without a handoff\)$/
  );
});

test("the status view on none shows the ended-without-handoff reason from its stage logs", async () => {
  const fixture = viewFixture();
  try {
    writeStalledMarker({
      worktreePath: fixture.path,
      spec: "55",
      stage: "dev-flow",
      reason: ENDED_WITHOUT_HANDOFF_MARKER_REASON,
    });
    writeStageLog(fixture, "launch-ended", [`CHAIN-STAGE-START: chain #55 dev-flow`, ENDED_LINES]);
    const lines = await noneStatusView(fixture);
    assert.match(
      viewText(lines),
      /-- failed stages:\n {2}chain #55: dev-flow \(ended without a handoff\)$/
    );
  } finally {
    fixture.cleanup();
  }
});

test("the status view ignores quoted, echoed and transcript FAILED markers on places and stage logs", async () => {
  const fixture = viewFixture();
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
    const hcLines = await hcStatusView(fixture, { places });
    assert.match(viewText(hcLines), /-- failed stages:\n {2}\(none\)$/);

    writeStageLog(fixture, "launch-echo", [
      "CHAIN-STAGE-START: chain #55 dev-flow",
      "echo \"FAILED: chain #55 dev-flow gave up on provider 'openrouter'\"",
    ]);
    writeStageLog(fixture, "launch-transcript", [
      "CHAIN-STAGE-START: chain #55 create-pr",
      "Transcript: FAILED: chain #55 create-pr gave up",
    ]);
    writeStageLog(fixture, "launch-other-spec", [
      "CHAIN-STAGE-START: chain #55 code-review-loop",
      "FAILED: chain #56 code-review-loop gave up",
    ]);
    const noneLines = await noneStatusView(fixture);
    assert.match(viewText(noneLines), /-- failed stages:\n {2}\(none\)$/);
  } finally {
    fixture.cleanup();
  }
});

test("the stalled reason attaches only to its own stage and other marker reasons stay as they are", async () => {
  const fixture = viewFixture();
  try {
    writeStalledMarker({
      worktreePath: fixture.path,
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
    const lines = await hcStatusView(fixture, { places });
    assert.match(
      viewText(lines),
      /-- failed stages:\n {2}chain #55: code-review-loop \(ended without a handoff\)\n {2}chain #55: dev-flow$/
    );

    writeStalledMarker({
      worktreePath: fixture.path,
      spec: "55",
      stage: "dev-flow",
      reason: RETRIES_EXHAUSTED_MARKER_REASON,
    });
    const otherReason = await hcStatusView(fixture, { places });
    assert.match(
      viewText(otherReason),
      /-- failed stages:\n {2}chain #55: code-review-loop\n {2}chain #55: dev-flow$/
    );
  } finally {
    fixture.cleanup();
  }
});

test("unreadable places stay unreadable beside the reason and a corrupt stalled marker adds none", async () => {
  const fixture = viewFixture();
  try {
    writeStalledMarker({
      worktreePath: fixture.path,
      spec: "55",
      stage: "dev-flow",
      reason: ENDED_WITHOUT_HANDOFF_MARKER_REASON,
    });
    const places = [
      { address: "t-dev", label: "chain #55: dev-flow", text: "FAILED: chain #55 dev-flow gave up\n" },
      { address: "t-review", label: "chain #55: code-review-loop", unreadable: true },
    ];
    const lines = await hcStatusView(fixture, { places });
    assert.match(
      viewText(lines),
      /-- failed stages:\n {2}chain #55: code-review-loop \(unreadable\)\n {2}chain #55: dev-flow \(ended without a handoff\)$/
    );

    writeFileSync(stalledMarkerPath(fixture.path, "55"), "not json");
    const corrupt = await hcStatusView(fixture, { places });
    assert.match(
      viewText(corrupt),
      /-- failed stages:\n {2}chain #55: code-review-loop \(unreadable\)\n {2}chain #55: dev-flow$/
    );
  } finally {
    fixture.cleanup();
  }
});

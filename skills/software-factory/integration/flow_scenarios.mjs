/**
 * flow_scenarios.mjs — observable chain paths for mux integration (#364, #392, #393).
 *
 * Every flow asserts what an observer sees, read back through the multiplexer
 * host's own read (Kepler `/ws` place text, `hc read`/`hc get`, the none
 * multiplexer host log): the start line, the handoff file the stub agent
 * writes, and the place label. With no multiplexer host there is no place, so
 * no label to read. The `close` flow also asserts the closed place.
 * Nothing here reads a fake's internals, so the same witnesses hold on a real
 * multiplexer host.
 */
import assert from "node:assert/strict";
import { spawn as nodeSpawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, delimiter, join } from "node:path";
import {
  ENDED_WITHOUT_HANDOFF_MARKER_REASON,
  ENDED_WITHOUT_HANDOFF_NOTICE,
  ENDED_WITHOUT_HANDOFF_REASON,
  buildResumeCommand,
  endedWithoutHandoffRetryLine,
  stageLabel,
  stageSentinel,
} from "../scripts/chain-wrapper.mjs";
import { launchStage } from "../scripts/launch-stage.mjs";
import { stageEndingPath } from "../scripts/stage-ending.mjs";
import { stalledMarkerPath } from "../scripts/stalled-marker.mjs";
import { statusViewLines } from "../scripts/status-view.mjs";
import { openGrillSession } from "../scripts/open-grill-session.mjs";
import { openStatusPlace } from "../scripts/open-status-place.mjs";
import { openWakeSession, wakeLabel } from "../scripts/open-wake-session.mjs";
import { providerAgent } from "../scripts/env-defaults.mjs";
import { injectedScriptPath, runInjectedScript, startFakeKeplerApi } from "../harness/fake_kepler_api.mjs";
import { isolateEnv, killProcessesUnder } from "../harness/isolated_env.mjs";
import { stopTmuxServer } from "../harness/tmux-teardown.mjs";
import { writeStubGrok } from "../harness/stub-grok.mjs";
import { placeName, sentinelSeen, sleep, stripAnsi } from "../scripts/host-place.mjs";
import { hcExec, hcGetTerminal, hcRead } from "../scripts/host-hc.mjs";
import { host as keplerHost } from "../scripts/host-kepler.mjs";
import { readKeplerApiBase, requestJson } from "../scripts/kepler-ids.mjs";
import { host as tmuxHost, tmuxExec, tmuxWindowInfo } from "../scripts/host-tmux.mjs";
import { readTerminalPlaceText } from "../scripts/kepler-ws-place-text.mjs";
import { FLOW_HOLD_ENV, isHandoffForFlow } from "./flow_hold.mjs";
import { INTEGRATION_SPEC, MUX_LAB_VARS, STUB_TICKET_LINE, buildStubChainEnv, firstMinuteSlotEnv } from "./mux_hosts.mjs";
import { startThrowawayHc } from "./hc_lab.mjs";
import { createKeplerRepoTask, startThrowawayKepler } from "./kepler_lab.mjs";
import { FIXTURE } from "../harness/fixture_data.mjs";

export const FLOW_NAMES = Object.freeze([
  "chainStart",
  "nextStage",
  "firstMinuteSlot",
  "resume",
  "statusPlace",
  "wake",
  "grillPlace",
  "babysit",
  "close",
  "endedWithoutHandoff",
]);

/** How long an observer waits for the start line or the handoff file. */
const OBSERVE_TIMEOUT_MS = 10_000;
const OBSERVE_POLL_MS = 100;

/** Poll `probe` until it returns a truthy value or the deadline passes. */
export async function eventually(probe, what, timeoutMs = OBSERVE_TIMEOUT_MS) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await probe();
    if (value) return value;
    if (Date.now() >= deadline) assert.fail(`${what} not observed within ${timeoutMs}ms`);
    await sleep(OBSERVE_POLL_MS);
  }
}

/** Make `path` a git worktree with one commit, so the status view's branch log is real. */
function initWorkspaceGit(path) {
  const env = isolateEnv(process.env);
  for (const args of [
    ["init", "-q"],
    ["-c", "user.name=flow", "-c", "user.email=flow@example.com", "commit", "-q", "--allow-empty", "-m", "fixture"],
  ]) {
    const ran = spawnSync("git", args, { cwd: path, env, encoding: "utf8" });
    assert.equal(ran.status, 0, ran.stderr);
  }
}

/** A throwaway git worktree for the flow's status view. */
function makeWorkspace() {
  const root = mkdtempSync(join(tmpdir(), "flow-worktree-"));
  const path = join(root, "worktree");
  mkdirSync(path);
  initWorkspaceGit(path);
  return { root, path, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

const HANDOFF_TEXT = /stub agent handoff/;

/** The handoff file the stub agent writes once the wrapper runs it; resolves its text. */
function handoffWritten(handoffPath) {
  return eventually(() => {
    const text = existsSync(handoffPath) ? readFileSync(handoffPath, "utf8") : "";
    return HANDOFF_TEXT.test(text) && text;
  }, `stub agent handoff at ${handoffPath}`);
}

/** The start line in a Kepler place's text, read over `/ws`; resolves that text. */
export function keplerStartLine({ apiBase, terminalId, sentinel, timeoutMs }) {
  return eventually(
    async () => {
      const text = await readTerminalPlaceText({ apiBase, terminalId });
      return sentinelSeen(text, sentinel) && text;
    },
    `start line "${sentinel}" in Kepler place ${terminalId}`,
    timeoutMs
  );
}

const SHELLS = new Set(["bash", "sh", "zsh"]);
const isBareShell = (program) => program.length === 1 && SHELLS.has(program[0]);

/**
 * A stateful stand-in for the `hc` CLI behind `hcRunner`. Places are kept in
 * a map: `run` opens one, `ls`/`get` list it with its title label, `send`
 * types into it, `read` returns its text, `kill`/`rm` finish and remove it.
 * A sent `bash '<script>'` line runs the script with `env` (the core's
 * environment, isolated from the operator's), so the wrapper prints the start line and the stub agent on
 * `PATH` writes the handoff file — the fake never writes either itself. A
 * place opened on a program other than a bare shell runs that program the
 * same way, so a wake or grill's agent writes the handoff too, and the place
 * is `finished` because its program has ended.
 */
export function fakeHcRunner({ env }) {
  const places = new Map();
  let opened = 0;
  const ok = (body) => ({ status: 0, stdout: body === undefined ? "" : JSON.stringify(body), stderr: "" });
  const missing = (id) => ({ status: 1, stdout: "", stderr: `hc: no terminal ${id}` });
  const find = (id) => places.get(id) ?? [...places.values()].find((place) => place.name === id);
  const view = ({ address, name, cwd, state, labels, foreground }) => ({ address, name, cwd, state, labels, foreground });

  return async (argv) => {
    const [command, ...rest] = argv;
    if (command === "get") {
      const id = rest[0];
      if (id === "t-host") return ok({ address: id, state: "live", labels: { "herdr.space": "sp0123456789abcdef0123456789abcd" } });
      const place = find(id);
      return place ? ok(view(place)) : missing(id);
    }
    if (command === "ls") {
      const labelIdx = rest.indexOf("--label");
      const want = labelIdx >= 0 ? String(rest[labelIdx + 1] ?? "").replace(/^title=/, "") : null;
      const terminals = [...places.values()]
        .filter((place) => want === null || place.labels.title === want)
        .map(view);
      return ok({ terminals });
    }
    if (command === "run") {
      const dash = rest.indexOf("--");
      const flags = dash >= 0 ? rest.slice(0, dash) : rest;
      const program = dash >= 0 ? rest.slice(dash + 1) : [];
      const flag = (name) => flags[flags.indexOf(name) + 1];
      const labels = {};
      flags.forEach((part, index) => {
        if (part !== "--label") return;
        const [key, ...value] = String(flags[index + 1]).split("=");
        labels[key] = value.join("=");
      });
      const name = flag("--name");
      if ([...places.values()].some((place) => place.name === name && place.state === "live")) {
        return { status: 1, stdout: "", stderr: `hc: name ${name} taken` };
      }
      opened += 1;
      const address = `t-place-${opened}`;
      let text = "";
      if (!isBareShell(program)) {
        const ran = spawnSync(program[0], program.slice(1), {
          env: isolateEnv({ ...process.env, ...env }),
          encoding: "utf8",
          timeout: 120_000,
        });
        text = `${ran.stdout ?? ""}${ran.stderr ?? ""}`.replace(/\r?\n/g, "\r\n");
      }
      places.set(address, {
        address,
        name,
        cwd: flag("--cwd"),
        // Any other program ran to its end above.
        state: isBareShell(program) ? "live" : "finished",
        labels,
        foreground: { argv: program },
        text,
      });
      return ok({ address, name });
    }
    if (command === "send") {
      const args = rest.filter((part) => part !== "--force");
      const [id, line] = args;
      const place = find(id);
      if (!place || place.state !== "live") return missing(id);
      place.text += `${line}\r\n`;
      const scriptPath = injectedScriptPath(line);
      if (scriptPath !== null) place.text += runInjectedScript(scriptPath, env);
      if (line === "exit") place.state = "finished";
      return ok();
    }
    if (command === "read") {
      const place = find(rest[0]);
      return place ? ok({ text: place.text }) : missing(rest[0]);
    }
    if (command === "kill") {
      const place = find(rest[0]);
      if (!place) return missing(rest[0]);
      place.state = "finished";
      return ok({});
    }
    if (command === "rm") {
      const place = find(rest[0]);
      if (!place) return missing(rest[0]);
      places.delete(place.address);
      return ok({});
    }
    throw new Error(`unexpected hc ${argv.join(" ")}`);
  };
}

/** `fake`, `lab` (the real multiplexer host from its lab env, ADR-0029), `real` (tmux), or `none`. */
export function flowHostKind(host, env = process.env) {
  if (host === "tmux") return "real";
  const labVar = MUX_LAB_VARS[host];
  if (!labVar) return "none";
  return env[labVar] ? "lab" : "fake";
}

/**
 * The multiplexer host a flow runs on: the deps the chain helpers take there,
 * the task flags and worktree they act on, plus the reads an outside observer
 * makes — the place text, the place label, and the close result. The fakes
 * answer those reads the way the real multiplexer host does — a fake lists
 * what it opened and runs what a place would run — so every witness is the
 * same on fake and lab. `stop` tears the multiplexer host down. `hcTimeoutMs`
 * is the limit for each `hc` call on the hc lab.
 */
export async function startFlowHost(host, { env, hcTimeoutMs }) {
  const kind = flowHostKind(host);
  const lines = [];
  const write = (line) => lines.push(line);
  const workspace = kind === "lab" || host === "tmux" ? null : makeWorkspace();
  const base = {
    env,
    worktreePath: workspace?.path ?? FIXTURE.worktreePath,
    sleepImpl: sleep,
    write,
  };
  const noSpawn = () => ({ unref() {} });

  if (host === "kepler") {
    let lab = null;
    let apiBase;
    let flags = FIXTURE.ids;
    let deps;
    let fake = null;
    // Helpers inside a fake/lab place must not auto-detect tmux on PATH.
    const placeEnv = { ...env, SKILLBOOK_HOST: "none" };
    if (kind === "lab") {
      // A throwaway server; the places it opens inherit `placeEnv` (the stub agent on PATH).
      lab = await startThrowawayKepler(process.env.KEPLER_SERVER_ROOT, { env: placeEnv });
      try {
        apiBase = readKeplerApiBase({ dataDir: lab.dataDir });
        const task = await createKeplerRepoTask(apiBase, `skillbook flow #${INTEGRATION_SPEC}`, join(lab.root, "repo"));
        flags = task.flags;
        // The adapter finds the server through the throwaway data directory only.
        deps = { ...base, worktreePath: task.worktreePath, dataDir: lab.dataDir };
      } catch (error) {
        await lab.stop();
        throw error;
      }
    } else {
      // The fake runs what a place would: the injected script and the prompted agent.
      fake = await startFakeKeplerApi({
        terminalEnv: placeEnv,
        execute: true,
        anchor: {
          ...FIXTURE.ids,
          worktreePath: base.worktreePath,
          label: stageLabel(INTEGRATION_SPEC, "dev-flow"),
        },
      });
      apiBase = fake.apiBase;
      deps = { ...base, apiBase };
    }
    deps = { ...deps, host: keplerHost, spawnImpl: noSpawn };
    const getJson = (path) => requestJson(fetch, `${apiBase}${path}`);
    return {
      kind,
      deps,
      flags,
      worktreePath: deps.worktreePath,
      lines,
      startLine: (result, sentinel) =>
        keplerStartLine({ apiBase, terminalId: result.placeId, sentinel }),
      placesLabelled: async (label) =>
        (await getJson("/terminal/list")).filter((entry) => entry.label === label && !entry.exited),
      placeText: (result) => readTerminalPlaceText({ apiBase, terminalId: result.placeId }),
      async placeLabel(result) {
        const terminal = (await getJson("/terminal/list")).find((entry) => entry.id === result.placeId);
        if (terminal) return terminal.label;
        return (await getJson("/agent/sessions")).find((entry) => entry.id === result.placeId)?.label;
      },
      // The first place never gets its input, so the chain closes it and opens another.
      stallFirstLaunch() {
        let stalledId = null;
        let relaunched = false;
        const isOpen = async (id) =>
          (await getJson("/terminal/list")).some((entry) => entry.id === id && !entry.exited && !entry.closing);
        const fetchImpl = async (url, options) => {
          if (!String(url).endsWith("/terminal/input")) return fetch(url, options);
          if (stalledId !== null) {
            relaunched = true;
            return fetch(url, options);
          }
          stalledId = JSON.parse(options.body).terminalId;
          assert.ok(await isOpen(stalledId), "the stalled place is open before the chain closes it");
          return new Response("null");
        };
        return {
          deps: { ...deps, fetchImpl, sleepImpl: (ms) => sleep(relaunched ? ms : 0) },
          async assertClosed(result) {
            assert.ok(relaunched, "the chain relaunched after the stall");
            assert.notEqual(result.placeId, stalledId);
            assert.equal(await isOpen(stalledId), false, "the chain closed the stalled place");
            assert.equal(await isOpen(result.placeId), true, "the relaunched place stays open");
          },
        };
      },
      stop: async () => {
        try {
          await fake?.close();
          await lab?.stop();
        } finally {
          workspace?.cleanup();
        }
      },
    };
  }

  if (host === "hc") {
    let deps;
    let lab = null;
    const placeEnv = { ...env, SKILLBOOK_HOST: "none" };
    if (kind === "lab") {
      // A throwaway core; the places it opens inherit `placeEnv` (the stub agent on PATH).
      lab = startThrowawayHc(process.env.HC_LAB_BIN, { env: placeEnv, timeoutMs: hcTimeoutMs });
      initWorkspaceGit(lab.deps.worktreePath);
      // The observer itself detects hc from the live terminal, not the place-env force.
      const { SKILLBOOK_HOST: _none, ...observerEnv } = lab.deps.env;
      deps = { ...base, ...lab.deps, env: observerEnv };
    } else {
      deps = { ...base, env: { ...env, HC_TERMINAL_ID: "t-host" }, hcRunner: fakeHcRunner({ env: placeEnv }) };
    }
    deps = { ...deps, keplerReadable: async () => false, tmuxOnPath: () => false, spawnImpl: noSpawn };
    return {
      kind,
      deps,
      flags: FIXTURE.ids,
      worktreePath: deps.worktreePath,
      lines,
      startLine: (result, sentinel) =>
        eventually(async () => {
          const text = stripAnsi(await hcRead(result.placeId, deps));
          return sentinelSeen(text, sentinel) && text;
        }, `start line "${sentinel}" in hc place ${result.placeId}`),
      placeText: async (result) => stripAnsi(await hcRead(result.placeId, deps)),
      placeLabel: async (result) => (await hcGetTerminal(result.placeId, deps)).terminal?.labels?.title,
      // The first place never gets its input, so the chain closes it and opens another.
      stallFirstLaunch() {
        let stalledId = null;
        let relaunched = false;
        const stateOf = async (id) => (await hcGetTerminal(id, deps)).terminal?.state;
        const hcRunner = async (argv) => {
          if (argv[0] !== "send") return hcExec(argv, deps);
          const id = argv.at(-2);
          if (stalledId === null) {
            stalledId = id;
            assert.equal(await stateOf(id), "live", "the stalled place is open before the chain closes it");
            return { status: 0, stdout: "", stderr: "" };
          }
          if (id !== stalledId) relaunched = true;
          return hcExec(argv, deps);
        };
        return {
          deps: { ...deps, hcRunner, sleepImpl: (ms) => sleep(relaunched ? ms : 0) },
          async assertClosed(result) {
            assert.ok(relaunched, "the chain relaunched after the stall");
            assert.notEqual(result.placeId, stalledId);
            // A close removes the place. One that only finished is still listed.
            assert.equal(await stateOf(stalledId), undefined, "the chain closed the stalled place");
            assert.equal(await stateOf(result.placeId), "live", "the relaunched place stays open");
          },
        };
      },
      stop: async () => {
        try {
          await lab?.stop();
        } finally {
          workspace?.cleanup();
        }
      },
    };
  }

  if (host === "tmux") {
    const tmuxRoot = mkdtempSync(join(tmpdir(), "tmux-"));
    const tmuxDir = join(tmuxRoot, "tmp");
    const worktreePath = join(tmuxRoot, "worktree");
    for (const dir of [tmuxDir, worktreePath]) mkdirSync(dir);
    initWorkspaceGit(worktreePath);
    const tmuxEnv = { ...env, TMUX_TMPDIR: tmuxDir };
    delete tmuxEnv.TMUX;
    delete tmuxEnv.TMUX_PANE;
    const deps = {
      ...base,
      env: tmuxEnv,
      worktreePath,
      keplerReadable: async () => false,
      spawnImpl: noSpawn,
    };
    // A keeper session keeps the throwaway server alive when a flow closes its
    // last chain window, so window ids never repeat inside one flow.
    const keeper = await tmuxExec(
      ["new-session", "-d", "-s", "keeper", "-n", "keeper", "-c", worktreePath, "--", "bash"],
      { env: tmuxEnv }
    );
    if (keeper.status !== 0) {
      rmSync(tmuxRoot, { recursive: true, force: true });
      throw new Error(`tmux could not start the throwaway server: ${keeper.stderr.trim()}`);
    }
    return {
      kind,
      deps,
      flags: FIXTURE.ids,
      worktreePath,
      lines,
      startLine: (result, sentinel) =>
        eventually(async () => {
          const text = stripAnsi(await tmuxHost.readPlaceText(result, deps));
          return sentinelSeen(text, sentinel) && text;
        }, `start line "${sentinel}" in tmux window ${result.placeId}`),
      placeText: async (result) => stripAnsi(await tmuxHost.readPlaceText(result, deps)),
      placeLabel: async (result) =>
        (await tmuxWindowInfo(result.placeId, deps))?.label,
      // The first place never gets its input, so the chain closes it and opens another.
      stallFirstLaunch() {
        let stalledId = null;
        let relaunched = false;
        const proxy = {
          ...tmuxHost,
          async sendText(place, text, sendDeps) {
            const id = place.placeId;
            if (stalledId === null) {
              stalledId = id;
              assert.ok(await tmuxWindowInfo(id, deps), "the stalled place is open before the chain closes it");
              return;
            }
            if (id !== stalledId) relaunched = true;
            return tmuxHost.sendText(place, text, sendDeps);
          },
        };
        return {
          deps: { ...deps, host: proxy, sleepImpl: (ms) => sleep(relaunched ? ms : 0) },
          async assertClosed(result) {
            assert.ok(relaunched, "the chain relaunched after the stall");
            assert.notEqual(result.placeId, stalledId);
            assert.equal(await tmuxWindowInfo(stalledId, deps), null, "the chain closed the stalled place");
            assert.ok(await tmuxWindowInfo(result.placeId, deps), "the relaunched place stays open");
          },
        };
      },
      /** End the throwaway tmux server and remove its socket and worktree. */
      async stop() {
        await stopTmuxServer(tmuxRoot, tmuxEnv);
      },
    };
  }

  // No multiplexer host: the stage runs detached with its output in a log file.
  const exits = new Map();
  const children = [];
  const spawnImpl = (command, args, options) => {
    const child = nodeSpawn(command, args, options);
    children.push(child);
    exits.set(
      options.logPath,
      new Promise((resolve) => child.on("exit", (code) => resolve(code)))
    );
    return child;
  };
  // The log keeps the start line, so the flows skip the wrapper's hold here.
  const deps = {
    ...base,
    env: { ...env, CHAIN_SLEEP: ":", SKILLBOOK_HOST: "none" },
    keplerReadable: async () => false,
    tmuxOnPath: () => false,
    spawnImpl,
  };
  return {
    kind,
    deps,
    flags: FIXTURE.ids,
    worktreePath: deps.worktreePath,
    lines,
    startLine: (result, sentinel) =>
      eventually(() => {
        const text = readFileSync(result.log, "utf8");
        return sentinelSeen(text, sentinel) && text;
      }, `start line "${sentinel}" in ${result.log}`),
    placeText: async (result) => readFileSync(result.log, "utf8"),
    // The first stage never starts, so the chain closes its place and starts
    // another. The stalled one leaves a line, so a close that drops the log shows.
    stallFirstLaunch() {
      const stalledLine = "stalled before the start line";
      let stalledLog = null;
      let relaunched = false;
      return {
        deps: {
          ...deps,
          sleepImpl: (ms) => sleep(relaunched ? ms : 0),
          spawnImpl: (command, args, options) => {
            if (stalledLog !== null) {
              relaunched = true;
              return spawnImpl(command, args, options);
            }
            stalledLog = options.logPath;
            writeFileSync(stalledLog, `${stalledLine}\n`);
            return { unref() {} };
          },
        },
        async assertClosed(result) {
          assert.ok(relaunched, "the chain relaunched after the stall");
          const stalledText = stripAnsi(readFileSync(stalledLog, "utf8"));
          assert.ok(stalledText.includes(stalledLine), "close left the stalled log in place");
          const launchedText = stripAnsi(readFileSync(result.log, "utf8"));
          assert.ok(
            sentinelSeen(launchedText, stageSentinel(INTEGRATION_SPEC, "dev-flow")),
            "the relaunched log holds the start line"
          );
        },
      };
    },
    /** Wait for the detached stage to finish; resolves its exit code. */
    async stageExit(result) {
      const exited = exits.get(result.log);
      assert.ok(exited, "the none multiplexer host launch spawned the stage");
      // The timer also keeps the loop alive: the detached child is unref'd.
      let timer;
      return Promise.race([
        exited,
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(new Error("the none multiplexer host stage did not finish")), OBSERVE_TIMEOUT_MS);
        }),
      ]).finally(() => clearTimeout(timer));
    },
    /** End a stage still running, so it writes no temp file after the run's cleanup. */
    async stop() {
      try {
        for (const child of children) {
          if (child.pid === undefined || child.exitCode !== null || child.signalCode !== null) continue;
          child.ref();
          const exited = once(child, "exit");
          try {
            process.kill(-child.pid, "SIGKILL");
          } catch {}
          await exited;
        }
      } finally {
        workspace?.cleanup();
      }
    },
  };
}

/**
 * Wait for the flow a test names in the file MUX_FLOW_HOLD points to be
 * released: that flow stays open until the test removes the file, so it cannot
 * end unseen. Returns at once when MUX_FLOW_HOLD is unset or the handoff no
 * longer matches; otherwise polls until the flow is released.
 */
async function waitForFlowRelease(handoffPath) {
  const file = process.env[FLOW_HOLD_ENV];
  const held = () => {
    try {
      return isHandoffForFlow(basename(handoffPath), readFileSync(file, "utf8"));
    } catch {
      return false;
    }
  };
  while (file && held()) await sleep(5);
}

/**
 * Launch one stage on the multiplexer host and assert its witness: the start
 * line in the multiplexer host's own read of the place, the handoff file from
 * the stub agent, and the place label where there is a place.
 */
async function launchAndWitness(observer, stage, handoffPath) {
  const spec = INTEGRATION_SPEC;
  writeFileSync(handoffPath, "");
  const result = await launchStage({
    stage,
    spec,
    pointers: FIXTURE.pointers,
    flags: observer.flags,
    deps: observer.deps,
  });
  const sentinel = stageSentinel(spec, stage);
  const label = stageLabel(spec, stage);
  assert.ok(sentinelSeen(stripAnsi(await observer.startLine(result, sentinel)), sentinel), "start line");
  await handoffWritten(handoffPath);
  await waitForFlowRelease(handoffPath);
  assert.equal(result.label, label);
  if (observer.placeLabel) assert.equal(await observer.placeLabel(result), label);
  return result;
}

/** What the resumed launch and its wrapper run, besides the agent. */
const RESUME_TOOLS = ["bash", "date", "grep", "mktemp", "rm", "sleep", "tee"];

/** The resume command in what a wake left: the line after its "exact command:". */
export function deliveredResumeCommand(text) {
  const command = /with this exact command:\s*\n\s*(\S.*)/.exec(text.replaceAll("\r", ""))?.[1];
  assert.ok(command, `no resume command in: ${text}`);
  return command;
}

/**
 * Run a dev-flow resume command the way the maintainer does, from a shell
 * outside the worktree, and assert that the stage starts again there with
 * `FIXTURE.pointers`.
 *
 * The shell has a temp directory and home of its own, no multiplexer host, no
 * pins but the command's, and a PATH whose only agent is the stub. The log must be under
 * the worktree's chain files folder, not in that temp directory, and the
 * stub's handoff path is relative, so it lands in the directory the command
 * changed to: no earlier launch can supply either.
 */
export async function assertResumes(command, worktreePath) {
  const root = mkdtempSync(join(tmpdir(), "resume-"));
  try {
    const temp = join(root, "tmp");
    mkdirSync(temp);
    const bin = writeStubGrok(root);
    symlinkSync(process.execPath, join(bin, "node"));
    for (const tool of RESUME_TOOLS) {
      const found = process.env.PATH.split(delimiter).map((dir) => join(dir, tool)).find((path) => existsSync(path));
      assert.ok(found, `${tool} is on PATH`);
      symlinkSync(found, join(bin, tool));
    }
    const handoffName = "resumed-handoff.md";
    const handoffPath = join(worktreePath, handoffName);
    assert.ok(!existsSync(handoffPath), "no handoff file before the resume");

    const env = isolateEnv(
      { PATH: bin, TMPDIR: temp, CHAIN_SLEEP: ":", STUB_AGENT_HANDOFF_PATH: handoffName },
      join(root, "home")
    );
    const ran = spawnSync("bash", ["-c", command], { cwd: root, env, encoding: "utf8", timeout: 60_000 });
    const output = `${ran.stdout}${ran.stderr}`;
    assert.equal(ran.status, 0, `the resume command failed: ${output}`);

    const chainFiles = join(worktreePath, ".scratch", "software-factory");
    const log = /; log (\S+)\n/.exec(ran.stdout)?.[1];
    assert.ok(
      log?.startsWith(join(chainFiles, "stage-logs")),
      `the resumed run names its log under the worktree's chain files, not temp: ${output}`
    );
    assert.ok(
      readdirSync(chainFiles).some((name) => name.startsWith("skillbook-chain-")),
      `the resumed launch script lives under the worktree's chain files: ${output}`
    );
    assert.ok(sentinelSeen(readFileSync(log, "utf8"), stageSentinel(INTEGRATION_SPEC, "dev-flow")), "resumed start line");
    const received = await handoffWritten(handoffPath);
    assert.ok(received.split("\n").includes(FIXTURE.pointers), `the resumed agent lacks the pointers: ${received}`);
  } finally {
    // The resumed stage is detached: end what is left of it before its files go.
    killProcessesUnder(root);
    rmSync(root, { recursive: true, force: true });
  }
}

/** One pass of the shared status view, as the observer reads it from a place. */
function assertStatusViewPass(text, spec, { withPlaces = true, failedStages = [] } = {}) {
  assert.ok(text.includes(`== chain #${spec} (software-factory) ==`), text);
  assert.match(text, /-- branch:\n[0-9a-f]{7,} /);
  assert.match(text, new RegExp(`-- fix tickets:\n${STUB_TICKET_LINE}`));
  if (withPlaces) {
    assert.ok(text.includes(`  chain #${spec}: dev-flow`), text);
    assert.ok(text.includes(`  chain #${spec}: status`), text);
  } else {
    assert.match(text, /-- chain places:\n {2}\(none\)/);
  }
  if (failedStages.length > 0) {
    for (const stage of failedStages) {
      assert.ok(text.includes(`  chain #${spec}: ${stage}`), text);
    }
  } else {
    assert.match(text, /-- failed stages:\n {2}\(none\)/);
  }
}

async function waitForStatusView(observer, place, spec, what) {
  return eventually(async () => {
    const text = stripAnsi(await observer.placeText(place)).replaceAll("\r", "");
    return text.includes(`== chain #${spec} (software-factory) ==`) &&
      text.includes("-- failed stages:\n  (none)") &&
      text;
  }, what);
}

/**
 * The Kepler status place as an observer sees it: one open place with the
 * label and the chain's ids, whose screen shows a pass of the shared status
 * view listing the stage's place, the stub `gh`'s ticket and no failed stage.
 * Opening it again reuses the place.
 */
async function assertKeplerStatusPlace(observer, label) {
  const spec = INTEGRATION_SPEC;
  const places = await observer.placesLabelled(label);
  assert.equal(places.length, 1, "one open status place");
  const [{ id, repoId, worktreeId, taskId, worktreePath }] = places;
  assert.deepEqual({ repoId, worktreeId, taskId, worktreePath }, { ...observer.flags, worktreePath: observer.worktreePath });

  const screen = await waitForStatusView(observer, { placeId: id }, spec, "a pass of the status view in the Kepler status place");
  assertStatusViewPass(screen, spec);

  const again = await openStatusPlace({ spec, deps: observer.deps });
  assert.equal(again.reused, true);
  assert.deepEqual((await observer.placesLabelled(label)).map((place) => place.id), [id], "the status place is reused");
}

/**
 * The hc status place as an observer sees it: its label, a live place on a
 * bare shell, and the typed 30 second loop. On the real multiplexer host the
 * loop also prints a pass of the status view.
 */
async function assertHcStatusPlace(observer, place, label) {
  const spec = INTEGRATION_SPEC;
  assert.equal(await observer.placeLabel(place), label);
  await eventually(async () => {
    const { terminal } = await hcGetTerminal(place.placeId, observer.deps);
    return terminal?.state === "live";
  }, `a live hc status place ${place.placeId}`);
  const typed = await eventually(async () => {
    const text = stripAnsi(await observer.placeText(place)).replaceAll("\r", "");
    return text.includes("status-view.mjs") && text.includes("sleep 30") && text;
  }, "the typed status loop in the hc status place");
  if (observer.kind === "lab") assertStatusViewPass(await waitForStatusView(observer, place, spec, "a pass of the status view in the hc status place"), spec);
  else assert.ok(typed.includes("sleep 30"));
  const again = await openStatusPlace({ spec, deps: observer.deps });
  assert.equal(again.reused, true);
  assert.equal(again.placeId, place.placeId);
}

/** The tmux status place: a window named after the label running the status view. */
async function assertTmuxStatusPlace(observer, place, label) {
  const spec = INTEGRATION_SPEC;
  assert.equal(place.kind, "place");
  const info = await tmuxWindowInfo(place.placeId, observer.deps);
  assert.ok(info, `the tmux status window is open: ${place.placeId}`);
  assert.equal(info.label, label);
  assert.equal(info.windowName, placeName(label));
  const screen = await waitForStatusView(observer, place, spec, "a pass of the status view in the tmux status place");
  assertStatusViewPass(screen, spec);
  const again = await openStatusPlace({ spec, deps: observer.deps });
  assert.equal(again.reused, true);
  assert.equal(again.placeId, place.placeId);
}

/**
 * Run one named flow on a multiplexer host (`kepler` | `hc` | `none`): on the
 * real multiplexer host when its lab env is set (`KEPLER_SERVER_ROOT`,
 * `HC_LAB_BIN`), on the fake otherwise (ADR-0027, ADR-0029). Returns the
 * multiplexer host kind it ran on.
 */
export async function runFlow(host, flowName, handoffPath) {
  assert.ok(FLOW_NAMES.includes(flowName), `unknown flow ${flowName}`);
  const spec = INTEGRATION_SPEC;
  const built =
    flowName === "firstMinuteSlot" ? firstMinuteSlotEnv(handoffPath) : buildStubChainEnv({ handoffPath });
  const { root } = built;
  const env =
    flowName === "endedWithoutHandoff"
      ? {
          ...built.env,
          STUB_AGENT_NO_STAGE_ENDING: "1",
          STUB_AGENT_INVOCATION_LOG: join(root, "stub-invocations.log"),
        }
      : built.env;
  const observer = await startFlowHost(host, { env });
  /**
   * A wake or grill that runs the stub agent: the prompt reaches the agent,
   * which writes it into the handoff, and it holds each of `carries`. With no
   * multiplexer host there is no place to run it in, and the observer sees the
   * printed fallback instead.
   */
  const agentWitness = async (carries, open) => {
    writeFileSync(handoffPath, "");
    const result = await open();
    if (host !== "none") {
      const received = await handoffWritten(handoffPath);
      for (const part of carries) assert.ok(received.includes(part), `the agent's prompt lacks "${part}": ${received}`);
    }
    return result;
  };

  try {
    switch (flowName) {
      case "chainStart":
        await launchAndWitness(observer, "dev-flow", handoffPath);
        break;
      case "firstMinuteSlot": {
        // The first slot's agent fails before work begins; the wrapper says so, then the next slot runs.
        const launched = await launchAndWitness(observer, "dev-flow", handoffPath);
        const failedFirst = `FAILED: provider '${env.DEV_ENV_PROVIDER_FALLBACK_1}': exited 1 before work began`;
        await eventually(
          async () => stripAnsi(await observer.placeText(launched)).includes(failedFirst),
          `"${failedFirst}" in the place text`
        );
        break;
      }
      case "nextStage":
        await launchAndWitness(observer, "dev-flow", handoffPath);
        await launchAndWitness(observer, "implement-spec", handoffPath);
        break;
      case "resume": {
        // A later review round goes back into the reviewer's place; with no multiplexer host there is no place to reuse.
        const first = await launchAndWitness(observer, "code-review-loop", handoffPath);
        const again = await launchAndWitness(observer, "code-review-loop", handoffPath);
        if (host !== "none") {
          assert.equal(again.reused, true);
          assert.equal(again.placeId, first.placeId);
        }
        break;
      }
      case "statusPlace": {
        await launchAndWitness(observer, "dev-flow", handoffPath);
        const place = await openStatusPlace({ spec, deps: observer.deps });
        const label = stageLabel(spec, "status");
        assert.equal(place.label, label);
        if (host === "hc") await assertHcStatusPlace(observer, place, label);
        if (host === "kepler") await assertKeplerStatusPlace(observer, label);
        if (host === "tmux") await assertTmuxStatusPlace(observer, place, label);
        if (host === "none") {
          assert.equal(place.kind, "none");
          assert.match(place.command, /^node '.*\/status-view\.mjs' 359$/);
          assert.ok(
            place.stageLogs.startsWith(join(observer.worktreePath, ".scratch", "software-factory")),
            `the stage logs live under the worktree's chain files: ${place.stageLogs}`
          );
          assert.ok(existsSync(place.stageLogs), `the stage logs folder exists: ${place.stageLogs}`);
          const failedDir = join(place.stageLogs, "failed-fixture");
          mkdirSync(failedDir, { recursive: true });
          writeFileSync(
            join(failedDir, "stage.log"),
            `${stageSentinel(spec, "dev-flow")}\nFAILED: chain #${spec} dev-flow gave up on provider 'x'\n`
          );
          assert.ok(observer.lines.includes(`open-status-place: status view: ${place.command}`));
          assert.ok(observer.lines.includes(`open-status-place: stage logs: ${place.stageLogs}`));
          const ran = spawnSync("bash", ["-c", place.command], {
            cwd: observer.worktreePath,
            env: observer.deps.env,
            encoding: "utf8",
          });
          assert.equal(ran.status, 0, ran.stderr);
          assertStatusViewPass(ran.stdout, spec, { withPlaces: false, failedStages: ["dev-flow"] });
        }
        break;
      }
      case "wake": {
        await launchAndWitness(observer, "dev-flow", handoffPath);
        const { pointers } = FIXTURE;
        // The fakes' worktree is only a name; the command needs one to change to.
        const worktreePath = join(root, "worktree");
        mkdirSync(worktreePath);
        const resumeCommand = buildResumeCommand({ stage: "dev-flow", spec, pointers, worktreePath, env });
        const wake = await agentWitness(["WAKE NOTICE", resumeCommand], () =>
          openWakeSession({
            stage: "dev-flow",
            spec,
            resumeCommand,
            agent: providerAgent("xai"),
            route: "slotStep",
            flags: observer.flags,
            deps: observer.deps,
          })
        );
        const wakeText = observer.lines.join("\n");
        if (host === "tmux" || host === "none") {
          const failure =
            "The chain parked: the dev-flow stage gave up on spec #359 — the chain tried the filled Provider slots in order, and the last failure stopped it.";
          assert.ok(observer.lines.includes(failure), "the wake pause carries the failure");
          assert.ok(observer.lines.includes("open-wake-session: handoff: none named in the resume command"));
          assert.ok(observer.lines.includes("open-wake-session: resume with this exact command:"));
          assert.ok(observer.lines.includes(resumeCommand), "the wake pause carries the exact resume command");
        } else {
          assert.ok(!wakeText.includes("resume with this exact command:"), `${host} gains no new wake pause`);
        }
        if (host === "none") {
          // No place to label: the observer sees the pause with the reason and resume command printed.
          assert.equal(wake.kind, "fallback");
          assert.ok(observer.lines.includes("open-wake-session: no multiplexer is hosting this conversation"));
        } else {
          assert.equal(await observer.placeLabel(wake), wakeLabel(spec, "dev-flow"));
          if (host === "kepler") {
            assert.ok(wake.placeId);
            assert.deepEqual(observer.lines, [
              `open-wake-session: woke ${wakeLabel(spec, "dev-flow")} as Kepler session ${wake.placeId}`,
            ]);
          }
          if (host === "hc") assert.deepEqual(observer.lines, []);
          if (host === "tmux") {
            assert.equal(wake.kind, "place");
            assert.match(wakeText, /open-wake-session: woke chain #\d+: wake — dev-flow in tmux window /);
            assert.match(wakeText, /attach with tmux attach -t /);
            assert.ok(observer.lines.includes(resumeCommand), "the tmux wake place still opens with the pause");
          }
        }
        // Run what the wake delivered, not the string it was given.
        const notice = host === "none" ? observer.lines.join("\n") : readFileSync(handoffPath, "utf8");
        await assertResumes(deliveredResumeCommand(notice), worktreePath);
        break;
      }
      case "grillPlace": {
        await launchAndWitness(observer, "code-review-loop", handoffPath);
        const grill = await agentWitness([FIXTURE.reEntryPrompt], () =>
          openGrillSession({
            spec,
            prompt: FIXTURE.reEntryPrompt,
            flags: observer.flags,
            deps: observer.deps,
          })
        );
        if (observer.placeLabel) assert.equal(await observer.placeLabel(grill), stageLabel(spec, "grill-with-spec"));
        if (host === "kepler") assert.ok(grill.placeId);
        if (host === "tmux") assert.equal(grill.kind, "place");
        if (host === "none") {
          assert.equal(grill.kind, "pause");
          assert.ok(observer.lines.includes("open-grill-session: no multiplexer is hosting this conversation"));
        }
        const grillText = observer.lines.join("\n");
        if (host === "tmux" || host === "none") {
          assert.ok(observer.lines.includes(FIXTURE.reEntryPrompt), "the grill pause carries the finding");
          assert.ok(observer.lines.includes("open-grill-session: handoff: none named in the re-entry prompt"));
          assert.ok(observer.lines.includes("open-grill-session: resume with this exact command:"));
          const resume = observer.lines[observer.lines.indexOf("open-grill-session: resume with this exact command:") + 1];
          assert.ok(resume.includes("open-grill-session.mjs"), resume);
          assert.ok(resume.includes(` ${spec} `), resume);
          assert.ok(resume.includes(FIXTURE.reEntryPrompt), resume);
        } else {
          assert.ok(!grillText.includes("resume with this exact command:"), `${host} gains no new grill pause`);
        }
        if (host === "kepler") {
          assert.deepEqual(observer.lines, [
            `open-grill-session: opened ${stageLabel(spec, "grill-with-spec")} as Kepler session ${grill.placeId}`,
          ]);
        }
        if (host === "hc") {
          assert.equal(observer.lines.length, 1, "hc keeps its single result line");
          assert.match(observer.lines[0], /^open-grill-session: opened chain #\d+: grill-with-spec in hc terminal /);
        }
        if (host === "tmux") {
          assert.match(grillText, /open-grill-session: opened chain #\d+: grill-with-spec in tmux window /);
          assert.match(grillText, /attach with tmux attach -t /);
        }
        break;
      }
      case "babysit":
        await launchAndWitness(observer, "babysit-pr", handoffPath);
        break;
      case "close": {
        // The chain closes a place itself when the start line never shows. A
        // failed close rejects the launch, so a launch that returns is the success result.
        const stall = observer.stallFirstLaunch();
        const launched = await launchAndWitness({ ...observer, deps: stall.deps }, "dev-flow", handoffPath);
        await stall.assertClosed(launched);
        if (host === "none") assert.equal(await observer.stageExit(launched), 0);
        break;
      }
      case "endedWithoutHandoff": {
        // The stub exits 0 without a stage ending record on both attempts, so
        // the wrapper retries once with the notice, then gives up.
        writeFileSync(handoffPath, "");
        const launched = await launchStage({
          stage: "dev-flow",
          spec,
          pointers: FIXTURE.pointers,
          flags: observer.flags,
          deps: observer.deps,
        });
        if (host === "none") assert.equal(await observer.stageExit(launched), 0);
        const stageText = async () => stripAnsi(await observer.placeText(launched)).replaceAll("\r", "");
        const wakeLine =
          host === "tmux"
            ? /open-wake-session: woke chain #\d+: wake — dev-flow in tmux window /
            : /open-wake-session: paused chain #\d+: wake — dev-flow for the person/;
        const text = await eventually(async () => {
          const current = await stageText();
          return (
            current.includes(`FAILED: launch error: ${ENDED_WITHOUT_HANDOFF_REASON}`) &&
            wakeLine.test(current) &&
            current
          );
        }, `the ended-without-handoff give-up on ${host}`);
        assert.ok(text.includes(endedWithoutHandoffRetryLine(spec, "dev-flow", env.DEV_ENV_PROVIDER)), text);
        assert.ok(text.includes(`FAILED: chain #${spec} dev-flow gave up`), text);
        assert.ok(text.includes(`FAILED: launch error: ${ENDED_WITHOUT_HANDOFF_REASON}`), text);
        const wakePattern = host === "tmux" ? /open-wake-session: woke /g : /open-wake-session: paused /g;
        assert.equal(text.match(wakePattern)?.length ?? 0, 1, `one wake actuated on ${host}`);
        const wakeFailure = "it ended without a handoff twice on the Provider it launched with.";
        if (host !== "tmux") assert.ok(text.includes(wakeFailure), text);

        const invocations = () => {
          let raw;
          try {
            raw = readFileSync(env.STUB_AGENT_INVOCATION_LOG, "utf8");
          } catch {
            return [];
          }
          return raw
            .split("\n")
            .filter(Boolean)
            .flatMap((line) => {
              try {
                return [JSON.parse(line)];
              } catch {
                return [];
              }
            });
        };
        const calls = await eventually(() => {
          const entries = invocations();
          const stages = entries.filter((entry) => entry.attempt !== null);
          const wakes = entries.filter((entry) => entry.attempt === null);
          return stages.length >= 2 && (host !== "tmux" || wakes.length >= 1) && entries;
        }, `the stub agent launches on ${host}`);
        const stageCalls = calls.filter((entry) => entry.attempt !== null);
        const wakeCalls = calls.filter((entry) => entry.attempt === null);
        assert.equal(stageCalls.length, 2, "the staged wrapper launched the stub twice");
        assert.equal(wakeCalls.length, host === "tmux" ? 1 : 0, `stub wake calls on ${host}`);
        assert.ok(!stageCalls[0].prompt.includes(ENDED_WITHOUT_HANDOFF_NOTICE), "the first prompt carries no notice");
        assert.ok(stageCalls[1].prompt.includes(ENDED_WITHOUT_HANDOFF_NOTICE), "the second prompt carries the notice");
        if (host === "tmux") assert.ok(wakeCalls[0].prompt.includes(wakeFailure), wakeCalls[0].prompt);
        assert.equal(
          existsSync(stageEndingPath(observer.worktreePath, spec)),
          false,
          "the stub left no stage ending record"
        );

        const marker = JSON.parse(readFileSync(stalledMarkerPath(observer.worktreePath, spec), "utf8"));
        assert.equal(marker.reason, ENDED_WITHOUT_HANDOFF_MARKER_REASON);
        assert.equal(marker.stage, "dev-flow");

        const view = (await statusViewLines({ spec, deps: observer.deps })).join("\n");
        assert.ok(
          view.includes(`  ${stageLabel(spec, "dev-flow")} (${ENDED_WITHOUT_HANDOFF_REASON})`),
          view
        );
        break;
      }
      default:
        throw new Error(`unhandled flow ${flowName}`);
    }
    return observer.kind;
  } finally {
    try {
      await observer.stop();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }
}

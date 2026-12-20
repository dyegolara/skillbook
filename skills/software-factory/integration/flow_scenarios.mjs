/**
 * flow_scenarios.mjs — observable chain paths for mux integration (#364, #392).
 *
 * Every flow asserts what an observer sees, read back through the host's own
 * read (Kepler `/ws` place text, `hc read`/`hc get`, the no-host log): the
 * start line, the handoff file the stub agent writes, the place label, and
 * the close result. Nothing here reads a fake's internals, so the same
 * witnesses hold on a real host.
 */
import assert from "node:assert/strict";
import { spawn as nodeSpawn, spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { launchStage, stageLabel, stageSentinel } from "../scripts/launch-stage.mjs";
import { openGrillSession } from "../scripts/open-grill-session.mjs";
import { openStatusPlace } from "../scripts/open-status-place.mjs";
import { openWakeSession, wakeLabel } from "../scripts/open-wake-session.mjs";
import { providerAgent } from "../scripts/env-defaults.mjs";
import { startFakeKeplerApi } from "../harness/fake_kepler_api.mjs";
import { sentinelSeen, sleep, stripAnsi } from "../scripts/host-place.mjs";
import { findHcPlaceByTitle, hcClose, hcGetTerminal, hcRead } from "../scripts/host-hc.mjs";
import { waitForSentinel } from "../scripts/host-kepler.mjs";
import { INTEGRATION_SPEC, buildStubChainEnv, firstMinuteSlotEnv } from "./mux_hosts.mjs";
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
]);

/** How long an observer waits for the start line or the handoff file. */
const OBSERVE_TIMEOUT_MS = 10_000;
const OBSERVE_POLL_MS = 100;

/** Poll `probe` until it returns a truthy value or the deadline passes. */
async function eventually(probe, what) {
  const deadline = Date.now() + OBSERVE_TIMEOUT_MS;
  for (;;) {
    const value = await probe();
    if (value) return value;
    if (Date.now() >= deadline) assert.fail(`${what} not observed within ${OBSERVE_TIMEOUT_MS}ms`);
    await sleep(OBSERVE_POLL_MS);
  }
}

const HANDOFF_TEXT = /stub agent handoff/;

/** The handoff file the stub agent writes once the wrapper runs it. */
function handoffWritten(handoffPath) {
  return eventually(
    () => existsSync(handoffPath) && HANDOFF_TEXT.test(readFileSync(handoffPath, "utf8")),
    `stub agent handoff at ${handoffPath}`
  );
}

/** `bash '<path>'` as the launch injects it, or null for any other line. */
function injectedScriptPath(line) {
  const match = /^bash '((?:[^']|'\\'')*)'$/.exec(String(line));
  return match ? match[1].replaceAll("'\\''", "'") : null;
}

const SHELLS = new Set(["bash", "sh", "zsh"]);

/**
 * A stateful stand-in for the `hc` CLI behind `hcRunner`. Places are kept in
 * a map: `run` opens one, `ls`/`get` list it with its title label, `send`
 * types into it, `read` returns its text, `kill`/`rm` finish and remove it.
 * A sent `bash '<script>'` line runs the script with `env` (the core's
 * environment), so the wrapper prints the start line and the stub agent on
 * `PATH` writes the handoff file — the fixture never writes either itself.
 */
export function hcRecordingFixture({ env = {}, space = "sp0123456789abcdef0123456789abcd", hostId = "t-host" } = {}) {
  const calls = [];
  const places = new Map();
  let opened = 0;
  const ok = (body) => ({ status: 0, stdout: body === undefined ? "" : JSON.stringify(body), stderr: "" });
  const missing = (id) => ({ status: 1, stdout: "", stderr: `hc: no terminal ${id}` });
  const find = (id) => places.get(id) ?? [...places.values()].find((place) => place.name === id);
  const view = ({ address, name, cwd, state, labels, foreground }) => ({ address, name, cwd, state, labels, foreground });

  const runner = async (argv) => {
    calls.push([...argv]);
    const [command, ...rest] = argv;
    if (command === "get") {
      const id = rest[0];
      if (id === hostId) return ok({ address: hostId, state: "live", labels: { "herdr.space": space } });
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
      places.set(address, {
        address,
        name,
        cwd: flag("--cwd"),
        state: "live",
        labels,
        foreground: { argv: program },
        text: "",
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
      if (scriptPath !== null) {
        const ran = spawnSync("bash", [scriptPath], {
          env: { ...process.env, ...env },
          encoding: "utf8",
          timeout: 120_000,
        });
        place.text += `${ran.stdout ?? ""}${ran.stderr ?? ""}`.replace(/\r?\n/g, "\r\n");
      }
      if (line === "exit" && SHELLS.has(String(place.foreground.argv[0])) && place.foreground.argv.length <= 1) {
        place.state = "finished";
      }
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
  return { calls, runner };
}

/**
 * One host's observer: the deps the chain helpers take on that host, plus
 * the reads an outside observer makes there — the place text, the place
 * label, and the close result.
 */
function hostObserver(host, { env, api }) {
  const write = (line) => lines.push(line);
  const lines = [];
  const base = { env, worktreePath: FIXTURE.worktreePath, sleepImpl: sleep, write };

  if (host === "kepler") {
    const deps = {
      ...base,
      apiBase: api.apiBase,
      statusSpawn: () => ({ status: 0, stdout: "", stderr: "" }),
      spawnImpl: () => ({ unref() {} }),
    };
    return {
      deps,
      lines,
      startLine: (result, sentinel) =>
        waitForSentinel({ apiBase: api.apiBase, terminalId: result.terminalId, sentinel, timeoutMs: OBSERVE_TIMEOUT_MS }),
      // The fake does not list the places it opens, so the label is the one the helper reports.
      placeLabel: async (result) => result.label,
      async close(result) {
        const response = await fetch(`${api.apiBase}/terminal/close`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ terminalId: result.terminalId }),
        });
        return { ok: response.status === 200, status: response.status };
      },
    };
  }

  if (host === "hc") {
    const fixture = hcRecordingFixture({ env });
    const deps = {
      ...base,
      env: { ...env, HC_TERMINAL_ID: "t-host" },
      hcRunner: fixture.runner,
      keplerReadable: async () => false,
      spawnImpl: () => ({ unref() {} }),
    };
    return {
      deps,
      lines,
      startLine: (result, sentinel) =>
        eventually(async () => {
          const text = stripAnsi(await hcRead(result.terminalId, deps));
          return sentinelSeen(text, sentinel) && text;
        }, `start line "${sentinel}" in hc place ${result.terminalId}`),
      placeLabel: async (result) => (await hcGetTerminal(result.terminalId ?? result.placeId, deps)).terminal?.labels?.title,
      async close(result) {
        await hcClose(result.terminalId, deps);
        const left = await findHcPlaceByTitle({ label: result.label, worktreePath: FIXTURE.worktreePath, deps });
        return { ok: left === null };
      },
    };
  }

  // No host: the stage runs detached with its output in a log file.
  const exits = new Map();
  const spawnImpl = (command, args, options) => {
    const child = nodeSpawn(command, args, options);
    exits.set(
      options.logPath,
      new Promise((resolve) => child.on("exit", (code) => resolve(code)))
    );
    return child;
  };
  const deps = { ...base, keplerReadable: async () => false, spawnImpl };
  return {
    deps,
    lines,
    startLine: (result, sentinel) =>
      eventually(() => {
        const text = readFileSync(result.log, "utf8");
        return sentinelSeen(text, sentinel) && text;
      }, `start line "${sentinel}" in ${result.log}`),
    placeLabel: async (result) => result.label,
    // There is no place id to close: close is the detached stage finishing.
    async close(result) {
      const exited = exits.get(result.log);
      assert.ok(exited, "the no-host launch spawned the stage");
      // The timer also keeps the loop alive: the detached child is unref'd.
      let timer;
      const code = await Promise.race([
        exited,
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(new Error("the no-host stage did not finish")), OBSERVE_TIMEOUT_MS);
        }),
      ]).finally(() => clearTimeout(timer));
      return { ok: code === 0, code };
    },
  };
}

/**
 * Launch one stage on the host and assert its witness: the start line in the
 * host's own read of the place, the handoff file from the stub agent, and the
 * place label.
 */
async function launchAndWitness(observer, stage, handoffPath) {
  const spec = INTEGRATION_SPEC;
  writeFileSync(handoffPath, "");
  const result = await launchStage({
    stage,
    spec,
    pointers: FIXTURE.pointers,
    flags: FIXTURE.ids,
    deps: observer.deps,
  });
  const sentinel = stageSentinel(spec, stage);
  const label = stageLabel(spec, stage);
  assert.ok(sentinelSeen(stripAnsi(await observer.startLine(result, sentinel)), sentinel), "start line");
  await handoffWritten(handoffPath);
  assert.equal(result.label, label);
  assert.equal(await observer.placeLabel(result), label);
  return result;
}

/**
 * Run one named flow on a host (`kepler` | `hc` | `none`). Uses fakes for kepler/hc on GitHub.
 */
export async function runFlow(host, flowName, handoffPath) {
  assert.ok(FLOW_NAMES.includes(flowName), `unknown flow ${flowName}`);
  const spec = INTEGRATION_SPEC;
  const { env } = flowName === "firstMinuteSlot" ? firstMinuteSlotEnv(handoffPath) : buildStubChainEnv({ handoffPath });
  const api =
    host === "kepler"
      ? await startFakeKeplerApi({
          terminalEnv: env,
          anchor: { ...FIXTURE.ids, label: stageLabel(spec, "dev-flow") },
        })
      : null;
  const observer = hostObserver(host, { env, api });

  try {
    switch (flowName) {
      case "chainStart":
      case "firstMinuteSlot":
        await launchAndWitness(observer, "dev-flow", handoffPath);
        break;
      case "nextStage":
        await launchAndWitness(observer, "dev-flow", handoffPath);
        await launchAndWitness(observer, "implement-spec", handoffPath);
        break;
      case "resume": {
        // A later review round goes back into the reviewer's place where the host lists it.
        const first = await launchAndWitness(observer, "code-review-loop", handoffPath);
        const again = await launchAndWitness(observer, "code-review-loop", handoffPath);
        if (host === "hc") {
          assert.equal(again.reused, true);
          assert.equal(again.terminalId, first.terminalId);
        }
        break;
      }
      case "statusPlace": {
        await launchAndWitness(observer, "dev-flow", handoffPath);
        const place = await openStatusPlace({ spec, deps: observer.deps });
        const label = stageLabel(spec, "status");
        assert.equal(place.label, label);
        if (host === "hc") assert.equal(await observer.placeLabel(place), label);
        if (host === "none") {
          assert.equal(place.path, "none");
          assert.ok(observer.lines.includes("open-status-place: no multiplexer is hosting this conversation"));
        }
        break;
      }
      case "wake": {
        await launchAndWitness(observer, "dev-flow", handoffPath);
        const resumeCommand = "resume-command-fixture";
        const wake = await openWakeSession({
          stage: "dev-flow",
          spec,
          resumeCommand,
          agent: providerAgent("xai"),
          route: "slotStep",
          flags: FIXTURE.ids,
          deps: observer.deps,
        });
        if (host === "none") {
          // No place to label: the observer sees the resume command printed.
          assert.equal(wake.path, "fallback");
          assert.ok(observer.lines.includes(resumeCommand));
        } else {
          assert.equal(await observer.placeLabel(wake), wakeLabel(spec, "dev-flow"));
          if (host === "kepler") assert.ok(wake.sessionId);
        }
        break;
      }
      case "grillPlace": {
        await launchAndWitness(observer, "code-review-loop", handoffPath);
        const grill = await openGrillSession({
          spec,
          prompt: FIXTURE.reEntryPrompt,
          flags: FIXTURE.ids,
          deps: observer.deps,
        });
        assert.equal(await observer.placeLabel(grill), stageLabel(spec, "grill-with-spec"));
        if (host === "kepler") assert.ok(grill.sessionId);
        if (host === "none") {
          assert.equal(grill.path, "pause");
          assert.ok(observer.lines.some((line) => line.includes(FIXTURE.reEntryPrompt)));
        }
        break;
      }
      case "babysit":
        await launchAndWitness(observer, "babysit-pr", handoffPath);
        break;
      case "close": {
        const launched = await launchAndWitness(observer, "dev-flow", handoffPath);
        const closed = await observer.close(launched);
        assert.equal(closed.ok, true, `close result ${JSON.stringify(closed)}`);
        if (host === "none") {
          // Close leaves the log in place, still holding the start line.
          const sentinel = stageSentinel(spec, "dev-flow");
          assert.ok(sentinelSeen(stripAnsi(readFileSync(launched.log, "utf8")), sentinel));
        }
        break;
      }
      default:
        throw new Error(`unhandled flow ${flowName}`);
    }
  } finally {
    await api?.close();
  }
}

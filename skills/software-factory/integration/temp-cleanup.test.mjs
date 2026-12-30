/**
 * Temp leftovers — each run gets its own TMPDIR, which must end empty, with no
 * process left under it, whether the run passes, fails, or is interrupted.
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { sleep } from "../scripts/host-place.mjs";
import { tmuxOnPath } from "../scripts/host-tmux.mjs";
import { isolateEnv, processesUnder } from "../harness/isolated_env.mjs";
import { FLOW_HOLD_ENV, flowHoldFile, isHandoffForFlow } from "./flow_hold.mjs";
import { ALL_MUX_HOSTS, MUX_LAB_VARS, parseMuxHosts } from "./mux_hosts.mjs";

const PACK = fileURLToPath(new URL("..", import.meta.url));
const SUITE = "integration/mux-integration.test.mjs";
/** The nested suite runs inherit MUX_HOSTS; a test that needs an unselected multiplexer host is skipped. */
const HOSTS = parseMuxHosts();
const HAVE_TMUX = tmuxOnPath(process.env);
const unless = (host) => ({
  skip: !HOSTS.includes(host)
    ? `${host} not in the mux filter`
    : host === "tmux" && !HAVE_TMUX
      ? "tmux binary not on PATH — tmux case skipped"
      : false,
});
const LAB_HOSTS = HOSTS.filter((host) => MUX_LAB_VARS[host]);
/** The multiplexer host whose flows the single-flow interruptions happen in. */
const ONE_HOST = HOSTS.includes("kepler") ? "kepler" : HOSTS[0];

/** What a run left under its own TMPDIR: files, and processes still running. */
const leftovers = (own) => ({ left: readdirSync(own), running: processesUnder(own) });
const CLEAN = { left: [], running: [] };

/**
 * Run `node <args>` with an empty TMPDIR, `own`; resolves its exit code, output,
 * and what it left there. `during(child, own)` runs while it does. `detached`
 * gives the run a process group of its own, so a test can signal the group.
 */
async function runWithOwnTmp(t, args, vars = {}, during, { detached = false } = {}) {
  const root = mkdtempSync(join(tmpdir(), "leftovers-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const own = join(root, "t");
  mkdirSync(own);
  // This runner's own context would make a nested `node --test` skip its files.
  // Without the lab variables, every nested run is on the fakes.
  const inherited = { ...process.env };
  for (const name of ["NODE_TEST_CONTEXT", "SKILLBOOK_HOST", ...Object.values(MUX_LAB_VARS)]) delete inherited[name];
  const child = spawn(process.execPath, args, {
    cwd: PACK,
    env: isolateEnv({ ...inherited, TMPDIR: own, [FLOW_HOLD_ENV]: flowHoldFile(own), ...vars }),
    stdio: ["ignore", "pipe", "pipe"],
    detached,
  });
  let output = "";
  for (const stream of [child.stdout, child.stderr]) stream.on("data", (chunk) => (output += chunk));
  const closed = new Promise((resolve, reject) => {
    child.on("error", reject);
    child.on("close", resolve);
  });
  await during?.(child, own);
  const code = await closed;
  return { code, output, own, ...leftovers(own) };
}

/** An interrupted runner passes the signal on and exits at once; the suite's own process cleans up after it. */
async function assertEndsClean(own) {
  const deadline = Date.now() + 15_000;
  while (!isDeepStrictEqual(leftovers(own), CLEAN) && Date.now() < deadline) await sleep(50);
  assert.deepEqual(leftovers(own), CLEAN);
}

/**
 * Run `act` while the suite run in `own` is inside `flow`: its stub agent has
 * written that flow's handoff. The run holds the flow open until `act` is done,
 * so a busy test process sees it late but never misses it.
 */
async function inFlow(own, flow, act) {
  writeFileSync(flowHoldFile(own), flow);
  const inside = () =>
    readdirSync(own).some((dir) => {
      try {
        return readdirSync(join(own, dir)).some((name) => isHandoffForFlow(name, flow));
      } catch {
        return false;
      }
    });
  for (const deadline = Date.now() + 60_000; !inside() && Date.now() < deadline; ) await sleep(5);
  assert.ok(inside(), `the run got as far as flow ${flow}`);
  await act();
  rmSync(flowHoldFile(own));
}

/** Signal a detached child's whole process group; false once the group is gone. */
function signalGroup(child, signal) {
  try {
    return process.kill(-child.pid, signal);
  } catch (error) {
    if (error.code === "ESRCH") return false;
    throw error;
  }
}

describe("temp leftovers", { concurrency: true }, () => {
  test(`a passing ${SUITE} covers only the selected multiplexer hosts and leaves nothing`, async (t) => {
    const { code, output, left, running } = await runWithOwnTmp(t, ["--test", SUITE]);
    assert.equal(code, 0, output);
    for (const host of ALL_MUX_HOSTS) {
      assert.equal(output.includes(`${host} not in the mux filter`), !HOSTS.includes(host), `${host}: ${output}`);
    }
    assert.deepEqual({ left, running }, CLEAN);
    assert.equal(existsSync(join(PACK, ".scratch")), false, "no chain files left in the pack directory");
  });

  // The pack's own suites and fixture: the mux filter does not apply to them.
  for (const args of [
    ["--test", "harness.test.mjs"],
    ["--test", "scripts/launch-stage.test.mjs"],
    ["--test", "scripts/host-place.test.mjs"],
    ["--test", "scripts/host-hc.test.mjs"],
    ["--test", "scripts/host-tmux.test.mjs"],
    ["harness/run_fixture.mjs"],
  ]) {
    test(`a passing ${args.at(-1)} leaves nothing`, async (t) => {
      const { code, output, left, running } = await runWithOwnTmp(t, args);
      assert.equal(code, 0, output);
      assert.deepEqual({ left, running }, CLEAN);
    });
  }

  const noLabHost = {
    skip: LAB_HOSTS.length ? false : "no multiplexer host with a lab in the mux filter",
  };
  test("a suite whose lab multiplexer hosts cannot start fails and leaves nothing", noLabHost, async (t) => {
    const { code, output, left, running } = await runWithOwnTmp(t, ["--test", SUITE], {
      MUX_HOSTS: LAB_HOSTS.join(","),
      KEPLER_SERVER_ROOT: "/nonexistent/kepler",
      HC_LAB_BIN: "/nonexistent/hc",
    });
    assert.equal(code, 1, output);
    assert.match(output, /not ok|✖/);
    assert.deepEqual({ left, running }, CLEAN);
  });

  test("a suite whose stages die after the start line fails and leaves nothing", async (t) => {
    const bin = mkdtempSync(join(tmpdir(), "broken-bash-"));
    t.after(() => rmSync(bin, { recursive: true, force: true }));
    const bash = join(bin, "bash");
    writeFileSync(bash, `#!/bin/sh\ngrep -ho 'CHAIN-STAGE-START: chain #[0-9]* [a-z-]*' "$1" | head -n 1\nexit 1\n`);
    chmodSync(bash, 0o755);
    const host = HOSTS.includes("none") ? "none" : (HOSTS.find((entry) => entry !== "tmux") ?? HOSTS[0]);
    if (host === "tmux" && !HAVE_TMUX) {
      t.skip("tmux binary not on PATH — tmux case skipped");
      return;
    }
    const pattern = `^(kepler fake|hc fake|none multiplexer host|flow chainStart on ${host})`;
    const { code, output, left, running } = await runWithOwnTmp(t, ["--test", `--test-name-pattern=${pattern}`, SUITE], {
      PATH: `${bin}:${process.env.PATH}`,
    });
    assert.equal(code, 1, output);
    assert.match(output, /stub agent handoff at .* not observed/, "a flow got as far as its handoff");
    assert.deepEqual({ left, running }, CLEAN);
  });

  test("a suite whose runner is gone while a flow runs fails and leaves nothing", async (t) => {
    // The context a runner gives a suite's process, whose results then go to a pipe nobody reads.
    const { code, own } = await runWithOwnTmp(t, [SUITE], { NODE_TEST_CONTEXT: "child-v8", MUX_HOSTS: ONE_HOST }, async (child, own) => {
      await inFlow(own, `${ONE_HOST}-chainStart`, () => child.stdout.destroy());
    });
    assert.notEqual(code, 0);
    await assertEndsClean(own);
  });

  for (const signal of ["SIGINT", "SIGTERM"]) {
    test(`a lab run ended by ${signal} leaves no file and no process`, unless("kepler"), async (t) => {
      // A server that starts a place runtime and never reports ready, so the run waits on it.
      const tree = mkdtempSync(join(tmpdir(), "stuck-tree-"));
      t.after(() => rmSync(tree, { recursive: true, force: true }));
      const started = join(tree, "started");
      mkdirSync(join(tree, "bin"));
      writeFileSync(join(tree, "VERSION"), "0.0.0\n");
      writeFileSync(join(tree, "bin", "node"), `#!/bin/sh\nsleep 300 &\ntouch '${started}'\nexec sleep 300\n`, { mode: 0o755 });
      const { own } = await runWithOwnTmp(
        t,
        ["--test", SUITE],
        { MUX_HOSTS: "kepler", KEPLER_SERVER_ROOT: tree },
        async (child) => {
          for (const deadline = Date.now() + 30_000; !existsSync(started) && Date.now() < deadline; ) await sleep(50);
          assert.ok(existsSync(started), "the run got as far as its server");
          child.kill(signal);
        }
      );
      await assertEndsClean(own);
    });

    // Which write meets the closed pipe depends on timing, so each target is signalled in several flows.
    for (const [target, send] of [
      ["process group", signalGroup],
      ["runner only", (child) => child.kill(signal)],
    ]) {
      for (const { host, flow } of [
        { host: "kepler", flow: "kepler-chainStart" },
        { host: "kepler", flow: "kepler-wake" },
        { host: "hc", flow: "hc-nextStage" },
        { host: "tmux", flow: "tmux-chainStart" },
        { host: "none", flow: "none-chainStart" },
      ]) {
        test(`${signal} to the ${target} during ${flow} leaves nothing`, unless(host), async (t) => {
          const interrupt = async (child, own) => {
            await inFlow(own, flow, () => send(child, signal));
          };
          const { code, own, output } = await runWithOwnTmp(t, ["--test", SUITE], { MUX_HOSTS: host }, interrupt, { detached: true });
          assert.notEqual(code, 0, output);
          await assertEndsClean(own);
        });
      }
    }

    test(`${signal} repeated during the cleanup does not stop it`, async (t) => {
      const interrupt = async (child, own) => {
        await inFlow(own, `${ONE_HOST}-nextStage`, async () => {
          for (const deadline = Date.now() + 15_000; signalGroup(child, signal) && Date.now() < deadline; ) await sleep(5);
        });
      };
      const { code, own, output } = await runWithOwnTmp(t, ["--test", SUITE], { MUX_HOSTS: ONE_HOST }, interrupt, { detached: true });
      assert.notEqual(code, 0, output);
      await assertEndsClean(own);
    });
  }
});

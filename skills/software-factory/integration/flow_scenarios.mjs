/**
 * flow_scenarios.mjs — observable chain paths for mux integration (#364).
 */
import assert from "node:assert/strict";
import { spawn as nodeSpawn } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { launchStage, stageLabel, stageSentinel } from "../scripts/launch-stage.mjs";
import { openGrillSession } from "../scripts/open-grill-session.mjs";
import { openStatusPlace } from "../scripts/open-status-place.mjs";
import { openWakeSession } from "../scripts/open-wake-session.mjs";
import { providerAgent } from "../scripts/env-defaults.mjs";
import { startFakeKeplerApi } from "../harness/fake_kepler_api.mjs";
import { sleep } from "../scripts/host-place.mjs";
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

function assertWitness({ sentinel, handoffPath, label, result }) {
  assert.ok(label.length > 0);
  assert.equal(result?.label ?? label, label);
  assert.ok(existsSync(handoffPath), "stub handoff file");
  assert.match(readFileSync(handoffPath, "utf8"), /stub agent handoff/);
  assert.ok(sentinel.length > 0);
}

export function hcRecordingFixture({
  sentinel,
  handoffPath,
  worktreePath = FIXTURE.worktreePath,
  reuseTitle = stageLabel(INTEGRATION_SPEC, "code-review-loop"),
}) {
  const calls = [];
  let text = "";
  const runner = async (argv) => {
    calls.push([...argv]);
    const command = argv[0];
    if (command === "get") {
      return { status: 0, stdout: JSON.stringify({ labels: { "herdr.space": "sp0123456789abcdef0123456789abcd" } }) };
    }
    if (command === "ls") {
      const labelIdx = argv.indexOf("--label");
      const want = labelIdx >= 0 ? String(argv[labelIdx + 1] ?? "").replace(/^title=/, "") : "";
      const terminals = [
        { address: "t-review", cwd: worktreePath, state: "live", labels: { title: reuseTitle } },
      ].filter((entry) => want === "" || entry.labels.title === want);
      return { status: 0, stdout: JSON.stringify({ terminals }) };
    }
    if (command === "run") {
      return { status: 0, stdout: JSON.stringify({ address: "t-flow", name: "mux-flow" }) };
    }
    if (command === "send") {
      text += `${argv.slice(2).join(" ")}\n${sentinel}\n`;
      if (handoffPath) writeFileSync(handoffPath, "# stub agent handoff\n", "utf8");
      return { status: 0, stdout: "" };
    }
    if (command === "read") {
      return { status: 0, stdout: JSON.stringify({ text }) };
    }
    if (command === "kill" || command === "rm") return { status: 0, stdout: "{}" };
    throw new Error(`unexpected hc ${argv.join(" ")}`);
  };
  return { calls, runner };
}

function hcDeps(env, handoffPath, sentinelText = stageSentinel(INTEGRATION_SPEC, "dev-flow")) {
  return {
    env: { ...env, HC_TERMINAL_ID: "t-host" },
    hcRunner: hcRecordingFixture({ sentinel: sentinelText, handoffPath }).runner,
    keplerReadable: async () => false,
    worktreePath: FIXTURE.worktreePath,
    sleepImpl: sleep,
  };
}

async function launchOnHost(host, { stage, env, handoffPath, hcRunner, api }) {
  const spec = INTEGRATION_SPEC;
  const pointers = FIXTURE.pointers;
  const sentinel = stageSentinel(spec, stage);
  const label = stageLabel(spec, stage);
  const flags = FIXTURE.ids;
  const spawnImpl = host === "none" ? nodeSpawn : () => ({ unref() {} });
  if (host === "kepler") {
    const result = await launchStage({
      stage,
      spec,
      pointers,
      flags,
      deps: { apiBase: api.apiBase, env, worktreePath: FIXTURE.worktreePath, spawnImpl, sleepImpl: sleep },
    });
    return { sentinel, label, result };
  }
  if (host === "hc") {
    const runner =
      hcRunner ??
      hcRecordingFixture({ sentinel, handoffPath }).runner;
    const result = await launchStage({
      stage,
      spec,
      pointers,
      flags,
      deps: {
        env: { ...env, HC_TERMINAL_ID: "t-host" },
        hcRunner: runner,
        keplerReadable: async () => false,
        worktreePath: FIXTURE.worktreePath,
        sleepImpl: sleep,
        spawnImpl,
      },
    });
    return { sentinel, label, result };
  }
  const result = await launchStage({
    stage,
    spec,
    pointers,
    flags,
    deps: { env, keplerReadable: async () => false, worktreePath: FIXTURE.worktreePath, sleepImpl: sleep, spawnImpl },
  });
  return { sentinel, label, result };
}

/**
 * Run one named flow on a host (`kepler` | `hc` | `none`). Uses fakes for kepler/hc on GitHub.
 */
export async function runFlow(host, flowName, handoffPath) {
  assert.ok(FLOW_NAMES.includes(flowName), `unknown flow ${flowName}`);
  const spec = INTEGRATION_SPEC;
  const agent = providerAgent("xai");
  let api;
  let env;
  let cleanup = () => {};

  if (flowName === "firstMinuteSlot") {
    const built = firstMinuteSlotEnv(handoffPath);
    env = built.env;
    cleanup = () => {};
  } else {
    const built = buildStubChainEnv({ handoffPath });
    env = built.env;
    cleanup = () => {};
  }

  const sentinel = stageSentinel(spec, "dev-flow");
  if (host === "kepler") {
    api = await startFakeKeplerApi({ terminalEnv: env, anchor: { repoId: FIXTURE.ids.repoId, worktreeId: FIXTURE.ids.worktreeId, taskId: FIXTURE.ids.taskId, label: stageLabel(spec, "dev-flow") } });
    cleanup = async () => api.close();
  }

  try {
    switch (flowName) {
      case "chainStart": {
        const out = await launchOnHost(host, { stage: "dev-flow", env, handoffPath, api });
        assertWitness({ ...out, handoffPath });
        break;
      }
      case "nextStage": {
        await launchOnHost(host, { stage: "dev-flow", env, handoffPath, api });
        const out = await launchOnHost(host, { stage: "implement-spec", env, handoffPath, api });
        assertWitness({ ...out, handoffPath });
        break;
      }
      case "firstMinuteSlot": {
        const out = await launchOnHost(host, { stage: "dev-flow", env, handoffPath, api });
        assertWitness({ ...out, handoffPath });
        break;
      }
      case "resume": {
        const resumeSentinel = stageSentinel(spec, "code-review-loop");
        const out =
          host === "hc"
            ? await launchOnHost(host, {
                stage: "code-review-loop",
                env,
                handoffPath,
                hcRunner: hcRecordingFixture({
                  sentinel: resumeSentinel,
                  handoffPath,
                  reuseTitle: stageLabel(spec, "code-review-loop"),
                }).runner,
                api,
              })
            : await launchOnHost(host, { stage: "code-review-loop", env, handoffPath, api });
        assertWitness({ ...out, handoffPath });
        break;
      }
      case "statusPlace": {
        const deps =
          host === "kepler"
            ? {
                apiBase: api.apiBase,
                env,
                worktreePath: FIXTURE.worktreePath,
                sleepImpl: sleep,
                statusSpawn: () => ({ status: 0, stdout: "", stderr: "" }),
              }
            : host === "hc"
              ? hcDeps(env, handoffPath)
              : { env, keplerReadable: async () => false, worktreePath: FIXTURE.worktreePath, sleepImpl: sleep };
        const place = await openStatusPlace({ spec, deps });
        assert.ok(place.label.includes("status"));
        break;
      }
      case "wake": {
        const deps =
          host === "kepler"
            ? { apiBase: api.apiBase, env, worktreePath: FIXTURE.worktreePath, write: () => {}, sleepImpl: sleep }
            : host === "hc"
              ? { ...hcDeps(env, handoffPath), write: () => {} }
              : { env, keplerReadable: async () => false, worktreePath: FIXTURE.worktreePath, write: () => {}, sleepImpl: sleep };
        const wake = await openWakeSession({
          stage: "dev-flow",
          spec,
          resumeCommand: "resume-command-fixture",
          agent,
          route: "slotStep",
          flags: FIXTURE.ids,
          deps,
        });
        assert.ok(wake.path);
        break;
      }
      case "grillPlace": {
        const deps =
          host === "kepler"
            ? { apiBase: api.apiBase, env, worktreePath: FIXTURE.worktreePath, write: () => {}, sleepImpl: sleep }
            : host === "hc"
              ? { ...hcDeps(env, handoffPath), write: () => {} }
              : { env, keplerReadable: async () => false, worktreePath: FIXTURE.worktreePath, write: () => {}, sleepImpl: sleep };
        const grill = await openGrillSession({ spec, prompt: FIXTURE.reEntryPrompt, flags: FIXTURE.ids, deps });
        assert.ok(grill.label.includes("grill"));
        break;
      }
      case "babysit": {
        const out = await launchOnHost(host, { stage: "babysit-pr", env, handoffPath, api });
        assertWitness({ ...out, handoffPath });
        break;
      }
      case "close": {
        const out = await launchOnHost(host, { stage: "dev-flow", env, handoffPath, api });
        if (host === "kepler") {
          const res = await fetch(`${api.apiBase}/terminal/close`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ terminalId: out.result.terminalId }),
          });
          assert.equal(res.status, 200);
        } else if (host === "hc") {
          assert.equal(out.result.path, "hc");
        } else {
          const log = readFileSync(out.result.log ?? out.result.terminalId, "utf8");
          assert.match(log, new RegExp(stageSentinel(spec, "dev-flow")));
        }
        assertWitness({ ...out, handoffPath });
        break;
      }
      default:
        throw new Error(`unhandled flow ${flowName}`);
    }
  } finally {
    await cleanup();
  }
}
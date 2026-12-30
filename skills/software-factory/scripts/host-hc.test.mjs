import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  deliverHcGrillSession,
  freeBareShellHcPlace,
  host,
  nameTakenError,
  openHcNotice,
  openHcPlace,
  prepareHcPlaceName,
} from "./host-hc.mjs";
import { classifyForeground, placeName } from "./host-place.mjs";
import { stalledMarkerPath } from "./stalled-marker.mjs";
import { ownTempRoot } from "../harness/isolated_env.mjs";

ownTempRoot();

test("classifyForeground distinguishes bare shell, agent, and launch script", () => {
  assert.equal(classifyForeground({ argv: ["bash"] }), "bare-shell");
  assert.equal(classifyForeground({ argv: ["bash", "/tmp/skillbook-chain-abc/launch.sh"] }), "launch");
  assert.equal(classifyForeground({ argv: ["claude", "-p", "x"] }), "agent");
  assert.equal(classifyForeground({ argv: ["pi", "--print"] }), "agent");
});

test("prepareHcPlaceName frees a bare shell holder then returns the name", async () => {
  const name = placeName("chain #55: dev-flow");
  let live = true;
  const calls = [];
  const runner = async (argv) => {
    calls.push(argv);
    const cmd = argv[0];
    if (cmd === "get") {
      return {
        status: 0,
        stdout: JSON.stringify({
          address: "t1",
          state: live ? "live" : "finished",
          foreground: { argv: ["bash"] },
        }),
      };
    }
    if (cmd === "send") {
      live = false;
      return { status: 0, stdout: "{}" };
    }
    return { status: 0, stdout: "{}" };
  };
  const worktreePath = mkdtempSync(join(tmpdir(), "host-hc-"));
  const deps = { hcRunner: runner, sleepImpl: async () => {}, worktreePath };
  assert.equal(await prepareHcPlaceName({ label: "chain #55: dev-flow", spec: "55", stage: "dev-flow", deps }), name);
  assert.ok(calls.some((argv) => argv[0] === "send" && argv.at(-1) === "exit"));
});

test("prepareHcPlaceName throws name_taken for a live agent holder", async () => {
  const runner = async (argv) => {
    if (argv[0] === "get") {
      return {
        status: 0,
        stdout: JSON.stringify({
          address: "t1",
          state: "live",
          foreground: { argv: ["claude", "--model", "x"] },
        }),
      };
    }
    return { status: 0, stdout: "{}" };
  };
  const worktreePath = mkdtempSync(join(tmpdir(), "host-hc-taken-"));
  await assert.rejects(
    () =>
      prepareHcPlaceName({
        label: "chain #55: dev-flow",
        spec: "55",
        stage: "dev-flow",
        deps: { hcRunner: runner, worktreePath },
      }),
    /name_taken/
  );
});

test("openHcPlace runs after a bare shell was freed", async () => {
  let state = "live";
  let foreground = ["bash"];
  const runner = async (argv) => {
    if (argv[0] === "get") {
      const id = argv[1];
      if (id === "t-host") {
        return { status: 0, stdout: JSON.stringify({ labels: { "herdr.space": "sp00000000000000000000000000000000" } }) };
      }
      if (state === "gone") return { status: 3, stderr: "not_found" };
      return {
        status: 0,
        stdout: JSON.stringify({
          address: "t1",
          state,
          foreground: { argv: foreground },
        }),
      };
    }
    if (argv[0] === "send") {
      state = "finished";
      foreground = ["bash"];
      return { status: 0, stdout: "{}" };
    }
    if (argv[0] === "run") {
      state = "gone";
      return { status: 0, stdout: JSON.stringify({ address: "t2" }) };
    }
    return { status: 0, stdout: "{}" };
  };
  const place = await openHcPlace({
    label: "chain #55: dev-flow",
    program: ["bash"],
    spec: "55",
    stage: "dev-flow",
    deps: {
      hcRunner: runner,
      sleepImpl: async () => {
        state = "finished";
      },
      env: { HC_TERMINAL_ID: "t-host" },
      worktreePath: mkdtempSync(join(tmpdir(), "host-hc-open-")),
    },
  });
  assert.equal(place.placeId, "t2");
  assert.equal("terminalId" in place, false);
});

test("deliverHcGrillSession frees a bare-shell grill then opens a new one", async () => {
  const worktreePath = mkdtempSync(join(tmpdir(), "host-hc-grill-free-"));
  const label = "chain #55: grill-with-spec";
  let live = true;
  const calls = [];
  const runner = async (argv) => {
    calls.push(argv);
    if (argv[0] === "get") {
      const id = argv[1];
      if (id === "t-host") {
        return { status: 0, stdout: JSON.stringify({ labels: { "herdr.space": "space-1" } }) };
      }
      if (id === "t-grill" || id === placeName(label)) {
        return {
          status: 0,
          stdout: JSON.stringify({
            address: "t-grill",
            state: live ? "live" : "finished",
            foreground: { argv: ["bash"] },
          }),
        };
      }
      return { status: 3, stderr: "not_found" };
    }
    if (argv[0] === "ls") {
      return {
        status: 0,
        stdout: JSON.stringify([{ address: "t-grill", cwd: worktreePath, state: "live", labels: { title: label } }]),
      };
    }
    if (argv[0] === "send" && argv.at(-1) === "exit") {
      live = false;
      return { status: 0, stdout: "{}" };
    }
    if (argv[0] === "run") return { status: 0, stdout: JSON.stringify({ address: "t-new" }) };
    return { status: 0, stdout: "{}" };
  };
  await deliverHcGrillSession({
    spec: "55",
    label,
    prompt: "re-enter grill-with-spec",
    deps: {
      hcRunner: runner,
      worktreePath,
      env: { HC_TERMINAL_ID: "t-host", DEV_ENV_PROVIDER: "openrouter" },
      write: () => {},
    },
  });
  assert.ok(calls.some((argv) => argv[0] === "send" && argv.at(-1) === "exit"));
  assert.ok(calls.some((argv) => argv[0] === "run"));
});

test("deliverHcGrillSession sends the re-entry prompt into a live agent grill", async () => {
  const worktreePath = mkdtempSync(join(tmpdir(), "host-hc-grill-delivery-"));
  const label = "chain #55: grill-with-spec";
  const prompt =
    "Re-enter grill-with-spec: read the review report at /tmp/review.md and the handoff at /tmp/handoff.md";
  const calls = [];
  const runner = async (argv) => {
    calls.push(argv);
    if (argv[0] === "get") {
      const id = argv[1];
      if (id === "t-host") {
        return { status: 0, stdout: JSON.stringify({ labels: { "herdr.space": "space-1" } }) };
      }
      return {
        status: 0,
        stdout: JSON.stringify({
          address: "t-grill",
          state: "live",
          foreground: { argv: ["claude", "--model", "x"] },
        }),
      };
    }
    if (argv[0] === "ls") {
      return {
        status: 0,
        stdout: JSON.stringify([
          { address: "t-grill", cwd: worktreePath, state: "live", labels: { title: label } },
        ]),
      };
    }
    return { status: 0, stdout: "{}" };
  };
  const result = await deliverHcGrillSession({
    spec: "55",
    label,
    prompt,
    deps: {
      hcRunner: runner,
      worktreePath,
      env: { HC_TERMINAL_ID: "t-host" },
    },
  });
  const send = calls.find((argv) => argv[0] === "send");
  assert.ok(send);
  assert.ok(send.includes("--force"));
  assert.equal(send.at(-1), prompt);
  assert.ok(!calls.some((argv) => argv[0] === "run"));
  assert.ok(host.resultLine("open-grill-session", result).some((line) => line.includes("delivered")));
});

test("prepareHcPlaceName leaves a live launch-script holder untouched", async () => {
  const worktreePath = mkdtempSync(join(tmpdir(), "host-hc-launch-holder-"));
  const calls = [];
  const runner = async (argv) => {
    calls.push(argv);
    if (argv[0] === "get") {
      return {
        status: 0,
        stdout: JSON.stringify({
          address: "t1",
          state: "live",
          foreground: { argv: ["bash", "/tmp/skillbook-chain/launch.sh"] },
        }),
      };
    }
    return { status: 0, stdout: "{}" };
  };
  await assert.rejects(
    () =>
      prepareHcPlaceName({
        label: "chain #55: dev-flow",
        spec: "55",
        stage: "dev-flow",
        deps: { hcRunner: runner, worktreePath },
      }),
    /name_taken/
  );
  assert.ok(!calls.some((argv) => argv[0] === "send" && argv.at(-1) === "exit"));
});

test("prepareHcPlaceName writes a stall marker with resume command for a live agent holder", async () => {
  const worktreePath = mkdtempSync(join(tmpdir(), "host-hc-marker-agent-"));
  const resume = "cd /work && node launch-stage.mjs dev-flow 55 pointers";
  const runner = async (argv) => {
    if (argv[0] === "get") {
      return {
        status: 0,
        stdout: JSON.stringify({
          address: "t1",
          state: "live",
          foreground: { argv: ["claude", "--model", "x"] },
        }),
      };
    }
    return { status: 0, stdout: "{}" };
  };
  await assert.rejects(
    () =>
      prepareHcPlaceName({
        label: "chain #55: dev-flow",
        spec: "55",
        stage: "dev-flow",
        deps: { hcRunner: runner, worktreePath, stallResumeCommand: resume },
      }),
    /name_taken/
  );
  const marker = JSON.parse(readFileSync(stalledMarkerPath(worktreePath, "55"), "utf8"));
  assert.equal(marker.resumeCommand, resume);
});

test("prepareHcPlaceName writes a stall marker with resume command for a live launch-script holder", async () => {
  const worktreePath = mkdtempSync(join(tmpdir(), "host-hc-marker-"));
  const resume = "cd /work && node launch-stage.mjs dev-flow 55 pointers";
  const runner = async (argv) => {
    if (argv[0] === "get") {
      return {
        status: 0,
        stdout: JSON.stringify({
          address: "t1",
          state: "live",
          foreground: { argv: ["bash", "/tmp/skillbook-chain/launch.sh"] },
        }),
      };
    }
    return { status: 0, stdout: "{}" };
  };
  await assert.rejects(
    () =>
      prepareHcPlaceName({
        label: "chain #55: dev-flow",
        spec: "55",
        stage: "dev-flow",
        deps: { hcRunner: runner, worktreePath, stallResumeCommand: resume },
      }),
    /name_taken/
  );
  const marker = JSON.parse(readFileSync(stalledMarkerPath(worktreePath, "55"), "utf8"));
  assert.equal(marker.stage, "dev-flow");
  assert.equal(marker.resumeCommand, resume);
});

test("prepareHcPlaceName does not write a stall marker when a bare shell is freed", async () => {
  const worktreePath = mkdtempSync(join(tmpdir(), "host-hc-marker-free-"));
  let live = true;
  const runner = async (argv) => {
    if (argv[0] === "get") {
      return {
        status: 0,
        stdout: JSON.stringify({
          address: "t1",
          state: live ? "live" : "finished",
          foreground: { argv: ["bash"] },
        }),
      };
    }
    if (argv[0] === "send") {
      live = false;
      return { status: 0, stdout: "{}" };
    }
    return { status: 0, stdout: "{}" };
  };
  await prepareHcPlaceName({
    label: "chain #55: dev-flow",
    spec: "55",
    stage: "dev-flow",
    deps: { hcRunner: runner, sleepImpl: async () => {}, worktreePath },
  });
  assert.throws(() => readFileSync(stalledMarkerPath(worktreePath, "55"), "utf8"), /ENOENT/);
});

test("openHcNotice writes a grill stall marker with handoff path on name_taken", async () => {
  const worktreePath = mkdtempSync(join(tmpdir(), "host-hc-grill-stall-"));
  const handoff = "/tmp/grill-handoff.json";
  const prompt = `Re-enter grill: Read the handoff doc at ${handoff} and the review report.`;
  const runner = async (argv) => {
    if (argv[0] === "get" && argv[1] === "t-host") {
      return { status: 0, stdout: JSON.stringify({ labels: { "herdr.space": "space-1" } }) };
    }
    if (argv[0] === "get") {
      return {
        status: 0,
        stdout: JSON.stringify({
          address: "t1",
          state: "live",
          foreground: { argv: ["bash", "/tmp/skillbook-chain-xyz/launch.sh"] },
        }),
      };
    }
    return { status: 0, stdout: "{}" };
  };
  await assert.rejects(
    () =>
      openHcNotice({
        kind: "grill",
        spec: "55",
        label: "chain #55: grill-with-spec",
        prompt,
        deps: {
          hcRunner: runner,
          worktreePath,
          env: { HC_TERMINAL_ID: "t-host", DEV_ENV_PROVIDER: "openrouter" },
          stallHandoffPath: handoff,
        },
      }),
    /name_taken/
  );
  const marker = JSON.parse(readFileSync(stalledMarkerPath(worktreePath, "55"), "utf8"));
  assert.equal(marker.stage, "grill-with-spec");
  assert.equal(marker.handoffPath, handoff);
});

test("openHcNotice writes a wake stall marker with resume command on name_taken", async () => {
  const worktreePath = mkdtempSync(join(tmpdir(), "host-hc-wake-stall-"));
  const resume = "cd /work && node launch-stage.mjs dev-flow 55 pointers";
  const runner = async (argv) => {
    if (argv[0] === "get" && argv[1] === "t-host") {
      return { status: 0, stdout: JSON.stringify({ labels: { "herdr.space": "space-1" } }) };
    }
    if (argv[0] === "get") {
      return {
        status: 0,
        stdout: JSON.stringify({
          address: "t1",
          state: "live",
          foreground: { argv: ["bash", "/tmp/skillbook-chain-abc/launch.sh"] },
        }),
      };
    }
    return { status: 0, stdout: "{}" };
  };
  await assert.rejects(
    () =>
      openHcNotice({
        kind: "wake",
        spec: "55",
        stage: "dev-flow",
        label: "chain #55: wake — dev-flow",
        prompt: "wake notice",
        agent: "pi",
        deps: {
          hcRunner: runner,
          worktreePath,
          env: { HC_TERMINAL_ID: "t-host" },
          stallResumeCommand: resume,
        },
      }),
    /name_taken/
  );
  const marker = JSON.parse(readFileSync(stalledMarkerPath(worktreePath, "55"), "utf8"));
  assert.equal(marker.stage, "dev-flow");
  assert.equal(marker.resumeCommand, resume);
});

test("openHcNotice starts the grill with the first filled fallback slot pins", async () => {
  const calls = [];
  const runner = async (argv) => {
    calls.push(argv);
    if (argv[0] === "get" && argv[1] === "t-host") {
      return { status: 0, stdout: JSON.stringify({ labels: { "herdr.space": "space-1" } }) };
    }
    if (argv[0] === "get") return { status: 3, stderr: "not_found" };
    if (argv[0] === "run") return { status: 0, stdout: JSON.stringify({ address: "t-new" }) };
    return { status: 0, stdout: "{}" };
  };
  const env = {
    HC_TERMINAL_ID: "t-host",
    DEV_ENV_PROVIDER_FALLBACK_1: "anthropic",
    DEV_ENV_MODEL_GRILL: "openrouter/primary-grill-model",
    DEV_ENV_EFFORT_GRILL: "low",
    DEV_ENV_MODEL_FALLBACK_1_GRILL: "anthropic/claude-opus-5",
    DEV_ENV_EFFORT_FALLBACK_1_GRILL: "high",
  };
  await openHcNotice({
    kind: "grill",
    spec: "55",
    label: "chain #55: grill-with-spec",
    prompt: "grill pointers",
    deps: { hcRunner: runner, env, worktreePath: mkdtempSync(join(tmpdir(), "host-hc-grill-pin-")) },
  });
  const run = calls.find((argv) => argv[0] === "run");
  assert.ok(run);
  const argv = run.slice(run.indexOf("--") + 1);
  assert.ok(argv.includes("claude"));
  assert.ok(argv.some((arg) => arg.includes("claude-opus-5")));
  assert.ok(argv.some((arg) => arg === "high"));
  assert.ok(!argv.some((arg) => arg.includes("primary-grill-model")));
});
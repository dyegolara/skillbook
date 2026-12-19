import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  classifyHcForeground,
  freeBareShellHcPlace,
  hcPlaceName,
  nameTakenError,
  openHcPlace,
  prepareHcPlaceName,
} from "./host-hc.mjs";

test("classifyHcForeground distinguishes bare shell, agent, and launch script", () => {
  assert.equal(classifyHcForeground({ argv: ["bash"] }), "bare-shell");
  assert.equal(classifyHcForeground({ argv: ["bash", "/tmp/skillbook-chain-abc/launch.sh"] }), "launch");
  assert.equal(classifyHcForeground({ argv: ["claude", "-p", "x"] }), "agent");
  assert.equal(classifyHcForeground({ argv: ["pi", "--print"] }), "agent");
});

test("prepareHcPlaceName frees a bare shell holder then returns the name", async () => {
  const name = hcPlaceName("chain #55: dev-flow");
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
});
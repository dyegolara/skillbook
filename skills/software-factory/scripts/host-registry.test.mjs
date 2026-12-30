import { test } from "node:test";
import assert from "node:assert/strict";
import {
  HOSTS,
  HOST_CONTRACT_OPERATIONS,
  chooseHost,
  hostByName,
} from "./host-registry.mjs";

const HC_LIVE = {
  env: { SKILLBOOK_HOST: "hc", HC_TERMINAL_ID: "t-host" },
  hcRunner: async () => ({ status: 0, stdout: JSON.stringify({ labels: {} }) }),
};
const HC_STALE = {
  env: { SKILLBOOK_HOST: "hc", HC_TERMINAL_ID: "t-gone" },
  hcRunner: async () => ({ status: 3, stdout: "", stderr: "not_found" }),
};
const NO_TMUX = { tmuxOnPath: () => false };
const TMUX_BIN = { tmuxOnPath: () => true };
const INSIDE_TMUX = "/tmp/tmux-1000/default,123,0";

const CONFORMANCE_LIST_DEPS = {
  hc: {
    env: {},
    hcRunner: async (argv) => ({ status: 0, stdout: argv[0] === "ls" ? "{}" : "{}", stderr: "" }),
  },
  tmux: {
    env: {},
    tmuxRunner: async () => ({ status: 0, stdout: "", stderr: "" }),
  },
  kepler: {
    env: {},
    apiBase: "http://api.test",
    fetchImpl: async () => ({ ok: true, status: 200, text: async () => "[]" }),
  },
  none: { env: {} },
};

test("host contract conformance: the registry lists hosts in detection order and every host fills every operation", async () => {
  assert.deepEqual(
    HOSTS.map((host) => host.name),
    ["hc", "tmux", "kepler", "none"]
  );
  const noHostDeps = { env: {}, keplerReadable: async () => false, ...NO_TMUX };
  for (const host of HOSTS) {
    for (const operation of HOST_CONTRACT_OPERATIONS) {
      assert.equal(typeof host[operation], "function", `${host.name} lacks ${operation}`);
    }
    assert.equal(typeof (await host.detect(noHostDeps)), "boolean", `${host.name} detect returns a boolean`);
    assert.equal(typeof (await host.usable(noHostDeps)), "boolean", `${host.name} usable returns a boolean`);
    const lines = host.resultLine("launch-stage", { path: "unknown", label: "chain #1: dev-flow" });
    assert.ok(lines === null || Array.isArray(lines), `${host.name} resultLine returns a line list`);
    const pause = host.pauseLines({
      kind: "grill",
      label: "chain #1: grill-with-spec",
      finding: "the finding",
      handoffPath: "/tmp/handoff.md",
      resumeCommand: "resume",
    });
    assert.ok(Array.isArray(pause), `${host.name} pauseLines returns a line list`);
    const reach = host.reachPlace({ placeId: "p1", terminalId: "p1" });
    assert.ok(reach === null || typeof reach === "string", `${host.name} reaches a place with a command or nothing`);
    const places = await host.listPlaces({ worktreePath: "/work/tree", deps: CONFORMANCE_LIST_DEPS[host.name] });
    assert.ok(Array.isArray(places), `${host.name} listPlaces returns an array`);
    const env = host.placeEnv({ spec: "1", worktreePath: "/work/tree", env: {}, deps: CONFORMANCE_LIST_DEPS[host.name] });
    assert.ok(env && typeof env === "object" && !Array.isArray(env), `${host.name} placeEnv returns an environment`);
    assert.equal(env.SKILLBOOK_HOST, host.name, `${host.name} placeEnv selects its host`);
  }
});

test("SKILLBOOK_HOST picks the host and wins over detection and injected Kepler seams", async () => {
  const hc = await chooseHost({
    ...HC_LIVE,
    keplerReadable: async () => true,
    ...TMUX_BIN,
  });
  assert.equal(hc.name, "hc");

  const tmux = await chooseHost({
    env: { SKILLBOOK_HOST: "tmux", HC_TERMINAL_ID: "t-host" },
    hcRunner: HC_LIVE.hcRunner,
    keplerReadable: async () => true,
    ...TMUX_BIN,
  });
  assert.equal(tmux.name, "tmux");

  const kepler = await chooseHost({
    env: { SKILLBOOK_HOST: "kepler", HC_TERMINAL_ID: "t-host" },
    hcRunner: HC_LIVE.hcRunner,
    keplerReadable: async () => true,
    ...TMUX_BIN,
  });
  assert.equal(kepler.name, "kepler");

  const forcedNone = await chooseHost({
    env: { ...HC_LIVE.env, SKILLBOOK_HOST: "none" },
    hcRunner: HC_LIVE.hcRunner,
    keplerReadable: async () => true,
    ...TMUX_BIN,
    apiBase: "http://api.test",
  });
  assert.equal(forcedNone.name, "none");
});

test("an unknown or unusable SKILLBOOK_HOST is a hard error", async () => {
  await assert.rejects(
    () => chooseHost({ env: { SKILLBOOK_HOST: "no-such-host" } }),
    /unknown SKILLBOOK_HOST "no-such-host".*hc, tmux, kepler, none/
  );
  await assert.rejects(
    () => chooseHost({ ...HC_STALE, keplerReadable: async () => true, ...TMUX_BIN }),
    /SKILLBOOK_HOST=hc is not usable/
  );
  await assert.rejects(
    () => chooseHost({ env: { SKILLBOOK_HOST: "kepler" }, keplerReadable: async () => false }),
    /SKILLBOOK_HOST=kepler is not usable/
  );
  await assert.rejects(
    () => chooseHost({ env: { SKILLBOOK_HOST: "tmux" }, ...NO_TMUX }),
    /SKILLBOOK_HOST=tmux is not usable/
  );
});

test("automatic detection follows the host order: live hc, tmux session, Kepler, tmux binary, none", async () => {
  // A live hc terminal still wins over tmux and Kepler.
  const live = await chooseHost({
    env: { HC_TERMINAL_ID: "t-host", TMUX: INSIDE_TMUX },
    hcRunner: async () => ({ status: 0, stdout: "{}" }),
    keplerReadable: async () => true,
    ...TMUX_BIN,
  });
  assert.equal(live.name, "hc");

  // Inside a tmux session, tmux wins over a readable Kepler directory.
  const insideTmux = await chooseHost({
    env: { TMUX: INSIDE_TMUX },
    hcRunner: async () => ({ status: 3, stdout: "", stderr: "not_found" }),
    keplerReadable: async () => true,
    ...TMUX_BIN,
  });
  assert.equal(insideTmux.name, "tmux");

  // Inside a session with no tmux binary usable, the host falls through.
  const insideNoBinary = await chooseHost({
    env: { TMUX: INSIDE_TMUX },
    hcRunner: async () => {
      throw new Error("hc is not installed");
    },
    keplerReadable: async () => true,
    ...NO_TMUX,
  });
  assert.equal(insideNoBinary.name, "kepler");

  // A readable Kepler directory still wins over a tmux binary on PATH.
  const stale = await chooseHost({
    env: { HC_TERMINAL_ID: "t-gone" },
    hcRunner: async () => ({ status: 3, stdout: "", stderr: "not_found" }),
    keplerReadable: async () => true,
    ...TMUX_BIN,
  });
  assert.equal(stale.name, "kepler");

  const noHc = await chooseHost({
    env: {},
    keplerReadable: async () => true,
    ...TMUX_BIN,
  });
  assert.equal(noHc.name, "kepler");

  // Only the tmux binary on PATH is left: tmux is chosen.
  const binaryOnly = await chooseHost({
    env: {},
    hcRunner: async () => {
      throw new Error("hc is not installed");
    },
    keplerReadable: async () => false,
    ...TMUX_BIN,
  });
  assert.equal(binaryOnly.name, "tmux");

  const none = await chooseHost({
    env: { HC_TERMINAL_ID: "t-gone" },
    hcRunner: async () => {
      throw new Error("hc is not installed");
    },
    keplerReadable: async () => false,
    ...NO_TMUX,
  });
  assert.equal(none.name, "none");
});

test("hc and Kepler supply no new pause lines; tmux and none do", async () => {
  const context = {
    kind: "grill",
    label: "chain #1: grill-with-spec",
    finding: "the finding",
    handoffPath: "/tmp/handoff.md",
    resumeCommand: "the resume command",
  };
  assert.deepEqual(await hostByName("hc").pauseLines(context), []);
  assert.deepEqual(await hostByName("kepler").pauseLines(context), []);
  for (const name of ["tmux", "none"]) {
    const lines = await hostByName(name).pauseLines(context);
    assert.ok(lines.includes("the finding"), `${name} carries the finding`);
    assert.ok(lines.some((line) => line.includes("/tmp/handoff.md")), `${name} carries the handoff path`);
    assert.ok(lines.includes("the resume command"), `${name} carries the resume command`);
  }
});

test("injected test seams keep precedence: deps.host first, then Kepler deps", async () => {
  const injected = { name: "injected" };
  assert.equal(await chooseHost({ host: injected, env: { SKILLBOOK_HOST: "none" } }), injected);
  const kepler = await chooseHost({
    env: { HC_TERMINAL_ID: "t-host" },
    hcRunner: async () => ({ status: 0, stdout: "{}" }),
    apiBase: "http://api.test",
  });
  assert.equal(kepler.name, "kepler");
});

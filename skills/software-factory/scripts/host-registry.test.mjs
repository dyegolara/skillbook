import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  HOSTS,
  HOST_CONTRACT_OPERATIONS,
  chooseHost,
  hostByName,
  resolveHost,
} from "./host-registry.mjs";
import { host as keplerHost } from "./host-kepler.mjs";
import { placeName } from "./host-place.mjs";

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

const WORKTREE_PATH = "/work/tree";
const CHAIN_LABEL = "chain #1: dev-flow";

/**
 * Per-host `listPlaces` stub deps: each multiplexer host's external command or
 * API response for the listed chain places. Both the conformance test (no
 * places) and the placeId test (one record per host) use these shapes.
 */
function listPlaceDeps({ worktreePath = WORKTREE_PATH, places = [] } = {}) {
  const placesOn = (host) =>
    places.filter((place) => place.host === host).map((place) => ({ label: CHAIN_LABEL, ...place }));
  return {
    hc: {
      env: {},
      hcRunner: async () => ({
        status: 0,
        stdout: JSON.stringify({
          terminals: placesOn("hc").map(({ placeId, label }) => ({
            address: placeId,
            state: "live",
            cwd: worktreePath,
            labels: { title: label },
          })),
        }),
        stderr: "",
      }),
    },
    tmux: {
      env: {},
      tmuxRunner: async () => ({
        status: 0,
        stdout: placesOn("tmux")
          .map(
            ({ placeId, label }) =>
              `${[
                placeId,
                "sess",
                placeName(label),
                encodeURIComponent(label),
                encodeURIComponent(worktreePath),
                "pane1",
                "1",
                "bash",
                "/dev/tty1",
              ].join("|")}\n`
          )
          .join(""),
        stderr: "",
      }),
    },
    kepler: {
      env: {},
      apiBase: "http://api.test",
      fetchImpl: async () => ({
        ok: true,
        status: 200,
        text: async () =>
          JSON.stringify(
            placesOn("kepler").map(({ placeId, label }) => ({
              id: placeId,
              worktreePath,
              label,
            }))
          ),
      }),
    },
    none: { env: {} },
  };
}

test("host contract conformance: the registry lists multiplexer hosts in detection order and every multiplexer host fills every operation", async () => {
  assert.deepEqual(
    HOSTS.map((host) => host.name),
    ["hc", "tmux", "kepler", "none"]
  );
  const noHostDeps = { env: {}, keplerReadable: async () => false, ...NO_TMUX };
  const listDeps = listPlaceDeps();
  for (const host of HOSTS) {
    for (const operation of HOST_CONTRACT_OPERATIONS) {
      assert.equal(typeof host[operation], "function", `${host.name} lacks ${operation}`);
    }
    assert.equal(typeof (await host.detect(noHostDeps)), "boolean", `${host.name} detect returns a boolean`);
    assert.equal(typeof (await host.usable(noHostDeps)), "boolean", `${host.name} usable returns a boolean`);
    for (const operation of ["detectReason", "installedReason"]) {
      const reason = await host[operation](noHostDeps);
      assert.ok(
        reason === null || typeof reason === "string",
        `${host.name} ${operation} returns a reason string or null`
      );
    }
    for (const operation of ["reachGuidance", "operateGuidance"]) {
      const guidance = await host[operation]({ spec: "1" });
      assert.equal(typeof guidance, "string", `${host.name} ${operation} returns a string`);
      assert.ok(guidance.trim() !== "", `${host.name} ${operation} is not empty`);
    }
    const lines = host.resultLine("launch-stage", { kind: "unknown", label: "chain #1: dev-flow" });
    assert.ok(lines === null || Array.isArray(lines), `${host.name} resultLine returns a line list`);
    const pause = host.pauseLines({
      kind: "grill",
      label: "chain #1: grill-with-spec",
      finding: "the finding",
      handoffPath: "/tmp/handoff.md",
      resumeCommand: "resume",
    });
    assert.ok(Array.isArray(pause), `${host.name} pauseLines returns a line list`);
    const reach = host.reachPlace({ placeId: "p1" });
    assert.ok(reach === null || typeof reach === "string", `${host.name} reaches a place with a command or nothing`);
    const places = await host.listPlaces({ worktreePath: WORKTREE_PATH, deps: listDeps[host.name] });
    assert.ok(Array.isArray(places), `${host.name} listPlaces returns an array`);
    const failed = await host.failedStages({
      spec: "1",
      worktreePath: WORKTREE_PATH,
      deps: listDeps[host.name],
    });
    assert.ok(failed === null || Array.isArray(failed), `${host.name} failedStages returns a list or null`);
    const env = host.placeEnv({ spec: "1", worktreePath: WORKTREE_PATH, env: {}, deps: listDeps[host.name] });
    assert.ok(env && typeof env === "object" && !Array.isArray(env), `${host.name} placeEnv returns an environment`);
    assert.equal(env.SKILLBOOK_HOST, host.name, `${host.name} placeEnv selects its host`);
  }
});

test("every multiplexer host carries one canonical placeId in its place records, not a duplicated terminalId", async () => {
  const listedPlaces = [
    { host: "hc", placeId: "p1" },
    { host: "tmux", placeId: "w1" },
    { host: "kepler", placeId: "p1" },
  ];
  const listDeps = listPlaceDeps({ places: listedPlaces });
  for (const { host: name, placeId } of listedPlaces) {
    const places = await hostByName(name).listPlaces({ worktreePath: WORKTREE_PATH, deps: listDeps[name] });
    assert.equal(places.length, 1, `${name} lists the chain place`);
    assert.equal(places[0].placeId, placeId, `${name} carries the place id in placeId`);
    assert.equal("terminalId" in places[0], false, `${name} carries no duplicated terminalId field`);
  }
  const dir = mkdtempSync(join(tmpdir(), "none-place-"));
  try {
    const place = await hostByName("none").openPlace({
      kind: "launch",
      label: CHAIN_LABEL,
      worktreePath: dir,
      deps: { env: {} },
    });
    assert.ok(place.placeId, "none carries the place id in placeId");
    assert.equal("terminalId" in place, false, "none carries no duplicated terminalId field");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("host-shared owns the SKILLBOOK_HOST variable name", async () => {
  const shared = await import("./host-shared.mjs");
  assert.equal(shared.HOST_ENV_VAR, "SKILLBOOK_HOST");
});

test("SKILLBOOK_HOST picks the multiplexer host and wins over detection", async () => {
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

test("automatic detection follows the multiplexer host order: live hc, tmux session, Kepler, tmux binary, none", async () => {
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

  // Inside a session with no tmux binary usable, the multiplexer host falls through.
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

test("resolveHost reports why a forced or detected multiplexer host was chosen", async () => {
  const forced = await resolveHost({ ...HC_LIVE });
  assert.equal(forced.host.name, "hc");
  assert.match(forced.reason, /forced by SKILLBOOK_HOST=hc/);

  const autoHc = await resolveHost({
    env: { HC_TERMINAL_ID: "t-host" },
    hcRunner: async () => ({ status: 0, stdout: "{}" }),
    keplerReadable: async () => true,
    ...TMUX_BIN,
  });
  assert.equal(autoHc.host.name, "hc");
  assert.match(autoHc.reason, /HC_TERMINAL_ID names a live hc terminal/);

  const autoTmuxSession = await resolveHost({
    env: { TMUX: INSIDE_TMUX },
    hcRunner: async () => {
      throw new Error("hc is not installed");
    },
    keplerReadable: async () => true,
    ...TMUX_BIN,
  });
  assert.equal(autoTmuxSession.host.name, "tmux");
  assert.match(autoTmuxSession.reason, /inside a tmux session/);

  const autoKepler = await resolveHost({
    env: {},
    hcRunner: async () => {
      throw new Error("hc is not installed");
    },
    keplerReadable: async () => true,
    ...TMUX_BIN,
  });
  assert.equal(autoKepler.host.name, "kepler");
  assert.match(autoKepler.reason, /Kepler.*readable/);

  const autoTmuxBinary = await resolveHost({
    env: {},
    hcRunner: async () => {
      throw new Error("hc is not installed");
    },
    keplerReadable: async () => false,
    ...TMUX_BIN,
  });
  assert.equal(autoTmuxBinary.host.name, "tmux");
  assert.match(autoTmuxBinary.reason, /binary is on PATH/);

  const autoNone = await resolveHost({
    env: {},
    hcRunner: async () => {
      throw new Error("hc is not installed");
    },
    keplerReadable: async () => false,
    ...NO_TMUX,
  });
  assert.equal(autoNone.host.name, "none");
  assert.match(autoNone.reason, /no multiplexer host matched/);

  const injected = await resolveHost({ host: { name: "stub" }, env: { SKILLBOOK_HOST: "none" } });
  assert.equal(injected.host.name, "stub");
  assert.match(injected.reason, /injected by the caller/);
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

test("deps.host injection wins over SKILLBOOK_HOST and detection; Kepler deps alone do not override detection", async () => {
  const injected = { name: "injected" };
  assert.equal(await chooseHost({ host: injected, env: { SKILLBOOK_HOST: "none" } }), injected);
  const explicitKepler = await chooseHost({
    env: { HC_TERMINAL_ID: "t-host" },
    hcRunner: async () => ({ status: 0, stdout: "{}" }),
    apiBase: "http://api.test",
    host: keplerHost,
  });
  assert.equal(explicitKepler.name, "kepler");
  const detected = await chooseHost({
    env: { HC_TERMINAL_ID: "t-host" },
    hcRunner: async () => ({ status: 0, stdout: "{}" }),
    apiBase: "http://api.test",
  });
  assert.equal(detected.name, "hc");
});

test("multiplexer hosts whose places have no name to free share the no-op freeFinishedPlaceName", async () => {
  const label = "chain #1: dev-flow";
  const none = hostByName("none");
  const kepler = hostByName("kepler");
  assert.equal(none.freeFinishedPlaceName({ label }), label);
  assert.equal(kepler.freeFinishedPlaceName({ label }), label);
  assert.equal(none.freeFinishedPlaceName, kepler.freeFinishedPlaceName);
});

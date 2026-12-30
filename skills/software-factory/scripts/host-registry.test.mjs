import { test } from "node:test";
import assert from "node:assert/strict";
import {
  HOSTS,
  HOST_CONTRACT_OPERATIONS,
  chooseHost,
} from "./host-registry.mjs";

const HC_LIVE = {
  env: { SKILLBOOK_HOST: "hc", HC_TERMINAL_ID: "t-host" },
  hcRunner: async () => ({ status: 0, stdout: JSON.stringify({ labels: {} }) }),
};
const HC_STALE = {
  env: { SKILLBOOK_HOST: "hc", HC_TERMINAL_ID: "t-gone" },
  hcRunner: async () => ({ status: 3, stdout: "", stderr: "not_found" }),
};

test("host contract conformance: the registry lists hosts in detection order and every host fills every operation", async () => {
  assert.deepEqual(
    HOSTS.map((host) => host.name),
    ["hc", "kepler", "none"]
  );
  const noHostDeps = { env: {}, keplerReadable: async () => false };
  for (const host of HOSTS) {
    for (const operation of HOST_CONTRACT_OPERATIONS) {
      assert.equal(typeof host[operation], "function", `${host.name} lacks ${operation}`);
    }
    assert.equal(typeof (await host.detect(noHostDeps)), "boolean", `${host.name} detect returns a boolean`);
    assert.equal(typeof (await host.usable(noHostDeps)), "boolean", `${host.name} usable returns a boolean`);
    const lines = host.resultLine("launch-stage", { path: "unknown", label: "chain #1: dev-flow" });
    assert.ok(lines === null || Array.isArray(lines), `${host.name} resultLine returns a line list`);
    const reach = host.reachPlace({ placeId: "p1", terminalId: "p1" });
    assert.ok(reach === null || typeof reach === "string", `${host.name} reaches a place with a command or nothing`);
  }
});

test("SKILLBOOK_HOST picks the host and wins over detection and injected Kepler seams", async () => {
  const hc = await chooseHost({
    ...HC_LIVE,
    keplerReadable: async () => true,
  });
  assert.equal(hc.name, "hc");

  const kepler = await chooseHost({
    env: { SKILLBOOK_HOST: "kepler", HC_TERMINAL_ID: "t-host" },
    hcRunner: HC_LIVE.hcRunner,
    keplerReadable: async () => true,
  });
  assert.equal(kepler.name, "kepler");

  const none = await chooseHost({
    ...HC_LIVE,
    keplerReadable: async () => true,
  });
  assert.equal(none.name, "hc");
  const forcedNone = await chooseHost({
    env: { ...HC_LIVE.env, SKILLBOOK_HOST: "none" },
    hcRunner: HC_LIVE.hcRunner,
    keplerReadable: async () => true,
    apiBase: "http://api.test",
  });
  assert.equal(forcedNone.name, "none");
});

test("an unknown or unusable SKILLBOOK_HOST is a hard error", async () => {
  await assert.rejects(
    () => chooseHost({ env: { SKILLBOOK_HOST: "no-such-host" } }),
    /unknown SKILLBOOK_HOST "no-such-host".*hc, kepler, none/
  );
  await assert.rejects(
    () => chooseHost({ ...HC_STALE, keplerReadable: async () => true }),
    /SKILLBOOK_HOST=hc is not usable/
  );
  await assert.rejects(
    () => chooseHost({ env: { SKILLBOOK_HOST: "kepler" }, keplerReadable: async () => false }),
    /SKILLBOOK_HOST=kepler is not usable/
  );
});

test("automatic detection keeps today's order: live hc, readable kepler, none", async () => {
  const live = await chooseHost({
    env: { HC_TERMINAL_ID: "t-host" },
    hcRunner: async () => ({ status: 0, stdout: "{}" }),
    keplerReadable: async () => true,
  });
  assert.equal(live.name, "hc");

  const stale = await chooseHost({
    env: { HC_TERMINAL_ID: "t-gone" },
    hcRunner: async () => ({ status: 3, stdout: "", stderr: "not_found" }),
    keplerReadable: async () => true,
  });
  assert.equal(stale.name, "kepler");

  const noHc = await chooseHost({
    env: {},
    keplerReadable: async () => true,
  });
  assert.equal(noHc.name, "kepler");

  const none = await chooseHost({
    env: { HC_TERMINAL_ID: "t-gone" },
    hcRunner: async () => {
      throw new Error("hc is not installed");
    },
    keplerReadable: async () => false,
  });
  assert.equal(none.name, "none");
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

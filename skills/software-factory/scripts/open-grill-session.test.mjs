import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AGENT_COMMANDS } from "./agent-commands.mjs";
import { DEFAULTS, providerAgent } from "./env-defaults.mjs";
import { buildPauseLines, grillPin, main, withRunPinContext } from "./open-grill-session.mjs";
import { failureLines, missingProviderError, NO_KEPLER_ADAPTER } from "./launch-stage.mjs";

// The grill's default pin, read from the defaults module — no pin literals.
const GRILL_DEFAULTS = DEFAULTS.stages.GRILL;
const DEFAULT_PROVIDER = DEFAULTS.stages.DEV_FLOW.model.split("/")[0];
const RECORDED_GRILL_PIN = {
  model: GRILL_DEFAULTS.model,
  effort: GRILL_DEFAULTS.effort,
  adapterId: AGENT_COMMANDS[providerAgent(DEFAULT_PROVIDER)].adapterId,
};
// Tests resolve pins hermetically: an explicit env, never the ambient one.
const NO_ENV = {};
/** A filled Provider slot: the grill's program comes from its Provider. */
const GRILL_ENV = { DEV_ENV_PROVIDER: DEFAULT_PROVIDER };
/** The one Agent with no Kepler adapter (ADR-0019): the manual pause route. */
const HERMES_ENV = { DEV_ENV_PROVIDER: "nousresearch/portal" };
const RE_ENTRY_PROMPT =
  "Re-enter the grill for spec #55: read skills/software-factory/grill-with-spec/SKILL.md and the review report at /r/review.md.";
const RE_ENTRY_PROMPT_WITH_RUN_PINS = withRunPinContext(RE_ENTRY_PROMPT, GRILL_ENV);

test("grillPin resolves the recorded default from the first filled slot", () => {
  assert.deepEqual(grillPin(GRILL_ENV), RECORDED_GRILL_PIN);
});

test("grillPin reads the grill stage's DEV_ENV_ overrides and ignores DEV_ENV_AGENT_GRILL", () => {
  assert.deepEqual(
    grillPin({
      ...GRILL_ENV,
      DEV_ENV_MODEL_GRILL: "anthropic/claude-opus-5",
      DEV_ENV_EFFORT_GRILL: "high",
      DEV_ENV_AGENT_GRILL: "codex",
    }),
    { model: "anthropic/claude-opus-5", effort: "high", adapterId: RECORDED_GRILL_PIN.adapterId }
  );
  assert.deepEqual(
    grillPin({
      ...GRILL_ENV,
      DEV_ENV_MODEL_GRILL: "  ",
      DEV_ENV_EFFORT_GRILL: "\t",
      DEV_ENV_AGENT_GRILL: " ",
    }),
    RECORDED_GRILL_PIN
  );
});

test("grillPin follows the Provider's Agent: an anthropic order opens claude-code", () => {
  assert.deepEqual(grillPin({ DEV_ENV_PROVIDER: "anthropic" }), {
    ...RECORDED_GRILL_PIN,
    adapterId: "claude-code",
  });
});

test("grillPin rejects an unsafe effort, an empty order and an Agent with no adapter", () => {
  assert.throws(() => grillPin({ ...GRILL_ENV, DEV_ENV_EFFORT_GRILL: "high; rm -rf" }), /shell-safe token/i);
  // The empty order throws the launch helper's one error, not a second copy.
  assert.throws(
    () => grillPin(NO_ENV),
    (error) => {
      assert.equal(error.message, missingProviderError("grill-with-spec").message);
      return true;
    }
  );
  // The no-adapter error names the slot's Provider and carries the code the
  // manual pause route reads.
  assert.throws(
    () => grillPin({ DEV_ENV_PROVIDER: "nousresearch/portal" }),
    (error) => {
      assert.equal(
        error.message,
        "hermes has no Kepler adapter — the grill cannot open a session on the nousresearch/portal Provider"
      );
      assert.equal(error.code, NO_KEPLER_ADAPTER);
      return true;
    }
  );
});

test("grill re-entry carries all allowlisted non-secret run pins and no credentials", () => {
  const prompt = withRunPinContext(RE_ENTRY_PROMPT, {
    DEV_ENV_PROVIDER: "anthropic",
    DEV_ENV_MODEL_DEV_FLOW: "anthropic/claude-opus-5",
    ANTHROPIC_API_KEY: "must-not-appear",
  });
  assert.ok(prompt.includes("env DEV_ENV_PROVIDER='anthropic'"));
  assert.ok(prompt.includes("DEV_ENV_MODEL_DEV_FLOW='anthropic/claude-opus-5'"));
  assert.ok(prompt.includes("DEV_ENV_EFFORT_DEV_FLOW=''"), "absent pins explicitly select defaults");
  assert.ok(!prompt.includes("DEV_ENV_AGENT_"), "no per-stage agent name is carried");
  assert.ok(!prompt.includes("ANTHROPIC_API_KEY"));
  assert.ok(!prompt.includes("must-not-appear"));
});

test("grill re-entry carries per-stage Provider names", () => {
  const prompt = withRunPinContext(RE_ENTRY_PROMPT, {
    DEV_ENV_PROVIDER_GRILL: "xai",
    DEV_ENV_PROVIDER_DEV_FLOW: "opencode-go",
  });
  assert.ok(prompt.includes("DEV_ENV_PROVIDER_GRILL='xai'"));
  assert.ok(prompt.includes("DEV_ENV_PROVIDER_DEV_FLOW='opencode-go'"));
});

test("the grill-session helper delegates to the shared runSessionHelper and resolves its pins from env-defaults", () => {
  const source = readFileSync(new URL("./open-grill-session.mjs", import.meta.url), "utf8");
  assert.match(source, /from\s+"\.\/launch-stage\.mjs"/);
  assert.match(source, /from\s+"\.\/env-defaults\.mjs"/);
  assert.match(source, /\bparseIdFlags\b/);
  assert.match(source, /\brunSessionHelper\b/); // the one shared route shell
  assert.match(source, /\brunSessionCli\b/); // the one shared CLI boot
  assert.match(source, /\bcreateLabeledSession\b/); // the route's create step
  assert.match(source, /\bgrillPin\b/); // the resolved pin, not a literal table
  assert.match(source, /\bbeforeSend\b/); // the grill's route-specific pin step
  assert.match(source, /\bbuildPauseLines\b/);
  assert.doesNotMatch(source, /\bGRILL_PIN\b/);
  assert.doesNotMatch(source, /\breachApi\b/); // the shared shell owns the reach step now
  assert.doesNotMatch(source, /\bisConnectionError\b/); // and the never-fallback guard
  assert.doesNotMatch(source, /\bresolveIds\b/);
  assert.doesNotMatch(source, /\breadKeplerApiBase\b/);
});

test("the grill helper does not re-export the no-adapter code", async () => {
  const grill = await import("./open-grill-session.mjs");
  assert.equal(Object.hasOwn(grill, "NO_KEPLER_ADAPTER"), false); // the launch helper owns the code
  const launch = await import("./launch-stage.mjs");
  assert.equal(launch.NO_KEPLER_ADAPTER, "NO_KEPLER_ADAPTER");
  // The route still catches that one code: a hermes grill carries it.
  let thrown;
  try {
    grill.grillPin(HERMES_ENV);
  } catch (error) {
    thrown = error;
  }
  assert.equal(thrown?.code, "NO_KEPLER_ADAPTER");
});

test("the full flow creates, renames, pins model and effort, and sends the prompt with run context", async () => {
  const { fetchImpl, calls } = mockAgentApi({ sessionId: "sess-new" });
  const lines = [];

  const result = await main(
    ["55", RE_ENTRY_PROMPT, "--repo-id", "r", "--worktree-id", "w", "--task-id", "t"],
    { env: GRILL_ENV, apiBase: "http://api.test", fetchImpl, worktreePath: "/work/tree", write: (line) => lines.push(line) }
  );

  assert.equal(result.path, "api");
  assert.equal(result.sessionId, "sess-new");
  assert.equal(result.label, "chain #55: grill-with-spec");
  assert.deepEqual(lines, ["open-grill-session: opened chain #55: grill-with-spec as Kepler session sess-new"]);

  assert.deepEqual(calls, [
    {
      url: "http://api.test/agent/sessions",
      method: "POST",
      body: {
        adapterId: RECORDED_GRILL_PIN.adapterId,
        worktreePath: "/work/tree",
        repoId: "r",
        worktreeId: "w",
        taskId: "t",
      },
    },
    {
      url: "http://api.test/agent/rename-session",
      method: "POST",
      body: { sessionId: "sess-new", name: "chain #55: grill-with-spec" },
    },
    {
      url: "http://api.test/agent/session-config-option",
      method: "POST",
      body: { sessionId: "sess-new", configId: "model", value: RECORDED_GRILL_PIN.model },
    },
    {
      url: "http://api.test/agent/session-config-option",
      method: "POST",
      body: { sessionId: "sess-new", configId: "effort", value: RECORDED_GRILL_PIN.effort },
    },
    {
      url: "http://api.test/agent/send-prompt",
      method: "POST",
      body: { sessionId: "sess-new", prompt: RE_ENTRY_PROMPT_WITH_RUN_PINS },
    },
  ]);
});

test("a DEV_ENV_-set environment creates the session with the resolved adapterId and config options", async () => {
  const env = {
    ...GRILL_ENV,
    DEV_ENV_MODEL_GRILL: "anthropic/claude-opus-5",
    DEV_ENV_EFFORT_GRILL: "high",
    DEV_ENV_AGENT_GRILL: "codex",
  };
  const { fetchImpl, calls } = mockAgentApi({ sessionId: "sess-env" });

  await main(["55", RE_ENTRY_PROMPT, "--repo-id", "r", "--worktree-id", "w", "--task-id", "t"], {
    env,
    apiBase: "http://api.test",
    fetchImpl,
    write: () => {},
  });

  const create = calls.find((call) => call.url.endsWith("/agent/sessions"));
  assert.equal(create.body.adapterId, RECORDED_GRILL_PIN.adapterId);
  const configs = calls
    .filter((call) => call.url.endsWith("/agent/session-config-option"))
    .map((call) => call.body);
  assert.deepEqual(configs, [
    { sessionId: "sess-env", configId: "model", value: "anthropic/claude-opus-5" },
    { sessionId: "sess-env", configId: "effort", value: "high" },
  ]);
});

test("with no id flags the create body reuses the chain-labeled anchor terminal's ids", async () => {
  const worktreePath = "/work/tree";
  const terminals = [
    { worktreePath, label: "Terminal 1", repoId: "plain", worktreeId: "plain", taskId: "plain" },
    {
      worktreePath,
      label: "chain #55: code-review-loop",
      repoId: "repo-chain",
      worktreeId: "worktree-chain",
      taskId: "task-chain",
    },
  ];
  const { fetchImpl, calls } = mockAgentApi({ terminals, sessionId: "sess-anchor" });

  const result = await main(["55", RE_ENTRY_PROMPT], {
    env: GRILL_ENV,
    apiBase: "http://api.test",
    fetchImpl,
    worktreePath,
    write: () => {},
  });

  assert.equal(result.path, "api");
  assert.equal(calls[0].url, "http://api.test/terminal/list");
  assert.equal(calls[0].method, "GET");
  const create = calls.find((call) => call.url.endsWith("/agent/sessions"));
  assert.deepEqual(create.body, {
    adapterId: RECORDED_GRILL_PIN.adapterId,
    worktreePath,
    repoId: "repo-chain",
    worktreeId: "worktree-chain",
    taskId: "task-chain",
  });
});

test("explicit id flags bootstrap a fresh run with no terminal/list call", async () => {
  const { fetchImpl, calls } = mockAgentApi({
    handlers: {
      list: () => {
        throw new Error("terminal/list must not be called with id flags");
      },
    },
  });

  await main(["55", RE_ENTRY_PROMPT, "--repo-id", "r", "--worktree-id", "w", "--task-id", "t"], {
    env: GRILL_ENV,
    apiBase: "http://api.test",
    fetchImpl,
    write: () => {},
  });

  assert.deepEqual(
    calls.map((call) => call.url),
    [
      "http://api.test/agent/sessions",
      "http://api.test/agent/rename-session",
      "http://api.test/agent/session-config-option",
      "http://api.test/agent/session-config-option",
      "http://api.test/agent/send-prompt",
    ]
  );
});

test("a partial id set is a hard usage error before any fetch", async () => {
  let fetched = false;
  await assert.rejects(
    main(["55", RE_ENTRY_PROMPT, "--repo-id", "r"], {
      env: GRILL_ENV,
      apiBase: "http://api.test",
      fetchImpl: async () => {
        fetched = true;
      },
      write: () => {},
    }),
    /--repo-id/
  );
  assert.equal(fetched, false);
});

test("an invalid spec argument is a hard error before any fetch", async () => {
  let fetched = false;
  await assert.rejects(
    main(["spec-55", RE_ENTRY_PROMPT], {
      env: GRILL_ENV,
      apiBase: "http://api.test",
      fetchImpl: async () => {
        fetched = true;
      },
      write: () => {},
    }),
    /spec/i
  );
  assert.equal(fetched, false);
});

test("an invalid grill pin fails before API discovery or the offline pause fallback", async () => {
  let fetched = false;
  await assert.rejects(
    main(["55", RE_ENTRY_PROMPT], {
      env: { DEV_ENV_PROVIDER: DEFAULT_PROVIDER, DEV_ENV_EFFORT_GRILL: "high; rm -rf" },
      apiBase: "http://127.0.0.1:1",
      fetchImpl: async () => {
        fetched = true;
        throw new Error("fetch failed");
      },
      write: () => {},
    }),
    /shell-safe token/i
  );
  assert.equal(fetched, false);
});

test("a hermes grill falls back to the manual pause before any fetch", async () => {
  const lines = [];
  let fetched = false;
  const result = await main(["55", RE_ENTRY_PROMPT], {
    env: HERMES_ENV,
    apiBase: "http://api.test",
    fetchImpl: async () => {
      fetched = true;
      throw new Error("fetch must not be called for a hermes grill");
    },
    write: (line) => lines.push(line),
  });

  assert.equal(fetched, false);
  assert.equal(result.path, "pause");
  assert.match(result.reason, /hermes has no Kepler adapter/);
  assert.deepEqual(
    lines,
    buildPauseLines({
      label: "chain #55: grill-with-spec",
      prompt: withRunPinContext(RE_ENTRY_PROMPT, HERMES_ENV),
      reason: result.reason,
    })
  );
  assert.match(lines[0], /hermes/);
  assert.equal(lines[2], withRunPinContext(RE_ENTRY_PROMPT, HERMES_ENV));
});

test("missing positional arguments are a hard usage error", async () => {
  await assert.rejects(main(["55"]), /usage/i);
  await assert.rejects(main([]), /usage/i);
});

test("a reachable API with no anchor and no flags is a hard error — no pause fallback", async () => {
  const { fetchImpl, calls } = mockAgentApi({ terminals: [] });
  await assert.rejects(
    main(["55", RE_ENTRY_PROMPT], {
      env: GRILL_ENV,
      apiBase: "http://api.test",
      fetchImpl,
      worktreePath: "/work/tree",
      write: () => {},
    }),
    /no terminal on/
  );
  assert.equal(calls.length, 1);
});

// --- connection-level fallback only ---

test("a connection-level failure resolving ids falls back to the pause and preserves error.message", async () => {
  const lines = [];
  const { fetchImpl, calls } = mockAgentApi({
    handlers: {
      list: () => {
        throw new Error("fetch failed: ECONNREFUSED");
      },
    },
  });

  const result = await main(["55", RE_ENTRY_PROMPT], {
    env: GRILL_ENV,
    apiBase: "http://127.0.0.1:1",
    fetchImpl,
    worktreePath: "/work/tree",
    write: (line) => lines.push(line),
  });

  assert.equal(result.path, "pause");
  assert.equal(result.reason, "fetch failed: ECONNREFUSED");
  assert.deepEqual(
    lines,
    buildPauseLines({ label: "chain #55: grill-with-spec", prompt: RE_ENTRY_PROMPT_WITH_RUN_PINS, reason: "fetch failed: ECONNREFUSED" })
  );
  assert.deepEqual(lines, [
    "open-grill-session: fetch failed: ECONNREFUSED — grill session not opened",
    "open-grill-session: chain #55: grill-with-spec paused. Re-enter with /grill-with-spec and this re-entry prompt:",
    RE_ENTRY_PROMPT_WITH_RUN_PINS,
  ]);
  assert.equal(calls.filter((call) => call.url.endsWith("/agent/sessions")).length, 0);
});

test("a connection-level failure creating the session falls back to the pause with the message", async () => {
  const lines = [];
  const { fetchImpl } = mockAgentApi({
    handlers: {
      sessions: () => {
        throw new Error("fetch failed: socket hang up");
      },
    },
  });

  const result = await main(["55", RE_ENTRY_PROMPT, "--repo-id", "r", "--worktree-id", "w", "--task-id", "t"], {
    env: GRILL_ENV,
    apiBase: "http://api.test",
    fetchImpl,
    write: (line) => lines.push(line),
  });

  assert.equal(result.path, "pause");
  assert.equal(result.reason, "fetch failed: socket hang up");
  assert.deepEqual(lines, [
    "open-grill-session: fetch failed: socket hang up — grill session not opened",
    "open-grill-session: chain #55: grill-with-spec paused. Re-enter with /grill-with-spec and this re-entry prompt:",
    RE_ENTRY_PROMPT_WITH_RUN_PINS,
  ]);
});

test("a missing Kepler data dir falls back to the pause with the read error's message", async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "open-grill-session-missing-"));
  const lines = [];
  try {
    const result = await main(["55", RE_ENTRY_PROMPT], {
      env: GRILL_ENV,
      dataDir,
      write: (line) => lines.push(line),
    });

    assert.equal(result.path, "pause");
    assert.match(result.reason, /ENOENT/);
    assert.match(lines[0], /ENOENT/);
    assert.match(lines[1], /paused\. Re-enter with \/grill-with-spec/);
    assert.equal(lines[2], RE_ENTRY_PROMPT_WITH_RUN_PINS);
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
  }
});

// --- non-connection failures are hard errors ---

test("an HTTP error creating the session is a hard error — no pause fallback", async () => {
  const lines = [];
  const { fetchImpl } = mockAgentApi({ handlers: { sessions: () => errorResponse(500) } });

  await assert.rejects(
    main(["55", RE_ENTRY_PROMPT, "--repo-id", "r", "--worktree-id", "w", "--task-id", "t"], {
      env: GRILL_ENV,
      apiBase: "http://api.test",
      fetchImpl,
      write: (line) => lines.push(line),
    }),
    /HTTP 500/
  );
  assert.deepEqual(lines, []);
});

test("a malformed create response is a hard error — no pause fallback", async () => {
  const { fetchImpl } = mockAgentApi({
    handlers: { sessions: () => ({ ok: true, status: 200, text: async () => "{not json" }) },
  });

  await assert.rejects(
    main(["55", RE_ENTRY_PROMPT, "--repo-id", "r", "--worktree-id", "w", "--task-id", "t"], {
      env: GRILL_ENV,
      apiBase: "http://api.test",
      fetchImpl,
      write: () => {},
    })
  );
});

test("a create response without a sessionId is a hard error", async () => {
  const { fetchImpl } = mockAgentApi({ handlers: { sessions: () => okResponse({}) } });

  await assert.rejects(
    main(["55", RE_ENTRY_PROMPT, "--repo-id", "r", "--worktree-id", "w", "--task-id", "t"], {
      env: GRILL_ENV,
      apiBase: "http://api.test",
      fetchImpl,
      write: () => {},
    }),
    /sessionId/
  );
});

test("a failure after the session exists is a hard error carrying the session id", async () => {
  const lines = [];
  const { fetchImpl } = mockAgentApi({
    sessionId: "sess-created",
    handlers: { rename: () => errorResponse(500) },
  });

  await assert.rejects(
    main(["55", RE_ENTRY_PROMPT, "--repo-id", "r", "--worktree-id", "w", "--task-id", "t"], {
      env: GRILL_ENV,
      apiBase: "http://api.test",
      fetchImpl,
      write: (line) => lines.push(line),
    }),
    (error) => {
      assert.match(error.message, /HTTP 500/);
      assert.equal(error.sessionId, "sess-created");
      return true;
    }
  );
  assert.deepEqual(lines, []);
  assert.deepEqual(failureLines("open-grill-session", { message: "HTTP 500", sessionId: "sess-created" }), [
    "open-grill-session: HTTP 500",
    "open-grill-session: session sess-created was already created — terminate it or reuse it",
  ]);
});

test("a connection-level failure after the session exists is still a hard error — never a silent fallback", async () => {
  const lines = [];
  const { fetchImpl } = mockAgentApi({
    sessionId: "sess-created",
    handlers: {
      send: () => {
        throw new Error("fetch failed: socket hang up");
      },
    },
  });

  await assert.rejects(
    main(["55", RE_ENTRY_PROMPT, "--repo-id", "r", "--worktree-id", "w", "--task-id", "t"], {
      env: GRILL_ENV,
      apiBase: "http://api.test",
      fetchImpl,
      write: (line) => lines.push(line),
    }),
    (error) => {
      assert.match(error.message, /socket hang up/);
      assert.equal(error.sessionId, "sess-created");
      return true;
    }
  );
  assert.deepEqual(lines, []);
  assert.deepEqual(failureLines("open-grill-session", { message: "fetch failed: socket hang up", sessionId: "sess-created" }), [
    "open-grill-session: fetch failed: socket hang up",
    "open-grill-session: session sess-created was already created — terminate it or reuse it",
  ]);
});

test("failureLines prints only the error when no session was created", () => {
  assert.deepEqual(failureLines("open-grill-session", { message: "fetch failed: ECONNREFUSED" }), [
    "open-grill-session: fetch failed: ECONNREFUSED",
  ]);
});

// --- helpers ---

function okResponse(value) {
  return { ok: true, status: 200, text: async () => (value === null ? "" : JSON.stringify(value)) };
}

function errorResponse(status) {
  return { ok: false, status, text: async () => "" };
}

function mockAgentApi({ terminals = [], sessionId = "sess-new", handlers = {} } = {}) {
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    const method = init.method ?? "GET";
    const call = { url, method, body: init.body ? JSON.parse(init.body) : undefined };
    calls.push(call);
    if (method === "GET" && url.endsWith("/terminal/list")) {
      return handlers.list ? handlers.list(call) : okResponse(terminals);
    }
    if (method === "POST" && url.endsWith("/agent/sessions")) {
      return handlers.sessions ? handlers.sessions(call) : okResponse({ sessionId });
    }
    if (method === "POST" && url.endsWith("/agent/rename-session")) {
      return handlers.rename ? handlers.rename(call) : okResponse(null);
    }
    if (method === "POST" && url.endsWith("/agent/session-config-option")) {
      return handlers.config ? handlers.config(call) : okResponse(null);
    }
    if (method === "POST" && url.endsWith("/agent/send-prompt")) {
      return handlers.send ? handlers.send(call) : okResponse(null);
    }
    throw new Error(`unexpected ${method} ${url}`);
  };
  return { fetchImpl, calls };
}

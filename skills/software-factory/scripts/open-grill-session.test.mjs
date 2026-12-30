import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { DEFAULTS, providerAgent } from "./env-defaults.mjs";
import { extractHandoffPath, failureLines } from "./host-shared.mjs";
import { STAGE_ENDING_ENV, hasStageEnding, stageEndingPath } from "./stage-ending.mjs";
import {
  KEPLER_ADAPTERS,
  NO_KEPLER_ADAPTER,
  grillPin,
  host as keplerHost,
  keplerAdapterId,
} from "./host-kepler.mjs";
import { missingProviderError, runPinEnvironment, shellQuote } from "./chain-wrapper.mjs";
import { buildPauseLines, extractGrillHandoffPath, main, withRunPinContext } from "./open-grill-session.mjs";

// The grill's default pin, read from the defaults module — no pin literals.
const GRILL_DEFAULTS = DEFAULTS.stages.GRILL;
const DEFAULT_PROVIDER = DEFAULTS.stages.DEV_FLOW.model.split("/")[0];
const RECORDED_GRILL_PIN = {
  model: GRILL_DEFAULTS.model,
  effort: GRILL_DEFAULTS.effort,
  adapterId: KEPLER_ADAPTERS[providerAgent(DEFAULT_PROVIDER)],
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

test("grill re-entry derives both forms of the pin context from one environment read", () => {
  const reads = new Map();
  const env = new Proxy(
    { DEV_ENV_PROVIDER: "anthropic" },
    {
      get(target, prop) {
        if (typeof prop === "string") reads.set(prop, (reads.get(prop) ?? 0) + 1);
        return target[prop];
      },
    }
  );
  withRunPinContext(RE_ENTRY_PROMPT, env);
  for (const name of Object.keys(runPinEnvironment({}))) {
    assert.equal(reads.get(name) ?? 0, 1, `${name} is read once`);
  }
});

test("the Kepler multiplexer host owns the adapter check and the grill pin's adapter", () => {
  assert.equal(NO_KEPLER_ADAPTER, "NO_KEPLER_ADAPTER");
  assert.equal(keplerAdapterId("pi", "unused"), "pi");
  let thrown;
  try {
    keplerAdapterId("hermes", "the grill cannot open a session");
  } catch (error) {
    thrown = error;
  }
  assert.equal(thrown?.code, NO_KEPLER_ADAPTER);
  assert.equal(thrown?.message, "hermes has no Kepler adapter — the grill cannot open a session");
  assert.equal(grillPin(GRILL_ENV).adapterId, RECORDED_GRILL_PIN.adapterId);
});

test("the full flow creates, renames, pins model and effort, and sends the prompt with run context", async () => {
  const { fetchImpl, calls } = mockAgentApi({ sessionId: "sess-new" });
  const lines = [];

  const result = await main(
    ["55", RE_ENTRY_PROMPT, "--repo-id", "r", "--worktree-id", "w", "--task-id", "t"],
    { env: GRILL_ENV, host: keplerHost, apiBase: "http://api.test", fetchImpl, worktreePath: "/work/tree", write: (line) => lines.push(line) }
  );

  assert.equal(result.kind, "api");
  assert.equal(result.placeId, "sess-new");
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
    host: keplerHost, apiBase: "http://api.test",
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
    host: keplerHost, apiBase: "http://api.test",
    fetchImpl,
    worktreePath,
    write: () => {},
  });

  assert.equal(result.kind, "api");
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
    host: keplerHost, apiBase: "http://api.test",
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
      host: keplerHost, apiBase: "http://api.test",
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
      host: keplerHost, apiBase: "http://api.test",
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
      host: keplerHost, apiBase: "http://127.0.0.1:1",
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
    host: keplerHost, apiBase: "http://api.test",
    fetchImpl: async () => {
      fetched = true;
      throw new Error("fetch must not be called for a hermes grill");
    },
    write: (line) => lines.push(line),
  });

  assert.equal(fetched, false);
  assert.equal(result.kind, "pause");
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
      host: keplerHost, apiBase: "http://api.test",
      fetchImpl,
      worktreePath: "/work/tree",
      write: () => {},
    }),
    /no terminal on/
  );
  assert.equal(calls.length, 1);
});

test("a fresh Kepler grill resolves ids from KEPLER_SESSION_ID with no anchor", async () => {
  const { fetchImpl, calls } = mockAgentApi({
    terminals: [],
    sessionsList: [
      {
        id: "sess-fresh",
        worktreePath: "/work/tree",
        repoId: "r",
        worktreeId: "w",
        taskId: "t",
      },
    ],
  });
  const result = await main(["55", RE_ENTRY_PROMPT], {
    env: { ...GRILL_ENV, KEPLER_SESSION_ID: "sess-fresh" },
    host: keplerHost, apiBase: "http://api.test",
    fetchImpl,
    worktreePath: "/work/tree",
    write: () => {},
  });
  assert.equal(result.kind, "api");
  assert.ok(calls.some((call) => call.method === "GET" && call.url.endsWith("/agent/sessions")));
  const create = calls.find((call) => call.method === "POST" && call.url.endsWith("/agent/sessions"));
  assert.deepEqual(
    { repoId: create.body.repoId, worktreeId: create.body.worktreeId, taskId: create.body.taskId },
    { repoId: "r", worktreeId: "w", taskId: "t" }
  );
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
    host: keplerHost, apiBase: "http://127.0.0.1:1",
    fetchImpl,
    worktreePath: "/work/tree",
    write: (line) => lines.push(line),
  });

  assert.equal(result.kind, "pause");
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
    host: keplerHost, apiBase: "http://api.test",
    fetchImpl,
    write: (line) => lines.push(line),
  });

  assert.equal(result.kind, "pause");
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
      host: keplerHost,
      dataDir,
      write: (line) => lines.push(line),
    });

    assert.equal(result.kind, "pause");
    assert.match(result.reason, /ENOENT/);
    assert.match(lines[0], /ENOENT/);
    assert.match(lines[1], /paused\. Re-enter with \/grill-with-spec/);
    assert.equal(lines[2], RE_ENTRY_PROMPT_WITH_RUN_PINS);
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
  }
});

// --- person pause on multiplexer hosts whose place nobody may be attached to ---

test("the shared handoff extractor reads the handoff doc path from a prompt", () => {
  assert.equal(
    extractHandoffPath("Re-enter: Read the handoff doc at /tmp/handoff-55.md and the review report."),
    "/tmp/handoff-55.md"
  );
  assert.equal(extractGrillHandoffPath("Re-enter: Read the handoff doc at /tmp/grill-55.md, then resume."), "/tmp/grill-55.md");
  assert.equal(extractHandoffPath("Re-enter: read the review report only."), null);
});

test("on the none multiplexer host the grill pause prints the finding, handoff path and exact resume command", async () => {
  const prompt =
    "Re-enter the grill for spec #55: read skills/software-factory/grill-with-spec/SKILL.md. Read the handoff doc at /tmp/handoff-55.md and the review report at /r/review.md.";
  const env = { ...GRILL_ENV, SKILLBOOK_HOST: "none" };
  const lines = [];
  const result = await main(["55", prompt], {
    env,
    worktreePath: "/work/tree",
    write: (line) => lines.push(line),
  });

  assert.equal(result.kind, "pause");
  assert.deepEqual(lines.slice(0, 5), [
    "open-grill-session: no multiplexer is hosting this conversation",
    "open-grill-session: paused chain #55: grill-with-spec for the person",
    "open-grill-session: finding:",
    prompt,
    "open-grill-session: handoff: /tmp/handoff-55.md",
  ]);
  assert.equal(lines[5], "open-grill-session: resume with this exact command:");
  const script = fileURLToPath(new URL("./open-grill-session.mjs", import.meta.url));
  const assignments = Object.entries(runPinEnvironment(env))
    .map(([name, value]) => `${name}=${shellQuote(value)}`)
    .join(" ");
  assert.equal(lines[6], `cd ${shellQuote("/work/tree")} && export ${assignments} && node ${shellQuote(script)} 55 ${shellQuote(prompt)}`);
  assert.equal(lines.length, 7);
});

test("on the none multiplexer host without a handoff doc the grill pause says so honestly", async () => {
  const lines = [];
  await main(["55", RE_ENTRY_PROMPT], {
    env: { ...GRILL_ENV, SKILLBOOK_HOST: "none" },
    worktreePath: "/work/tree",
    write: (line) => lines.push(line),
  });
  assert.ok(lines.includes("open-grill-session: handoff: none named in the re-entry prompt"));
});

test("the grill pause accepts an explicit --handoff override", async () => {
  const lines = [];
  await main(["55", RE_ENTRY_PROMPT, "--handoff", "/tmp/explicit-handoff.md"], {
    env: { ...GRILL_ENV, SKILLBOOK_HOST: "none" },
    worktreePath: "/work/tree",
    write: (line) => lines.push(line),
  });
  assert.ok(lines.includes("open-grill-session: handoff: /tmp/explicit-handoff.md"));
});

// --- the pause writes the launched attempt's stage ending record ---

function launchIdentityEnv(worktree, overrides = {}) {
  return {
    ...GRILL_ENV,
    [STAGE_ENDING_ENV.spec]: "55",
    [STAGE_ENDING_ENV.stage]: "code-review-loop",
    [STAGE_ENDING_ENV.attempt]: "pause-attempt",
    [STAGE_ENDING_ENV.worktree]: worktree,
    ...overrides,
  };
}

function assertPauseRecord(worktree) {
  assert.equal(
    hasStageEnding({ worktreePath: worktree, spec: "55", stage: "code-review-loop", attempt: "pause-attempt" }),
    true
  );
  assert.equal(
    hasStageEnding({ worktreePath: worktree, spec: "55", stage: "code-review-loop", attempt: "another-attempt" }),
    false
  );
  const record = JSON.parse(readFileSync(stageEndingPath(worktree, "55"), "utf8"));
  assert.equal(record.ending, "pause");
  assert.equal(record.spec, "55");
  assert.equal(record.stage, "code-review-loop");
  assert.equal(record.attempt, "pause-attempt");
}

test("the Kepler API grill pause writes the stage ending record for the launched attempt", async () => {
  const worktree = mkdtempSync(join(tmpdir(), "grill-ending-api-"));
  const { fetchImpl } = mockAgentApi({ sessionId: "sess-ending" });
  try {
    const result = await main(
      ["55", RE_ENTRY_PROMPT, "--repo-id", "r", "--worktree-id", "w", "--task-id", "t"],
      {
        env: launchIdentityEnv(worktree),
        host: keplerHost,
        apiBase: "http://api.test",
        fetchImpl,
        worktreePath: worktree,
        write: () => {},
      }
    );
    assert.equal(result.kind, "api");
    assertPauseRecord(worktree);
  } finally {
    rmSync(worktree, { recursive: true, force: true });
  }
});

test("the hc interactive place grill pause writes the stage ending record for the launched attempt", async () => {
  const worktree = mkdtempSync(join(tmpdir(), "grill-ending-hc-"));
  const hcRunner = async (argv) => {
    if (argv[0] === "get" && argv[1] === "t-host") {
      return { status: 0, stdout: JSON.stringify({ labels: { "herdr.space": "space-1" } }) };
    }
    if (argv[0] === "get") return { status: 3, stdout: "", stderr: "not_found" };
    if (argv[0] === "ls") return { status: 0, stdout: JSON.stringify({ terminals: [] }) };
    if (argv[0] === "run") return { status: 0, stdout: JSON.stringify({ address: "t-grill" }) };
    return { status: 0, stdout: "{}" };
  };
  try {
    const result = await main(["55", RE_ENTRY_PROMPT], {
      env: launchIdentityEnv(worktree, { SKILLBOOK_HOST: "hc", HC_TERMINAL_ID: "t-host" }),
      hcRunner,
      worktreePath: worktree,
      write: () => {},
    });
    assert.equal(result.kind, "place");
    assertPauseRecord(worktree);
  } finally {
    rmSync(worktree, { recursive: true, force: true });
  }
});

test("on the none multiplexer host the grill pause writes the stage ending record for the launched attempt", async () => {
  const worktree = mkdtempSync(join(tmpdir(), "grill-ending-none-"));
  try {
    const result = await main(["55", RE_ENTRY_PROMPT], {
      env: launchIdentityEnv(worktree, { SKILLBOOK_HOST: "none" }),
      worktreePath: worktree,
      write: () => {},
    });
    assert.equal(result.kind, "pause");
    assertPauseRecord(worktree);
  } finally {
    rmSync(worktree, { recursive: true, force: true });
  }
});

test("a grill pause outside a launched stage writes no stage ending record", async () => {
  const worktree = mkdtempSync(join(tmpdir(), "grill-ending-outside-"));
  try {
    const result = await main(["55", RE_ENTRY_PROMPT], {
      env: { ...GRILL_ENV, SKILLBOOK_HOST: "none" },
      worktreePath: worktree,
      write: () => {},
    });
    assert.equal(result.kind, "pause");
    assert.equal(existsSync(stageEndingPath(worktree, "55")), false);
  } finally {
    rmSync(worktree, { recursive: true, force: true });
  }
});

test("a hard error opening the grill pause writes no stage ending record", async () => {
  const worktree = mkdtempSync(join(tmpdir(), "grill-ending-error-"));
  const { fetchImpl } = mockAgentApi({ handlers: { sessions: () => errorResponse(500) } });
  try {
    await assert.rejects(
      main(["55", RE_ENTRY_PROMPT, "--repo-id", "r", "--worktree-id", "w", "--task-id", "t"], {
        env: launchIdentityEnv(worktree),
        host: keplerHost,
        apiBase: "http://api.test",
        fetchImpl,
        worktreePath: worktree,
        write: () => {},
      }),
      /HTTP 500/
    );
    assert.equal(existsSync(stageEndingPath(worktree, "55")), false);
  } finally {
    rmSync(worktree, { recursive: true, force: true });
  }
});

test("on hc the grill prints only its existing result line and no person pause", async () => {
  const lines = [];
  const hcRunner = async (argv) => {
    if (argv[0] === "get" && argv[1] === "t-host") {
      return { status: 0, stdout: JSON.stringify({ labels: { "herdr.space": "space-1" } }) };
    }
    if (argv[0] === "get") return { status: 3, stdout: "", stderr: "not_found" };
    if (argv[0] === "ls") return { status: 0, stdout: JSON.stringify({ terminals: [] }) };
    if (argv[0] === "run") return { status: 0, stdout: JSON.stringify({ address: "t-grill" }) };
    return { status: 0, stdout: "{}" };
  };
  const result = await main(["55", RE_ENTRY_PROMPT], {
    env: { ...GRILL_ENV, SKILLBOOK_HOST: "hc", HC_TERMINAL_ID: "t-host" },
    hcRunner,
    worktreePath: "/work/tree",
    write: (line) => lines.push(line),
  });
  assert.equal(result.kind, "place");
  assert.deepEqual(lines, ["open-grill-session: opened chain #55: grill-with-spec in hc terminal t-grill"]);
});

// --- non-connection failures are hard errors ---

test("an HTTP error creating the session is a hard error — no pause fallback", async () => {
  const lines = [];
  const { fetchImpl } = mockAgentApi({ handlers: { sessions: () => errorResponse(500) } });

  await assert.rejects(
    main(["55", RE_ENTRY_PROMPT, "--repo-id", "r", "--worktree-id", "w", "--task-id", "t"], {
      env: GRILL_ENV,
      host: keplerHost, apiBase: "http://api.test",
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
      host: keplerHost, apiBase: "http://api.test",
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
      host: keplerHost, apiBase: "http://api.test",
      fetchImpl,
      write: () => {},
    }),
    /sessionId/
  );
});

test("a failure after the session exists is a hard error carrying the place id", async () => {
  const lines = [];
  const { fetchImpl } = mockAgentApi({
    sessionId: "sess-created",
    handlers: { rename: () => errorResponse(500) },
  });

  await assert.rejects(
    main(["55", RE_ENTRY_PROMPT, "--repo-id", "r", "--worktree-id", "w", "--task-id", "t"], {
      env: GRILL_ENV,
      host: keplerHost, apiBase: "http://api.test",
      fetchImpl,
      write: (line) => lines.push(line),
    }),
    (error) => {
      assert.match(error.message, /HTTP 500/);
      assert.equal(error.placeId, "sess-created");
      return true;
    }
  );
  assert.deepEqual(lines, []);
  assert.deepEqual(failureLines("open-grill-session", { message: "HTTP 500", placeId: "sess-created" }), [
    "open-grill-session: HTTP 500",
    "open-grill-session: place sess-created was already created — terminate it or reuse it",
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
      host: keplerHost, apiBase: "http://api.test",
      fetchImpl,
      write: (line) => lines.push(line),
    }),
    (error) => {
      assert.match(error.message, /socket hang up/);
      assert.equal(error.placeId, "sess-created");
      return true;
    }
  );
  assert.deepEqual(lines, []);
  assert.deepEqual(failureLines("open-grill-session", { message: "fetch failed: socket hang up", placeId: "sess-created" }), [
    "open-grill-session: fetch failed: socket hang up",
    "open-grill-session: place sess-created was already created — terminate it or reuse it",
  ]);
});

test("failureLines prints only the error when no place was created", () => {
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

function mockAgentApi({ terminals = [], sessionsList = [], sessionId = "sess-new", handlers = {} } = {}) {
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    const method = init.method ?? "GET";
    const call = { url, method, body: init.body ? JSON.parse(init.body) : undefined };
    calls.push(call);
    if (method === "GET" && url.endsWith("/terminal/list")) {
      return handlers.list ? handlers.list(call) : okResponse(terminals);
    }
    if (method === "GET" && url.endsWith("/agent/sessions")) {
      return handlers.sessionsList ? handlers.sessionsList(call) : okResponse(sessionsList);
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

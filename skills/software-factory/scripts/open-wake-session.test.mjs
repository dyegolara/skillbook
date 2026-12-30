import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildWakePrompt, main, parseOutcomeFlag, wakeLabel } from "./open-wake-session.mjs";
import { KEPLER_ADAPTERS, host as keplerHost } from "./host-kepler.mjs";
import { failureLines } from "./host-shared.mjs";
import { DEFAULTS } from "./env-defaults.mjs";
import { CHAIN_OUTCOMES, GIVE_UP_ROUTES } from "./chain-wrapper.mjs";

// A realistic pinned resume command, expressed from the defaults module (the
// code-review-loop stage's resolved pin) — no pin literals.
const CODE_REVIEW_PIN = DEFAULTS.stages.CODE_REVIEW_LOOP;
const DEFAULT_PROVIDER = DEFAULTS.stages.DEV_FLOW.model.split("/")[0];
const RESUME_COMMAND = `opencode run --model ${CODE_REVIEW_PIN.model}#${CODE_REVIEW_PIN.effort} 'Re-run the code-review-loop stage for spec #55: read the review report at /r/review.md.'`;

// The retry wrapper's give-up codes as the CLI receives them (strings), read
// from the shared route map instead of projecting CHAIN_OUTCOMES by hand.
function giveUpCode(route) {
  const code = Object.keys(GIVE_UP_ROUTES).find((value) => GIVE_UP_ROUTES[value] === route);
  assert.ok(code, `no give-up route ${route}`);
  return code;
}

const SUCCESS = CHAIN_OUTCOMES.success;
const RETRIES_EXHAUSTED = giveUpCode("retriesExhausted");
const SLOT_STEP = giveUpCode("slotStep");
const ENDED_WITHOUT_HANDOFF = giveUpCode("endedWithoutHandoff");
const WAKE_IDS = ["--repo-id", "r", "--worktree-id", "w", "--task-id", "t"];

test("the wake label names the spec and the failed stage", () => {
  assert.equal(wakeLabel("55", "code-review-loop"), "chain #55: wake — code-review-loop");
  assert.equal(wakeLabel(7, "dev-flow"), "chain #7: wake — dev-flow");
  assert.throws(() => wakeLabel("not-a-number", "dev-flow"), /spec/i);
});

test("the wake prompt tells the walked-slots story on a slot-step give-up", () => {
  const prompt = buildWakePrompt({
    stage: "code-review-loop",
    spec: "55",
    resumeCommand: RESUME_COMMAND,
    route: "slotStep",
  });
  assert.equal(
    prompt,
    [
      "WAKE NOTICE — this session is a notice for the maintainer; do not run any command or tool.",
      "The chain parked: the code-review-loop stage gave up on spec #55 — the chain tried the filled Provider slots in order, and the last failure stopped it.",
      "The maintainer resumes it with this exact command:",
      "",
      RESUME_COMMAND,
    ].join("\n")
  );
});

test("the wake prompt tells the stayed story when the slot's retries exhausted", () => {
  const prompt = buildWakePrompt({
    stage: "code-review-loop",
    spec: "55",
    resumeCommand: RESUME_COMMAND,
    route: "retriesExhausted",
  });
  assert.equal(
    prompt,
    [
      "WAKE NOTICE — this session is a notice for the maintainer; do not run any command or tool.",
      "The chain parked: the code-review-loop stage gave up on spec #55 — its work had begun on the Provider it launched with, and its retries stopped it.",
      "The maintainer resumes it with this exact command:",
      "",
      RESUME_COMMAND,
    ].join("\n")
  );
});

test("the wake prompt tells the ended-without-handoff story when two exit 0 attempts left no record", () => {
  const prompt = buildWakePrompt({
    stage: "code-review-loop",
    spec: "55",
    resumeCommand: RESUME_COMMAND,
    route: "endedWithoutHandoff",
  });
  assert.equal(
    prompt,
    [
      "WAKE NOTICE — this session is a notice for the maintainer; do not run any command or tool.",
      "The chain parked: the code-review-loop stage gave up on spec #55 — it ended without a handoff twice on the Provider it launched with.",
      "The maintainer resumes it with this exact command:",
      "",
      RESUME_COMMAND,
    ].join("\n")
  );
});

test("the outcome flag narrows a give-up code to its route, numeric or string", () => {
  assert.equal(parseOutcomeFlag(["--outcome", SLOT_STEP]), "slotStep");
  assert.equal(parseOutcomeFlag(["--outcome", CHAIN_OUTCOMES.slotStep]), "slotStep");
  assert.equal(parseOutcomeFlag(["--outcome", RETRIES_EXHAUSTED]), "retriesExhausted");
  assert.equal(parseOutcomeFlag(["--outcome", CHAIN_OUTCOMES.retriesExhausted]), "retriesExhausted");
  assert.equal(parseOutcomeFlag(["--outcome", ENDED_WITHOUT_HANDOFF]), "endedWithoutHandoff");
  assert.equal(parseOutcomeFlag(["--outcome", CHAIN_OUTCOMES.endedWithoutHandoff]), "endedWithoutHandoff");
});

test("the outcome flag rejects any outcome that is not a give-up, naming the value", () => {
  for (const outcome of [SUCCESS, "0", "9", "success"]) {
    assert.throws(
      () => parseOutcomeFlag(["--outcome", outcome]),
      new RegExp(`unknown outcome "${outcome}"`)
    );
  }
});

test("the full flow creates, renames, and sends the wake prompt verbatim", async () => {
  const { fetchImpl, calls } = mockAgentApi({ sessionId: "sess-wake" });
  const lines = [];

  const result = await main(
    ["code-review-loop", "55", RESUME_COMMAND, "--agent", "pi", "--outcome", SLOT_STEP, "--repo-id", "r", "--worktree-id", "w", "--task-id", "t"],
    { host: keplerHost, apiBase: "http://api.test", fetchImpl, worktreePath: "/work/tree", write: (line) => lines.push(line) }
  );

  assert.equal(result.kind, "api");
  assert.equal(result.placeId, "sess-wake");
  assert.equal(result.label, "chain #55: wake — code-review-loop");
  assert.deepEqual(lines, ["open-wake-session: woke chain #55: wake — code-review-loop as Kepler session sess-wake"]);

  assert.deepEqual(calls, [
    {
      url: "http://api.test/agent/sessions",
      method: "POST",
      body: {
        adapterId: KEPLER_ADAPTERS.pi,
        worktreePath: "/work/tree",
        repoId: "r",
        worktreeId: "w",
        taskId: "t",
      },
    },
    {
      url: "http://api.test/agent/rename-session",
      method: "POST",
      body: { sessionId: "sess-wake", name: "chain #55: wake — code-review-loop" },
    },
    {
      url: "http://api.test/agent/send-prompt",
      method: "POST",
      body: {
        sessionId: "sess-wake",
        prompt: buildWakePrompt({
          stage: "code-review-loop",
          spec: "55",
          resumeCommand: RESUME_COMMAND,
          route: "slotStep",
        }),
      },
    },
  ]);
});

test("the full flow sends the stayed sentence on a retries-exhausted wake", async () => {
  const { fetchImpl, calls } = mockAgentApi({ sessionId: "sess-stayed" });
  await main(
    ["dev-flow", "55", RESUME_COMMAND, "--agent", "pi", "--outcome", RETRIES_EXHAUSTED, ...WAKE_IDS],
    { host: keplerHost, apiBase: "http://api.test", fetchImpl, write: () => {} }
  );
  const send = calls.find((call) => call.url.endsWith("/agent/send-prompt"));
  assert.equal(
    send.body.prompt,
    buildWakePrompt({ stage: "dev-flow", spec: "55", resumeCommand: RESUME_COMMAND, route: "retriesExhausted" })
  );
  assert.match(send.body.prompt, /its work had begun on the Provider it launched with, and its retries stopped it/);
});

test("a missing --outcome is a hard usage error before any fetch", async () => {
  let fetched = false;
  await assert.rejects(
    main(["dev-flow", "55", RESUME_COMMAND, "--agent", "pi"], {
      host: keplerHost, apiBase: "http://api.test",
      fetchImpl: async () => {
        fetched = true;
      },
      write: () => {},
    }),
    /--outcome/
  );
  assert.equal(fetched, false);
});

test("a missing --outcome value is a hard usage error before any fetch", async () => {
  let fetched = false;
  await assert.rejects(
    main(["dev-flow", "55", RESUME_COMMAND, "--agent", "pi", "--outcome"], {
      host: keplerHost, apiBase: "http://api.test",
      fetchImpl: async () => {
        fetched = true;
      },
      write: () => {},
    }),
    /missing value for --outcome/
  );
  assert.equal(fetched, false);
});

test("an unknown or success outcome is a hard error naming the value before any fetch", async () => {
  for (const outcome of [SUCCESS, "0", "9", "success", ""]) {
    let fetched = false;
    await assert.rejects(
      main(["dev-flow", "55", RESUME_COMMAND, "--agent", "pi", "--outcome", outcome, ...WAKE_IDS], {
        host: keplerHost, apiBase: "http://api.test",
        fetchImpl: async () => {
          fetched = true;
        },
        write: () => {},
      }),
      (error) => {
        assert.ok(error.message.includes(`unknown outcome "${outcome}"`), error.message);
        return true;
      }
    );
    assert.equal(fetched, false);
  }
});

test("an unknown stage — including the grill stage — is a hard error before any fetch", async () => {
  for (const stage of ["grill-with-spec", "grill"]) {
    let fetched = false;
    await assert.rejects(
      main([stage, "55", RESUME_COMMAND, "--agent", "pi", "--outcome", SLOT_STEP], {
        host: keplerHost, apiBase: "http://api.test",
        fetchImpl: async () => {
          fetched = true;
        },
        write: () => {},
      }),
      /unknown stage/i
    );
    assert.equal(fetched, false);
  }
});

test("an invalid spec argument is a hard error before any fetch", async () => {
  let fetched = false;
  await assert.rejects(
    main(["dev-flow", "spec-55", RESUME_COMMAND, "--agent", "pi", "--outcome", SLOT_STEP], {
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

test("a partial id set is a hard usage error before any fetch", async () => {
  let fetched = false;
  await assert.rejects(
    main(["dev-flow", "55", RESUME_COMMAND, "--agent", "pi", "--outcome", SLOT_STEP, "--repo-id", "r"], {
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

test("missing positional arguments are a hard usage error", async () => {
  await assert.rejects(main(["dev-flow", "55"]), /usage/i);
  await assert.rejects(main(["dev-flow"]), /usage/i);
  await assert.rejects(main([]), /usage/i);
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

  const result = await main(["dev-flow", "55", RESUME_COMMAND, "--agent", "pi", "--outcome", SLOT_STEP], {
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
    adapterId: KEPLER_ADAPTERS.pi,
    worktreePath,
    repoId: "repo-chain",
    worktreeId: "worktree-chain",
    taskId: "task-chain",
  });
});

test("the session create names the adapter of the --agent the wrapper hands the wake", async () => {
  const { fetchImpl, calls } = mockAgentApi({ sessionId: "sess-pi" });
  await main(
    ["dev-flow", "55", RESUME_COMMAND, "--agent", "pi", "--outcome", SLOT_STEP, "--repo-id", "r", "--worktree-id", "w", "--task-id", "t"],
    {
      env: {},
      host: keplerHost, apiBase: "http://api.test",
      fetchImpl,
      write: () => {},
    }
  );
  const create = calls.find((call) => call.url.endsWith("/agent/sessions"));
  assert.equal(create.body.adapterId, KEPLER_ADAPTERS.pi);
  assert.equal(create.body.model, undefined);
  assert.equal(create.body.effort, undefined);
  assert.equal(calls.some((call) => call.url.endsWith("/agent/session-config-option")), false);
});

for (const agent of ["codex", "claude-code", "grok-build", "opencode", "copilot"]) {
  test(`--agent ${agent} names the ${agent} adapter and no model or effort`, async () => {
    const { fetchImpl, calls } = mockAgentApi({ sessionId: "sess-agent" });
    await main(
      ["dev-flow", "55", RESUME_COMMAND, "--agent", agent, "--outcome", SLOT_STEP, "--repo-id", "r", "--worktree-id", "w", "--task-id", "t"],
      {
        env: {},
        host: keplerHost, apiBase: "http://api.test",
        fetchImpl,
        write: () => {},
      }
    );
    const create = calls.find((call) => call.url.endsWith("/agent/sessions"));
    assert.equal(create.body.adapterId, KEPLER_ADAPTERS[agent]);
    assert.equal(create.body.model, undefined);
    assert.equal(create.body.effort, undefined);
    assert.equal(calls.some((call) => call.url.endsWith("/agent/session-config-option")), false);
  });
}

test("hermes has no Kepler adapter: the wake fails before any session, naming hermes", async () => {
  let fetched = false;
  await assert.rejects(
    main(
      ["dev-flow", "55", RESUME_COMMAND, "--agent", "hermes", "--outcome", SLOT_STEP, "--repo-id", "r", "--worktree-id", "w", "--task-id", "t"],
      {
        host: keplerHost, apiBase: "http://api.test",
        fetchImpl: async () => {
          fetched = true;
        },
        write: () => {},
      }
    ),
    /hermes has no Kepler adapter/
  );
  assert.equal(fetched, false);
});

test("an unknown agent fails before any fetch, naming the agent", async () => {
  let fetched = false;
  await assert.rejects(
    main(
      ["dev-flow", "55", RESUME_COMMAND, "--agent", "gemini", "--outcome", SLOT_STEP, "--repo-id", "r", "--worktree-id", "w", "--task-id", "t"],
      {
        host: keplerHost, apiBase: "http://api.test",
        fetchImpl: async () => {
          fetched = true;
        },
        write: () => {},
      }
    ),
    { message: 'unknown agent "gemini" — the wake needs the Agent of the slot that gave up' }
  );
  assert.equal(fetched, false);
});

test("a missing --agent is a hard usage error before any fetch", async () => {
  let fetched = false;
  await assert.rejects(
    main(["dev-flow", "55", RESUME_COMMAND, "--outcome", SLOT_STEP], {
      host: keplerHost, apiBase: "http://api.test",
      fetchImpl: async () => {
        fetched = true;
      },
      write: () => {},
    }),
    /--agent/
  );
  assert.equal(fetched, false);
});

test("explicit id flags bootstrap a fresh run with no terminal/list call", async () => {
  const { fetchImpl, calls } = mockAgentApi({
    handlers: {
      list: () => {
        throw new Error("terminal/list must not be called with id flags");
      },
    },
  });

  await main(["dev-flow", "55", RESUME_COMMAND, "--agent", "pi", "--outcome", SLOT_STEP, "--repo-id", "r", "--worktree-id", "w", "--task-id", "t"], {
    host: keplerHost, apiBase: "http://api.test",
    fetchImpl,
    write: () => {},
  });

  assert.deepEqual(
    calls.map((call) => call.url),
    [
      "http://api.test/agent/sessions",
      "http://api.test/agent/rename-session",
      "http://api.test/agent/send-prompt",
    ]
  );
});

test("a reachable API with no anchor and no flags is a hard error — no fallback", async () => {
  const { fetchImpl, calls } = mockAgentApi({ terminals: [] });
  await assert.rejects(
    main(["dev-flow", "55", RESUME_COMMAND, "--agent", "pi", "--outcome", SLOT_STEP], { host: keplerHost, apiBase: "http://api.test", fetchImpl, worktreePath: "/work/tree", write: () => {} }),
    /no terminal on/
  );
  assert.equal(calls.length, 1);
});

test("a fresh Kepler wake resolves ids from KEPLER_SESSION_ID with no anchor", async () => {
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
  const result = await main(
    ["dev-flow", "55", RESUME_COMMAND, "--agent", "pi", "--outcome", SLOT_STEP],
    {
      env: { KEPLER_SESSION_ID: "sess-fresh" },
      host: keplerHost, apiBase: "http://api.test",
      fetchImpl,
      worktreePath: "/work/tree",
      write: () => {},
    }
  );
  assert.equal(result.kind, "api");
  assert.ok(calls.some((call) => call.method === "GET" && call.url.endsWith("/agent/sessions")));
  const create = calls.find((call) => call.method === "POST" && call.url.endsWith("/agent/sessions"));
  assert.deepEqual(
    { repoId: create.body.repoId, worktreeId: create.body.worktreeId, taskId: create.body.taskId },
    { repoId: "r", worktreeId: "w", taskId: "t" }
  );
});

// --- non-connection failures are hard errors ---

test("an HTTP error creating the session is a hard error — no fallback", async () => {
  const lines = [];
  const { fetchImpl } = mockAgentApi({ handlers: { sessions: () => errorResponse(500) } });

  await assert.rejects(
    main(["dev-flow", "55", RESUME_COMMAND, "--agent", "pi", "--outcome", SLOT_STEP, "--repo-id", "r", "--worktree-id", "w", "--task-id", "t"], {
      host: keplerHost, apiBase: "http://api.test",
      fetchImpl,
      write: (line) => lines.push(line),
    }),
    /HTTP 500/
  );
  assert.deepEqual(lines, []);
});

test("a malformed create response is a hard error — no fallback", async () => {
  const { fetchImpl } = mockAgentApi({
    handlers: { sessions: () => ({ ok: true, status: 200, text: async () => "{not json" }) },
  });

  await assert.rejects(
    main(["dev-flow", "55", RESUME_COMMAND, "--agent", "pi", "--outcome", SLOT_STEP, "--repo-id", "r", "--worktree-id", "w", "--task-id", "t"], {
      host: keplerHost, apiBase: "http://api.test",
      fetchImpl,
      write: () => {},
    })
  );
});

test("a create response without a sessionId is a hard error", async () => {
  const { fetchImpl } = mockAgentApi({ handlers: { sessions: () => okResponse({}) } });

  await assert.rejects(
    main(["dev-flow", "55", RESUME_COMMAND, "--agent", "pi", "--outcome", SLOT_STEP, "--repo-id", "r", "--worktree-id", "w", "--task-id", "t"], {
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
    main(["dev-flow", "55", RESUME_COMMAND, "--agent", "pi", "--outcome", SLOT_STEP, "--repo-id", "r", "--worktree-id", "w", "--task-id", "t"], {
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
  assert.deepEqual(failureLines("open-wake-session", { message: "HTTP 500", placeId: "sess-created" }), [
    "open-wake-session: HTTP 500",
    "open-wake-session: place sess-created was already created — terminate it or reuse it",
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
    main(["dev-flow", "55", RESUME_COMMAND, "--agent", "pi", "--outcome", SLOT_STEP, "--repo-id", "r", "--worktree-id", "w", "--task-id", "t"], {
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
  assert.deepEqual(failureLines("open-wake-session", { message: "fetch failed: socket hang up", placeId: "sess-created" }), [
    "open-wake-session: fetch failed: socket hang up",
    "open-wake-session: place sess-created was already created — terminate it or reuse it",
  ]);
});

// --- person pause on multiplexer hosts whose place nobody may be attached to ---

test("on the none multiplexer host the wake pause prints the failure, handoff path and exact resume command", async () => {
  const resumeCommand = `opencode run --model ${CODE_REVIEW_PIN.model}#${CODE_REVIEW_PIN.effort} 'Re-run the code-review-loop stage for spec #55: Read the handoff doc at /tmp/handoff-wake-55.md and the review report at /r/review.md.'`;
  const lines = [];
  const result = await main(
    ["code-review-loop", "55", resumeCommand, "--agent", "pi", "--outcome", SLOT_STEP],
    { env: { SKILLBOOK_HOST: "none" }, worktreePath: "/work/tree", write: (line) => lines.push(line) }
  );

  assert.equal(result.kind, "fallback");
  assert.equal(result.resumeCommand, resumeCommand);
  assert.deepEqual(lines, [
    "open-wake-session: no multiplexer is hosting this conversation",
    "open-wake-session: paused chain #55: wake — code-review-loop for the person",
    "open-wake-session: failure:",
    "The chain parked: the code-review-loop stage gave up on spec #55 — the chain tried the filled Provider slots in order, and the last failure stopped it.",
    "open-wake-session: handoff: /tmp/handoff-wake-55.md",
    "open-wake-session: resume with this exact command:",
    resumeCommand,
  ]);
});

test("on the none multiplexer host a stayed give-up names the stayed failure sentence", async () => {
  const lines = [];
  await main(
    ["dev-flow", "55", RESUME_COMMAND, "--agent", "pi", "--outcome", RETRIES_EXHAUSTED],
    { env: { SKILLBOOK_HOST: "none" }, write: (line) => lines.push(line) }
  );
  assert.ok(
    lines.includes(
      "The chain parked: the dev-flow stage gave up on spec #55 — its work had begun on the Provider it launched with, and its retries stopped it."
    )
  );
});

test("on the none multiplexer host without a handoff doc the wake pause says so honestly", async () => {
  const lines = [];
  await main(
    ["code-review-loop", "55", RESUME_COMMAND, "--agent", "pi", "--outcome", SLOT_STEP],
    { env: { SKILLBOOK_HOST: "none" }, write: (line) => lines.push(line) }
  );
  assert.ok(lines.includes("open-wake-session: handoff: none named in the resume command"));
});

test("the wake pause accepts an explicit --handoff override", async () => {
  const lines = [];
  await main(
    ["code-review-loop", "55", RESUME_COMMAND, "--agent", "pi", "--outcome", SLOT_STEP, "--handoff", "/tmp/explicit-handoff.md"],
    { env: { SKILLBOOK_HOST: "none" }, write: (line) => lines.push(line) }
  );
  assert.ok(lines.includes("open-wake-session: handoff: /tmp/explicit-handoff.md"));
});

test("on hc the wake prints no new person pause and keeps its empty output", async () => {
  const lines = [];
  const hcRunner = async (argv) => {
    if (argv[0] === "get" && argv[1] === "t-host") {
      return { status: 0, stdout: JSON.stringify({ labels: { "herdr.space": "space-1" } }) };
    }
    if (argv[0] === "get") return { status: 3, stdout: "", stderr: "not_found" };
    if (argv[0] === "ls") return { status: 0, stdout: JSON.stringify({ terminals: [] }) };
    if (argv[0] === "run") return { status: 0, stdout: JSON.stringify({ address: "t-wake" }) };
    return { status: 0, stdout: "{}" };
  };
  const result = await main(
    ["code-review-loop", "55", RESUME_COMMAND, "--agent", "pi", "--outcome", SLOT_STEP],
    {
      env: { SKILLBOOK_HOST: "hc", HC_TERMINAL_ID: "t-host" },
      hcRunner,
      worktreePath: "/work/tree",
      write: (line) => lines.push(line),
    }
  );
  assert.equal(result.kind, "place");
  assert.deepEqual(lines, []);
});

// --- connection-level fallback only ---

test("a connection-level failure resolving ids falls back and prints the resume command", async () => {
  const lines = [];
  const { fetchImpl, calls } = mockAgentApi({
    handlers: {
      list: () => {
        throw new Error("fetch failed: ECONNREFUSED");
      },
    },
  });

  const result = await main(["dev-flow", "55", RESUME_COMMAND, "--agent", "pi", "--outcome", SLOT_STEP], {
    host: keplerHost, apiBase: "http://127.0.0.1:1",
    fetchImpl,
    worktreePath: "/work/tree",
    write: (line) => lines.push(line),
  });

  assert.equal(result.kind, "fallback");
  assert.equal(result.reason, "fetch failed: ECONNREFUSED");
  assert.equal(result.resumeCommand, RESUME_COMMAND);
  assert.deepEqual(lines, [
    "open-wake-session: fetch failed: ECONNREFUSED — wake session not opened",
    "open-wake-session: resume the chain with this exact command:",
    RESUME_COMMAND,
  ]);
  assert.equal(calls.filter((call) => call.url.endsWith("/agent/sessions")).length, 0);
});

test("a connection-level failure creating the session falls back with the message and the resume command", async () => {
  const lines = [];
  const { fetchImpl } = mockAgentApi({
    handlers: {
      sessions: () => {
        throw new Error("fetch failed: socket hang up");
      },
    },
  });

  const result = await main(["dev-flow", "55", RESUME_COMMAND, "--agent", "pi", "--outcome", SLOT_STEP, "--repo-id", "r", "--worktree-id", "w", "--task-id", "t"], {
    host: keplerHost, apiBase: "http://api.test",
    fetchImpl,
    write: (line) => lines.push(line),
  });

  assert.equal(result.kind, "fallback");
  assert.equal(result.reason, "fetch failed: socket hang up");
  assert.deepEqual(lines, [
    "open-wake-session: fetch failed: socket hang up — wake session not opened",
    "open-wake-session: resume the chain with this exact command:",
    RESUME_COMMAND,
  ]);
});

test("a missing Kepler data dir falls back with the read error's message and the resume command", async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "open-wake-session-missing-"));
  const lines = [];
  try {
    const result = await main(["dev-flow", "55", RESUME_COMMAND, "--agent", "pi", "--outcome", SLOT_STEP], {
      host: keplerHost,
      dataDir,
      write: (line) => lines.push(line),
    });

    assert.equal(result.kind, "fallback");
    assert.match(result.reason, /ENOENT/);
    assert.match(lines[0], /ENOENT/);
    assert.equal(lines[1], "open-wake-session: resume the chain with this exact command:");
    assert.equal(lines[2], RESUME_COMMAND);
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test("failureLines prints only the error when no place was created", () => {
  assert.deepEqual(failureLines("open-wake-session", { message: "fetch failed: ECONNREFUSED" }), [
    "open-wake-session: fetch failed: ECONNREFUSED",
  ]);
});

// --- helpers ---

function okResponse(value) {
  return { ok: true, status: 200, text: async () => (value === null ? "" : JSON.stringify(value)) };
}

function errorResponse(status) {
  return { ok: false, status, text: async () => "" };
}

function mockAgentApi({ terminals = [], sessionsList = [], sessionId = "sess-wake", handlers = {} } = {}) {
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
    if (method === "POST" && url.endsWith("/agent/send-prompt")) {
      return handlers.send ? handlers.send(call) : okResponse(null);
    }
    throw new Error(`unexpected ${method} ${url}`);
  };
  return { fetchImpl, calls };
}

import test from "node:test";
import assert from "node:assert/strict";
import { AGENTS } from "./agent-commands.mjs";
import { USAGE_LIMIT_PATTERNS, classifyUsageLimit, computeUsageLimitWaitSeconds } from "./usage-limit.mjs";

const FIXTURES = {
  pi: "HTTP 429 rate limit exceeded — retry after 120",
  opencode: "HTTP 402 payment required",
  codex: "rate limit hit HTTP 429 reset 2026-06-01T12:00:00Z",
  "claude-code": "You've hit your 5-hour limit · resets 12:10am (UTC)",
  "grok-build": "Your prepaid balance is used up",
  copilot: "usage limit HTTP 429 retry-after: 60",
  hermes: "HTTP 429 rate limit — reset 2026-06-01T12:00:00Z",
};

test("every agent has a usage-limit pattern row", () => {
  for (const agent of AGENTS) {
    assert.ok(USAGE_LIMIT_PATTERNS[agent], agent);
  }
});

test("one fixture per agent classifies as a usage limit", () => {
  for (const agent of AGENTS) {
    const output = FIXTURES[agent];
    assert.ok(output, agent);
    const match = classifyUsageLimit(agent, output);
    assert.equal(match.limit, true, agent);
  }
});

test("claude-code weekly limit text classifies with a reset time", () => {
  const output = "You've hit your weekly limit · resets 2026-06-02T00:00:00Z";
  const match = classifyUsageLimit("claude-code", output, new Date("2026-06-01T00:00:00Z"));
  assert.equal(match.limit, true);
  assert.ok(match.resetIso);
});

test("bare 402 or 429 substrings alone do not classify", () => {
  assert.equal(classifyUsageLimit("opencode", "order 1402 shipped").limit, false);
  assert.equal(classifyUsageLimit("pi", "line 429 in file").limit, false);
  assert.equal(classifyUsageLimit("codex", "error code 4299").limit, false);
});

test("computeUsageLimitWaitSeconds caps and pads reset", () => {
  const nowMs = Date.parse("2026-01-01T00:00:00Z");
  const resetIso = "2026-01-01T01:00:00Z";
  const seconds = computeUsageLimitWaitSeconds({ resetIso, nowMs, waitedSeconds: 0 });
  assert.equal(seconds, 120 + 3600);
});

test("a past reset still yields a short retry when cap remains", () => {
  const nowMs = Date.parse("2026-06-02T00:00:00Z");
  const resetIso = "2026-06-01T00:00:00Z";
  const seconds = computeUsageLimitWaitSeconds({ resetIso, nowMs, waitedSeconds: 0 });
  assert.equal(seconds, 1);
});

test("a past reset after an earlier wait waits 30 minutes, or what is left of the cap", () => {
  const nowMs = Date.parse("2026-06-02T00:00:00Z");
  const resetIso = "2026-06-01T00:00:00Z";
  assert.equal(computeUsageLimitWaitSeconds({ resetIso, nowMs, waitedSeconds: 1 }), 30 * 60);
  assert.equal(computeUsageLimitWaitSeconds({ resetIso, nowMs, waitedSeconds: 6 * 60 * 60 - 100 }), 100);
  assert.equal(computeUsageLimitWaitSeconds({ resetIso, nowMs, waitedSeconds: 6 * 60 * 60 }), 0);
});

test("a reset still ahead of now after its two minutes keeps its wait on later waits", () => {
  const nowMs = Date.parse("2026-01-01T00:00:00Z");
  const later = { nowMs, waitedSeconds: 1800 };
  assert.equal(computeUsageLimitWaitSeconds({ resetIso: "2026-01-01T01:00:00Z", ...later }), 120 + 3600);
  assert.equal(computeUsageLimitWaitSeconds({ resetIso: "2025-12-31T23:59:00Z", ...later }), 60);
});

test("a recognised limit with no parsed reset waits 30 minutes when the cap remains", () => {
  const output = "HTTP 402 payment required";
  const match = classifyUsageLimit("opencode", output);
  assert.equal(match.limit, true);
  assert.equal(match.resetIso, null);
  const seconds = computeUsageLimitWaitSeconds({
    resetIso: match.resetIso,
    nowMs: Date.parse("2026-01-01T00:00:00Z"),
    waitedSeconds: 0,
  });
  assert.equal(seconds, 30 * 60);
});
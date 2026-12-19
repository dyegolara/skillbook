import test from "node:test";
import assert from "node:assert/strict";
import { AGENTS } from "./agent-commands.mjs";
import { USAGE_LIMIT_PATTERNS, classifyUsageLimit, computeUsageLimitWaitSeconds } from "./usage-limit.mjs";

test("every agent has a usage-limit pattern row", () => {
  for (const agent of AGENTS) {
    assert.ok(USAGE_LIMIT_PATTERNS[agent], agent);
  }
});

test("claude-code limit text classifies with a reset time", () => {
  const output = "You've hit your 5-hour limit · resets 12:10am (UTC)";
  const match = classifyUsageLimit("claude-code", output, new Date("2026-01-01T00:00:00Z"));
  assert.equal(match.limit, true);
  assert.ok(match.resetIso);
});

test("computeUsageLimitWaitSeconds caps and pads reset", () => {
  const nowMs = Date.parse("2026-01-01T00:00:00Z");
  const resetIso = "2026-01-01T01:00:00Z";
  const seconds = computeUsageLimitWaitSeconds({ resetIso, nowMs, waitedSeconds: 0 });
  assert.equal(seconds, 120 + 3600);
});
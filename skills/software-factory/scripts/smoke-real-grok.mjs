#!/usr/bin/env node
/**
 * smoke-real-grok.mjs — one real Grok Build invocation for a person (ADR-0027).
 * Not part of npm test, test:integration, or CI.
 */
import { spawnSync } from "node:child_process";
import { buildAgentCommand } from "./agent-commands.mjs";

const prompt = process.argv.slice(2).join(" ").trim();
if (prompt === "") {
  console.error("Usage: npm run smoke:grok -- '<one prompt>'");
  process.exitCode = 1;
} else {
  const argv = buildAgentCommand("grok-build", {
    provider: "xai",
    model: "xai/grok-4.7",
    effort: "high",
    pointers: prompt,
  });
  const result = spawnSync(argv[0], argv.slice(1), { stdio: "inherit", env: process.env });
  process.exitCode = result.status ?? 1;
}

#!/usr/bin/env node
/**
 * smoke-real-grok.mjs — one real Grok Build invocation for a person (ADR-0027).
 * The real launch is not part of npm test, test:integration, or CI; npm test
 * runs this script only with a missing or stub `grok`.
 *
 * The pin is the xai slot as the definition resolves it for dev-flow
 * (ADR-0006): `DEV_ENV_MODEL_DEV_FLOW` names the model, `DEV_ENV_EFFORT_DEV_FLOW`
 * the effort, and an unset effort passes no flag (ADR-0019). There is no
 * suggested xai model, so an unset model stops before Grok runs.
 */
import { spawnSync } from "node:child_process";
import { buildAgentCommand } from "./agent-commands.mjs";
import { resolveProviderSlots } from "./env-defaults.mjs";

const STAGE = "DEV_FLOW";
const PROVIDER = "xai";

const prompt = process.argv.slice(2).join(" ").trim();
const [slot] = resolveProviderSlots(STAGE, { ...process.env, DEV_ENV_PROVIDER: PROVIDER });
if (prompt === "") {
  console.error("Usage: npm run smoke:grok -- '<one prompt>'");
  process.exitCode = 1;
} else if (slot.model === null || slot.problem) {
  console.error(slot.problem ?? `Set ${slot.modelVar} to an ${PROVIDER}/ model id for the smoke run.`);
  process.exitCode = 1;
} else {
  const argv = buildAgentCommand(slot.agent, {
    provider: PROVIDER,
    model: slot.model,
    effort: slot.effort,
    pointers: prompt,
  });
  const result = spawnSync(argv[0], argv.slice(1), { stdio: "inherit", env: process.env });
  if (result.error) console.error(result.error.message);
  process.exitCode = result.status ?? 1;
}

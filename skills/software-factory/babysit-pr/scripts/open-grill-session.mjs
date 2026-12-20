#!/usr/bin/env node
/**
 * open-grill-session.mjs — actuate the decision-forcing pause.
 *
 * Per ADR-0006 (amended 2026-10-10) the code-review-loop stage no longer
 * prints a pause and waits to be noticed: on a decision-forcing finding it
 * opens a fresh grilling session on the task through Kepler's loopback agent
 * API (the same server as the terminal API). The script creates the Kepler
 * session on the current worktree as the Agent of the first filled Provider
 * slot, through that Agent's Kepler adapter (ADR-0019), and labels it
 * `chain #<spec>: grill-with-spec` with the spec number taken from the
 * explicit argument (never parsed from another label). It pins the session's
 * `model` and `effort` config options to the grill stage's resolved pin —
 * `env-defaults.mjs` defaults overridden by
 * `DEV_ENV_MODEL_GRILL`/`DEV_ENV_EFFORT_GRILL` — then sends the re-entry
 * prompt verbatim, so the session sits `unread` on the maintainer's task.
 * The spec number and the re-entry prompt are explicit arguments; the
 * repo/worktree/task ids reuse the launch
 * helper's id anchor (`GET /terminal/list`, preferring a chain-labeled
 * terminal) or its explicit `--repo-id/--worktree-id/--task-id` bootstrap
 * flags — one mechanism, no manual curl procedure.
 *
 * A connection-level failure to the agent API before a session exists is
 * reported with `error.message` preserved and the pause falls back to the
 * manual re-entry route: print the pause with the re-entry prompt and wait
 * for `/grill-with-spec`. An Agent with no Kepler adapter — hermes — takes
 * that same manual route before any fetch, naming the Agent; every other pin
 * failure (an empty order, an unsafe Effort token, an unknown Provider) stays a
 * hard error. Never degrade silently. Every non-connection
 * failure (HTTP error responses, malformed bodies) and every failure after
 * the session exists is a hard error; when a session was already created its
 * id is printed so nothing is lost silently.
 *
 * Plain ESM per ADR-0002, zero dependencies beyond Node.
 *
 * Usage:
 *   node skills/software-factory/scripts/open-grill-session.mjs <spec> '<re-entry prompt>'
 *     [--repo-id <id> --worktree-id <id> --task-id <id>]
 */
import {
  createLabeledSession,
  keplerAdapterId,
  missingProviderError,
  NO_KEPLER_ADAPTER,
  parseIdFlags,
  requestJson,
  runPinEnvironment,
  runSessionCli,
  runSessionHelper,
  shellQuote,
  stageLabel,
} from "./launch-stage.mjs";
import {
  resolveEffort,
  resolveModel,
  resolveProviderSlots,
} from "./env-defaults.mjs";
import { fileURLToPath } from "node:url";
import { chooseHost } from "./host-place.mjs";

/** @typedef {import("./launch-stage.mjs").TaskIds} TaskIds */

/** Handoff path embedded in a decision-forcing re-entry prompt, if present. */
export function extractGrillHandoffPath(prompt) {
  const match = String(prompt).match(/Read the handoff doc at ([^\s,']+)/i);
  return match?.[1];
}

/** Stall-marker fields for a grill `name_taken` that still ends hc launch. */
export function grillStallMarkerDeps({ spec, prompt, worktreePath, env = process.env, deps = {} }) {
  if (deps.stallHandoffPath || deps.stallResumeCommand) {
    return {
      stallHandoffPath: deps.stallHandoffPath,
      stallResumeCommand: deps.stallResumeCommand,
    };
  }
  const handoffPath = extractGrillHandoffPath(prompt);
  if (handoffPath) return { stallHandoffPath: handoffPath };
  const assignments = Object.entries(runPinEnvironment(env))
    .map(([name, value]) => `${name}=${shellQuote(value)}`)
    .join(" ");
  const script = fileURLToPath(new URL("./open-grill-session.mjs", import.meta.url));
  return {
    stallResumeCommand:
      `cd ${shellQuote(worktreePath)} && ` +
      `${assignments ? `export ${assignments} && ` : ""}` +
      `node ${shellQuote(script)} ${spec} '<re-entry prompt from the stalled code-review-loop output>'`,
  };
}

/**
 * The grill's resolved pin: the grill stage's model and effort from
 * `env-defaults.mjs` plus `DEV_ENV_MODEL_GRILL`/`DEV_ENV_EFFORT_GRILL`, and
 * the Kepler adapter of the first filled Provider slot's Agent (ADR-0019).
 * The grill's model and effort stay the grill stage's own pin; only the
 * program follows the Provider. `DEV_ENV_AGENT_GRILL` is ignored. An empty
 * order names the missing Provider; an Agent with no Kepler adapter — hermes
 * — fails before any session exists, naming that Agent and carrying
 * `NO_KEPLER_ADAPTER` so the route can fall back to the manual pause.
 */
export function grillPin(env = process.env) {
  const slots = resolveProviderSlots("GRILL", env);
  const slot = slots[0];
  if (!slot) throw missingProviderError("grill-with-spec");
  return {
    model: resolveModel("GRILL", env),
    effort: resolveEffort("GRILL", env),
    adapterId: keplerAdapterId(
      slot.agent,
      `the grill cannot open a session on the ${slot.provider} Provider`
    ),
  };
}

/** Add only the allowlisted, non-secret run pins to a grill re-entry prompt. */
export function withRunPinContext(prompt, env = process.env) {
  const pins = runPinEnvironment(env);
  const assignments = Object.entries(pins)
    .map(([name, value]) => `${name}=${shellQuote(value)}`)
    .join(" ");
  return (
    `${prompt}\n\n` +
    "Run pin configuration for this chain (empty values intentionally select shared defaults):\n" +
    `\`\`\`json\n${JSON.stringify(pins, null, 2)}\n\`\`\`\n` +
    `Prefix the first launch-helper command with \`env ${assignments}\`. ` +
    "Keep this prefix unchanged; launch-stage propagates it to later handoffs and resumes. " +
    "This context contains pin settings only, never provider credentials."
  );
}

/**
 * The grill's route-specific create step: the shared create orchestration
 * plus the grill's pre-send pin step — model and effort from `grillPin`, and
 * the grill agent's `adapterId` from the launch helper's adapter check. The pin
 * lives in the grill's own module (ADR-0006: the wake pins nothing). A
 * failure here carries the session's id and is a hard error.
 *
 * @param {{ label: string, prompt: string, ids: TaskIds, worktreePath: string, apiBase: string, fetchImpl?: typeof fetch, env?: Object }} options
 */
export async function createGrillSession({
  label,
  prompt,
  ids,
  worktreePath,
  apiBase,
  fetchImpl = fetch,
  env = process.env,
}) {
  const pin = grillPin(env);
  return createLabeledSession({
    adapterId: pin.adapterId,
    label,
    prompt,
    ids,
    worktreePath,
    apiBase,
    fetchImpl,
    beforeSend: async (sessionId) => {
      for (const [configId, value] of [
        ["model", pin.model],
        ["effort", pin.effort],
      ]) {
        await requestJson(fetchImpl, `${apiBase}/agent/session-config-option`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ sessionId, configId, value }),
        });
      }
    },
  });
}

/**
 * The grill's route shell: its label, prompt and pin step, handed to the
 * shared `runSessionHelper`, which owns the reach/create/fallback/emit shape
 * both session routes share.
 *
 * @param {{ spec: number|string, prompt: string, flags?: Object, deps?: Object }} options
 */
export async function openGrillSession({ spec, prompt, flags, deps = {} }) {
  const label = stageLabel(spec, "grill-with-spec"); // a bad spec is a hard error before any fetch
  const reEntryPrompt = withRunPinContext(prompt, deps.env);
  const write = deps.write ?? ((line) => process.stdout.write(`${line}\n`));
  const kind = await chooseHost(deps);
  if (kind === "injected") return deps.host.wake({ kind: "grill", spec, prompt: reEntryPrompt, label });
  if (kind === "hc") {
    const { deliverHcGrillSession } = await import("./host-hc.mjs");
    const worktreePath = deps.worktreePath ?? process.cwd();
    return deliverHcGrillSession({
      spec,
      label,
      prompt: reEntryPrompt,
      deps: {
        ...deps,
        write,
        worktreePath,
        ...grillStallMarkerDeps({ spec, prompt: reEntryPrompt, worktreePath, env: deps.env, deps }),
      },
    });
  }
  if (kind === "none") {
    const paused = { path: "pause", label, reason: "no multiplexer is hosting this conversation" };
    for (const line of buildPauseLines({ label, prompt: reEntryPrompt, reason: paused.reason })) write(line);
    return paused;
  }
  try {
    grillPin(deps.env);
  } catch (error) {
    // An Agent with no Kepler adapter (hermes) pauses manually: print the
    // pause and the re-entry prompt, and do not touch the agent API. The code
    // and the error live in the launch helper (`keplerAdapterId`); this route
    // catches that shared code, and every other pin failure stays a hard error.
    if (error.code !== NO_KEPLER_ADAPTER) throw error;
    const paused = { path: "pause", label, reason: error.message };
    for (const line of buildPauseLines({ label, prompt: reEntryPrompt, reason: error.message })) write(line);
    return paused;
  }
  return runSessionHelper({
    label,
    prompt: reEntryPrompt,
    flags,
    deps,
    fallbackPath: "pause",
    create: (context) => createGrillSession({ ...context, env: deps.env }),
    successLine: (result) => `open-grill-session: opened ${result.label} as Kepler session ${result.sessionId}`,
    fallbackLines: (result) => buildPauseLines({ label: result.label, prompt: reEntryPrompt, reason: result.reason }),
  });
}

/** The manual re-entry route: the pause plus the re-entry prompt, verbatim. */
export function buildPauseLines({ label, prompt, reason }) {
  return [
    `open-grill-session: ${reason} — grill session not opened`,
    `open-grill-session: ${label} paused. Re-enter with /grill-with-spec and this re-entry prompt:`,
    prompt,
  ];
}

export async function main(argv = process.argv.slice(2), deps = {}) {
  const [spec, prompt] = argv;
  if (spec === undefined || prompt === undefined) {
    throw new Error(
      "usage: open-grill-session.mjs <spec> '<re-entry prompt>' [--repo-id <id> --worktree-id <id> --task-id <id>]"
    );
  }
  return openGrillSession({ spec, prompt, flags: parseIdFlags(argv.slice(2)), deps });
}

runSessionCli({ toolName: "open-grill-session", moduleUrl: import.meta.url, main });

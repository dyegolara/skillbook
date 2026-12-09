#!/usr/bin/env node
/**
 * open-wake-session.mjs — actuate the wake: the unread resume notice a
 * giving-up stage leaves on the task.
 *
 * Per ADR-0006 (amended 2026-10-12) a stage that fails to run or dies mid-run
 * does not stall the chain silently: its retry wrapper exhausts its attempts
 * and leaves a FAILED marker in the terminal buffer with the exact resume
 * command, then actuates a wake — an unread session on the task carrying that
 * resume command — the same no-waiting-on-notice principle as the pause path.
 * This helper is the wake half: it creates a session on the exhausted stage's
 * agent on the current worktree through Kepler's loopback agent API (the same
 * server as the terminal API), labels it `chain #<spec>: wake — <stage>` with
 * the spec number and stage taken from explicit arguments (never parsed from
 * another label), and sends the wake prompt carrying the stage, the spec and
 * the resume command verbatim. The session pins no model or effort: it is a
 * notice on the task, not an agent stage — the pin-every-spawn rule governs
 * `pi` spawns. The repo/worktree/task ids reuse the launch helper's id anchor
 * (`GET /terminal/list`, preferring a chain-labeled terminal) or its explicit
 * `--repo-id/--worktree-id/--task-id` bootstrap flags — one mechanism, no
 * manual curl procedure.
 *
 * A connection-level failure to the agent API before a session exists is
 * reported with `error.message` preserved, and the wake falls back to the
 * terminal: print the resume command so it is never lost. Every
 * non-connection failure (HTTP error responses, malformed bodies) and every
 * failure after the session exists is a hard error; when a session was
 * already created its id is printed so nothing is lost silently.
 *
 * Plain ESM per ADR-0002, zero dependencies beyond Node.
 *
 * Usage:
 *   node skills/software-factory/scripts/open-wake-session.mjs <stage> <spec> '<resume command>' --agent <agent>
 *     [--repo-id <id> --worktree-id <id> --task-id <id>]
 */
import {
  createLabeledSession,
  keplerAdapterId,
  parseIdFlags,
  runSessionCli,
  runSessionHelper,
  stageLabel,
} from "./launch-stage.mjs";
import { AGENTS } from "./agent-commands.mjs";
import { stageKey } from "./env-defaults.mjs";

/** The session label: the chain spec plus the failed stage, not another stage's name. */
export function wakeLabel(spec, stage) {
  return stageLabel(spec, `wake — ${stage}`);
}

/**
 * The wake prompt: a notice for the maintainer, plus the resume command
 * verbatim. The parked sentence describes the real give-up route — the wrapper
 * walked the filled slots in order and the last failure stopped it — so it
 * stays true when the last slot's retries exhausted, when a pre-work failure
 * stopped the first attempt, and when an all-crossed order never launched
 * anything (stories 24–25).
 */
export function buildWakePrompt({ stage, spec, resumeCommand }) {
  return [
    "WAKE NOTICE — this session is a notice for the maintainer; do not run any command or tool.",
    `The chain parked: the ${stage} stage gave up on spec #${spec} — the chain tried the filled Provider slots in order, and the last failure stopped it.`,
    "The maintainer resumes it with this exact command:",
    "",
    resumeCommand,
  ].join("\n");
}

/**
 * The adapter of the Agent the retry wrapper handed the wake (ADR-0016 as
 * amended by ADR-0019). The wake resolves no Agent on its own and reads no
 * `DEV_ENV_AGENT_<STAGE>`: the slot the stage was on supplies it. An Agent
 * with no Kepler adapter — hermes — fails before any session exists, naming
 * the Agent. The roster check stays here, before the launch helper's adapter
 * check, so an unknown Agent fails with the wake's own message.
 */
function agentAdapter(agent) {
  if (!AGENTS.includes(agent)) {
    throw new Error(`unknown agent "${agent}" — the wake needs the Agent of the slot that gave up`);
  }
  return keplerAdapterId(agent, "the wake cannot open a session for that Provider");
}

/** The `--agent <agent>` flag the retry wrapper hands the wake. */
export function parseAgentFlag(argv = []) {
  const index = argv.indexOf("--agent");
  if (index === -1) {
    throw new Error("open-wake-session.mjs requires --agent <agent> — the Agent of the slot that gave up");
  }
  const agent = argv[index + 1];
  if (agent === undefined || agent.startsWith("--")) {
    throw new Error("missing value for --agent");
  }
  return agent;
}

/**
 * The wake's route shell: its label and prompt (the no-pin notice semantics —
 * a plain labeled session, no pre-send step), handed to the shared
 * `runSessionHelper`. `stageKey` is the stage guard. The wake opens on the
 * adapter of the Agent the wrapper hands it — it is a notice on the task, not
 * an agent stage.
 *
 * @param {{ stage: string, spec: number|string, resumeCommand: string, agent: string, flags?: Object, deps?: Object }} options
 */
export async function openWakeSession({ stage, spec, resumeCommand, agent, flags, deps = {} }) {
  stageKey(stage); // a bad stage is a hard error before any fetch
  const adapterId = agentAdapter(agent); // and an Agent without an adapter too
  return runSessionHelper({
    label: wakeLabel(spec, stage), // a bad spec too
    prompt: buildWakePrompt({ stage, spec, resumeCommand }),
    flags,
    deps,
    fallbackExtra: { resumeCommand },
    create: (context) => createLabeledSession({ adapterId, ...context }),
    successLine: (result) => `open-wake-session: woke ${result.label} as Kepler session ${result.sessionId}`,
    fallbackLines: (result) => buildWakeFallbackLines({ reason: result.reason, resumeCommand }),
  });
}

/** The terminal fallback: the error, then the resume command so it is never lost. */
export function buildWakeFallbackLines({ reason, resumeCommand }) {
  return [
    `open-wake-session: ${reason} — wake session not opened`,
    "open-wake-session: resume the chain with this exact command:",
    resumeCommand,
  ];
}

export async function main(argv = process.argv.slice(2), deps = {}) {
  const [stage, spec, resumeCommand] = argv;
  if (!stage || spec === undefined || resumeCommand === undefined) {
    throw new Error(
      "usage: open-wake-session.mjs <stage> <spec> '<resume command>' --agent <agent> [--repo-id <id> --worktree-id <id> --task-id <id>]"
    );
  }
  return openWakeSession({
    stage,
    spec,
    resumeCommand,
    agent: parseAgentFlag(argv.slice(3)),
    flags: parseIdFlags(argv.slice(3)),
    deps,
  });
}

runSessionCli({ toolName: "open-wake-session", moduleUrl: import.meta.url, main });

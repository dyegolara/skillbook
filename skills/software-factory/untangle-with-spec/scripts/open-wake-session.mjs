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
 * the resume command verbatim. The parked sentence follows the give-up
 * outcome the wrapper hands over (`--outcome`): the walked-slots story after a
 * slot step, the stayed story after exhausted retries. The session pins no
 * model or effort: it is a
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
 *   node skills/software-factory/scripts/open-wake-session.mjs <stage> <spec> '<resume command>'
 *     --agent <agent> --outcome <code> [--repo-id <id> --worktree-id <id> --task-id <id>]
 */
import {
  GIVE_UP_ROUTES,
  createLabeledSession,
  keplerAdapterId,
  parseIdFlags,
  runSessionCli,
  runSessionHelper,
  stageLabel,
} from "./launch-stage.mjs";
import { AGENTS } from "./agent-commands.mjs";
import { stageKey } from "./env-defaults.mjs";
import { chooseHost } from "./host-place.mjs";

/** The session label: the chain spec plus the failed stage, not another stage's name. */
export function wakeLabel(spec, stage) {
  return stageLabel(spec, `wake — ${stage}`);
}

/**
 * The give-up route the wrapper handed the wake, or a hard error naming the
 * value. Accepts the numeric `CHAIN_OUTCOMES` codes and their string forms
 * (the CLI receives strings). The wake fires only after a give-up: success
 * never wakes, so its code and every unknown value are errors before any
 * session exists.
 */
function giveUpOutcome(outcome) {
  if (Object.hasOwn(GIVE_UP_ROUTES, outcome)) return GIVE_UP_ROUTES[outcome];
  throw new Error(
    `unknown outcome "${outcome}" — the wake fires only after a give-up (a slot step or exhausted retries)`
  );
}

/**
 * The sentence each give-up route adds after the shared parked prefix. The
 * stayed route (`chain_retries_exhausted`) tells the truth of a failure after
 * the stage's work began: it stayed on the Provider it launched with, and its
 * retries stopped it. The walked route (`chain_slot_step`) is the existing
 * story — a pre-work failure or a crossed model id stopped the last filled
 * slot after the chain tried the filled Provider slots in order (stories
 * 24–25).
 */
const PARKED_ROUTE_SENTENCES = Object.freeze({
  retriesExhausted: "its work had begun on the Provider it launched with, and its retries stopped it.",
  slotStep: "the chain tried the filled Provider slots in order, and the last failure stopped it.",
});

/** The parked sentence for the narrowed give-up route. */
function parkedSentence({ stage, spec, route }) {
  return (
    `The chain parked: the ${stage} stage gave up on spec #${spec} — ` +
    PARKED_ROUTE_SENTENCES[route]
  );
}

/**
 * The wake prompt: a notice for the maintainer, plus the resume command
 * verbatim. The parked sentence is picked by the give-up route the wrapper
 * hands over as `--outcome`, so it never claims work or slots the chain did
 * not run.
 */
export function buildWakePrompt({ stage, spec, resumeCommand, route }) {
  return [
    "WAKE NOTICE — this session is a notice for the maintainer; do not run any command or tool.",
    parkedSentence({ stage, spec, route }),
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

/** The `--outcome <code>` flag the retry wrapper hands the wake. */
export function parseOutcomeFlag(argv = []) {
  const index = argv.indexOf("--outcome");
  if (index === -1) {
    throw new Error("open-wake-session.mjs requires --outcome <code> — the give-up route the retry wrapper took");
  }
  const outcome = argv[index + 1];
  if (outcome === undefined || (typeof outcome === "string" && outcome.startsWith("--"))) {
    throw new Error("missing value for --outcome");
  }
  return giveUpOutcome(outcome); // the narrowed route; a success or unknown code is a hard error, naming it
}

/**
 * The wake's route shell: its label and prompt (the no-pin notice semantics —
 * a plain labeled session, no pre-send step), handed to the shared
 * `runSessionHelper`. `stageKey` is the stage guard. The wake opens on the
 * adapter of the Agent the wrapper hands it — it is a notice on the task, not
 * an agent stage — and its parked sentence follows the narrowed `route`.
 *
 * @param {{ stage: string, spec: number|string, resumeCommand: string, agent: string, route: string, flags?: Object, deps?: Object }} options
 */
export async function openWakeSession({ stage, spec, resumeCommand, agent, route, flags, deps = {} }) {
  stageKey(stage); // a bad stage is a hard error before any fetch
  if (!AGENTS.includes(agent)) {
    throw new Error(`unknown agent "${agent}" — the wake needs the Agent of the slot that gave up`);
  }
  const kind = await chooseHost(deps);
  const prompt = buildWakePrompt({ stage, spec, resumeCommand, route });
  const write = deps.write ?? ((line) => process.stdout.write(`${line}\n`));
  if (kind === "injected") return deps.host.wake({ stage, spec, resumeCommand, agent, route, prompt });
  if (kind === "hc") {
    const { openHcNotice } = await import("./host-hc.mjs");
    const worktreePath = deps.worktreePath ?? process.cwd();
    return openHcNotice({
      kind: "wake",
      spec,
      stage,
      label: wakeLabel(spec, stage),
      prompt,
      agent,
      deps: { ...deps, write, worktreePath, stallResumeCommand: resumeCommand },
    });
  }
  if (kind === "none") {
    const reason = "no multiplexer is hosting this conversation";
    for (const line of buildWakeFallbackLines({ reason, resumeCommand })) write(line);
    return { path: "fallback", reason, resumeCommand };
  }
  const adapterId = agentAdapter(agent); // and an Agent without an adapter too
  return runSessionHelper({
    label: wakeLabel(spec, stage), // a bad spec too
    prompt: buildWakePrompt({ stage, spec, resumeCommand, route }),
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
      "usage: open-wake-session.mjs <stage> <spec> '<resume command>' --agent <agent> --outcome <code> [--repo-id <id> --worktree-id <id> --task-id <id>]"
    );
  }
  return openWakeSession({
    stage,
    spec,
    resumeCommand,
    agent: parseAgentFlag(argv.slice(3)),
    route: parseOutcomeFlag(argv.slice(3)),
    flags: parseIdFlags(argv.slice(3)),
    deps,
  });
}

runSessionCli({ toolName: "open-wake-session", moduleUrl: import.meta.url, main });

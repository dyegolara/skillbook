#!/usr/bin/env node
/**
 * open-wake-session.mjs — actuate the wake through the host contract.
 *
 * A giving-up stage's retry wrapper hands this helper the stage, spec, exact
 * resume command, the slot's Agent and the give-up route. The helper builds
 * the wake prompt and hands the route to the multiplexer host's `openAgent`
 * operation; a multiplexer host that cannot open a place returns a fallback
 * result and the helper prints the exact resume command. No multiplexer host
 * is named here.
 *
 * Usage:
 *   node skills/software-factory/scripts/open-wake-session.mjs <stage> <spec> '<resume command>'
 *     --agent <agent> --outcome <code>
 */
import { GIVE_UP_ROUTES, stageLabel } from "./chain-wrapper.mjs";
import { AGENTS } from "./agent-commands.mjs";
import { stageKey } from "./env-defaults.mjs";
import { chooseHost } from "./host-registry.mjs";
import { emitPauseLines, extractHandoffPath, parseHandoffFlag, runCli } from "./host-shared.mjs";

/** The session label: the chain spec plus the failed stage, not another stage's name. */
export function wakeLabel(spec, stage) {
  return stageLabel(spec, `wake — ${stage}`);
}

/**
 * The give-up route the wrapper handed the wake, or a hard error naming the
 * value. Accepts the numeric `CHAIN_OUTCOMES` codes and their string forms.
 */
function giveUpOutcome(outcome) {
  if (Object.hasOwn(GIVE_UP_ROUTES, outcome)) return GIVE_UP_ROUTES[outcome];
  throw new Error(
    `unknown outcome "${outcome}" — the wake fires only after a give-up (a slot step, exhausted retries, or an ending without a handoff)`
  );
}

/**
 * The sentence each give-up route adds after the shared parked prefix. The
 * stayed route (`chain_retries_exhausted`) tells the truth of a failure after
 * the stage's work began: it stayed on the Provider it launched with, and its
 * retries stopped it. The walked route (`chain_slot_step`) is the existing
 * story — a pre-work failure or a crossed model id stopped the last filled
 * slot after the chain tried the filled Provider slots in order (stories
 * 24–25). The ended-without-handoff route (`chain_ended_without_handoff`)
 * names the two exit 0 attempts that left no stage ending record (ADR-0033).
 */
const PARKED_ROUTE_SENTENCES = Object.freeze({
  retriesExhausted: "its work had begun on the Provider it launched with, and its retries stopped it.",
  slotStep: "the chain tried the filled Provider slots in order, and the last failure stopped it.",
  endedWithoutHandoff: "it ended without a handoff twice on the Provider it launched with.",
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
 * Hand the wake route to the selected multiplexer host's `openAgent`
 * operation. The multiplexer host resolves its own adapter and labels the
 * session; the wake pins nothing.
 *
 * @param {{ stage: string, spec: number|string, resumeCommand: string, agent: string, route: string, flags?: unknown, deps?: Object }} options
 */
export async function openWakeSession({ stage, spec, resumeCommand, agent, route, flags, deps = {} }) {
  stageKey(stage); // a bad stage is a hard error before any fetch
  if (!AGENTS.includes(agent)) {
    throw new Error(`unknown agent "${agent}" — the wake needs the Agent of the slot that gave up`);
  }
  const host = await chooseHost(deps);
  const label = wakeLabel(spec, stage);
  const prompt = buildWakePrompt({ stage, spec, resumeCommand, route });
  const write = deps.write ?? ((line) => process.stdout.write(`${line}\n`));
  const worktreePath = deps.worktreePath ?? process.cwd();
  const env = deps.env ?? process.env;
  const failure = parkedSentence({ stage, spec, route });
  const handoffPath = parseHandoffFlag(flags, deps) ?? extractHandoffPath(resumeCommand);
  const result = await host.openAgent({
    kind: "wake",
    stage,
    spec,
    label,
    prompt,
    agent,
    resumeCommand,
    flags,
    worktreePath,
    env,
    deps: { ...deps, write, worktreePath, stallResumeCommand: resumeCommand },
  });
  const fallback = result.kind === "fallback" ? { ...result, resumeCommand: result.resumeCommand ?? resumeCommand } : null;
  const pauseLines = await host.pauseLines({
    kind: "wake",
    spec,
    stage,
    label: result.label ?? label,
    failure,
    prompt,
    handoffPath,
    resumeCommand: fallback?.resumeCommand ?? resumeCommand,
    reason: result.kind === "fallback" ? result.reason : undefined,
    worktreePath,
    env,
  });
  if (fallback) {
    emitPauseLines({
      write,
      pauseLines,
      fallbackLines: buildWakeFallbackLines({
        reason: fallback.reason,
        resumeCommand: fallback.resumeCommand,
      }),
    });
    return fallback;
  }
  for (const line of host.resultLine("open-wake-session", result)) write(line);
  for (const line of pauseLines) write(line);
  return result;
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
      "usage: open-wake-session.mjs <stage> <spec> '<resume command>' --agent <agent> --outcome <code>"
    );
  }
  return openWakeSession({
    stage,
    spec,
    resumeCommand,
    agent: parseAgentFlag(argv.slice(3)),
    route: parseOutcomeFlag(argv.slice(3)),
    flags: argv.slice(3),
    deps,
  });
}

runCli({ toolName: "open-wake-session", moduleUrl: import.meta.url, main });

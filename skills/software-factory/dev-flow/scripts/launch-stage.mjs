#!/usr/bin/env node
/**
 * launch-stage.mjs — open the next stage through the host of this conversation.
 *
 * Kepler, hc, and no multiplexer are peers. The chain script is
 * chain-wrapper.mjs. The Kepler HTTP client is host-kepler.mjs.
 *
 * Usage:
 *   node skills/software-factory/scripts/launch-stage.mjs <stage> <spec> '<pointers>'
 *     [--repo-id <id> --worktree-id <id> --task-id <id>]
 */
import { spawn } from "node:child_process";
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { stageKey } from "./env-defaults.mjs";
import { buildAgentCommand } from "./agent-commands.mjs";
import { chooseHost, confirmStarted, stripAnsi } from "./host-place.mjs";
import {
  buildTerminalInput,
  missingProviderError,
  stageLabel,
  stageSentinel,
  stageSlots,
  writeLaunchScript,
} from "./chain-wrapper.mjs";
import {
  findLabeledTerminal,
  launchDetached,
  launchInTerminal,
  parseIdFlags,
  reachApi,
} from "./host-kepler.mjs";

export {
  CHAIN_OUTCOMES,
  GIVE_UP_ROUTES,
  INJECTED_LINE_LIMIT_BYTES,
  RETRY_ATTEMPTS,
  RETRY_SLEEPS_SECONDS,
  SENTINEL_PREFIX,
  VERIFY_MAX_RELAUNCHES,
  VERIFY_POLL_INTERVAL_MS,
  VERIFY_TIMEOUT_MS,
  WORK_BEGUN_SECONDS,
  agentEnvironment,
  buildLaunchScript,
  buildResumeCommand,
  buildRetryWrapper,
  buildSlotCommand,
  buildStageCommand,
  buildTerminalInput,
  chainCore,
  chainLabel,
  commandWithPointer,
  firstUsableSlot,
  launchHelperPath,
  missingProviderError,
  runPinEnvironment,
  shellQuote,
  specNumber,
  stageLabel,
  stageSentinel,
  stageSlots,
  wakeHelperPath,
  writeLaunchScript,
} from "./chain-wrapper.mjs";
export {
  ConnectionError,
  KEPLER_DATA_DIR,
  NO_KEPLER_ADAPTER,
  createLabeledSession,
  failureLines,
  isConnectionError,
  findLabeledTerminal,
  keplerAdapterId,
  launchDetached,
  launchInTerminal,
  parseIdFlags,
  pickAnchor,
  reachApi,
  readKeplerApiBase,
  requestJson,
  resolveIds,
  runSessionCli,
  runSessionHelper,
  waitForSentinel,
} from "./host-kepler.mjs";
export {
  SentinelTimeoutError,
  chooseHost,
  confirmStarted,
  detectHost,
  isSentinelTimeout,
  sentinelSeen,
  sentinelSeenSince,
  sleep,
  stripAnsi,
} from "./host-place.mjs";

export async function launchStage({ stage, spec, pointers, flags, deps = {} }) {
  const { fetchImpl = fetch, spawnImpl = spawn, worktreePath = process.cwd(), env = process.env } = deps;
  stageKey(stage); // unknown stage is a hard error, before any launch path
  if (stageSlots(stage, env).length === 0) throw missingProviderError(stage); // an empty order never reaches a launch path
  const label = stageLabel(spec, stage); // spec comes from the argument, never a label
  // API-launched terminals use the server's user-configured agent login. This
  // helper never sends provider credentials to the server or the agent.

  const kind = await chooseHost(deps);
  if (kind === "injected") return launchOnInjectedHost({ stage, spec, pointers, label, deps: { ...deps, env, worktreePath } });
  if (kind === "hc") return launchOnHc({ stage, spec, pointers, label, deps: { ...deps, env, worktreePath } });
  if (kind === "none") {
    const { launchOnNone } = await import("./host-none.mjs");
    return launchOnNone({ stage, spec, pointers, deps: { ...deps, env, worktreePath } });
  }

  const fallback = (error) => ({ ...launchDetached({ stage, pointers, spawnImpl, env }), reason: error.message });

  const reached = await reachApi({ apiBase: deps.apiBase, dataDir: deps.dataDir, fetchImpl, worktreePath, flags, spec });
  if (!reached.ok) return fallback(reached.error);
  const { apiBase, ids } = reached;

  // From here the terminal may already exist: every failure is a hard error.
  const launched = await launchInTerminal({
    stage,
    spec,
    label,
    pointers,
    ids,
    worktreePath,
    apiBase,
    fetchImpl,
    WebSocketImpl: deps.WebSocketImpl,
    sleepImpl: deps.sleepImpl,
    env,
  });
  return { path: "api", ...launched };
}

async function launchOnInjectedHost({ stage, spec, pointers, label, deps }) {
  const env = deps.env ?? process.env;
  const worktreePath = deps.worktreePath ?? process.cwd();
  const sentinel = stageSentinel(spec, stage);
  const scriptPath = writeLaunchScript(stage, spec, pointers, worktreePath, env);
  const input = buildTerminalInput(scriptPath);
  const place = await deps.host.openPlace({ label, worktreePath });
  await deps.host.inject(place, input);
  const confirmed = await confirmStarted({
    place,
    sentinel,
    sleepImpl: deps.sleepImpl,
    readPlaceText: (current) => deps.host.readPlaceText(current),
    close: (current) => deps.host.close(current),
    openPlace: () => deps.host.openPlace({ label, worktreePath }),
    inject: (current) => deps.host.inject(current, input),
  });
  return { path: "injected", label, terminalId: confirmed.placeId ?? confirmed.terminalId };
}

async function launchOnHc({ stage, spec, pointers, label, deps }) {
  const { MISSING_SPACE_LINE, findHcPlaceByTitle, hcClose, hcRead, hcSend, openHcPlace } =
    await import("./host-hc.mjs");
  const { buildResumeCommand } = await import("./chain-wrapper.mjs");
  const env = deps.env ?? process.env;
  const worktreePath = deps.worktreePath ?? process.cwd();
  const stallResumeCommand = buildResumeCommand({ stage, spec, pointers, worktreePath, env });
  const sentinel = stageSentinel(spec, stage);
  const scriptPath = writeLaunchScript(stage, spec, pointers, worktreePath, env);
  const input = buildTerminalInput(scriptPath);
  const existing =
    stage === "code-review-loop"
      ? await findHcPlaceByTitle({ label, worktreePath, deps: { ...deps, env, worktreePath } })
      : null;
  const reused = Boolean(existing?.placeId);
  const openNew = () =>
    openHcPlace({
      label,
      program: ["bash"],
      spec,
      stage,
      deps: { ...deps, env, worktreePath, stallResumeCommand },
    });
  const open = reused ? async () => existing : openNew;
  const place = await open();
  const placeTextBaseline = reused
    ? stripAnsi(await hcRead(place.placeId, deps))
    : undefined;
  await hcSend(place.placeId, input, deps);
  const confirmed = await confirmStarted({
    place,
    sentinel,
    placeTextBaseline,
    sleepImpl: deps.sleepImpl,
    readPlaceText: (current) => hcRead(current.placeId, deps),
    close: reused ? async () => {} : (current) => hcClose(current.placeId, deps),
    openPlace: open,
    inject: (current) => hcSend(current.placeId, input, deps),
  });
  return {
    path: "hc",
    label,
    terminalId: confirmed.placeId,
    reused,
    missingSpace: reused ? undefined : place.missingSpace,
    missingSpaceLine: reused || !place.missingSpace ? undefined : MISSING_SPACE_LINE,
  };
}

export async function main(argv = process.argv.slice(2), deps = {}) {
  const [stage, spec, pointers] = argv;
  if (!stage || spec === undefined || pointers === undefined) {
    throw new Error(
      "usage: launch-stage.mjs <stage> <spec> '<pointers>' [--repo-id <id> --worktree-id <id> --task-id <id>]"
    );
  }
  const flags = parseIdFlags(argv.slice(3));
  const write = deps.write ?? ((line) => process.stdout.write(`${line}\n`));
  const result = await launchStage({ stage, spec, pointers, flags, deps });
  if (result.missingSpaceLine) write(result.missingSpaceLine);
  if (result.path === "api") {
    write(
      result.reused
        ? `launch-stage: delivered ${result.label} into Kepler terminal ${result.terminalId}`
        : `launch-stage: launched ${result.label} in Kepler terminal ${result.terminalId}`
    );
  } else if (result.path === "hc") {
    write(
      result.reused
        ? `launch-stage: delivered ${result.label} into hc terminal ${result.terminalId}`
        : `launch-stage: launched ${result.label} in hc terminal ${result.terminalId}`
    );
  } else if (result.path === "none") {
    write(`launch-stage: this conversation started ${result.label}; log ${result.log}`);
  } else if (result.path === "nohup") {
    write(`launch-stage: ${result.reason} — used nohup fallback`);
  }
  return result;
}

if (
  process.argv[1] &&
  realpathSync(fileURLToPath(import.meta.url)) === realpathSync(process.argv[1])
) {
  main().catch((error) => {
    console.error(`launch-stage: ${error.message}`);
    process.exitCode = 1;
  });
}

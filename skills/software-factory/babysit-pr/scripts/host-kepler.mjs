/**
 * host-kepler.mjs — the Kepler multiplexer host on the shared host contract.
 * Its ids and adapter ids live only here; the helpers call the contract and
 * name no multiplexer host.
 */
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { chainFilesDir } from "./chain-files.mjs";
import {
  VERIFY_TIMEOUT_MS,
  agentEnvironment,
  buildSlotCommand,
  firstUsableSlot,
  missingProviderError,
  shellQuote,
  specNumber,
  stageProgramEnvironment,
} from "./chain-wrapper.mjs";
import { isShellSafeToken, resolveEffort, resolveModel, resolveProviderSlots } from "./env-defaults.mjs";
import {
  KEPLER_API_BASE_ENV,
  KEPLER_DATA_DIR,
  isConnectionError,
  keplerFilesReadable,
  normalizeIdFlags,
  reachApi,
  readKeplerApiBase,
  requestJson,
} from "./kepler-ids.mjs";
import { readTerminalPlaceText } from "./kepler-ws-place-text.mjs";
import { failedStagesFromPlaces } from "./host-place.mjs";
import { HOST_ENV_VAR, keepFinishedPlaceName } from "./host-shared.mjs";
import { STAGE_ENDING_ENV } from "./stage-ending.mjs";

/**
 * The one no-Kepler-adapter error code: the grill's route reads it to take
 * the manual pause; every other caller treats the error as a hard error.
 */
export const NO_KEPLER_ADAPTER = "NO_KEPLER_ADAPTER";

/** The Kepler adapter id of every Agent that has one; hermes has none (ADR-0019). */
export const KEPLER_ADAPTERS = Object.freeze({
  pi: "pi",
  opencode: "opencode",
  codex: "codex",
  "grok-build": "grok",
  "claude-code": "claude-code",
  copilot: "copilot",
});

/**
 * The Agent's Kepler adapter id, or the one no-Kepler-adapter error naming
 * the Agent and the caller's consequence. The check takes the Agent and looks
 * its own row up here: the Agent and its adapter are one value.
 */
export function keplerAdapterId(agent, consequence) {
  const adapterId = KEPLER_ADAPTERS[agent];
  if (adapterId === undefined) {
    throw Object.assign(
      new Error(`${agent} has no Kepler adapter — ${consequence}`),
      { code: NO_KEPLER_ADAPTER }
    );
  }
  return adapterId;
}

/**
 * The shared session-create orchestration for the two session routes (the
 * grill's pin step and the wake's plain create): create a session on the task
 * with the caller's adapter, rename it to the route's label, run the route's
 * optional pre-send step, then send the route's prompt. A missing adapter is
 * a hard error before any request. A create response without a sessionId is a
 * hard error before any session exists; every failure after creation carries
 * the place's id (`error.placeId`) and is a hard error, so a caller must
 * never fall back once a session exists.
 *
 * @param {{ label: string, prompt: string, beforeSend?: (sessionId: string) => Promise<void>, ids: TaskIds, worktreePath: string, apiBase: string, fetchImpl?: typeof fetch, adapterId: string }} options
 * @returns {Promise<{ placeId: string, label: string }>}
 */
export async function createLabeledSession({
  label,
  prompt,
  beforeSend,
  ids,
  worktreePath,
  apiBase,
  fetchImpl = fetch,
  adapterId,
}) {
  if (!adapterId) throw new Error("createLabeledSession requires adapterId");
  const created = await requestJson(fetchImpl, `${apiBase}/agent/sessions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ adapterId, worktreePath, ...ids }),
  });
  const sessionId = created?.sessionId;
  if (!sessionId) throw new Error("Kepler agent session start returned no sessionId");

  try {
    await requestJson(fetchImpl, `${apiBase}/agent/rename-session`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ sessionId, name: label }),
    });
    if (beforeSend) await beforeSend(sessionId);
    await requestJson(fetchImpl, `${apiBase}/agent/send-prompt`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ sessionId, prompt }),
    });
  } catch (cause) {
    const error = cause instanceof Error ? cause : new Error(String(cause));
    error.placeId = sessionId;
    throw error;
  }

  return { placeId: sessionId, label };
}

/**
 * The shared reach/create/fallback shell for the two session routes. It
 * reaches the agent API, creates the route's labeled session through its own
 * `create` step, and returns the route's success or fallback result; it never
 * falls back once a session exists.
 */
export async function runSessionHelper({
  label,
  prompt,
  create,
  flags,
  deps = {},
  fallbackPath = "fallback",
  fallbackExtra = {},
}) {
  const { fetchImpl = fetch, worktreePath = process.cwd() } = deps;
  const env = deps.env ?? process.env;
  const fallback = (error) => ({ kind: fallbackPath, label, reason: error.message, ...fallbackExtra });
  const reached = await reachApi({
    apiBase: deps.apiBase,
    dataDir: deps.dataDir,
    fetchImpl,
    worktreePath,
    flags: normalizeIdFlags(flags),
    env,
  });
  if (!reached.ok) return fallback(reached.error);
  const { apiBase, ids } = reached;

  try {
    const created = await create({ label, prompt, ids, worktreePath, apiBase, fetchImpl });
    return { kind: "api", ...created };
  } catch (error) {
    // Never fall back once a session exists; failures after creation carry its id.
    if (isConnectionError(error) && !error.placeId) return fallback(error);
    throw error;
  }
}

/** The grill's resolved pin: model, effort and the first slot Agent's adapter. */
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

async function createGrillSession({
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
 * A live chain terminal on the worktree with an exact label match, or null.
 * Used to deliver a later `code-review-loop` round into the existing reviewer
 * place (ADR-0024) instead of `POST /terminal/start`.
 */
export async function findLabeledTerminal({ apiBase, fetchImpl = fetch, worktreePath, label }) {
  const terminals = await requestJson(fetchImpl, `${apiBase}/terminal/list`);
  const entry = (terminals ?? []).find(
    (item) =>
      item &&
      item.worktreePath === worktreePath &&
      String(item.label ?? "") === label &&
      item.id &&
      !item.exited &&
      !item.closing
  );
  if (!entry) return null;
  return {
    kind: "api",
    worktreePath: entry.worktreePath,
    label: entry.label,
    placeId: entry.id,
  };
}

function keplerApiBaseFor(deps = {}) {
  if (deps.apiBase !== undefined) return deps.apiBase;
  const env = deps.env ?? process.env;
  return env[KEPLER_API_BASE_ENV] || readKeplerApiBase({ dataDir: deps.dataDir });
}

async function keplerDetectReason(deps = {}) {
  if (deps.keplerReadable) return (await deps.keplerReadable()) ? "the Kepler data source is readable" : null;
  const env = deps.env ?? process.env;
  if (deps.apiBase !== undefined || env?.[KEPLER_API_BASE_ENV]) return "the Kepler API base is set";
  return keplerFilesReadable(deps.dataDir ?? KEPLER_DATA_DIR) ? "the Kepler data directory is readable" : null;
}

async function listKeplerPlaces({ worktreePath, deps = {} }) {
  const apiBase = keplerApiBaseFor(deps);
  const terminals = (await requestJson(deps.fetchImpl ?? fetch, `${apiBase}/terminal/list`)) ?? [];
  return terminals
    .filter((e) => e && e.id && e.worktreePath === worktreePath && String(e.label ?? "").startsWith("chain #") && !e.exited && !e.closing)
    .map((e) => ({ kind: "api", placeId: e.id, label: String(e.label ?? ""), worktreePath: e.worktreePath, apiBase }));
}

async function openKeplerPlace({
  kind,
  label,
  spec,
  stage,
  pointers,
  flags,
  existing,
  relaunch = false,
  worktreePath = process.cwd(),
  env,
  deps = {},
}) {
  const normalizedFlags = normalizeIdFlags(flags);
  const fetchImpl = deps.fetchImpl ?? fetch;
  const effectiveEnv = env ?? deps.env ?? process.env;
  if (existing) {
    const apiBase = keplerApiBaseFor(deps);
    return {
      kind: "api",
      label,
      placeId: existing.placeId,
      apiBase,
      reused: true,
    };
  }
  const reached = await reachApi({
    apiBase: deps.apiBase,
    dataDir: deps.dataDir,
    fetchImpl,
    worktreePath,
    flags: normalizedFlags,
    spec,
    env: effectiveEnv,
  });
  if (!reached.ok) {
    if (relaunch || kind === "status") throw reached.error;
    const detached = launchDetached({
      stage,
      spec,
      pointers,
      worktreePath,
      spawnImpl: deps.spawnImpl,
      env: effectiveEnv,
    });
    return { kind: "nohup", ...detached, reason: reached.error.message, label };
  }
  const started = await requestJson(fetchImpl, `${reached.apiBase}/terminal/start`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ ...reached.ids, worktreePath, label }),
  });
  const terminalId = started?.terminalId;
  if (!terminalId) throw new Error("Kepler terminal start returned no terminalId");
  return {
    kind: "api",
    label,
    placeId: terminalId,
    apiBase: reached.apiBase,
    reused: false,
  };
}

async function findKeplerPlaceByLabel({ label, worktreePath, flags, deps = {} }) {
  normalizeIdFlags(flags);
  let apiBase;
  try {
    apiBase = keplerApiBaseFor(deps);
  } catch {
    return null;
  }
  try {
    return await findLabeledTerminal({
      apiBase,
      fetchImpl: deps.fetchImpl ?? fetch,
      worktreePath,
      label,
    });
  } catch (error) {
    if (isConnectionError(error)) return null;
    throw error;
  }
}

async function sendKeplerText(place, text, deps = {}) {
  await requestJson(deps.fetchImpl ?? fetch, `${place.apiBase}/terminal/input`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ terminalId: place.placeId, input: text }),
  });
}

function readKeplerPlaceText(place, deps = {}) {
  return readTerminalPlaceText({
    apiBase: place.apiBase,
    terminalId: place.placeId,
    WebSocketImpl: deps.WebSocketImpl,
    timeoutMs: VERIFY_TIMEOUT_MS,
  });
}

async function closeKeplerPlace(place, deps = {}) {
  await requestJson(deps.fetchImpl ?? fetch, `${place.apiBase}/terminal/close`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ terminalId: place.placeId }),
  });
}

async function openKeplerAgent({
  kind,
  label,
  spec,
  stage,
  prompt,
  agent,
  resumeCommand,
  flags,
  worktreePath = process.cwd(),
  env,
  deps = {},
}) {
  const effectiveEnv = env ?? deps.env ?? process.env;
  const contextDeps = {
    ...deps,
    env: effectiveEnv,
    fetchImpl: deps.fetchImpl ?? fetch,
    worktreePath,
  };
  if (kind === "grill") {
    try {
      grillPin(effectiveEnv);
    } catch (error) {
      if (error.code !== NO_KEPLER_ADAPTER) throw error;
      return { kind: "pause", label, reason: error.message };
    }
    return runSessionHelper({
      label,
      prompt,
      flags,
      deps: contextDeps,
      fallbackPath: "pause",
      create: (context) => createGrillSession({ ...context, env: effectiveEnv }),
    });
  }
  const adapterId = keplerAdapterId(agent, "the wake cannot open a session for that Provider");
  return runSessionHelper({
    label,
    prompt,
    flags,
    deps: contextDeps,
    fallbackPath: "fallback",
    fallbackExtra: { resumeCommand },
    create: (context) => createLabeledSession({ adapterId, ...context }),
  });
}

function keplerResultLine(tool, result) {
  if (!result) return [];
  if (tool === "launch-stage" && result.kind === "api") {
    return [
      result.reused
        ? `launch-stage: delivered ${result.label} into Kepler terminal ${result.placeId}`
        : `launch-stage: launched ${result.label} in Kepler terminal ${result.placeId}`,
    ];
  }
  if (tool === "launch-stage" && result.kind === "nohup") {
    return [`launch-stage: ${result.reason} — used nohup fallback`];
  }
  if (tool === "open-grill-session" && result.kind === "api") {
    return [`open-grill-session: opened ${result.label} as Kepler session ${result.placeId}`];
  }
  if (tool === "open-wake-session" && result.kind === "api") {
    return [`open-wake-session: woke ${result.label} as Kepler session ${result.placeId}`];
  }
  return [];
}

/** The Kepler multiplexer host on the shared host contract. */
export const host = Object.freeze({
  name: "kepler",
  detect: async (deps = {}) => (await keplerDetectReason(deps)) !== null,
  detectReason: (deps = {}) => keplerDetectReason(deps),
  installedReason: () => null,
  usable: async (deps = {}) => (await keplerDetectReason(deps)) !== null,
  validateArgs: ({ flags }) => normalizeIdFlags(flags),
  openPlace: openKeplerPlace,
  sendText: sendKeplerText,
  readPlaceText: readKeplerPlaceText,
  close: closeKeplerPlace,
  findPlaceByLabel: findKeplerPlaceByLabel,
  listPlaces: listKeplerPlaces,
  failedStages: (options) => failedStagesFromPlaces({ ...options, host }),
  freeFinishedPlaceName: keepFinishedPlaceName,
  openAgent: openKeplerAgent,
  reachPlace: () => null,
  reachGuidance: ({ spec } = {}) => `Open Kepler on this task and pick the place labelled \`chain #${spec === undefined || spec === null || String(spec).trim() === "" ? "<spec>" : specNumber(spec)}: <stage>\`.`,
  operateGuidance: () => "Run launch, status, grill and wake helpers from the shared worktree; stages open as Kepler terminals or sessions on the task, and the status place refreshes every 30 seconds.",
  placeEnv: ({ env = process.env, deps = {} } = {}) => {
    try {
      return { [HOST_ENV_VAR]: "kepler", [KEPLER_API_BASE_ENV]: keplerApiBaseFor({ ...deps, env }) };
    } catch {
      return { [HOST_ENV_VAR]: "kepler" };
    }
  },
  resultLine: keplerResultLine,
  pauseLines: () => [],
});

/**
 * The fallback path: the detached `nohup` launch of the first filled slot's
 * command, stdout/stderr in the worktree's chain files folder
 * (`skillbook-<stage>-<agent>.log`). Provider authentication is user-managed;
 * the child inherits the resolved pins and ordinary environment but not
 * credential-like environment variables. The nohup path has no retry wrapper,
 * so the child gets its own attempt identity here instead of the caller's.
 */
export function launchDetached({
  stage,
  spec,
  pointers,
  worktreePath,
  spawnImpl = spawn,
  env = process.env,
}) {
  const slot = firstUsableSlot(stage, env);
  const command = buildSlotCommand(slot, pointers);
  const dir = chainFilesDir(worktreePath);
  mkdirSync(dir, { recursive: true });
  const log = join(dir, `skillbook-${stage}-${slot.agent}.log`);
  const logArg = isShellSafeToken(log) ? log : shellQuote(log);
  const inherited = agentEnvironment(env);
  for (const name of Object.values(STAGE_ENDING_ENV)) delete inherited[name];
  const childEnv =
    spec === undefined
      ? inherited
      : {
          ...inherited,
          [STAGE_ENDING_ENV.spec]: specNumber(spec),
          [STAGE_ENDING_ENV.stage]: stage,
          [STAGE_ENDING_ENV.attempt]: `nohup-${process.pid}-${Date.now()}-${randomUUID()}`,
          [STAGE_ENDING_ENV.worktree]: worktreePath,
        };
  const child = spawnImpl("sh", ["-c", `nohup ${command} > ${logArg} 2>&1 &`], {
    detached: true,
    stdio: "ignore",
    env: { ...childEnv, ...stageProgramEnvironment(slot.agent) },
  });
  child.unref?.();
  return { kind: "nohup", command, log };
}

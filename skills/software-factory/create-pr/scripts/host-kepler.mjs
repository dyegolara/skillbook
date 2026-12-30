/**
 * host-kepler.mjs — the Kepler host on the shared host contract. Its ids and
 * adapter ids live only here; the helpers call the contract and name no host.
 */
import { spawn } from "node:child_process";
import { mkdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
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
} from "./chain-wrapper.mjs";
import { isShellSafeToken, resolveEffort, resolveModel, resolveProviderSlots } from "./env-defaults.mjs";
import { readTerminalPlaceText } from "./kepler-ws-place-text.mjs";

export const KEPLER_DATA_DIR = join(homedir(), ".kepler-server", "data");

const KEPLER_API_BASE_ENV = "SKILLBOOK_KEPLER_API_BASE";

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
    const error = new Error(`${agent} has no Kepler adapter — ${consequence}`);
    error.code = NO_KEPLER_ADAPTER;
    throw error;
  }
  return adapterId;
}

export function readKeplerApiBase({ dataDir = KEPLER_DATA_DIR } = {}) {
  const host = readFileSync(join(dataDir, "server.host"), "utf8").trim();
  const port = readFileSync(join(dataDir, "server.port"), "utf8").trim();
  if (host === "" || port === "") throw new Error(`Kepler server host/port missing in ${dataDir}`);
  return `http://${host}:${port}`;
}

function keplerFilesReadable(dataDir = KEPLER_DATA_DIR) {
  try {
    const host = readFileSync(join(dataDir, "server.host"), "utf8").trim();
    const port = readFileSync(join(dataDir, "server.port"), "utf8").trim();
    return host !== "" && port !== "";
  } catch {
    return false;
  }
}

const CHAIN_LABEL = /^chain #\d+: /;
const ID_FLAG_HINT = "--repo-id/--worktree-id/--task-id";

// The bootstrap flags, and the one place the three field names are spelled:
// `toIdFlags` reads them from this table to construct the named triple.
const ID_FIELD_BY_FLAG = {
  "--repo-id": "repoId",
  "--worktree-id": "worktreeId",
  "--task-id": "taskId",
};

/**
 * The bootstrap flags as given: the three named fields travel together, so
 * each is `undefined` only when no flags were passed at all.
 *
 * @typedef {Object} IdFlags
 * @property {string|undefined} repoId
 * @property {string|undefined} worktreeId
 * @property {string|undefined} taskId
 */

/**
 * The repo/worktree/task id triple identifying the task a stage acts on.
 * Every triple is built by `toIdFlags`; a resolved triple is fully populated
 * before any launch.
 *
 * @typedef {Object} TaskIds
 * @property {string} repoId
 * @property {string} worktreeId
 * @property {string} taskId
 */

/**
 * Construct the named triple from a bootstrap flags object or an anchor
 * terminal entry: exactly the three fields, strangers discarded. A missing
 * field stays `undefined`.
 *
 * @param {IdFlags|TaskIds|Object} source
 * @returns {IdFlags}
 */
function toIdFlags(source) {
  return Object.fromEntries(Object.values(ID_FIELD_BY_FLAG).map((field) => [field, source?.[field]]));
}

/**
 * The 0-or-3 rule: all three bootstrap flags together, or none. A partial
 * set is a hard usage error. `parseIdFlags` and `resolveIds` share this one
 * guard, so the rule and its message live in one place.
 *
 * @param {IdFlags} ids
 */
function assertCompleteIdFlags(ids) {
  const present = Object.values(ids).filter((value) => value !== undefined);
  if (present.length !== 0 && present.length !== 3) throw new Error(`id flags must be given together: ${ID_FLAG_HINT}`);
}

function normalizeIdFlags(flags) {
  if (flags === undefined || flags === null) return toIdFlags({});
  if (Array.isArray(flags)) return parseIdFlags(flags);
  const ids = toIdFlags(flags);
  assertCompleteIdFlags(ids);
  return ids;
}

/**
 * Pick the terminal whose repo/worktree/task ids the new terminal reuses.
 * When a spec is supplied, prefer only its matching chain terminal and never
 * reuse a differently labeled chain; otherwise preserve the worktree fallback.
 * Returns the chosen entry or null.
 */
export function pickAnchor(terminals, worktreePath, spec) {
  const onWorktree = (terminals ?? []).filter((entry) => entry && entry.worktreePath === worktreePath);
  if (spec !== undefined && spec !== null) {
    const expected = `chain #${specNumber(spec)}: `;
    const chain = onWorktree.find((entry) => String(entry.label ?? "").startsWith(expected));
    if (chain) return chain;
    if (onWorktree.some((entry) => CHAIN_LABEL.test(String(entry.label ?? "")))) return null;
    return onWorktree[0] ?? null;
  }
  const chain = onWorktree.find((entry) => CHAIN_LABEL.test(String(entry.label ?? "")));
  return chain ?? onWorktree[0] ?? null;
}

/**
 * Parse the fresh-run bootstrap ids from argv. All three flags together or
 * none: a partial set is a hard usage error. Returns an `IdFlags` value with
 * the three keys present — undefined when no flags were given.
 *
 * @returns {IdFlags}
 */
export function parseIdFlags(argv = []) {
  const flags = {};
  for (let i = 0; i < argv.length; i += 1) {
    const field = ID_FIELD_BY_FLAG[argv[i]];
    if (!field) continue;
    const value = argv[i + 1];
    if (value === undefined || value.startsWith("--")) {
      throw new Error(`missing value for ${argv[i]}`);
    }
    if (flags[field] !== undefined) {
      throw new Error(`duplicate ${argv[i]}`);
    }
    flags[field] = value;
    i += 1;
  }
  const ids = toIdFlags(flags);
  assertCompleteIdFlags(ids);
  return ids;
}

/** A failure to reach the terminal API at the connection level. */
export class ConnectionError extends Error {
  constructor(message, options) {
    super(message, options);
    this.name = "ConnectionError";
    this.code = "TERMINAL_API_UNREACHABLE";
  }
}

export function isConnectionError(error) {
  return error?.code === "TERMINAL_API_UNREACHABLE";
}

export async function requestJson(fetchImpl, url, init) {
  let response;
  try {
    response = await fetchImpl(url, init);
  } catch (cause) {
    throw new ConnectionError(cause?.message ?? String(cause), { cause });
  }
  if (!response.ok) throw new Error(`${init?.method ?? "GET"} ${url} -> HTTP ${response.status}`);
  let text;
  try {
    text = await response.text();
  } catch (cause) {
    throw new ConnectionError(cause?.message ?? String(cause), { cause });
  }
  return text === "" ? null : JSON.parse(text);
}

/**
 * Resolve the repo/worktree/task ids: explicit flags win, otherwise derive
 * them from an anchor terminal on the worktree. Throws a clear error when
 * neither yields ids. Connection-level failures are tagged so callers can
 * classify them; every other failure is a hard error.
 *
 * @param {{ apiBase: string, fetchImpl?: typeof fetch, worktreePath: string, flags?: IdFlags, spec?: string|number }} options
 * @returns {Promise<TaskIds>}
 */
export async function resolveIds({ apiBase, fetchImpl = fetch, worktreePath, flags = {}, spec }) {
  const explicit = normalizeIdFlags(flags);
  if (Object.values(explicit).some((value) => value !== undefined)) return explicit;

  const terminals = await requestJson(fetchImpl, `${apiBase}/terminal/list`);
  const anchor = pickAnchor(terminals, worktreePath, spec);
  if (!anchor) throw new Error(`no terminal${spec === undefined ? "" : ` matching spec #${spec}`} on ${worktreePath} and no ${ID_FLAG_HINT} flags — cannot derive ids`);
  // The anchor is an external `GET /terminal/list` entry: construct it like
  // every other triple.
  return toIdFlags(anchor);
}

/**
 * Reach the API: resolve the base location, then the ids, classifying only
 * connection-level failures. Returns `{ ok: true, apiBase, ids }` on the
 * resolved path, or `{ ok: false, error }` when the API is unreachable — the
 * caller maps that to its own fallback. A reachable API with a bad response
 * (HTTP error, malformed body, anchorless hard error) is a hard error and
 * propagates, so no caller degrades silently against a live server.
 *
 * @param {{ apiBase?: string, dataDir?: string, fetchImpl?: typeof fetch, worktreePath: string, flags?: IdFlags, spec?: string|number }} options
 * @returns {Promise<{ ok: true, apiBase: string, ids: TaskIds } | { ok: false, error: Error }>}
 */
export async function reachApi({ apiBase, dataDir, fetchImpl = fetch, worktreePath, flags, spec }) {
  let resolvedBase;
  try {
    resolvedBase = apiBase ?? readKeplerApiBase({ dataDir });
  } catch (error) {
    return { ok: false, error }; // the API location is unknown: connection-level
  }

  let ids;
  try {
    ids = await resolveIds({ apiBase: resolvedBase, fetchImpl, worktreePath, flags, spec });
  } catch (error) {
    if (!isConnectionError(error)) throw error; // reachable API, bad response: hard error
    return { ok: false, error };
  }

  return { ok: true, apiBase: resolvedBase, ids };
}

/**
 * The shared session-create orchestration for the two session routes (the
 * grill's pin step and the wake's plain create): create a session on the task
 * with the caller's adapter, rename it to the route's label, run the route's
 * optional pre-send step, then send the route's prompt. A missing adapter is
 * a hard error before any request. A create response without a sessionId is a
 * hard error before any session exists; every failure after creation carries
 * the session's id (`error.sessionId`) and is a hard error, so a caller must
 * never fall back once a session exists.
 *
 * @param {{ label: string, prompt: string, beforeSend?: (sessionId: string) => Promise<void>, ids: TaskIds, worktreePath: string, apiBase: string, fetchImpl?: typeof fetch, adapterId: string }} options
 * @returns {Promise<{ sessionId: string, label: string }>}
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
    error.sessionId = sessionId;
    throw error;
  }

  return { sessionId, label };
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
  const fallback = (error) => ({ path: fallbackPath, label, reason: error.message, ...fallbackExtra });
  const reached = await reachApi({
    apiBase: deps.apiBase,
    dataDir: deps.dataDir,
    fetchImpl,
    worktreePath,
    flags: normalizeIdFlags(flags),
  });
  if (!reached.ok) return fallback(reached.error);
  const { apiBase, ids } = reached;

  try {
    const created = await create({ label, prompt, ids, worktreePath, apiBase, fetchImpl });
    return { path: "api", ...created };
  } catch (error) {
    // Never fall back once a session exists; failures after creation carry its id.
    if (isConnectionError(error) && !error.sessionId) return fallback(error);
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
    worktreePath: entry.worktreePath,
    label: entry.label,
    terminalId: entry.id,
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
    .map((e) => ({ path: "api", placeId: e.id, terminalId: e.id, label: String(e.label ?? ""), worktreePath: e.worktreePath, apiBase }));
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
  env = process.env,
  deps = {},
}) {
  const normalizedFlags = normalizeIdFlags(flags);
  const fetchImpl = deps.fetchImpl ?? fetch;
  if (existing) {
    const apiBase = keplerApiBaseFor(deps);
    return {
      path: "api",
      label,
      terminalId: existing.terminalId,
      placeId: existing.terminalId,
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
  });
  if (!reached.ok) {
    if (relaunch || kind === "status") throw reached.error;
    const detached = launchDetached({ stage, pointers, worktreePath, spawnImpl: deps.spawnImpl, env });
    return { detached: true, path: "nohup", ...detached, reason: reached.error.message, label };
  }
  const started = await requestJson(fetchImpl, `${reached.apiBase}/terminal/start`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ ...reached.ids, worktreePath, label }),
  });
  const terminalId = started?.terminalId;
  if (!terminalId) throw new Error("Kepler terminal start returned no terminalId");
  return {
    path: "api",
    label,
    terminalId,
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
    body: JSON.stringify({ terminalId: place.terminalId, input: text }),
  });
}

function readKeplerPlaceText(place, deps = {}) {
  return readTerminalPlaceText({
    apiBase: place.apiBase,
    terminalId: place.terminalId,
    WebSocketImpl: deps.WebSocketImpl,
    timeoutMs: VERIFY_TIMEOUT_MS,
  });
}

async function closeKeplerPlace(place, deps = {}) {
  await requestJson(deps.fetchImpl ?? fetch, `${place.apiBase}/terminal/close`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ terminalId: place.terminalId }),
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
  env = process.env,
  deps = {},
}) {
  const contextDeps = { ...deps, fetchImpl: deps.fetchImpl ?? fetch, worktreePath };
  if (kind === "grill") {
    try {
      grillPin(env);
    } catch (error) {
      if (error.code !== NO_KEPLER_ADAPTER) throw error;
      return { path: "pause", label, reason: error.message };
    }
    return runSessionHelper({
      label,
      prompt,
      flags,
      deps: contextDeps,
      fallbackPath: "pause",
      create: (context) => createGrillSession({ ...context, env }),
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
  if (tool === "launch-stage" && result.path === "api") {
    return [
      result.reused
        ? `launch-stage: delivered ${result.label} into Kepler terminal ${result.terminalId}`
        : `launch-stage: launched ${result.label} in Kepler terminal ${result.terminalId}`,
    ];
  }
  if (tool === "launch-stage" && result.path === "nohup") {
    return [`launch-stage: ${result.reason} — used nohup fallback`];
  }
  if (tool === "open-grill-session" && result.path === "api") {
    return [`open-grill-session: opened ${result.label} as Kepler session ${result.sessionId}`];
  }
  if (tool === "open-wake-session" && result.path === "api") {
    return [`open-wake-session: woke ${result.label} as Kepler session ${result.sessionId}`];
  }
  return [];
}

/** The Kepler host on the shared host contract. */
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
  freeFinishedPlaceName: ({ label }) => label,
  openAgent: openKeplerAgent,
  reachPlace: () => null,
  reachGuidance: ({ spec } = {}) => `Open Kepler on this task and pick the place labelled \`chain #${spec === undefined || spec === null || String(spec).trim() === "" ? "<spec>" : specNumber(spec)}: <stage>\`.`,
  operateGuidance: () => "Run launch, status, grill and wake helpers from the shared worktree; stages open as Kepler terminals or sessions on the task, and the status place refreshes every 30 seconds.",
  placeEnv: ({ env = process.env, deps = {} } = {}) => {
    try {
      return { SKILLBOOK_HOST: "kepler", [KEPLER_API_BASE_ENV]: keplerApiBaseFor({ ...deps, env }) };
    } catch {
      return { SKILLBOOK_HOST: "kepler" };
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
 * credential-like environment variables.
 */
export function launchDetached({ stage, pointers, worktreePath, spawnImpl = spawn, env = process.env }) {
  const slot = firstUsableSlot(stage, env);
  const command = buildSlotCommand(slot, pointers);
  const dir = chainFilesDir(worktreePath);
  mkdirSync(dir, { recursive: true });
  const log = join(dir, `skillbook-${stage}-${slot.agent}.log`);
  const logArg = isShellSafeToken(log) ? log : shellQuote(log);
  const child = spawnImpl("sh", ["-c", `nohup ${command} > ${logArg} 2>&1 &`], {
    detached: true,
    stdio: "ignore",
    env: agentEnvironment(env),
  });
  child.unref?.();
  return { path: "nohup", command, log };
}

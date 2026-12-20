/**
 * host-kepler.mjs — the Kepler peer. The HTTP methods, paths, bodies, and
 * order are the ones launch-stage.mjs used before the split.
 */
import { spawn } from "node:child_process";
import { readFileSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { AGENT_COMMANDS } from "./agent-commands.mjs";
import { confirmStarted } from "./host-place.mjs";
import {
  SentinelTimeoutError,
  sentinelSeen,
  sleep,
  stripAnsi,
} from "./host-place.mjs";
import { readTerminalPlaceText } from "./kepler-ws-place-text.mjs";
import {
  VERIFY_MAX_RELAUNCHES,
  VERIFY_POLL_INTERVAL_MS,
  VERIFY_TIMEOUT_MS,
  agentEnvironment,
  buildSlotCommand,
  buildTerminalInput,
  firstUsableSlot,
  specNumber,
  stageSentinel,
  writeLaunchScript,
} from "./chain-wrapper.mjs";

export const KEPLER_DATA_DIR = join(homedir(), ".kepler-server", "data");

/**
 * The one no-Kepler-adapter error code: the grill's route reads it to take
 * the manual pause; every other caller treats the error as a hard error.
 */
export const NO_KEPLER_ADAPTER = "NO_KEPLER_ADAPTER";

/**
 * The Agent row's Kepler adapter id, or the one no-Kepler-adapter error naming
 * the Agent and the caller's consequence. `hermes` has no adapter (ADR-0019),
 * so the grill and the wake share this check and this message shape instead of
 * each keeping a wording of its own. The check takes the Agent and looks its
 * own row up in the launch table: the Agent and its row are one value, so no
 * caller passes a row it already resolved.
 */
export function keplerAdapterId(agent, consequence) {
  const adapterId = AGENT_COMMANDS[agent]?.adapterId;
  if (adapterId === undefined) {
    const error = new Error(`${agent} has no Kepler adapter — ${consequence}`);
    error.code = NO_KEPLER_ADAPTER;
    throw error;
  }
  return adapterId;
}


/**
 * Read the terminal's place text. Current Kepler returns 404 on
 * `GET /terminal/buffer`; then the adapter reads over `/ws` (ADR-0028). Older
 * fakes that still answer the buffer route keep working in unit tests. A
 * non-string body is a hard error — it must never pass as "sentinel absent".
 */
export async function readTerminalBuffer({ apiBase, fetchImpl = fetch, terminalId, WebSocketImpl }) {
  const url = `${apiBase}/terminal/buffer?terminalId=${encodeURIComponent(terminalId)}`;
  let response;
  try {
    response = await fetchImpl(url);
  } catch (cause) {
    throw new ConnectionError(cause?.message ?? String(cause), { cause });
  }
  if (response.ok) {
    const text = await response.text();
    const body = text === "" ? null : JSON.parse(text);
    if (typeof body !== "string") {
      throw new Error(`Kepler terminal buffer for ${terminalId} was not a JSON string`);
    }
    return stripAnsi(body);
  }
  if (response.status === 404) {
    return readTerminalPlaceText({
      apiBase,
      terminalId,
      WebSocketImpl,
      timeoutMs: VERIFY_TIMEOUT_MS,
      pollIntervalMs: VERIFY_POLL_INTERVAL_MS,
    });
  }
  throw new Error(`GET ${url} -> HTTP ${response.status}`);
}

/**
 * Poll the terminal buffer until the executed sentinel appears, then return.
 * The first read is immediate; each later read follows one poll interval, up
 * to the timeout's worth of polls. A timed-out wait throws
 * `SentinelTimeoutError` — the one failure the helper's post-injection check
 * treats as a wedge.
 * Every other failure (HTTP error, connection failure, malformed body) is a
 * hard error and propagates.
 */
export async function waitForSentinel({
  apiBase,
  fetchImpl = fetch,
  terminalId,
  sentinel,
  timeoutMs = VERIFY_TIMEOUT_MS,
  pollIntervalMs = VERIFY_POLL_INTERVAL_MS,
  sleepImpl = sleep,
  relaunched = false,
}) {
  const polls = Math.max(1, Math.ceil(timeoutMs / pollIntervalMs));
  for (let poll = 0; poll < polls; poll += 1) {
    if (poll > 0) await sleepImpl(pollIntervalMs);
    const buffer = await readTerminalBuffer({ apiBase, fetchImpl, terminalId });
    if (sentinelSeen(buffer, sentinel)) return buffer;
  }
  throw new SentinelTimeoutError({ terminalId, sentinel, timeoutMs, relaunched });
}

export function readKeplerApiBase({ dataDir = KEPLER_DATA_DIR } = {}) {
  const host = readFileSync(join(dataDir, "server.host"), "utf8").trim();
  const port = readFileSync(join(dataDir, "server.port"), "utf8").trim();
  if (host === "" || port === "") {
    throw new Error(`Kepler server host/port missing in ${dataDir}`);
  }
  return `http://${host}:${port}`;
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
  if (present.length !== 0 && present.length !== 3) {
    throw new Error(`id flags must be given together: ${ID_FLAG_HINT}`);
  }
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
  if (!response.ok) {
    throw new Error(`${init?.method ?? "GET"} ${url} -> HTTP ${response.status}`);
  }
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
  const explicit = toIdFlags(flags);
  assertCompleteIdFlags(explicit);
  if (Object.values(explicit).some((value) => value !== undefined)) return explicit;

  const terminals = await requestJson(fetchImpl, `${apiBase}/terminal/list`);
  const anchor = pickAnchor(terminals, worktreePath, spec);
  if (!anchor) {
    const specHint = spec === undefined ? "" : ` matching spec #${spec}`;
    throw new Error(`no terminal${specHint} on ${worktreePath} and no ${ID_FLAG_HINT} flags — cannot derive ids`);
  }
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
 * The shared hard-error report for the two session routes (`open-grill-session`
 * and `open-wake-session`): the route's tool name and the error's message,
 * plus the created session's id when the failure happened after the session
 * existed — so nothing is lost silently. The tool name is the routes' one
 * difference; the shape lives here once.
 */
export function failureLines(toolName, error) {
  const lines = [`${toolName}: ${error.message}`];
  if (error.sessionId) {
    lines.push(`${toolName}: session ${error.sessionId} was already created — terminate it or reuse it`);
  }
  return lines;
}

/**
 * The shared session-create orchestration for the two session routes (the
 * grill's pin step and the wake's plain create): create a session on the task
 * with the caller's adapter, rename it to the route's label, run the route's
 * optional pre-send step, then send the route's prompt. The route-specific
 * pieces are exactly the label, the prompt, the adapter and `beforeSend` —
 * the routes keep those in their own modules (ADR-0006's route separation). A
 * missing adapter is a hard error before any request. A create response
 * without a sessionId is a hard error before any session exists; every failure
 * after creation carries the session's id (`error.sessionId`) and is a hard
 * error, so a caller must never fall back once a session exists.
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
 * The shared shell for the two session routes (`open-grill-session` and
 * `open-wake-session`): reach the agent API, create the route's labeled
 * session through its own `create` step, emit the route's success line or its
 * fallback lines, and never fall back once a session exists. The route keeps
 * its label, prompt, create step, fallback path/extra and line texts (the
 * route separation of ADR-0006); the twin `openXSession → reachApi → create →
 * fallback` shape lives here once. Emission goes through `deps.write`, like
 * the launch path's injection.
 *
 * @param {{
 *   label: string,
 *   prompt: string,
 *   create: (context: { label: string, prompt: string, ids: TaskIds, worktreePath: string, apiBase: string, fetchImpl: typeof fetch }) => Promise<{ sessionId: string, label: string }>,
 *   flags?: IdFlags,
 *   deps?: Object,
 *   fallbackPath?: string,
 *   fallbackExtra?: Object,
 *   successLine: (result: { label: string, sessionId: string }) => string,
 *   fallbackLines: (result: { label: string, reason: string }) => string[],
 * }} options
 * @returns {Promise<{ path: string, label: string, sessionId?: string, reason?: string }>}
 */
export async function runSessionHelper({
  label,
  prompt,
  create,
  flags,
  deps = {},
  fallbackPath = "fallback",
  fallbackExtra = {},
  successLine,
  fallbackLines,
}) {
  const { fetchImpl = fetch, worktreePath = process.cwd() } = deps;
  const write = deps.write ?? ((line) => process.stdout.write(`${line}\n`));
  const fallback = (error) => ({ path: fallbackPath, label, reason: error.message, ...fallbackExtra });
  const emit = (result) => {
    if (result.path === "api") write(successLine(result));
    else for (const line of fallbackLines(result)) write(line);
    return result;
  };

  const reached = await reachApi({ apiBase: deps.apiBase, dataDir: deps.dataDir, fetchImpl, worktreePath, flags });
  if (!reached.ok) return emit(fallback(reached.error));
  const { apiBase, ids } = reached;

  try {
    const created = await create({ label, prompt, ids, worktreePath, apiBase, fetchImpl });
    return emit({ path: "api", ...created });
  } catch (error) {
    // Never fall back once a session exists; failures after creation carry its id.
    if (isConnectionError(error) && !error.sessionId) return emit(fallback(error));
    throw error;
  }
}

/**
 * The shared CLI boot for the two session routes: when the route module is the
 * invoked script, run `main` and report a hard error through `failureLines`,
 * so the catch shape exists once. `moduleUrl` is the route's own
 * `import.meta.url` — this module's URL is never the invoked one.
 */
export function runSessionCli({ toolName, moduleUrl, main }) {
  if (
    process.argv[1] &&
    realpathSync(fileURLToPath(moduleUrl)) === realpathSync(process.argv[1])
  ) {
    main().catch((error) => {
      for (const line of failureLines(toolName, error)) console.error(line);
      process.exitCode = 1;
    });
  }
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

/**
 * The reachable-API path: start the labeled terminal with the resolved ids,
 * write the retry wrapper byte-identically to a temp file, then inject the
 * one short `bash <file>` line. Any failure here is a hard error — once
 * `POST /terminal/start` may have created a terminal, the caller must never
 * fall back to `nohup` (that would double-launch the stage).
 *
 * A later `code-review-loop` round reuses an existing labeled terminal when
 * one is already on the worktree (ADR-0024): inject only, no second start.
 *
 * @param {{ stage: string, spec: number|string, label: string, pointers: string, ids: TaskIds, worktreePath: string, apiBase: string, fetchImpl?: typeof fetch, sleepImpl?: (ms: number) => Promise<void>, env?: Object }} options
 */
export async function launchInTerminal({
  stage,
  spec,
  label,
  pointers,
  ids,
  worktreePath,
  apiBase,
  fetchImpl = fetch,
  sleepImpl = sleep,
  env = process.env,
}) {
  const reuseReview =
    stage === "code-review-loop"
      ? await findLabeledTerminal({ apiBase, fetchImpl, worktreePath, label })
      : null;
  const reused = Boolean(reuseReview?.terminalId);

  const startTerminal = async () => {
    const started = await requestJson(fetchImpl, `${apiBase}/terminal/start`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ...ids, worktreePath, label }),
    });
    const terminalId = started?.terminalId;
    if (!terminalId) throw new Error("Kepler terminal start returned no terminalId");
    return terminalId;
  };

  const sentinel = stageSentinel(spec, stage);
  const scriptPath = writeLaunchScript(stage, spec, pointers, worktreePath, env);
  const input = buildTerminalInput(scriptPath);
  const placeOf = (terminalId) => ({ terminalId, placeId: terminalId });
  const inject = (place) =>
    requestJson(fetchImpl, `${apiBase}/terminal/input`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ terminalId: place.terminalId, input }),
    });
  const openPlace = reused
    ? async () => placeOf(reuseReview.terminalId)
    : async () => placeOf(await startTerminal());
  const place = await openPlace();
  const bufferBaseline = reused
    ? stripAnsi(await readTerminalBuffer({ apiBase, fetchImpl, terminalId: place.terminalId }))
    : undefined;
  await inject(place);
  // The wrapper prints the sentinel immediately on execution, so a wait
  // that times out means the command never started. Closing, not
  // re-injecting, is what makes no-double-launch structural — except on a
  // reused reviewer terminal, where close would drop the persistent place.
  const confirmed = await confirmStarted({
    place,
    sentinel,
    bufferBaseline,
    sleepImpl,
    readBuffer: (current) => readTerminalBuffer({ apiBase, fetchImpl, terminalId: current.terminalId }),
    close: reused
      ? async () => {}
      : (current) =>
          requestJson(fetchImpl, `${apiBase}/terminal/close`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ terminalId: current.terminalId }),
          }),
    openPlace,
    inject,
  });
  return { terminalId: confirmed.terminalId, label, reused };
}

/**
 * The fallback path: the detached `nohup` launch of the first filled slot's
 * command, stdout/stderr in /tmp/skillbook-<stage>-<agent>.log. Provider authentication is user-managed; the
 * child inherits the resolved pins and ordinary environment but not
 * credential-like environment variables.
 */
export function launchDetached({ stage, pointers, spawnImpl = spawn, env = process.env }) {
  const slot = firstUsableSlot(stage, env);
  const command = buildSlotCommand(slot, pointers);
  const log = `/tmp/skillbook-${stage}-${slot.agent}.log`;
  const child = spawnImpl("sh", ["-c", `nohup ${command} > ${log} 2>&1 &`], {
    detached: true,
    stdio: "ignore",
    env: agentEnvironment(env),
  });
  child.unref?.();
  return { path: "nohup", command, log };
}

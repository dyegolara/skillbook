/**
 * kepler-ids.mjs — the Kepler host's id flags, anchor and session resolution,
 * HTTP request helper, and API-base location.
 *
 * Ids stay inside the Kepler host modules: the helpers carry no id flags in
 * the stage instructions. A fresh chain resolves its id triple from the
 * conversation's `KEPLER_SESSION_ID`; a mid-chain launch prefers an anchor
 * terminal on the worktree.
 */
import { readFileSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { specNumber } from "./chain-wrapper.mjs";

export const KEPLER_DATA_DIR = join(homedir(), ".kepler-server", "data");

export const KEPLER_API_BASE_ENV = "SKILLBOOK_KEPLER_API_BASE";

const ID_FLAG_HINT = "--repo-id/--worktree-id/--task-id";
const CHAIN_LABEL = /^chain #\d+: /;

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

export function normalizeIdFlags(flags) {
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

export function readKeplerApiBase({ dataDir = KEPLER_DATA_DIR } = {}) {
  const host = readFileSync(join(dataDir, "server.host"), "utf8").trim();
  const port = readFileSync(join(dataDir, "server.port"), "utf8").trim();
  if (host === "" || port === "") throw new Error(`Kepler server host/port missing in ${dataDir}`);
  return `http://${host}:${port}`;
}

export function keplerFilesReadable(dataDir = KEPLER_DATA_DIR) {
  try {
    readKeplerApiBase({ dataDir });
    return true;
  } catch {
    return false;
  }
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

/** Path equality with a symlink-tolerant fallback for the worktree match. */
function pathsMatch(a, b) {
  if (!a || !b) return false;
  if (a === b) return true;
  try {
    return realpathSync(a) === realpathSync(b);
  } catch {
    return false;
  }
}

/**
 * Resolve the id triple from the conversation's Kepler session when the
 * terminal list has no anchor. The session must carry the conversation's
 * `KEPLER_SESSION_ID` and the worktree; an incomplete or missing triple is a
 * hard error, never an empty launch.
 */
async function idsFromSession({ apiBase, fetchImpl, worktreePath, env, spec }) {
  const base = `no terminal${spec === undefined ? "" : ` matching spec #${spec}`} on ${worktreePath} and no ${ID_FLAG_HINT} flags`;
  const rawSessionId = env?.KEPLER_SESSION_ID;
  const sessionId = rawSessionId === undefined || rawSessionId === null ? "" : String(rawSessionId).trim();
  if (sessionId === "") throw new Error(`${base} — cannot derive ids`);

  const sessions = await requestJson(fetchImpl, `${apiBase}/agent/sessions`);
  const session = (Array.isArray(sessions) ? sessions : []).find(
    (entry) => entry && entry.id === sessionId && pathsMatch(entry.worktreePath, worktreePath)
  );
  if (!session) {
    throw new Error(`${base} and no Kepler session ${sessionId} on ${worktreePath} — cannot derive ids`);
  }
  const ids = toIdFlags(session);
  if (Object.values(ids).some((value) => value === undefined || value === null || String(value) === "")) {
    throw new Error(`Kepler session ${sessionId} on ${worktreePath} has no repoId/worktreeId/taskId — cannot derive ids`);
  }
  return ids;
}

/**
 * Resolve the repo/worktree/task ids: explicit flags win, otherwise derive
 * them from an anchor terminal on the worktree, otherwise from the
 * conversation's Kepler session (`KEPLER_SESSION_ID`). Throws a clear error
 * when none yields ids. Connection-level failures are tagged so callers can
 * classify them; every other failure is a hard error.
 *
 * @param {{ apiBase: string, fetchImpl?: typeof fetch, worktreePath: string, flags?: IdFlags, spec?: string|number, env?: Object }} options
 * @returns {Promise<TaskIds>}
 */
export async function resolveIds({ apiBase, fetchImpl = fetch, worktreePath, flags = {}, spec, env = process.env }) {
  const explicit = normalizeIdFlags(flags);
  if (Object.values(explicit).some((value) => value !== undefined)) return explicit;

  const terminals = await requestJson(fetchImpl, `${apiBase}/terminal/list`);
  const anchor = pickAnchor(terminals, worktreePath, spec);
  if (anchor) {
    // The anchor is an external `GET /terminal/list` entry: construct it like
    // every other triple.
    return toIdFlags(anchor);
  }
  return idsFromSession({ apiBase, fetchImpl, worktreePath, env, spec });
}

/**
 * Reach the API: resolve the base location, then the ids, classifying only
 * connection-level failures. Returns `{ ok: true, apiBase, ids }` on the
 * resolved path, or `{ ok: false, error }` when the API is unreachable — the
 * caller maps that to its own fallback. A reachable API with a bad response
 * (HTTP error, malformed body, anchorless hard error) is a hard error and
 * propagates, so no caller degrades silently against a live server.
 *
 * @param {{ apiBase?: string, dataDir?: string, fetchImpl?: typeof fetch, worktreePath: string, flags?: IdFlags, spec?: string|number, env?: Object }} options
 * @returns {Promise<{ ok: true, apiBase: string, ids: TaskIds } | { ok: false, error: Error }>}
 */
export async function reachApi({ apiBase, dataDir, fetchImpl = fetch, worktreePath, flags, spec, env = process.env }) {
  let resolvedBase;
  try {
    resolvedBase = apiBase ?? readKeplerApiBase({ dataDir });
  } catch (error) {
    return { ok: false, error }; // the API location is unknown: connection-level
  }

  let ids;
  try {
    ids = await resolveIds({ apiBase: resolvedBase, fetchImpl, worktreePath, flags, spec, env });
  } catch (error) {
    if (!isConnectionError(error)) throw error; // reachable API, bad response: hard error
    return { ok: false, error };
  }

  return { ok: true, apiBase: resolvedBase, ids };
}

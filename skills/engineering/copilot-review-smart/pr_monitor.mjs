#!/usr/bin/env node
/**
 * pr_monitor.mjs — SMART Copilot review watchdog (portable, multi-repo).
 *
 * Reference implementation of the copilot-review-smart skill. Plain ESM
 * JavaScript — no build step, runs on any agent runtime with Node >= 18
 * and an authenticated `gh` CLI. See docs/adr/0002 for the standard.
 *
 * Replaces the naive ping-pong loop that kept posting "@copilot code review"
 * every day even after Copilot had already said everything passes.
 *
 * Env config:
 *   PR_MONITOR_REPOS       (required) "owner/repo1,owner/repo2"
 *   PR_MONITOR_PR          (optional) single PR scope: "owner/repo#123"
 *   PR_MONITOR_STATE_PATH  state file (default ~/.cache/pr-monitor/state.json)
 *   PR_MONITOR_REPORT      "jsonl" / "1" => emit agent-facing JSON lines
 *   PR_MONITOR_MODEL       model for the decision LLM
 *   PR_MONITOR_LLM_ENDPOINT  chat-completions endpoint for the decision LLM
 *                          (default https://openrouter.ai/api/v1/chat/completions)
 *   PR_MONITOR_LLM_API_KEY  credential for that endpoint
 *                          (default: OPENROUTER_API_KEY)
 *   PR_MONITOR_LLM_CMD     explicit decider command: decision request on stdin,
 *                          JSON decision ({"action","reason"}) on stdout
 *   PR_MONITOR_LLM_CMD_TIMEOUT_MS  decision command timeout (default 60000)
 *   OPENROUTER_API_KEY     default credential for the OpenRouter endpoint
 *                          (or in ~/.hermes/.env / ~/.pr-monitor.env)
 *   (auto)                 with none of the above defined, a Tick launched
 *                          from an agent session decides with that agent's
 *                          own CLI and model (pi, Claude Code or opencode)
 *                          when discoverable
 *   DRY_RUN=1              print would-be comments; never post, never persist
 *
 * CLI flags:
 *   --repo owner/repo      repo scope (repeatable)
 *   --repos a/b,c/d        repo scope (comma-separated)
 *   --pr owner/repo#123    single PR scope (or GitHub PR URL)
 *   --json-report          emit one JSON line per PR plus one overall line
 */

import { execFile, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { promisify } from "node:util";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { decideWithLlm, newestRebaseRequestTsMs, NoDecisionSourceError } from "./decision.mjs";
import { resolveAutoDecisionSource } from "./agents.mjs";
import { DECISION_SOURCES, NO_DECISION_SOURCE_REASON } from "./decision_source.mjs";
import { isPidAlive, tickInFlight } from "./tick_liveness.mjs";
import { prStateFetchFailureReason } from "./collection_failure.mjs";

/** The Tick's public liveness reader; the rule lives in tick_liveness.mjs so
 * the read-only projection can share it without importing this module. */
export { tickInFlight };

const execFileP = promisify(execFile);

const STATE_PATH = process.env.PR_MONITOR_STATE_PATH ||
  path.join(os.homedir(), ".cache", "pr-monitor", "state.json");

const COPILOT_SUBSTR = "copilot";
const DEFAULT_LLM_ENDPOINT = "https://openrouter.ai/api/v1/chat/completions";
const DEFAULT_MODEL = "deepseek/deepseek-v4-flash-0731";
const DECISION_COMMAND_DEFAULT_TIMEOUT_MS = 60_000;
const DECISION_COMMAND_MAX_OUTPUT_BYTES = 1024 * 1024;
const DRY_RUN = process.env.DRY_RUN === "1";

// Don't re-ping Copilot on the same head sha more often than this. This is
// the key guard that prevents the previous infinite daily ping loop.
const PING_MIN_INTERVAL_HOURS = 12;
// Minimum age of the newest Copilot review before we'd consider re-reviewing
// the same sha (room for Copilot to actually post before we ping again).
const COOLDOWN_AFTER_REVIEW_HOURS = 6;

// Rebase retry policy: a conflicted PR must NOT deadlock. After a rebase
// request (ours or the human's), wait REBASE_RETRY_HOURS for branch movement;
// if the PR is STILL dirty, re-ping — up to REBASE_MAX_PINGS per head sha.
// Exhausted => notify the owner once (per sha) and retry weekly.
const REBASE_RETRY_HOURS = 6;
const REBASE_PING_MIN_INTERVAL_HOURS = 6;
const REBASE_MAX_PINGS = 3;
const REBASE_STALE_RETRY_HOURS = 24 * 7;

// A very recent last commit means an agent is (probably) still pushing work:
// hold ALL Copilot pings until the branch goes quiet. (notify_ready is
// exempt — it never touches GitHub.)
const ACTIVE_WORK_QUIET_HOURS = 3;
const REVIEW_FIX_MAX_PINGS = 3;
const LLM_RETRY_HOURS = 1;
const NO_DECISION_SOURCE_RECHECK_HOURS = 24;
// Mergeability is computed asynchronously by GitHub and has no webhook
// event; re-check once an hour while it is unknown.
const MERGE_UNKNOWN_RECHECK_HOURS = 1;
const STATE_LOCK_PATH = `${STATE_PATH}.lock`;
const STATE_LOCK_TIMEOUT_MS = 30_000;
const STATE_LOCK_RETRY_MS = 200;
const STATE_LOCK_STALE_MS = 10 * 60_000;
const STATE_LOCK_HEARTBEAT_MS = 60_000;

// Persisted Tick observability (ADR-0009): the per-PR Tick history is bounded
// so an idle watched repo cannot grow the state file forever, and the
// in-flight marker heartbeats so a projection can rule a crashed Tick dead
// (see tickInFlight).
const TICK_HISTORY_MAX = 20;
const TICK_IN_FLIGHT_HEARTBEAT_MS = 60_000;

const H = (h) => h * 3600_000;
const JSON_REPORT_ENV_VALUES = new Set(["1", "true", "json", "jsonl"]);

// ---------------------------------------------------------------------------
// helpers
// ---------------------------------------------------------------------------

function splitRepos(value) {
  return String(value || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

function parsePrRef(value) {
  const raw = String(value || "").trim();
  if (!raw) return null;
  const normalized = raw.replace(/^https?:\/\/github\.com\//i, "");
  const match = normalized.match(/^([^/\s]+\/[^/\s]+)#(\d+)$/) ||
    normalized.match(/^([^/\s]+\/[^/\s]+)\/pull\/(\d+)$/);
  if (!match) {
    throw new Error(
      `Invalid PR scope "${raw}". Use owner/repo#123 or https://github.com/owner/repo/pull/123`
    );
  }
  return { repo: match[1], num: Number(match[2]) };
}

function parseCliArgs(argv = []) {
  const repoArgs = [];
  let targetPr = null;
  let emitJsonReport = null;

  function nextValue(flag, index) {
    const value = argv[index + 1];
    if (!value || value.startsWith("--")) throw new Error(`${flag} requires a value`);
    return value;
  }

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--repo") {
      repoArgs.push(nextValue(arg, i));
      i++;
    } else if (arg === "--repos") {
      repoArgs.push(...splitRepos(nextValue(arg, i)));
      i++;
    } else if (arg === "--pr") {
      targetPr = parsePrRef(nextValue(arg, i));
      i++;
    } else if (arg === "--json-report") {
      emitJsonReport = true;
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }

  return {
    repos: repoArgs.length ? repoArgs : null,
    targetPr,
    emitJsonReport,
  };
}

function resolveInvocation(argv = process.argv.slice(2)) {
  const cli = parseCliArgs(argv);
  const envRepos = splitRepos(process.env.PR_MONITOR_REPOS || "");
  const envPr = parsePrRef(process.env.PR_MONITOR_PR || "");
  const envEmitJsonReport = JSON_REPORT_ENV_VALUES.has(
    String(process.env.PR_MONITOR_REPORT || "").trim().toLowerCase()
  );
  const repos = cli.repos ?? envRepos;
  const targetPr = cli.targetPr ?? envPr;
  const emitJsonReport = cli.emitJsonReport ?? envEmitJsonReport;

  if (repos.length > 0 && targetPr) {
    throw new Error(
      "Choose exactly one scope: repo(s) via --repo/--repos/PR_MONITOR_REPOS or a single PR via --pr/PR_MONITOR_PR."
    );
  }

  return { repos, targetPr, emitJsonReport };
}

async function runGh(args) {
  try {
    const { stdout } = await execFileP("gh", ["api", ...args]);
    try {
      return JSON.parse(stdout);
    } catch {
      return stdout;
    }
  } catch (e) {
    throw new Error(`gh failed: ${args.join(" ")}\n${String(e.stderr || e.message).trim()}`);
  }
}

/** Fetch a listing endpoint with per_page=100, following pages until empty.
 * Long-lived PRs (>30 comments) would otherwise silently lose transcript
 * entries — the exact comments the bot must read. */
async function ghPaginated(pathname) {
  return ghPaginatedWith(runGh, pathname);
}

async function ghPaginatedWith(runGhFn, pathname) {
  const items = [];
  const sep = pathname.includes("?") ? "&" : "?";
  for (let page = 1; ; page++) {
    const batch = await runGhFn([`${pathname}${sep}per_page=100&page=${page}`]);
    if (!Array.isArray(batch) || batch.length === 0) break;
    items.push(...batch);
    if (batch.length < 100) break;
  }
  return items;
}

/** Read KEY=VAL from an env file without printing it. Checked order:
 * process env, ~/.pr-monitor.env, ~/.hermes/.env (legacy deployed cron). */
function loadEnvKey(name) {
  if (process.env[name]) return process.env[name];
  for (const file of ["~/.pr-monitor.env", "~/.hermes/.env"]) {
    try {
      for (const line of fs.readFileSync(file.replace("~", os.homedir()), "utf8").split("\n")) {
        const t = line.trim();
        if (t.startsWith(name + "=")) return t.slice(name.length + 1).trim();
      }
    } catch {
      // missing file — fine
    }
  }
  return "";
}

function loadState(statePath = STATE_PATH) {
  try {
    return JSON.parse(fs.readFileSync(statePath, "utf8"));
  } catch {
    return {};
  }
}

function saveState(state, statePath = STATE_PATH) {
  const directory = path.dirname(statePath);
  fs.mkdirSync(directory, { recursive: true });
  let mode = null;
  try {
    mode = fs.statSync(statePath).mode & 0o777;
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  const tempPath = path.join(directory, `.${path.basename(statePath)}.${randomUUID()}.tmp`);
  let fd;
  try {
    fd = fs.openSync(tempPath, "wx", mode ?? 0o666);
    fs.writeFileSync(fd, JSON.stringify(state, null, 2));
    if (mode !== null) fs.fchmodSync(fd, mode);
    fs.closeSync(fd);
    fd = undefined;
    fs.renameSync(tempPath, statePath);
  } finally {
    try {
      if (fd !== undefined) fs.closeSync(fd);
    } finally {
      try {
        fs.unlinkSync(tempPath);
      } catch (error) {
        if (error.code !== "ENOENT") throw error;
      }
    }
  }
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function parseLockOwner(raw) {
  const text = String(raw || "").trim();
  if (!text) return null;
  try {
    const parsed = JSON.parse(text);
    if (Number.isInteger(parsed?.pid) && typeof parsed?.token === "string" && parsed.token) {
      return { pid: parsed.pid, token: parsed.token };
    }
  } catch {
    // fall through for legacy pid-only locks
  }
  const pid = Number(text.split(/\s+/, 1)[0]);
  return Number.isInteger(pid) && pid > 0 ? { pid, token: null } : null;
}

function readLockRecord(lockPath) {
  try {
    const raw = fs.readFileSync(lockPath, "utf8");
    return { raw, owner: parseLockOwner(raw) };
  } catch {
    return { raw: null, owner: null };
  }
}

function sameLockOwner(a, b) {
  return Boolean(a && b && a.pid === b.pid && a.token === b.token);
}

function startLockHeartbeat(fd, intervalMs = STATE_LOCK_HEARTBEAT_MS) {
  const timer = setInterval(() => {
    try {
      const now = new Date();
      fs.futimesSync(fd, now, now);
    } catch {
      // lock already released or replaced
    }
  }, intervalMs);
  timer.unref?.();
  return timer;
}

async function acquireStateLock({
  lockPath = STATE_LOCK_PATH,
  timeoutMs = STATE_LOCK_TIMEOUT_MS,
  retryMs = STATE_LOCK_RETRY_MS,
  staleMs = STATE_LOCK_STALE_MS,
} = {}) {
  fs.mkdirSync(path.dirname(lockPath), { recursive: true });
  const start = Date.now();
  while (true) {
    try {
      const fd = fs.openSync(lockPath, "wx");
      const owner = { pid: process.pid, token: randomUUID() };
      fs.writeFileSync(fd, JSON.stringify(owner));
      fs.fsyncSync(fd);
      return {
        fd,
        lockPath,
        owner,
        heartbeat: startLockHeartbeat(fd),
      };
    } catch (e) {
      if (e?.code !== "EEXIST") throw e;
      try {
        const stat = fs.statSync(lockPath);
        if (Date.now() - stat.mtimeMs > staleMs) {
          const current = readLockRecord(lockPath);
          if (!isPidAlive(current.owner?.pid)) {
            const latest = readLockRecord(lockPath);
            if (current.raw === latest.raw) {
              fs.rmSync(lockPath, { force: true });
              continue;
            }
          }
        }
      } catch {
        // lock disappeared between checks; retry
      }
      if (Date.now() - start >= timeoutMs) {
        throw new Error(`Timed out acquiring state lock: ${lockPath}`);
      }
      await sleep(retryMs);
    }
  }
}

function releaseStateLock(lock) {
  if (!lock) return;
  try {
    clearInterval(lock.heartbeat);
  } catch {
    // timer already cleared
  }
  try {
    const current = readLockRecord(lock.lockPath).owner;
    if (sameLockOwner(current, lock.owner)) {
      fs.rmSync(lock.lockPath, { force: true });
    }
  } catch {
    // lock already removed
  }
  try {
    fs.closeSync(lock.fd);
  } catch {
    // already closed
  }
}

// ---------------------------------------------------------------------------
// persisted in-flight Tick marker (observability, ADR-0009)
// ---------------------------------------------------------------------------

/**
 * The run-level in-flight marker written before a Tick starts and deleted on
 * a graceful exit. The persisted state gained one top-level field for it:
 *
 *   tick_in_flight: {
 *     pid:          number   — the Tick process id
 *     token:        string   — random per Tick; internal, for safe clearing
 *     started_at:   ISO-8601 — when this Tick started
 *     heartbeat_at: ISO-8601 — refreshed every TICK_IN_FLIGHT_HEARTBEAT_MS
 *   }
 *
 * A reader decides liveness from disk alone with tickInFlight(): a marker
 * whose pid is gone or whose heartbeat is stale is not running, so a Tick
 * that crashed mid-run is never read as in flight forever. DRY_RUN never
 * writes it.
 */
function inFlightMarker(token, nowMs = Date.now()) {
  const ts = new Date(nowMs).toISOString();
  return { pid: process.pid, token, started_at: ts, heartbeat_at: ts };
}

/** One heartbeat beat: refresh the in-flight marker only while this process
 * still owns the state lock the file's every other mutation uses. The Tick
 * holds that lock for its whole run, so a beat that finds a foreign or
 * missing lock must not load-modify-save over a concurrent writer's state.
 * Returns whether the beat wrote. */
export function heartbeatTickInFlight(owner, { lockPath = STATE_LOCK_PATH, statePath = STATE_PATH } = {}) {
  try {
    if (!sameLockOwner(readLockRecord(lockPath).owner, owner)) return false;
    const state = loadState(statePath);
    if (state.tick_in_flight?.token !== owner.token) return false;
    state.tick_in_flight.heartbeat_at = new Date().toISOString();
    saveState(state, statePath);
    return true;
  } catch {
    // best effort: the marker is advisory and must never break the Tick
    return false;
  }
}

function startTickInFlightHeartbeat(owner, {
  intervalMs = TICK_IN_FLIGHT_HEARTBEAT_MS,
  lockPath = STATE_LOCK_PATH,
} = {}) {
  const timer = setInterval(() => {
    heartbeatTickInFlight(owner, { lockPath });
  }, intervalMs);
  timer.unref?.();
  return timer;
}

/** Remove the in-flight marker only if it still belongs to `owner`; a crash
 * leaves it behind for tickInFlight() to rule dead. */
function clearTickInFlight(owner) {
  try {
    const state = loadState();
    if (state.tick_in_flight?.token !== owner?.token) return;
    delete state.tick_in_flight;
    saveState(state);
  } catch {
    // best effort
  }
}

async function postComment(repo, num, body, { dryRun = DRY_RUN, runGhFn = runGh, dryRunLogs = null } = {}) {
  if (dryRun) {
    if (Array.isArray(dryRunLogs)) dryRunLogs.push(`[DRY-RUN] ${repo}#${num}: ${body}`);
    return;
  }
  await runGhFn([`repos/${repo}/issues/${num}/comments`, "-f", `body=${body}`, "-X", "POST"]);
}

async function requestReview(repo, num, opts = {}) {
  await postComment(repo, num, "@copilot code review", opts);
}

async function requestFix(repo, num, commentUrls, opts = {}) {
  if (!commentUrls.length) return requestReview(repo, num, opts);
  await postComment(
    repo,
    num,
    `@copilot work on the issues mentioned in these comments ${commentUrls.join(" ")}`,
    opts
  );
}

/** Ask Copilot to resolve the PR's merge conflicts with origin/main. Do NOT
 * prescribe rebase: Copilot's environment cannot force-push, so it
 * integrates main via merge. What we demand is that the conflicts get
 * RESOLVED, wisely, preserving both branches' work. */
async function requestRebase(repo, num, opts = {}) {
  await postComment(
    repo,
    num,
    "@copilot resolve the merge conflicts between this branch and " +
      "origin/main. Be wise with the strategy: carefully preserve the " +
      "features and decisions of BOTH branches — do not silently drop or " +
      "overwrite either side unless it is part of the new features (this " +
      "branch over main). If you are not confident on a change or have a " +
      "question about a decision, consult the spec, tickets and " +
      "documentation to see if there could be any answer, if not, ask the " +
      "user.",
    opts
  );
}

function toMs(ts) {
  if (!ts) return null;
  const d = new Date(ts);
  return Number.isNaN(d.getTime()) ? null : d.getTime();
}

function maxTs(tsList) {
  const vals = tsList.map(toMs).filter((v) => v !== null);
  return vals.length ? Math.max(...vals) : null;
}

function digestItems(items, projector) {
  return JSON.stringify((items || []).map(projector));
}

function buildReviewDigest(reviewTranscript) {
  return digestItems(reviewTranscript, (item) => [
    item?.author || "",
    item?.state || "",
    item?.commit_id || "",
    item?.ts || "",
    item?.body || "",
  ]);
}

function buildCommentDigest(transcript) {
  return digestItems(transcript, (item) => [
    item?.author || "",
    item?.ts || "",
    item?.body || "",
  ]);
}

function uniqueUrls(urls) {
  return [...new Set((urls || []).filter(Boolean))];
}

function isCopilot(item) {
  const login = item?.user?.login || "";
  return login.toLowerCase().includes(COPILOT_SUBSTR);
}

class PrStateFetchError extends Error {
  constructor(message) {
    super(message);
    this.name = "PrStateFetchError";
  }
}

// ---------------------------------------------------------------------------
// GitHub state collector
// ---------------------------------------------------------------------------

async function collectPrState(pr, num, repo, { runGhFn = runGh } = {}) {
  const headSha = pr.head?.sha || null;
  const title = pr.title || "";

  // Copilot reviews (the formal pull_request reviews).
  const reviews = await ghPaginatedWith(runGhFn, `repos/${repo}/pulls/${num}/reviews`).catch(() => []);
  const copilotReviews = reviews.filter(isCopilot);
  const approved = copilotReviews.some((r) => r.state === "APPROVED");
  const commented = copilotReviews.some((r) => r.state === "COMMENTED");
  const latestReviewTs = maxTs(copilotReviews.map((r) => r.submitted_at));
  const latestReviewState = copilotReviews.at(-1)?.state || null;
  const reviewTranscript = reviews.map((r) => ({
    author: r.user?.login || "?",
    ts: r.submitted_at,
    state: r.state || null,
    commit_id: r.commit_id || null,
    body: r.body || "",
  }));
  const reviewUrls = reviews
  .map((r) => r.html_url || (r.id ? `http://github.com/${repo}/pull/${num}#pullrequestreview-${r.id}` : null));

  // Inline review comments left by Copilot (the actual feedback content).
  // NOTE: the REST API does NOT expose thread resolution state, so every
  // top-level Copilot inline comment counts as unaddressed — the decision
  // LLM reads the transcripts and decides if the feedback was really
  // handled. (The Python version "checked" a `resolved` field that never
  // exists in this payload — always-true bug, fixed here by being honest.)
  const rcomments = await ghPaginatedWith(runGhFn, `repos/${repo}/pulls/${num}/comments`).catch((error) => {
    throw new PrStateFetchError(
      prStateFetchFailureReason("inline", repo, num, error)
    );
  });
  const copilotRcomments = rcomments.filter(isCopilot);
  const latestInlineTs = maxTs(copilotRcomments.map((c) => c.created_at));
  const nInlineUnresolved = copilotRcomments.filter(
    (c) => c.in_reply_to_id == null && c.diff_hunk
  ).length;
  const inlineUrls = rcomments.map((c) => c.html_url);

  // Issue-level comments (the transcript where we posted "@copilot code
  // review" and Copilot replied). Only Copilot's replies carry its verdict.
  const icomments = await ghPaginatedWith(runGhFn, `repos/${repo}/issues/${num}/comments`).catch((error) => {
    throw new PrStateFetchError(
      prStateFetchFailureReason("issue", repo, num, error)
    );
  });
  const copilotIcomments = icomments.filter(isCopilot);
  const lastCopilotComment = copilotIcomments.at(-1)?.body || "";
  const lastCopilotCommentTs = maxTs(copilotIcomments.map((c) => c.created_at));
  const issueUrls = icomments.map((c) => c.html_url);

  // FULL transcript (ANY author) — the human context the bot must read
  // before acting.
  const issueTranscript = icomments.map((c) => ({
    author: c.user?.login || "?",
    ts: c.created_at,
    body: c.body || "",
  }));
  const inlineTranscript = rcomments.map((c) => ({
    author: c.user?.login || "?",
    ts: c.created_at,
    body: c.body || "",
  }));
  const commentUrls = uniqueUrls([...reviewUrls, ...inlineUrls, ...issueUrls]);

  // Commits on the PR head branch (oldest-first — take the newest).
  const commits = await ghPaginatedWith(runGhFn, `repos/${repo}/pulls/${num}/commits`).catch(() => []);
  const lastCommitTs = maxTs(commits.map((c) => c.commit?.author?.date));

  // Merge-ability vs main: the HARD prerequisite before any review.
  // - dirty / mergeable:false => conflicts with main
  // - behind/blocked/unstable/clean/draft => NOT a conflict
  // - both null => GitHub hasn't computed it yet (async) -> unknown
  let mergeable = pr.mergeable ?? null;
  let mergeableState = pr.mergeable_state ?? null;
  if (mergeable === null && mergeableState === null) {
    const full = await runGhFn([`repos/${repo}/pulls/${num}`]).catch(() => null);
    if (full && typeof full === "object") {
      mergeable = full.mergeable ?? null;
      mergeableState = full.mergeable_state ?? null;
    }
  }
  const hasConflicts = mergeableState === "dirty" || mergeable === false;
  const mergeUnknown = mergeable === null && mergeableState === null;

  return {
    num,
    title,
    draft: Boolean(pr.draft),
    headSha,
    approved,
    commented,
    latestReviewState,
    latestReviewTs,
    reviewTranscript,
    nInlineUnresolved,
    latestInlineTs,
    commentUrls,
    lastCopilotComment,
    lastCopilotCommentTs,
    issueTranscript,
    inlineTranscript,
    lastCommitTs,
    mergeable,
    mergeableState,
    hasConflicts,
    mergeUnknown,
  };
}

// ---------------------------------------------------------------------------
// LLM decision
// ---------------------------------------------------------------------------

class LLMDecisionError extends Error {}

async function callLlm(decisionCtx) {
  const apiKey = loadEnvKey("PR_MONITOR_LLM_API_KEY") || loadEnvKey("OPENROUTER_API_KEY");
  if (!apiKey) throw new LLMDecisionError("no LLM API key configured");
  const endpoint =
    String(loadEnvKey("PR_MONITOR_LLM_ENDPOINT") || "").trim() || DEFAULT_LLM_ENDPOINT;

  const system =
    "You are a senior engineer's PR-watchdog. Given the state of a GitHub " +
    "pull request and the FULL transcript (reviews, issue comments, inline " +
    "comments; any author: human, Copilot, bots), decide what the bot should " +
    "do. You output JSON only.\n\n" +
    "CONTEXT FIRST: read the whole review_transcript, issue_transcript and " +
    "inline_transcript before deciding. Respect what has already been asked — if a human or " +
    "Copilot already requested a rebase/review on the current head and it " +
    "is still pending, do NOT ask again; WAIT. Never duplicate requests.\n\n" +
    "Rules:\n" +
    "- REQUEST_REVIEW: Copilot has NOT reviewed the current head sha yet, OR " +
    "there are new commits after the last review that the reviewer hasn't " +
    "seen. We ping '@copilot code review'.\n" +
    "- REQUEST_FIX: the transcript shows actionable review comments on the " +
    "current head that are still unaddressed AND are newer than the last " +
    "commit (i.e. the author still owes changes). Ping '@copilot work on the " +
    "issues...'.\n" +
    "- NOTIFY_READY: the transcript on the current head shows an All-clear: a " +
    "reviewer (human or Copilot) has no unaddressed comments left to address. " +
    "A formal APPROVED state is NOT required. Do NOT ping Copilot again — " +
    "instead tell the human owner the PR is ready for their review.\n" +
    "- WAIT: not enough info, or too soon after the last action — wait for " +
    "the next cron tick. Also pick WAIT if agent_still_working is true: " +
    "pings interrupt active work.\n\n" +
    "Prefer NOTIFY_READY whenever the latest reviewer signal on the current " +
    "head indicates a clean bill of health or no further requests. Never " +
    "REQUEST_REVIEW when the newest reviewer feedback already covers the " +
    "current head sha and reported no issues. If merge_unknown is true, pick WAIT.\n" +
    'JSON shape: {"action": "request_review|request_fix|notify_ready|wait", ' +
    '"reason": "short justification in English"}';

  let res;
  try {
    res = await fetch(endpoint, {
      method: "POST",
      headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        model: loadEnvKey("PR_MONITOR_MODEL") || DEFAULT_MODEL,
        messages: [
          { role: "system", content: system },
          { role: "user", content: JSON.stringify(decisionCtx) },
        ],
        temperature: 0,
        response_format: { type: "json_object" },
      }),
      signal: AbortSignal.timeout(60_000),
    });
  } catch (e) {
    throw new LLMDecisionError(`LLM call failed: ${e.message || e}`);
  }
  if (!res.ok) throw new LLMDecisionError(`LLM HTTP ${res.status}`);
  const payload = await res.json();
  const content = payload.choices?.[0]?.message?.content;
  if (!content) throw new LLMDecisionError("LLM returned no content");

  try {
    return JSON.parse(content);
  } catch {
    const m = content.match(/\{[\s\S]*\}/);
    if (m) return JSON.parse(m[0]);
    throw new LLMDecisionError(`unparseable LLM JSON: ${content.slice(0, 200)}`);
  }
}

function decisionCommandTimeoutMs() {
  const raw = Number(loadEnvKey("PR_MONITOR_LLM_CMD_TIMEOUT_MS"));
  return Number.isFinite(raw) && raw > 0 ? raw : DECISION_COMMAND_DEFAULT_TIMEOUT_MS;
}

function parseDecisionJson(text, label) {
  const raw = String(text || "").trim();
  if (!raw) throw new LLMDecisionError(`${label} returned no output`);
  try {
    return JSON.parse(raw);
  } catch {
    const match = raw.match(/\{[\s\S]*\}/);
    if (match) {
      try {
        return JSON.parse(match[0]);
      } catch {
        // fall through to the unparseable error below
      }
    }
    throw new LLMDecisionError(`unparseable ${label} JSON: ${raw.slice(0, 200)}`);
  }
}

function killDecisionCommandTree(rootPid) {
  if (!rootPid) return;
  if (process.platform === "win32") {
    execFile("taskkill", ["/pid", String(rootPid), "/t", "/f"], () => {});
    return;
  }
  try {
    process.kill(-rootPid, "SIGKILL");
  } catch {
    try {
      process.kill(rootPid, "SIGKILL");
    } catch {
      // already gone
    }
  }
}

/** Layer 1a of the decision-source resolution chain (ADR-0007): an explicit
 * command decides. It reads the decision request on stdin and writes a JSON
 * decision on stdout. Non-zero exit, timeout and unparseable output are real
 * decision failures (per-head budget + Needs-human escalation). */
function callDecisionCommand(command, decisionCtx) {
  const timeoutMs = decisionCommandTimeoutMs();
  return new Promise((resolve, reject) => {
    const child = spawn("sh", ["-c", command], {
      stdio: ["pipe", "pipe", "pipe"],
      detached: process.platform !== "win32",
    });
    const stdout = [];
    const stderr = [];
    let outputBytes = 0;
    let timedOut = false;
    let outputLimited = false;
    let terminationStarted = false;
    let settled = false;
    const signalHandlers = [];
    const cleanupSignalHandlers = () => {
      for (const [signal, handler] of signalHandlers) process.removeListener(signal, handler);
    };
    const finishError = (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      cleanupSignalHandlers();
      child.stdin.destroy();
      child.stdout.destroy();
      child.stderr.destroy();
      reject(error);
    };
    const terminateTree = () => {
      if (terminationStarted) return;
      terminationStarted = true;
      killDecisionCommandTree(child.pid);
    };
    if (process.platform !== "win32") {
      for (const signal of ["SIGINT", "SIGTERM"]) {
        const handler = () => {
          terminateTree();
          process.exit(128 + os.constants.signals[signal]);
        };
        signalHandlers.push([signal, handler]);
        process.once(signal, handler);
      }
    }
    const timer = setTimeout(() => {
      timedOut = true;
      terminateTree();
      finishError(new LLMDecisionError(`LLM command timed out after ${timeoutMs}ms`));
    }, timeoutMs);
    const collect = (chunks) => (chunk) => {
      outputBytes += chunk.length;
      if (outputBytes > DECISION_COMMAND_MAX_OUTPUT_BYTES) {
        outputLimited = true;
        terminateTree();
        finishError(new LLMDecisionError(
          `LLM command exceeded the ${DECISION_COMMAND_MAX_OUTPUT_BYTES}-byte output limit`
        ));
      } else if (!outputLimited) {
        chunks.push(chunk);
      }
    };
    child.stdout.on("data", collect(stdout));
    child.stderr.on("data", collect(stderr));
    child.once("error", (error) => {
      finishError(new LLMDecisionError(`could not start LLM command: ${error.message}`));
    });
    child.once("close", (code, signal) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      cleanupSignalHandlers();
      if (timedOut) {
        reject(new LLMDecisionError(`LLM command timed out after ${timeoutMs}ms`));
      } else if (outputLimited) {
        reject(new LLMDecisionError(
          `LLM command exceeded the ${DECISION_COMMAND_MAX_OUTPUT_BYTES}-byte output limit`
        ));
      } else if (code !== 0) {
        const errorText = Buffer.concat(stderr).toString("utf8").trim().slice(0, 200);
        reject(new LLMDecisionError(
          `LLM command exited ${code ?? `on signal ${signal}`}: ${errorText || `signal ${signal}`}`
        ));
      } else {
        try {
          resolve(parseDecisionJson(Buffer.concat(stdout).toString("utf8"), "LLM command"));
        } catch (error) {
          reject(error);
        }
      }
    });
    // A command that exits before reading stdin must not crash the Tick with
    // an unhandled EPIPE.
    child.stdin.on("error", () => {});
    child.stdin.end(JSON.stringify(decisionCtx));
  });
}

/** The decision-source resolution chain (ADR-0007), in order: layer 1 is
 * explicit and always wins (a decision command is the more specific pin over
 * model+credential); layer 2 discovers the invoking agent and synthesizes its
 * own CLI command; layer 3 is the handled none case. Every layer yields a
 * decider, so the decide Stage consumes the chain without knowing which layer
 * resolved. */
function resolveDecisionSource() {
  const command = String(loadEnvKey("PR_MONITOR_LLM_CMD") || "").trim();
  if (command) {
    return {
      adapter: DECISION_SOURCES.decisionCommand,
      decider: (decisionCtx) => callDecisionCommand(command, decisionCtx),
    };
  }
  // Layer 1b: a configured chat-completions provider (custom endpoint and
  // credential, or the legacy OpenRouter default) fills the model+credential slot.
  const providerKey = loadEnvKey("PR_MONITOR_LLM_API_KEY") || loadEnvKey("OPENROUTER_API_KEY");
  if (providerKey) {
    return { adapter: DECISION_SOURCES.modelCredential, decider: callLlm };
  }
  // Layer 2 (auto: current agent, current provider). Only the markers of the
  // agent session actually surrounding this process select an adapter, and
  // that adapter's CLI must be runnable on PATH.
  const auto = resolveAutoDecisionSource();
  if (auto) {
    return {
      adapter: auto.adapter,
      decider: (decisionCtx) => callDecisionCommand(auto.command, decisionCtx),
    };
  }
  return {
    adapter: DECISION_SOURCES.none,
    decider: async () => { throw new NoDecisionSourceError(NO_DECISION_SOURCE_REASON); },
  };
}

// ---------------------------------------------------------------------------
// throttle / state guards
// ---------------------------------------------------------------------------

function throttleOkSameSha(st, nowMs, headSha, minIntervalHours = PING_MIN_INTERVAL_HOURS) {
  if (st.last_ping_sha !== headSha) return true; // new commits -> fresh ping allowed
  const last = toMs(st.last_ping_ts);
  if (last === null) return true;
  return nowMs - last >= H(minIntervalHours);
}

function tooSoonAfterReview(ctx, nowMs) {
  const ts = ctx.latestReviewTs ?? ctx.latestInlineTs;
  const dt = toMs(ts);
  if (dt === null) return false;
  return nowMs - dt < H(COOLDOWN_AFTER_REVIEW_HOURS);
}

function agentStillWorking(ctx, nowMs) {
  const dt = toMs(ctx.lastCommitTs);
  if (dt === null) return false;
  return nowMs - dt < H(ACTIVE_WORK_QUIET_HOURS);
}

function classifyTerminalState({ ctx, action, reason, stateEntry }) {
  if (action === "notify_ready") return { done: true, terminal: "done", skipped: false };
  if (action === "llm_failed") return { done: true, terminal: "needs-human", skipped: false };
  if (
    action === "wait" &&
    stateEntry.review_fix_exhausted_sha === ctx.headSha &&
    /retry budget exhausted/i.test(reason || "")
  ) {
    return { done: true, terminal: "needs-human", skipped: false };
  }
  if (
    ctx.hasConflicts &&
    action === "wait" &&
    stateEntry.stuck_notified_sha === ctx.headSha &&
    /retry budget exhausted/i.test(reason || "")
  ) {
    return { done: true, terminal: "needs-human", skipped: false };
  }
  if (action === "skip_wip") return { done: true, terminal: "skipped", skipped: true };
  return { done: false, terminal: null, skipped: false };
}

function normalizeOwnerNote(note) {
  if (note && typeof note === "object" && note.event && note.message) return note;
  const message = String(note ?? "");
  if (/READY for your review/i.test(message)) return { event: "notify_ready", message };
  if (/STILL conflicted|rebase retry budget/i.test(message)) return { event: "escalation", message };
  return { event: "needs-human", message };
}

/** Next weekly retry slot strictly in the future, anchored at the escalation
 * moment. Anchoring at the escalation (not the last ping, and never `now`)
 * keeps the weekly cadence from drifting and never collapses a stale anchor
 * into an immediate re-arm, which would turn the weekly retry into a tick
 * storm. A missing anchor (legacy state) waits a full week from now instead. */
function weeklyAfter(anchorMs, nowMs) {
  if (anchorMs === null) return nowMs + H(REBASE_STALE_RETRY_HOURS);
  const week = H(REBASE_STALE_RETRY_HOURS);
  if (nowMs < anchorMs + week) return anchorMs + week;
  return anchorMs + (Math.floor((nowMs - anchorMs) / week) + 1) * week;
}

/** The deadline at which the next look at this PR is worth its cost, per the
 * anti-spam policy. The Listener arms it as an Expectation; `null` means the
 * PR is quiescent and only a Delivery should wake the loop. Derived from the
 * state entry (not the decision) so a decision reused from the Signature
 * cache carries the same deadline a fresh one would. */
function computeNextCheckAt({
  ctx,
  stateEntry,
  action,
  decisionSource = null,
  pingedAtMs = null,
  reviewFixResponseSig = null,
  nowMs,
}) {
  const st = stateEntry || {};
  const iso = (ms) => new Date(ms).toISOString();

  if (action === "notify_ready" || action === "skip_wip") return null;
  if (action === "llm_failed") return iso(nowMs + H(LLM_RETRY_HOURS));
  if (action === "wait" && decisionSource === DECISION_SOURCES.none) {
    return iso(nowMs + H(NO_DECISION_SOURCE_RECHECK_HOURS));
  }
  if (
    action === "wait" &&
    st.llm_failures_sha === ctx.headSha &&
    Number(st.llm_failures) > 0 &&
    Number(st.llm_failures) < 3
  ) {
    return iso(nowMs + H(LLM_RETRY_HOURS));
  }

  // Needs-human keeps its weekly retry (review/fix budget exhausted): revisit
  // once a week from the exhaustion moment, never collapsing to now.
  if (st.review_fix_exhausted_sha === ctx.headSha) {
    return iso(weeklyAfter(toMs(st.review_fix_exhausted_ts) ?? toMs(st.last_ping_ts), nowMs));
  }

  // Stuck PR: owner escalated, weekly retry from the escalation moment.
  if (
    ctx.hasConflicts &&
    st.stuck_notified_sha === ctx.headSha &&
    st.rebase_pings_sha === ctx.headSha &&
    (Number(st.rebase_pings) || 0) >= REBASE_MAX_PINGS
  ) {
    return iso(weeklyAfter(toMs(st.stuck_notified_ts) ?? toMs(st.last_ping_ts), nowMs));
  }

  // Active work: the branch is likely still being pushed to; re-check when
  // it should have gone quiet.
  if (agentStillWorking(ctx, nowMs)) {
    const lastCommit = toMs(ctx.lastCommitTs);
    return iso(
      lastCommit !== null
        ? Math.max(lastCommit + H(ACTIVE_WORK_QUIET_HOURS), nowMs)
        : nowMs + H(ACTIVE_WORK_QUIET_HOURS)
    );
  }

  // A ping just posted: re-check when its throttle window expires.
  if (pingedAtMs !== null) {
    const hours = action === "request_rebase" ? REBASE_PING_MIN_INTERVAL_HOURS : PING_MIN_INTERVAL_HOURS;
    return iso(pingedAtMs + H(hours));
  }

  // A review/fix Ping is still pending a response: same 12h throttle.
  if (
    st.review_fix_pending_sha === ctx.headSha &&
    st.review_fix_pending_action &&
    st.review_fix_pending_response_sig === reviewFixResponseSig
  ) {
    const lastPing = toMs(st.last_ping_ts);
    if (lastPing !== null) return iso(Math.max(lastPing + H(PING_MIN_INTERVAL_HOURS), nowMs));
  }

  // A conflict-resolution Ping is still inside its same-sha throttle: hold at
  // ping time + 6h instead of falling through to the request-timestamp arm
  // (whose Math.max would collapse an older request to now and re-arm an
  // immediate Fallback tick during the throttle window).
  if (ctx.hasConflicts && st.rebase_pings_sha === ctx.headSha && (Number(st.rebase_pings) || 0) > 0) {
    const lastPing = toMs(st.last_ping_ts);
    if (lastPing !== null && nowMs - lastPing < H(REBASE_PING_MIN_INTERVAL_HOURS)) {
      return iso(lastPing + H(REBASE_PING_MIN_INTERVAL_HOURS));
    }
  }

  if (ctx.mergeUnknown) return iso(nowMs + H(MERGE_UNKNOWN_RECHECK_HOURS));

  if (
    action === "wait" &&
    ["request_fix", "request_review"].includes(st._action) &&
    st.review_fix_pending_sha === ctx.headSha &&
    ["request_fix", "request_review"].includes(st.review_fix_pending_action) &&
    st.last_ping_sha === ctx.headSha
  ) {
    const lastPing = toMs(st.last_ping_ts);
    if (lastPing !== null && nowMs < lastPing + H(PING_MIN_INTERVAL_HOURS)) {
      return iso(lastPing + H(PING_MIN_INTERVAL_HOURS));
    }
  }

  if (ctx.hasConflicts) {
    const reqTs = newestRebaseRequestTsMs(ctx.issueTranscript);
    if (reqTs !== null) return iso(Math.max(reqTs + H(REBASE_RETRY_HOURS), nowMs));
  }

  const reviewTs = toMs(ctx.latestReviewTs ?? ctx.latestInlineTs);
  if (reviewTs !== null && nowMs - reviewTs < H(COOLDOWN_AFTER_REVIEW_HOURS)) {
    return iso(reviewTs + H(COOLDOWN_AFTER_REVIEW_HOURS));
  }

  return null;
}

function buildPrReport({
  repo,
  num,
  ctx,
  stateEntry,
  action,
  reason,
  reused = false,
  githubActionPosted = false,
  pingedAtMs = null,
  reviewFixResponseSig = null,
  ownerNotifications = [],
  fetchFailed = false,
  decisionSource = null,
  nowMs,
}) {
  return {
    type: "pr",
    repo,
    pr: num,
    title: ctx?.title || null,
    head_sha: ctx?.headSha ?? null,
    action,
    reason,
    ...(decisionSource ? { decision_source: decisionSource } : {}),
    reused_cached_decision: reused,
    github_action_posted: githubActionPosted,
    next_check_at: ctx
      ? computeNextCheckAt({
          ctx,
          stateEntry,
          action,
          decisionSource,
          pingedAtMs,
          reviewFixResponseSig,
          nowMs,
        })
      : null,
    owner_notifications: ownerNotifications,
    ...(fetchFailed ? { fetch_failed: true } : {}),
    ...classifyTerminalState({ ctx: ctx || {}, action, reason, stateEntry }),
  };
}

function buildOverallReport({ reports, targetPr, scopeFetchFailures = 0 }) {
  const actionableReports = reports.filter((report) => !report.skipped);
  return {
    type: "overall",
    scope: targetPr ? "single-pr" : "repo",
    repo: targetPr?.repo || null,
    pr: targetPr?.num || null,
    done: scopeFetchFailures === 0 && actionableReports.every((report) => report.done),
    actionable_prs: actionableReports.length,
    terminal_prs: actionableReports.filter((report) => report.done).length,
    needs_human_prs: actionableReports.filter((report) => report.terminal === "needs-human").length,
    skipped_prs: reports.filter((report) => report.skipped).length,
    scope_fetch_failures: scopeFetchFailures,
  };
}

function buildTerminalPrReport({
  repo,
  pr,
  action = "closed",
  reason,
  headSha = pr?.head?.sha || null,
  terminal = "done",
  skipped = false,
}) {
  return {
    type: "pr",
    repo,
    pr: pr?.number ?? null,
    head_sha: headSha,
    action,
    reason,
    reused_cached_decision: false,
    github_action_posted: false,
    next_check_at: null,
    owner_notifications: [],
    done: true,
    terminal,
    skipped,
  };
}

// ---------------------------------------------------------------------------
// main
// ---------------------------------------------------------------------------

export async function runMonitorOnce({
  nowMs = Date.now(),
  repos,
  targetPr = null,
  state = {},
  collectPrStateFn = collectPrState,
  decideFn = decideWithLlm,
  llmDecider = null,
  runGhFn = runGh,
  dryRun = DRY_RUN,
  emitJsonReport = false,
} = {}) {
  const effectiveRepos = Array.isArray(repos)
    ? repos
    : targetPr?.repo
      ? [targetPr.repo]
      : [];
  if (effectiveRepos.length === 0 && !targetPr) {
    return {
      state,
      notifications: [],
      githubActionsTaken: 0,
      reports: [],
      overallReport: buildOverallReport({ reports: [], targetPr: null }),
      output: "",
    };
  }

  const nextState = { ...state };
  // Per-repo head shas already reported "ready" (key "repo:sha") -> notify once.
  const seenReady = new Set(nextState.seen_ready_shas || []);

  // One resolution per Tick, consumed by every PR's decide Stage. An
  // injected llmDecider (embedders, tests) stands in for the built-in
  // model+credential adapter and bypasses environment resolution.
  const resolvedSource = typeof llmDecider === "function"
    ? { adapter: DECISION_SOURCES.injectedDecider, decider: llmDecider }
    : llmDecider && typeof llmDecider.decider === "function"
      ? { adapter: llmDecider.adapter || DECISION_SOURCES.injectedDecider, decider: llmDecider.decider }
      : resolveDecisionSource();

  const notifications = [];
  const dryRunLogs = [];
  const reports = [];
  let githubActionsTaken = 0;
  let scopeFetchFailures = 0;
  const ownerNotifications = [];

  // --- Persisted per-PR observability state (ADR-0009, ticket #107) --------
  // The per-PR state entry keeps its watchdog bookkeeping fields and gains
  // exactly two observability fields, written here so the API (#110) can
  // project a Flow from disk alone:
  //
  //   next_check_at  ISO-8601 string | null — the deadline the next Tick is
  //                  worth its cost, exactly as the report carries it. null
  //                  means quiescent: nothing is scheduled, only a Delivery
  //                  should wake the Flow. Always overwritten, so a decision
  //                  that disarms the Expectation clears the persisted one.
  //
  //   tick_history   Oldest-first array of the most recent Tick outcomes,
  //                  capped at TICK_HISTORY_MAX (newest kept). Each record:
  //                    ts               ISO-8601, the Tick's clock
  //                    action           the report's action
  //                    reason           the report's reason
  //                    terminal         "done" | "needs-human" | "skipped" | null
  //                    decision_source  optional; only when the report carries
  //                                     one (the adapter that decided, #106)
  //
  const persistReportOutcome = (report) => {
    if (report?.type !== "pr" || !report.repo || !Number.isInteger(report.pr)) return;
    const skey = `${report.repo}#${report.pr}`;
    const entry = { ...(nextState[skey] || {}) };
    if (report.head_sha) entry.last_head_sha = report.head_sha;
    entry.next_check_at = report.next_check_at ?? null;
    const history = Array.isArray(entry.tick_history) ? entry.tick_history : [];
    entry.tick_history = [
      ...history,
      {
        ts: new Date(nowMs).toISOString(),
        action: report.action,
        reason: report.reason,
        terminal: report.terminal ?? null,
        ...(report.decision_source ? { decision_source: report.decision_source } : {}),
      },
    ].slice(-TICK_HISTORY_MAX);
    nextState[skey] = entry;
  };

  const pushReport = (report) => {
    reports.push(report);
    ownerNotifications.push(...(report.owner_notifications || []));
    persistReportOutcome(report);
  };

  // Collect open PRs from every watched repo. A failure on one repo must
  // not kill the whole run.
  const prsByRepo = {};
  if (targetPr) {
    try {
      const pr = await runGhFn([`repos/${targetPr.repo}/pulls/${targetPr.num}`]);
      if (pr && typeof pr === "object" && pr.state === "open") {
        prsByRepo[targetPr.repo] = [pr];
      } else {
        pushReport(buildTerminalPrReport({
          repo: targetPr.repo,
          pr,
          reason: `Requested PR is not open (${pr?.merged ? "merged" : pr?.state || "closed"}); monitoring is complete.`,
        }));
        prsByRepo[targetPr.repo] = [];
      }
    } catch (e) {
      scopeFetchFailures++;
      console.error(
        `⚠️ Could not fetch PR ${targetPr.repo}#${targetPr.num}: ${String(e).slice(0, 200)}`
      );
    }
  } else {
    for (const repo of effectiveRepos) {
      try {
        const prs = await ghPaginatedWith(runGhFn, `repos/${repo}/pulls?state=open`);
        if (Array.isArray(prs)) prsByRepo[repo] = prs;
      } catch (e) {
        scopeFetchFailures++;
        console.error(`⚠️ Could not list PRs for ${repo}: ${String(e).slice(0, 200)}`);
      }
    }
  }

  if (!targetPr) {
    for (const [repo, prs] of Object.entries(prsByRepo)) {
      const openNumbers = new Set(prs.map((pr) => String(pr.number)));
      const prefix = `${repo}#`;
      for (const [key, entry] of Object.entries(nextState)) {
        if (!key.startsWith(prefix)) continue;
        const number = key.slice(prefix.length);
        if (!/^\d+$/.test(number) || openNumbers.has(number)) continue;
        const history = Array.isArray(entry?.tick_history) ? entry.tick_history : [];
        const latest = history.at(-1);
        if (latest?.action === "closed" && latest?.terminal === "done") continue;
        pushReport(buildTerminalPrReport({
          repo,
          pr: { number: Number(number) },
          headSha: entry?.last_head_sha || null,
          action: "closed",
          reason: "PR is no longer open (absent from a successful open-PR listing); monitoring is complete.",
        }));
      }
    }
  }

  for (const [repo, prs] of Object.entries(prsByRepo)) {
    for (const pr of prs) {
      const num = pr.number;
      const skey = `${repo}#${num}`;
      const st = { ...(nextState[skey] || {}) };
      const prOwnerNotes = [];
      const recordOwnerNote = (note) => {
        const normalized = normalizeOwnerNote(note);
        prOwnerNotes.push(normalized);
        notifications.push(normalized.message);
      };
      let pingedAtMs = null;
      let ctx;
      try {
        ctx = await collectPrStateFn(pr, num, repo, { runGhFn });
      } catch (error) {
        if (!(error instanceof PrStateFetchError)) throw error;
        scopeFetchFailures++;
        console.error(`⚠️ ${error.message}`);
        pushReport(buildPrReport({
          repo,
          num,
          ctx: { headSha: pr.head?.sha || null },
          stateEntry: {},
          action: "wait",
          reason: error.message,
          nowMs,
          fetchFailed: true,
        }));
        continue;
      }
      const headSha = ctx.headSha;
      const reviewTranscript = Array.isArray(ctx.reviewTranscript) ? ctx.reviewTranscript : [];
      const reviewDigest = buildReviewDigest(reviewTranscript);
      const issueDigest = buildCommentDigest(ctx.issueTranscript);
      const inlineDigest = buildCommentDigest(ctx.inlineTranscript);
      const reviewFixResponseSig = [
        reviewDigest,
        inlineDigest,
        ctx.lastCopilotCommentTs || "",
        ctx.lastCopilotComment || "",
      ].join("|");

      const agentWorking = agentStillWorking(ctx, nowMs);
      const decisionCtx = {
        pr: num,
        repo,
        title: ctx.title,
        draft: ctx.draft,
        head_sha: headSha,
        last_commit_ts: ctx.lastCommitTs ? new Date(ctx.lastCommitTs).toISOString() : null,
        copilot_reviews: {
          latest_state: ctx.latestReviewState,
          latest_submitted_at: ctx.latestReviewTs ? new Date(ctx.latestReviewTs).toISOString() : null,
          approved_any: ctx.approved,
        },
        review_transcript: reviewTranscript,
        copilot_inline_feedback: {
          count_unresolved: ctx.nInlineUnresolved,
          latest_at: ctx.latestInlineTs ? new Date(ctx.latestInlineTs).toISOString() : null,
        },
        last_copilot_issue_comment: {
          ts: ctx.lastCopilotCommentTs ? new Date(ctx.lastCopilotCommentTs).toISOString() : null,
          body: ctx.lastCopilotComment.slice(0, 2000),
        },
        // FULL transcript so the LLM sees the human context: who asked
        // what and when (ANY author, not just Copilot).
        issue_transcript: ctx.issueTranscript,
        inline_transcript: ctx.inlineTranscript,
        merge_status: {
          mergeable: ctx.mergeable,
          mergeable_state: ctx.mergeableState,
          has_conflicts: ctx.hasConflicts,
          merge_unknown: ctx.mergeUnknown,
        },
        has_new_commits_since_last_review:
          ctx.lastCommitTs !== null && ctx.latestReviewTs !== null && ctx.lastCommitTs > ctx.latestReviewTs,
        has_new_commits_since_last_inline:
          ctx.lastCommitTs !== null && ctx.latestInlineTs !== null && ctx.lastCommitTs > ctx.latestInlineTs,
        agent_still_working: agentWorking,
        note_agent_still_working: agentWorking
          ? `The last commit is VERY recent (< ${ACTIVE_WORK_QUIET_HOURS}h): an agent ` +
            "is likely still working on this branch. Prefer WAIT — pings interrupt active work."
          : null,
      };

      // --- Signature cache: skip the LLM when nothing relevant changed.
      const sig = [
        headSha || "",
        ctx.latestReviewTs || "",
        ctx.latestReviewState || "",
        ctx.latestInlineTs || "",
        ctx.lastCopilotCommentTs || "",
        ctx.nInlineUnresolved,
        ctx.approved,
        ctx.mergeable,
        ctx.mergeableState,
        reviewDigest,
        issueDigest,
        inlineDigest,
      ].join("|");
      const decided = await decideFn({
        ctx: { ...ctx, repo, num },
        stateEntry: st,
        nowMs,
        sig,
        rebaseRetryHours: REBASE_RETRY_HOURS,
        rebaseMaxPings: REBASE_MAX_PINGS,
        rebaseStaleRetryHours: REBASE_STALE_RETRY_HOURS,
        llmContext: decisionCtx,
        llmDecider: resolvedSource.decider,
        decisionSource: resolvedSource.adapter,
      });
      Object.assign(st, decided.stateEntry);
      for (const note of decided.notifications || []) recordOwnerNote(note);
      let action = decided.action;
      let reason = decided.reason;
      const pendingReviewFixAction =
        st.review_fix_pending_sha === headSha &&
        ["request_review", "request_fix"].includes(st.review_fix_pending_action)
          ? st.review_fix_pending_action
          : null;
      const pendingRetryDue =
        action === "wait" &&
        decided.decision_source !== DECISION_SOURCES.none &&
        pendingReviewFixAction &&
        st.review_fix_pending_response_sig === reviewFixResponseSig &&
        !agentWorking &&
        throttleOkSameSha(st, nowMs, headSha) &&
        !tooSoonAfterReview(ctx, nowMs);
      if (pendingRetryDue) {
        action = pendingReviewFixAction;
        reason =
          `Pending ${pendingReviewFixAction.replace("request_", "")} request is older than ` +
          `${PING_MIN_INTERVAL_HOURS}h with no new review feedback; retrying.`;
        st._action = action;
        st._reason = reason;
      }
      let finalAction = action;
      let finalReason = reason;
      let githubActionPosted = false;

      // One report builder per PR: the loop-constant fields (repo, num, ctx,
      // state, owner notes, clock) are closed over; branches pass only what
      // they change.
      const reportFor = (overrides = {}) => buildPrReport({
        repo,
        num,
        ctx,
        stateEntry: st,
        action: finalAction,
        reason: finalReason,
        reused: decided.reused,
        githubActionPosted,
        pingedAtMs,
        reviewFixResponseSig,
        ownerNotifications: prOwnerNotes,
        decisionSource: decided.decision_source ?? null,
        nowMs,
        ...overrides,
      });

      if (action === "skip_wip" || action === "llm_failed") {
        st.last_head_sha = headSha;
        nextState[skey] = st;
        pushReport(reportFor());
        continue;
      }

      // --- NOTIFY_READY: do NOT touch GitHub, just message the owner.
      if (action === "notify_ready") {
        delete st.review_fix_pending_sha;
        delete st.review_fix_pending_action;
        delete st.review_fix_pending_response_sig;
        delete st.review_fix_exhausted_sha;
        delete st.review_fix_exhausted_action;
        delete st.review_fix_exhausted_ts;
        const readyKey = `${repo}:${headSha}`;
        if (!seenReady.has(readyKey)) {
          seenReady.add(readyKey);
          recordOwnerNote({
            event: "notify_ready",
            message:
              `🟢 PR #${num} is READY for your review: **${ctx.title}**\n` +
              `\`${(headSha || "").slice(0, 8)}\` · The review transcript reached an All-clear (${reason}).\n` +
              `→ http://github.com/${repo}/pull/${num}`,
          });
        }
        st.last_head_sha = headSha;
        nextState[skey] = st;
        pushReport(reportFor());
        continue;
      }

      // --- REQUEST_REBASE: conflicts block everything else. No
      // review-cooldown gate here: a review on a conflicted PR is useless
      // anyway (conflict pings have their own 6h same-sha throttle).
      if (action === "request_rebase") {
        if (agentWorking) {
          finalAction = "wait";
          finalReason =
            `Last commit is newer than ${ACTIVE_WORK_QUIET_HOURS}h: an agent is still ` +
            "working on this branch; do not interrupt with pings.";
          st._sig = sig;
          st._action = finalAction;
          st._reason = finalReason;
        } else if (throttleOkSameSha(st, nowMs, headSha, REBASE_PING_MIN_INTERVAL_HOURS)) {
          await requestRebase(repo, num, { dryRun, runGhFn, dryRunLogs });
          pingedAtMs = nowMs;
          if (!dryRun) {
            githubActionsTaken++;
            githubActionPosted = true;
          }
          st.last_ping_ts = new Date(nowMs).toISOString();
          st.last_ping_sha = headSha;
          // Count rebase pings per head sha (drives the retry policy).
          if (st.rebase_pings_sha !== headSha) {
            st.rebase_pings_sha = headSha;
            st.rebase_pings = 1;
          } else {
            st.rebase_pings = (Number(st.rebase_pings) || 0) + 1;
          }
          notifications.push(
            `🔀 PR #${num} has conflicts with main: asked Copilot to resolve conflicts ` +
              "with origin/main. When resolved, the loop will continue with code review.\n" +
              `→ http://github.com/${repo}/pull/${num}`
          );
        } else {
          finalAction = "wait";
          finalReason =
            `A conflict-resolution ping was already sent for this head sha in the last ` +
            `${REBASE_PING_MIN_INTERVAL_HOURS}h; wait before retrying.`;
        }
        st.last_head_sha = headSha;
        nextState[skey] = st;
        pushReport(reportFor());
        continue;
      }

      // --- REQUEST_FIX / REQUEST_REVIEW (same ping guards).
      if (action === "request_fix" || action === "request_review") {
        const reviewFixPings = st.review_fix_pings_sha === headSha &&
          st.review_fix_pings_action === action
          ? Number(st.review_fix_pings) || 0
          : 0;
        const pingOk =
          !agentWorking &&
          throttleOkSameSha(st, nowMs, headSha) &&
          !tooSoonAfterReview(ctx, nowMs);
        if (reviewFixPings >= REVIEW_FIX_MAX_PINGS) {
          finalAction = "wait";
          finalReason =
            `Review/fix retry budget exhausted (${reviewFixPings} pings on this sha): ` +
            "owner escalated; stop retrying until new commits land.";
          if (st.review_fix_exhausted_sha !== headSha) {
            st.review_fix_exhausted_ts = new Date(nowMs).toISOString();
          }
          st.review_fix_exhausted_sha = headSha;
          st.review_fix_exhausted_action = action;
          st.review_fix_pending_sha = headSha;
          st.review_fix_pending_action = action;
          st.review_fix_pending_response_sig = reviewFixResponseSig;
          if (st.review_fix_stuck_notified_sha !== headSha) {
            st.review_fix_stuck_notified_sha = headSha;
            recordOwnerNote({
              event: "needs-human",
              message:
                `🔴 PR #${num} has ${reviewFixPings} unanswered Copilot review/fix requests on ` +
                `this head: **${ctx.title}**\nDecide next step manually.\n` +
                `→ http://github.com/${repo}/pull/${num}`,
            });
          }
        } else if (pingOk) {
          if (action === "request_fix") {
            await requestFix(repo, num, ctx.commentUrls, { dryRun, runGhFn, dryRunLogs });
          } else {
            await requestReview(repo, num, { dryRun, runGhFn, dryRunLogs });
          }
          pingedAtMs = nowMs;
          if (!dryRun) {
            githubActionsTaken++;
            githubActionPosted = true;
          }
          st.last_ping_ts = new Date(nowMs).toISOString();
          st.last_ping_sha = headSha;
          st.review_fix_pings_sha = headSha;
          st.review_fix_pings_action = action;
          st.review_fix_pings = reviewFixPings + 1;
          st.review_fix_pending_sha = headSha;
          st.review_fix_pending_action = action;
          st.review_fix_pending_response_sig = reviewFixResponseSig;
          delete st.review_fix_exhausted_sha;
          delete st.review_fix_exhausted_action;
          delete st.review_fix_exhausted_ts;
        } else if (agentWorking) {
          finalAction = "wait";
          finalReason =
            `Last commit is newer than ${ACTIVE_WORK_QUIET_HOURS}h: an agent is still ` +
            "working on this branch; do not interrupt with pings.";
        } else if (!throttleOkSameSha(st, nowMs, headSha)) {
          finalAction = "wait";
          finalReason =
            `A ${action.replace("request_", "")} ping was already sent for this head sha in the ` +
            `last ${PING_MIN_INTERVAL_HOURS}h; wait before retrying.`;
        } else if (tooSoonAfterReview(ctx, nowMs)) {
          finalAction = "wait";
          finalReason =
            `The newest Copilot review is still within the ${COOLDOWN_AFTER_REVIEW_HOURS}h cooldown; wait.`;
        }
        st.last_head_sha = headSha;
        nextState[skey] = st;
        pushReport(reportFor());
        continue;
      }

      // --- WAIT / unknown action: no action.
      st.last_head_sha = headSha;
      nextState[skey] = st;
      pushReport(reportFor());
    }
  }

  nextState.seen_ready_shas = [...seenReady].sort();
  const outputParts = [...dryRunLogs];
  if (notifications.length) outputParts.push(notifications.join("\n\n"));
  const overallReport = buildOverallReport({ reports, targetPr, scopeFetchFailures });
  if (emitJsonReport) {
    outputParts.push(...reports.map((report) => JSON.stringify(report)));
    outputParts.push(JSON.stringify(overallReport));
  }

  return {
    state: nextState,
    notifications,
    ownerNotifications,
    githubActionsTaken,
    reports,
    overallReport,
    output: outputParts.join("\n"),
  };
}

async function main() {
  const { repos, targetPr, emitJsonReport } = resolveInvocation();
  if (repos.length === 0 && !targetPr) {
    console.error(
      "Scope is required: pass --repo/--repos or --pr, or set PR_MONITOR_REPOS / PR_MONITOR_PR."
    );
    process.exit(1);
  }

  let lock = null;
  let heartbeat = null;
  try {
    if (!DRY_RUN) lock = await acquireStateLock();
    const state = loadState();
    if (!DRY_RUN) {
      // Mark the Tick in flight before any work starts, so a projection that
      // reads the state file while it runs sees "running"; a crash leaves the
      // marker behind for tickInFlight() to rule dead.
      state.tick_in_flight = inFlightMarker(lock.owner.token);
      saveState(state);
      heartbeat = startTickInFlightHeartbeat(lock.owner, { lockPath: lock.lockPath });
    }
    const out = await runMonitorOnce({
      nowMs: Date.now(),
      repos,
      targetPr,
      state,
      dryRun: DRY_RUN,
      emitJsonReport,
    });

    // Never persist in dry-run — a dry run must not poison the real
    // throttle/cache bookkeeping.
    if (!DRY_RUN) {
      clearInterval(heartbeat);
      heartbeat = null;
      delete out.state.tick_in_flight;
      saveState(out.state);
    }

    // Output: only emit human-facing notifications (empty otherwise ->
    // no_agent cron stays silent so we don't spam the owner).
    if (out.output) console.log(out.output);
  } finally {
    if (!DRY_RUN) {
      if (heartbeat) clearInterval(heartbeat);
      clearTickInFlight(lock?.owner);
    }
    releaseStateLock(lock);
  }
}

// Compare real paths: a URL pathname is percent-encoded (a space becomes
// %20), and a skill installed through a symlinked directory is invoked by the
// link while import.meta.url names the target. Either way the tick would
// exit 0 without running.
if (
  process.argv[1] &&
  fs.realpathSync(fileURLToPath(import.meta.url)) === fs.realpathSync(process.argv[1])
) {
  main().catch((e) => {
    console.error(`⚠️ pr_monitor crashed: ${e.stack || e}`);
    process.exit(1);
  });
}

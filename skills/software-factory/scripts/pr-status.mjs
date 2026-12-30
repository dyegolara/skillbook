#!/usr/bin/env node
/**
 * pr-status.mjs — the deterministic signal check babysit-pr reads.
 *
 * Plain ESM per ADR-0002, zero dependencies beyond Node. The command takes
 * only `<owner/repo>` and the PR number: every signal is computed from the
 * PR's own GitHub state, with no multiplexer host wiring and no state carried
 * in.
 *
 * Usage:
 *   node skills/software-factory/scripts/pr-status.mjs <owner/repo> <number>
 *
 * Output: one JSON object with one entry per watched signal —
 *   conflict         CONFLICTING/DIRTY mergeability; UNKNOWN is retried with
 *                    bounded exponential backoff before the entry is emitted
 *   versionCollision PR head VERSION <= base branch VERSION (even when the
 *                    files do not conflict)
 *   ciFailure        any failed check run or status on the head sha
 *   reviewFeedback   CHANGES_REQUESTED reviews, plus review/top-level comments
 *                    from the repo owner or a house agent with no reply or
 *                    later commit addressing them; a comment carrying the
 *                    babysit-pr marker is the Stage's own reply, never new
 *                    feedback
 *   stalledChain     draft PR with no pushes, comments or reviews for 2 hours
 */
import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";

/** The mergeability retry schedule: four waits, then emit the entry. */
export const MERGEABILITY_RETRY_DELAYS_MS = Object.freeze([1000, 2000, 4000, 8000]);

/** Decision 4: a draft PR with no stage activity for two hours is stalled. */
export const STALLED_CHAIN_THRESHOLD_MS = 2 * 60 * 60 * 1000;

/** Every PR comment or reply babysit-pr writes carries this marker. */
export const BABYSIT_PR_MARKER = "<!-- babysit-pr -->";

const PR_VIEW_FIELDS = [
  "number",
  "url",
  "isDraft",
  "state",
  "headRefOid",
  "headRefName",
  "baseRefOid",
  "baseRefName",
  "mergeable",
  "mergeStateStatus",
  "reviewDecision",
  "author",
  "createdAt",
  "updatedAt",
  "commits",
  "reviews",
  "comments",
  "statusCheckRollup",
].join(",");

const FAILED_CHECK_STATES = new Set([
  "FAILURE",
  "ERROR",
  "TIMED_OUT",
  "ACTION_REQUIRED",
  "STARTUP_FAILURE",
]);

function isUnknownMergeability(mergeable, mergeStateStatus) {
  return (
    String(mergeable ?? "").toUpperCase() === "UNKNOWN" ||
    String(mergeStateStatus ?? "").toUpperCase() === "UNKNOWN"
  );
}

function isConflicting(mergeable, mergeStateStatus) {
  const merge = String(mergeable ?? "").toUpperCase();
  const state = String(mergeStateStatus ?? "").toUpperCase();
  return merge === "CONFLICTING" || state === "DIRTY";
}

/**
 * Run `gh` with an explicit argv and return stdout. Tests replace this with a
 * mocked runner; the helper itself never touches the network.
 */
export function runGh(args) {
  const result = spawnSync("gh", args, { encoding: "utf8", maxBuffer: 32 * 1024 * 1024 });
  if (result.error) throw new Error(`cannot run gh: ${result.error.message}`);
  if (result.status !== 0) {
    const detail = String(result.stderr ?? "").trim();
    throw new Error(`gh ${args[0] ?? ""} failed${detail ? `: ${detail}` : ""}`);
  }
  return String(result.stdout ?? "");
}

function readJson(runGhImpl, args) {
  return JSON.parse(runGhImpl(args));
}

function parseViewFields(pr) {
  return pr && typeof pr === "object" ? pr : {};
}

/** Fetch the PR view and resolve UNKNOWN mergeability with bounded retries. */
async function readConflictSignal({ runGhImpl, repo, number, sleep, retryDelaysMs }) {
  let pr = parseViewFields(readJson(runGhImpl, ["pr", "view", String(number), "--repo", repo, "--json", PR_VIEW_FIELDS]));
  let mergeable = pr.mergeable ?? null;
  let mergeStateStatus = pr.mergeStateStatus ?? null;
  let attempts = 1;
  for (const delay of retryDelaysMs) {
    if (!isUnknownMergeability(mergeable, mergeStateStatus)) break;
    await sleep(delay);
    const fresh = parseViewFields(
      readJson(runGhImpl, ["pr", "view", String(number), "--repo", repo, "--json", "mergeable,mergeStateStatus"])
    );
    mergeable = fresh.mergeable ?? mergeable;
    mergeStateStatus = fresh.mergeStateStatus ?? mergeStateStatus;
    attempts += 1;
  }
  const resolved = !isUnknownMergeability(mergeable, mergeStateStatus);
  return {
    pr,
    conflict: {
      active: isConflicting(mergeable, mergeStateStatus),
      mergeable,
      mergeStateStatus,
      attempts,
      resolved,
    },
  };
}

function parseSemver(text) {
  const match = /^v?(\d+)\.(\d+)\.(\d+)(?:[-+].*)?$/.exec(String(text ?? "").trim());
  if (!match) return null;
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

function compareSemver(a, b) {
  for (let index = 0; index < 3; index += 1) {
    if (a[index] !== b[index]) return a[index] < b[index] ? -1 : 1;
  }
  return 0;
}

function readVersionFile(runGhImpl, repo, ref) {
  if (!ref) return null;
  try {
    const raw = runGhImpl([
      "api",
      `repos/${repo}/contents/VERSION?ref=${encodeURIComponent(ref)}`,
    ]);
    let text = raw;
    try {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === "object" && typeof parsed.content === "string") {
        text = Buffer.from(parsed.content.replace(/\s+/g, ""), "base64").toString("utf8");
      } else if (typeof parsed === "string") {
        text = parsed;
      }
    } catch {
      // Raw file output is already text.
    }
    return String(text).trim();
  } catch {
    return null;
  }
}

function readVersionCollisionSignal({ runGhImpl, repo, pr }) {
  const headRef = pr.headRefOid ?? pr.headRefName ?? null;
  const baseRef = pr.baseRefOid ?? pr.baseRefName ?? null;
  const headVersion = readVersionFile(runGhImpl, repo, headRef);
  const baseVersion = readVersionFile(runGhImpl, repo, baseRef);
  const head = parseSemver(headVersion);
  const base = parseSemver(baseVersion);
  const comparable = head !== null && base !== null;
  return {
    active: comparable && compareSemver(head, base) <= 0,
    headVersion: headVersion ?? null,
    baseVersion: baseVersion ?? null,
  };
}

function checkState(check) {
  return String(check.conclusion ?? check.state ?? check.status ?? "").toUpperCase();
}

function readCiFailureSignal(pr) {
  const checks = Array.isArray(pr.statusCheckRollup) ? pr.statusCheckRollup : [];
  const failedChecks = checks
    .filter((check) => FAILED_CHECK_STATES.has(checkState(check)))
    .map((check) => ({
      name: check.name ?? check.context ?? "check",
      state: checkState(check),
      url: check.detailsUrl ?? check.targetUrl ?? null,
    }));
  return {
    active: failedChecks.length > 0,
    headSha: pr.headRefOid ?? null,
    failedChecks,
  };
}

function versionComments(pr) {
  return Array.isArray(pr.reviews) ? pr.reviews : [];
}

function itemLogin(item) {
  return (
    item?.author?.login ??
    item?.user?.login ??
    item?.author?.name ??
    item?.user?.name ??
    ""
  );
}

function itemAssociation(item) {
  return item?.authorAssociation ?? item?.author_association ?? "";
}

function carriesBabysitPrMarker(body) {
  return String(body ?? "").includes(BABYSIT_PR_MARKER);
}

/** A `#<id>` or comment URL counts only when no digit follows it. */
function namesToken(body, token) {
  const escaped = String(token).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`${escaped}(?![0-9])`).test(String(body ?? ""));
}

function isOwnerOrHouseAgent(item, repoOwner, prAuthor) {
  const login = String(itemLogin(item)).toLowerCase();
  if (!login) return false;
  if (login === repoOwner || (prAuthor !== "" && login === prAuthor)) return true;
  const association = String(itemAssociation(item)).toUpperCase();
  return association === "OWNER" || association === "MEMBER" || association === "COLLABORATOR";
}

function timeMs(value) {
  const ms = Date.parse(String(value ?? ""));
  return Number.isFinite(ms) ? ms : null;
}

function latestCommitMs(commits) {
  let latest = null;
  for (const commit of commits) {
    const ms = timeMs(commit?.committedDate ?? commit?.authoredDate ?? commit?.commit?.committer?.date);
    if (ms !== null && (latest === null || ms > latest)) latest = ms;
  }
  return latest;
}

function reviewCommentRoot(comment, byId) {
  let current = comment;
  const seen = new Set();
  while (current && current.in_reply_to_id !== undefined && current.in_reply_to_id !== null) {
    if (seen.has(current.id)) break;
    seen.add(current.id);
    const parent = byId.get(current.in_reply_to_id);
    if (!parent) return current.in_reply_to_id;
    current = parent;
  }
  return current?.id ?? comment?.id;
}

function readReviewFeedbackSignal({ pr, reviewComments, repo }) {
  const reviews = versionComments(pr);
  const topComments = Array.isArray(pr.comments) ? pr.comments : [];
  const inlineComments = Array.isArray(reviewComments) ? reviewComments : [];
  const commits = Array.isArray(pr.commits) ? pr.commits : [];
  const commitTime = latestCommitMs(commits);
  const repoOwner = String(repo.split("/")[0] ?? "").toLowerCase();
  const prAuthor = String(pr.author?.login ?? pr.user?.login ?? "").toLowerCase();

  const latestByAuthor = new Map();
  for (const review of reviews) {
    const state = String(review?.state ?? "").toUpperCase();
    if (!["APPROVED", "CHANGES_REQUESTED", "DISMISSED"].includes(state)) continue;
    const login = String(itemLogin(review)).toLowerCase() || "(unknown)";
    const submittedMs = timeMs(review.submittedAt);
    const previous = latestByAuthor.get(login);
    if (!previous || (submittedMs ?? 0) >= (previous.ms ?? 0)) {
      latestByAuthor.set(login, {
        state,
        ms: submittedMs,
        author: itemLogin(review) || "(unknown)",
        submittedAt: review.submittedAt ?? null,
        url: review.url ?? null,
      });
    }
  }
  const changesRequested = [...latestByAuthor.values()]
    .filter((review) => review.state === "CHANGES_REQUESTED")
    .map(({ author, submittedAt, url }) => ({ author, submittedAt, url }));

  const byId = new Map();
  for (const comment of [...topComments, ...inlineComments]) {
    if (comment?.id !== undefined) byId.set(comment.id, comment);
  }
  const allComments = [
    ...topComments.map((comment) => ({ comment, kind: "comment" })),
    ...inlineComments.map((comment) => ({ comment, kind: "review-comment" })),
  ].map(({ comment, kind }) => ({
    id: comment.id ?? null,
    kind,
    author: itemLogin(comment),
    association: itemAssociation(comment),
    body: comment.body ?? "",
    createdAt: comment.created_at ?? comment.createdAt ?? null,
    updatedAt: comment.updated_at ?? comment.updatedAt ?? null,
    ms: timeMs(comment.created_at ?? comment.createdAt),
    inReplyTo: comment.in_reply_to_id ?? comment.inReplyToId ?? null,
    url: comment.html_url ?? comment.url ?? null,
    path: comment.path ?? null,
    raw: comment,
  }));

  const isReply = (other, candidate) => {
    if (other.id === candidate.id) return false;
    const otherMs = other.ms ?? 0;
    const candidateMs = candidate.ms ?? 0;
    if (otherMs <= candidateMs) return false;
    if (candidate.kind === "review-comment" && other.kind === "review-comment") {
      const root = reviewCommentRoot(other.raw, byId);
      if (root === candidate.id || other.inReplyTo === candidate.id) return true;
    }
    if (carriesBabysitPrMarker(other.body)) {
      return candidate.url !== null && namesToken(other.body, candidate.url);
    }
    if (other.kind !== "comment") return false;
    const otherAuthor = String(other.author).toLowerCase();
    const candidateAuthor = String(candidate.author).toLowerCase();
    if (otherAuthor === candidateAuthor) return false;
    const repliesToAuthor = otherAuthor === prAuthor;
    const references =
      candidate.id !== null &&
      (namesToken(other.body, `#${candidate.id}`) ||
        (candidate.url !== null && namesToken(other.body, candidate.url)));
    if (candidate.kind === "review-comment") return references;
    return repliesToAuthor || references;
  };

  const unaddressedComments = [];
  for (const candidate of allComments) {
    if (carriesBabysitPrMarker(candidate.body)) continue;
    if (!isOwnerOrHouseAgent(candidate.raw, repoOwner, prAuthor)) continue;
    if (candidate.inReplyTo !== null && candidate.inReplyTo !== undefined) continue;
    const candidateMs = candidate.ms ?? 0;
    if (allComments.some((other) => isReply(candidate, other))) continue;
    const addressedByCommit = commitTime !== null && commitTime > candidateMs;
    if (addressedByCommit) continue;
    if (allComments.some((other) => isReply(other, candidate))) continue;
    unaddressedComments.push({
      id: candidate.id,
      kind: candidate.kind,
      author: candidate.author,
      createdAt: candidate.createdAt,
      body: candidate.body,
      url: candidate.url,
      path: candidate.path,
    });
  }
  return {
    active: changesRequested.length > 0 || unaddressedComments.length > 0,
    changesRequested,
    unaddressedComments,
  };
}

function readStalledChainSignal({ pr, reviewComments, now }) {
  const times = [];
  const add = (value) => {
    const ms = timeMs(value);
    if (ms !== null) times.push(ms);
  };
  add(pr.createdAt);
  for (const commit of Array.isArray(pr.commits) ? pr.commits : []) {
    add(commit?.committedDate ?? commit?.authoredDate ?? commit?.commit?.committer?.date);
  }
  for (const review of Array.isArray(pr.reviews) ? pr.reviews : []) add(review?.submittedAt);
  for (const comment of Array.isArray(pr.comments) ? pr.comments : []) {
    add(comment?.created_at ?? comment?.createdAt);
    add(comment?.updated_at ?? comment?.updatedAt);
  }
  for (const comment of Array.isArray(reviewComments) ? reviewComments : []) {
    add(comment?.created_at ?? comment?.createdAt);
    add(comment?.updated_at ?? comment?.updatedAt);
  }
  const lastActivityMs = times.length > 0 ? Math.max(...times) : null;
  const nowMs =
    typeof now === "number" ? now : now instanceof Date ? now.getTime() : Date.parse(String(now));
  const idleMs = lastActivityMs === null ? null : Math.max(0, nowMs - lastActivityMs);
  const isDraft = pr.isDraft === true;
  const active = isDraft && idleMs !== null && idleMs >= STALLED_CHAIN_THRESHOLD_MS;
  return {
    active,
    isDraft,
    lastActivityAt: lastActivityMs === null ? null : new Date(lastActivityMs).toISOString(),
    idleHours: idleMs === null ? null : Number((idleMs / (60 * 60 * 1000)).toFixed(2)),
    thresholdHours: STALLED_CHAIN_THRESHOLD_MS / (60 * 60 * 1000),
  };
}

function defaultSleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Collect one PR's watched signals. Every external read goes through the
 * injected `runGh`; `sleep` and `now` make retry and stalled-chain behavior
 * deterministic in tests without touching the network.
 */
export async function collectPrStatus({
  repo,
  number,
  runGh: runGhImpl = runGh,
  sleep = defaultSleep,
  now = Date.now(),
  retryDelaysMs = MERGEABILITY_RETRY_DELAYS_MS,
} = {}) {
  if (typeof repo !== "string" || !/^[^/\s]+\/[^/\s]+$/.test(repo)) {
    throw new Error(`invalid repository "${repo}" — expected <owner/repo>`);
  }
  if (!/^\d+$/.test(String(number ?? ""))) {
    throw new Error(`invalid PR number "${number}" — expected a positive integer`);
  }
  const { pr, conflict } = await readConflictSignal({
    runGhImpl,
    repo,
    number,
    sleep,
    retryDelaysMs,
  });
  let reviewComments = [];
  try {
    const raw = runGhImpl([
      "api",
      `repos/${repo}/pulls/${number}/comments?per_page=100`,
    ]);
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) reviewComments = parsed;
  } catch {
    reviewComments = [];
  }
  return {
    repo,
    number: Number(number),
    headSha: pr.headRefOid ?? null,
    baseRef: pr.baseRefName ?? null,
    signals: {
      conflict,
      versionCollision: readVersionCollisionSignal({ runGhImpl, repo, pr }),
      ciFailure: readCiFailureSignal(pr),
      reviewFeedback: readReviewFeedbackSignal({ pr, reviewComments, repo }),
      stalledChain: readStalledChainSignal({ pr, reviewComments, now }),
    },
  };
}

export async function main(argv = process.argv.slice(2), deps = {}) {
  const [repo, number] = argv;
  if (repo === undefined || number === undefined) {
    throw new Error("usage: pr-status.mjs <owner/repo> <number>");
  }
  const status = await collectPrStatus({ ...deps, repo, number });
  const write = deps.write ?? ((line) => process.stdout.write(`${line}\n`));
  write(JSON.stringify(status, null, 2));
  return status;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(`pr-status: ${error.message}`);
    process.exitCode = 1;
  });
}


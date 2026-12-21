import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { isolateEnv } from "../harness/isolated_env.mjs";
import {
  BABYSIT_PR_MARKER,
  MERGEABILITY_RETRY_DELAYS_MS,
  STALLED_CHAIN_THRESHOLD_MS,
  collectPrStatus,
} from "./pr-status.mjs";

const NOW = Date.parse("2026-12-16T12:00:00Z");
const HEAD_SHA = "headsha00000000000000000000000000000000";
const BASE_SHA = "basesha00000000000000000000000000000000";

function basePr(overrides = {}) {
  return {
    number: 42,
    url: "https://github.com/dyegolara/example/pull/42",
    isDraft: false,
    state: "OPEN",
    headRefOid: HEAD_SHA,
    headRefName: "feat/babysit-pr",
    baseRefOid: BASE_SHA,
    baseRefName: "main",
    mergeable: "MERGEABLE",
    mergeStateStatus: "CLEAN",
    reviewDecision: "",
    author: { login: "dyegolara" },
    createdAt: "2026-12-16T08:00:00Z",
    updatedAt: "2026-12-16T09:00:00Z",
    commits: [{ oid: "commit-1", committedDate: "2026-12-16T09:00:00Z" }],
    reviews: [],
    comments: [],
    statusCheckRollup: [],
    ...overrides,
  };
}

/**
 * A mocked GitHub: the script only sees the injected runner, never the
 * network. `mergeabilitySequence` drives each `pr view` call in order.
 */
function fakeGithub({
  pr = basePr(),
  versions = { [HEAD_SHA]: "2.2.0", [BASE_SHA]: "2.1.0" },
  reviewComments = [],
  mergeabilitySequence = null,
} = {}) {
  const calls = [];
  let mergeIndex = 0;
  const nextMergeability = () => {
    if (mergeabilitySequence === null) return null;
    const entry = mergeabilitySequence[Math.min(mergeIndex, mergeabilitySequence.length - 1)];
    mergeIndex += 1;
    return entry;
  };
  const runGh = (args) => {
    calls.push(args);
    if (args[0] === "pr" && args[1] === "view") {
      const jsonIndex = args.indexOf("--json");
      const fields = args[jsonIndex + 1];
      const current = { ...pr };
      const merged = nextMergeability();
      if (merged) Object.assign(current, merged);
      if (fields === "mergeable,mergeStateStatus") {
        return JSON.stringify({
          mergeable: current.mergeable,
          mergeStateStatus: current.mergeStateStatus,
        });
      }
      return JSON.stringify(current);
    }
    if (args[0] === "api") {
      const path = args[1];
      if (path.includes("/contents/VERSION")) {
        const ref = decodeURIComponent(path.split("ref=")[1].split("&")[0]);
        if (!(ref in versions)) throw new Error(`no VERSION fixture for ${ref}`);
        return JSON.stringify({
          content: Buffer.from(`${versions[ref]}\n`).toString("base64"),
          encoding: "base64",
        });
      }
      if (/\/pulls\/\d+\/comments/.test(path)) {
        return JSON.stringify(reviewComments);
      }
    }
    throw new Error(`unexpected gh call: ${args.join(" ")}`);
  };
  return { runGh, calls };
}

async function collect(options = {}) {
  const { runGh, calls } = fakeGithub(options);
  const sleeps = [];
  const sleep = async (ms) => {
    sleeps.push(ms);
  };
  const status = await collectPrStatus({
    repo: "dyegolara/example",
    number: 42,
    runGh,
    sleep,
    now: options.now ?? NOW,
    retryDelaysMs: options.retryDelaysMs ?? [1000, 2000, 4000, 8000],
  });
  return { status, calls, sleeps };
}

test("clean PR: one JSON entry per watched signal, all inactive", async () => {
  const { status } = await collect();
  assert.equal(status.repo, "dyegolara/example");
  assert.equal(status.number, 42);
  assert.deepEqual(Object.keys(status.signals), [
    "conflict",
    "versionCollision",
    "ciFailure",
    "reviewFeedback",
    "stalledChain",
  ]);
  assert.equal(status.signals.conflict.active, false);
  assert.equal(status.signals.versionCollision.active, false);
  assert.equal(status.signals.versionCollision.headVersion, "2.2.0");
  assert.equal(status.signals.versionCollision.baseVersion, "2.1.0");
  assert.equal(status.signals.ciFailure.active, false);
  assert.equal(status.signals.reviewFeedback.active, false);
  assert.equal(status.signals.stalledChain.active, false);
});

test("conflict fires for CONFLICTING/DIRTY mergeability fields", async () => {
  const conflicting = await collect({
    pr: basePr({ mergeable: "CONFLICTING", mergeStateStatus: "DIRTY" }),
  });
  assert.equal(conflicting.status.signals.conflict.active, true);
  assert.equal(conflicting.status.signals.conflict.mergeable, "CONFLICTING");
  assert.equal(conflicting.status.signals.conflict.mergeStateStatus, "DIRTY");
  assert.equal(conflicting.status.signals.conflict.attempts, 1);
  assert.deepEqual(conflicting.sleeps, []);

  const dirtyOnly = await collect({
    pr: basePr({ mergeable: "MERGEABLE", mergeStateStatus: "DIRTY" }),
  });
  assert.equal(dirtyOnly.status.signals.conflict.active, true);
});

test("UNKNOWN mergeability is retried with exponential backoff and then resolves", async () => {
  const { status, sleeps } = await collect({
    mergeabilitySequence: [
      { mergeable: "UNKNOWN", mergeStateStatus: "UNKNOWN" },
      { mergeable: "UNKNOWN", mergeStateStatus: "UNKNOWN" },
      { mergeable: "CONFLICTING", mergeStateStatus: "DIRTY" },
    ],
  });
  assert.deepEqual(sleeps, [1000, 2000]);
  assert.equal(status.signals.conflict.attempts, 3);
  assert.equal(status.signals.conflict.resolved, true);
  assert.equal(status.signals.conflict.active, true);
});

test("UNKNOWN mergeability retries are bounded before the entry is emitted", async () => {
  const retryDelaysMs = [1000, 2000, 4000];
  const { status, sleeps } = await collect({
    mergeabilitySequence: [{ mergeable: "UNKNOWN", mergeStateStatus: "UNKNOWN" }],
    retryDelaysMs,
  });
  assert.deepEqual(sleeps, retryDelaysMs);
  assert.equal(status.signals.conflict.attempts, retryDelaysMs.length + 1);
  assert.equal(status.signals.conflict.resolved, false);
  assert.equal(status.signals.conflict.active, false);
  assert.deepEqual(MERGEABILITY_RETRY_DELAYS_MS, [1000, 2000, 4000, 8000]);
});

test("version collision fires when head VERSION <= base VERSION even with no file conflict", async () => {
  const equal = await collect({
    pr: basePr({ mergeable: "MERGEABLE", mergeStateStatus: "CLEAN" }),
    versions: { [HEAD_SHA]: "2.1.0", [BASE_SHA]: "2.1.0" },
  });
  assert.equal(equal.status.signals.conflict.active, false);
  assert.equal(equal.status.signals.versionCollision.active, true);
  assert.equal(equal.status.signals.versionCollision.headVersion, "2.1.0");
  assert.equal(equal.status.signals.versionCollision.baseVersion, "2.1.0");

  const lower = await collect({
    pr: basePr({ mergeable: "MERGEABLE", mergeStateStatus: "CLEAN" }),
    versions: { [HEAD_SHA]: "2.0.9", [BASE_SHA]: "2.1.0" },
  });
  assert.equal(lower.status.signals.versionCollision.active, true);

  const higher = await collect({
    pr: basePr({ mergeable: "MERGEABLE", mergeStateStatus: "CLEAN" }),
    versions: { [HEAD_SHA]: "2.2.0", [BASE_SHA]: "2.1.0" },
  });
  assert.equal(higher.status.signals.versionCollision.active, false);
});

test("CI failure fires for a failed check run and a failed status on the head sha", async () => {
  const { status } = await collect({
    pr: basePr({
      statusCheckRollup: [
        { name: "tests", conclusion: "FAILURE", detailsUrl: "https://example.test/run/1" },
        { context: "deploy", state: "ERROR", targetUrl: "https://example.test/status/1" },
        { name: "lint", conclusion: "SUCCESS" },
      ],
    }),
  });
  assert.equal(status.signals.ciFailure.active, true);
  assert.equal(status.signals.ciFailure.headSha, HEAD_SHA);
  assert.deepEqual(
    status.signals.ciFailure.failedChecks.map(({ name, state }) => ({ name, state })),
    [
      { name: "tests", state: "FAILURE" },
      { name: "deploy", state: "ERROR" },
    ]
  );
});

test("review feedback fires for CHANGES_REQUESTED reviews", async () => {
  const { status } = await collect({
    pr: basePr({
      reviewDecision: "CHANGES_REQUESTED",
      reviews: [
        {
          author: { login: "dyegolara" },
          authorAssociation: "OWNER",
          state: "CHANGES_REQUESTED",
          submittedAt: "2026-12-16T10:00:00Z",
          url: "https://example.test/review/1",
        },
      ],
    }),
  });
  assert.equal(status.signals.reviewFeedback.active, true);
  assert.equal(status.signals.reviewFeedback.changesRequested.length, 1);
  assert.equal(status.signals.reviewFeedback.changesRequested[0].author, "dyegolara");
});

test("review feedback fires for an unaddressed owner or house-agent comment and clears on reply", async () => {
  const ownerComment = {
    id: 10,
    author: { login: "dyegolara" },
    authorAssociation: "OWNER",
    body: "Please fix this",
    createdAt: "2026-12-16T10:00:00Z",
    url: "https://example.test/comment/10",
  };
  const houseComment = {
    id: 11,
    author: { login: "marcus-agent" },
    authorAssociation: "MEMBER",
    body: "Requesting a change",
    createdAt: "2026-12-16T10:05:00Z",
    url: "https://example.test/comment/11",
  };
  const outsiderComment = {
    id: 12,
    author: { login: "stranger" },
    authorAssociation: "NONE",
    body: "Drive-by note",
    createdAt: "2026-12-16T10:10:00Z",
  };
  const unaddressed = await collect({
    pr: basePr({
      author: { login: "dev-master" },
      comments: [ownerComment, houseComment, outsiderComment],
    }),
  });
  assert.equal(unaddressed.status.signals.reviewFeedback.active, true);
  assert.deepEqual(
    unaddressed.status.signals.reviewFeedback.unaddressedComments.map((comment) => comment.id),
    [10, 11]
  );

  const replied = await collect({
    pr: basePr({
      author: { login: "dev-master" },
      comments: [
        ownerComment,
        {
          id: 13,
          author: { login: "dev-master" },
          authorAssociation: "MEMBER",
          body: "Addressed in the next commit",
          createdAt: "2026-12-16T10:20:00Z",
        },
      ],
    }),
  });
  assert.equal(replied.status.signals.reviewFeedback.active, false);

  const referenced = await collect({
    pr: basePr({
      author: { login: "dev-master" },
      comments: [
        houseComment,
        {
          id: 14,
          author: { login: "reviewer-bot" },
          authorAssociation: "NONE",
          body: "Handled in #11",
          createdAt: "2026-12-16T10:20:00Z",
        },
      ],
    }),
  });
  assert.equal(referenced.status.signals.reviewFeedback.active, false);
});

test("review feedback never fires on marked comments and clears only the comment a marked reply names", async () => {
  const ownerComment = {
    id: 30,
    author: { login: "dyegolara" },
    authorAssociation: "OWNER",
    body: "Please fix this",
    createdAt: "2026-12-16T10:00:00Z",
    url: "https://example.test/comment/30",
  };
  const houseComment = {
    id: 31,
    author: { login: "marcus-agent" },
    authorAssociation: "MEMBER",
    body: "Requesting a change",
    createdAt: "2026-12-16T10:05:00Z",
    url: "https://example.test/comment/31",
  };
  const unmarked = await collect({
    pr: basePr({ author: { login: "dev-master" }, comments: [ownerComment, houseComment] }),
  });
  assert.equal(unmarked.status.signals.reviewFeedback.active, true);
  assert.deepEqual(
    unmarked.status.signals.reviewFeedback.unaddressedComments.map((comment) => comment.id),
    [30, 31]
  );

  const marked = await collect({
    pr: basePr({
      author: { login: "dev-master" },
      comments: [
        { ...ownerComment, body: `${ownerComment.body} ${BABYSIT_PR_MARKER}` },
        { ...houseComment, body: `${BABYSIT_PR_MARKER}\n${houseComment.body}` },
      ],
    }),
  });
  assert.equal(marked.status.signals.reviewFeedback.active, false);
  assert.deepEqual(marked.status.signals.reviewFeedback.unaddressedComments, []);

  const replied = await collect({
    pr: basePr({
      author: { login: "dev-master" },
      comments: [
        ownerComment,
        {
          id: 32,
          author: { login: "dyegolara" },
          authorAssociation: "OWNER",
          body: `Fixed in commit abc123: ${ownerComment.url} ${BABYSIT_PR_MARKER}`,
          createdAt: "2026-12-16T10:20:00Z",
        },
      ],
    }),
  });
  assert.equal(replied.status.signals.reviewFeedback.active, false);
  assert.deepEqual(replied.status.signals.reviewFeedback.unaddressedComments, []);
});

test("review feedback fires on later owner or house-agent comments after an earlier PR-author comment", async () => {
  const ownerComment = (id, createdAt) => ({
    id,
    author: { login: "dyegolara" },
    authorAssociation: "OWNER",
    body: "Please fix this",
    createdAt,
    url: `https://example.test/comment/${id}`,
  });
  const devComment = (id, body, createdAt) => ({
    id,
    author: { login: "dev-master" },
    authorAssociation: "MEMBER",
    body,
    createdAt,
    url: `https://example.test/comment/${id}`,
  });

  const afterUnmarkedAuthor = await collect({
    pr: basePr({
      author: { login: "dev-master" },
      comments: [
        devComment(20, "working on it", "2026-12-16T09:00:00Z"),
        ownerComment(21, "2026-12-16T10:00:00Z"),
      ],
    }),
  });
  assert.equal(afterUnmarkedAuthor.status.signals.reviewFeedback.active, true);
  assert.deepEqual(
    afterUnmarkedAuthor.status.signals.reviewFeedback.unaddressedComments.map((comment) => comment.id),
    [20, 21]
  );

  const afterMarkedAuthor = await collect({
    pr: basePr({
      author: { login: "dev-master" },
      comments: [
        devComment(22, `working on it ${BABYSIT_PR_MARKER}`, "2026-12-16T09:00:00Z"),
        ownerComment(23, "2026-12-16T10:00:00Z"),
      ],
    }),
  });
  assert.equal(afterMarkedAuthor.status.signals.reviewFeedback.active, true);
  assert.deepEqual(
    afterMarkedAuthor.status.signals.reviewFeedback.unaddressedComments.map((comment) => comment.id),
    [23]
  );

  const loneOwner = await collect({
    pr: basePr({
      author: { login: "dev-master" },
      comments: [ownerComment(24, "2026-12-16T10:00:00Z")],
    }),
  });
  assert.equal(loneOwner.status.signals.reviewFeedback.active, true);
  assert.deepEqual(
    loneOwner.status.signals.reviewFeedback.unaddressedComments.map((comment) => comment.id),
    [24]
  );

  const afterAuthorHouseAgent = await collect({
    pr: basePr({
      author: { login: "dev-master" },
      comments: [
        devComment(25, "working on it", "2026-12-16T09:00:00Z"),
        {
          id: 26,
          author: { login: "marcus-agent" },
          authorAssociation: "MEMBER",
          body: "Requesting a change",
          createdAt: "2026-12-16T10:05:00Z",
          url: "https://example.test/comment/26",
        },
      ],
    }),
  });
  assert.equal(afterAuthorHouseAgent.status.signals.reviewFeedback.active, true);
  assert.deepEqual(
    afterAuthorHouseAgent.status.signals.reviewFeedback.unaddressedComments.map((comment) => comment.id),
    [25, 26]
  );

  const afterMarkedStatus = await collect({
    pr: basePr({
      author: { login: "dev-master" },
      comments: [
        ownerComment(27, "2026-12-16T10:00:00Z"),
        devComment(28, `rebasing now ${BABYSIT_PR_MARKER}`, "2026-12-16T10:05:00Z"),
      ],
    }),
  });
  assert.equal(afterMarkedStatus.status.signals.reviewFeedback.active, true);
  assert.deepEqual(
    afterMarkedStatus.status.signals.reviewFeedback.unaddressedComments.map((comment) => comment.id),
    [27]
  );
});

test("a marked reply clears exactly the comment whose URL it names", async () => {
  const first = {
    id: 40,
    author: { login: "dyegolara" },
    authorAssociation: "OWNER",
    body: "Please fix this",
    createdAt: "2026-12-16T10:00:00Z",
    url: "https://example.test/comment/40",
  };
  const second = {
    id: 41,
    author: { login: "marcus-agent" },
    authorAssociation: "MEMBER",
    body: "Requesting a change",
    createdAt: "2026-12-16T10:05:00Z",
    url: "https://example.test/comment/41",
  };
  const named = await collect({
    pr: basePr({
      author: { login: "dev-master" },
      comments: [
        first,
        second,
        {
          id: 42,
          author: { login: "dev-master" },
          authorAssociation: "MEMBER",
          body: `Fixed in commit abc123: ${first.url} ${BABYSIT_PR_MARKER}`,
          createdAt: "2026-12-16T10:20:00Z",
          url: "https://example.test/comment/42",
        },
      ],
    }),
  });
  assert.equal(named.status.signals.reviewFeedback.active, true);
  assert.deepEqual(
    named.status.signals.reviewFeedback.unaddressedComments.map((comment) => comment.id),
    [41]
  );
});

test("review feedback clears an inline review comment when a reply or later commit addresses it", async () => {
  const reviewComment = {
    id: 101,
    user: { login: "dyegolara" },
    author_association: "OWNER",
    body: "This line needs a guard",
    created_at: "2026-12-16T10:00:00Z",
    path: "skills/software-factory/README.md",
    html_url: "https://example.test/review-comment/101",
  };
  const unaddressed = await collect({ reviewComments: [reviewComment] });
  assert.equal(unaddressed.status.signals.reviewFeedback.active, true);
  assert.equal(unaddressed.status.signals.reviewFeedback.unaddressedComments.length, 1);
  assert.equal(unaddressed.status.signals.reviewFeedback.unaddressedComments[0].kind, "review-comment");

  const replied = await collect({
    reviewComments: [
      reviewComment,
      {
        id: 102,
        user: { login: "marcus-agent" },
        author_association: "MEMBER",
        body: "Fixed",
        created_at: "2026-12-16T10:30:00Z",
        in_reply_to_id: 101,
      },
    ],
  });
  assert.equal(replied.status.signals.reviewFeedback.active, false);

  const markedThreadedReply = await collect({
    reviewComments: [
      reviewComment,
      {
        id: 103,
        user: { login: "marcus-agent" },
        author_association: "MEMBER",
        body: `Fixed ${BABYSIT_PR_MARKER}`,
        created_at: "2026-12-16T10:30:00Z",
        in_reply_to_id: 101,
      },
    ],
  });
  assert.equal(markedThreadedReply.status.signals.reviewFeedback.active, false);

  const committed = await collect({
    pr: basePr({
      commits: [
        { oid: "commit-1", committedDate: "2026-12-16T09:00:00Z" },
        { oid: "commit-2", committedDate: "2026-12-16T10:30:00Z" },
      ],
    }),
    reviewComments: [reviewComment],
  });
  assert.equal(committed.status.signals.reviewFeedback.active, false);
});

test("a top-level comment naming an inline review comment by URL or #<id> clears and silences both", async () => {
  const reviewComment = {
    id: 101,
    user: { login: "dyegolara" },
    author_association: "OWNER",
    body: "This line needs a guard",
    created_at: "2026-12-16T10:00:00Z",
    path: "skills/software-factory/README.md",
    html_url: "https://github.com/dyegolara/example/pull/42#discussion_r101",
  };
  for (const body of [
    "Fixed in abc123: https://github.com/dyegolara/example/pull/42#discussion_r101",
    "Fixed in abc123: #101",
  ]) {
    const addressed = await collect({
      pr: basePr({
        author: { login: "dev-master" },
        comments: [
          {
            id: 51,
            author: { login: "dev-master" },
            authorAssociation: "MEMBER",
            body,
            createdAt: "2026-12-16T10:20:00Z",
            url: "https://example.test/comment/51",
          },
        ],
      }),
      reviewComments: [reviewComment],
    });
    assert.equal(addressed.status.signals.reviewFeedback.active, false, body);
    assert.deepEqual(addressed.status.signals.reviewFeedback.unaddressedComments, [], body);
  }

  const lone = await collect({ reviewComments: [reviewComment] });
  assert.equal(lone.status.signals.reviewFeedback.active, true);
  assert.deepEqual(
    lone.status.signals.reviewFeedback.unaddressedComments.map((comment) => comment.id),
    [101]
  );
});

test("naming is the only new route for inline review comments", async () => {
  const reviewComment = {
    id: 101,
    user: { login: "dyegolara" },
    author_association: "OWNER",
    body: "This line needs a guard",
    created_at: "2026-12-16T10:00:00Z",
    path: "skills/software-factory/README.md",
    html_url: "https://github.com/dyegolara/example/pull/42#discussion_r101",
  };
  const prAuthorNamingNothing = await collect({
    pr: basePr({
      author: { login: "dev-master" },
      comments: [
        {
          id: 52,
          author: { login: "dev-master" },
          authorAssociation: "MEMBER",
          body: "Addressed in the next commit",
          createdAt: "2026-12-16T10:20:00Z",
        },
      ],
    }),
    reviewComments: [reviewComment],
  });
  assert.equal(prAuthorNamingNothing.status.signals.reviewFeedback.active, true);
  assert.deepEqual(
    prAuthorNamingNothing.status.signals.reviewFeedback.unaddressedComments.map(
      (comment) => comment.id
    ),
    [52, 101]
  );

  const unthreadedReviewReply = await collect({
    reviewComments: [
      reviewComment,
      {
        id: 103,
        user: { login: "marcus-agent" },
        author_association: "MEMBER",
        body: "Fixed in https://github.com/dyegolara/example/pull/42#discussion_r101 and #101",
        created_at: "2026-12-16T10:30:00Z",
        path: "skills/software-factory/README.md",
        html_url: "https://github.com/dyegolara/example/pull/42#discussion_r103",
      },
    ],
  });
  assert.equal(unthreadedReviewReply.status.signals.reviewFeedback.active, true);
  assert.deepEqual(
    unthreadedReviewReply.status.signals.reviewFeedback.unaddressedComments.map(
      (comment) => comment.id
    ),
    [101, 103]
  );
});

test("the #<id> naming clause matches on a digit boundary for top-level and inline review-comment candidates", async () => {
  const ownerTop = (id, createdAt) => ({
    id,
    author: { login: "dyegolara" },
    authorAssociation: "OWNER",
    body: "Please fix this",
    createdAt,
    url: `https://example.test/comment/${id}`,
  });
  const reply = (id, body, createdAt) => ({
    id,
    author: { login: "marcus-agent" },
    authorAssociation: "MEMBER",
    body,
    createdAt,
    url: `https://example.test/comment/${id}`,
  });
  const inlineComment = (id, createdAt) => ({
    id,
    user: { login: "dyegolara" },
    author_association: "OWNER",
    body: "This line needs a guard",
    created_at: createdAt,
    path: "skills/software-factory/README.md",
    html_url: `https://example.test/review-comment/${id}`,
  });

  for (const [remaining, body] of [
    [10, "Handled in #101"],
    [101, "Handled in #10"],
  ]) {
    const topLevel = await collect({
      pr: basePr({
        author: { login: "dev-master" },
        comments: [
          ownerTop(10, "2026-12-16T10:00:00Z"),
          ownerTop(101, "2026-12-16T10:05:00Z"),
          reply(200, body, "2026-12-16T10:20:00Z"),
        ],
      }),
    });
    assert.equal(topLevel.status.signals.reviewFeedback.active, true, body);
    assert.deepEqual(
      topLevel.status.signals.reviewFeedback.unaddressedComments.map((comment) => comment.id),
      [remaining],
      body
    );

    const inline = await collect({
      pr: basePr({
        author: { login: "dev-master" },
        comments: [reply(201, body, "2026-12-16T10:20:00Z")],
      }),
      reviewComments: [
        inlineComment(10, "2026-12-16T10:00:00Z"),
        inlineComment(101, "2026-12-16T10:05:00Z"),
      ],
    });
    assert.equal(inline.status.signals.reviewFeedback.active, true, body);
    assert.deepEqual(
      inline.status.signals.reviewFeedback.unaddressedComments.map((comment) => comment.id),
      [remaining],
      body
    );
  }
});

test("comment URLs match on a digit boundary in the naming clause and the marked clear", async () => {
  const ownerTop = (id, createdAt) => ({
    id,
    author: { login: "dyegolara" },
    authorAssociation: "OWNER",
    body: "Please fix this",
    createdAt,
    url: `https://example.test/comment/${id}`,
  });
  const topReply = (body, createdAt) => ({
    id: 300,
    author: { login: "marcus-agent" },
    authorAssociation: "MEMBER",
    body,
    createdAt,
    url: "https://example.test/comment/300",
  });
  const inlineComment = (id, createdAt) => ({
    id,
    user: { login: "dyegolara" },
    author_association: "OWNER",
    body: "This line needs a guard",
    created_at: createdAt,
    path: "skills/software-factory/README.md",
    html_url: `https://github.com/dyegolara/example/pull/42#discussion_r${id}`,
  });

  const topLevelLongerUrl = await collect({
    pr: basePr({
      author: { login: "dev-master" },
      comments: [
        ownerTop(10, "2026-12-16T10:00:00Z"),
        ownerTop(1010, "2026-12-16T10:05:00Z"),
        topReply("Handled in https://example.test/comment/1010", "2026-12-16T10:20:00Z"),
      ],
    }),
  });
  assert.equal(topLevelLongerUrl.status.signals.reviewFeedback.active, true);
  assert.deepEqual(
    topLevelLongerUrl.status.signals.reviewFeedback.unaddressedComments.map(
      (comment) => comment.id
    ),
    [10]
  );

  const topLevelExactUrl = await collect({
    pr: basePr({
      author: { login: "dev-master" },
      comments: [
        ownerTop(10, "2026-12-16T10:00:00Z"),
        ownerTop(1010, "2026-12-16T10:05:00Z"),
        topReply("Handled in https://example.test/comment/10", "2026-12-16T10:20:00Z"),
      ],
    }),
  });
  assert.equal(topLevelExactUrl.status.signals.reviewFeedback.active, true);
  assert.deepEqual(
    topLevelExactUrl.status.signals.reviewFeedback.unaddressedComments.map(
      (comment) => comment.id
    ),
    [1010]
  );

  const inlineLongerUrl = await collect({
    pr: basePr({
      author: { login: "dev-master" },
      comments: [
        topReply(
          "Handled in https://github.com/dyegolara/example/pull/42#discussion_r1010",
          "2026-12-16T10:20:00Z"
        ),
      ],
    }),
    reviewComments: [
      inlineComment(10, "2026-12-16T10:00:00Z"),
      inlineComment(1010, "2026-12-16T10:05:00Z"),
    ],
  });
  assert.equal(inlineLongerUrl.status.signals.reviewFeedback.active, true);
  assert.deepEqual(
    inlineLongerUrl.status.signals.reviewFeedback.unaddressedComments.map(
      (comment) => comment.id
    ),
    [10]
  );

  const inlineExactUrl = await collect({
    pr: basePr({
      author: { login: "dev-master" },
      comments: [
        topReply(
          "Handled in https://github.com/dyegolara/example/pull/42#discussion_r10",
          "2026-12-16T10:20:00Z"
        ),
      ],
    }),
    reviewComments: [
      inlineComment(10, "2026-12-16T10:00:00Z"),
      inlineComment(1010, "2026-12-16T10:05:00Z"),
    ],
  });
  assert.equal(inlineExactUrl.status.signals.reviewFeedback.active, true);
  assert.deepEqual(
    inlineExactUrl.status.signals.reviewFeedback.unaddressedComments.map(
      (comment) => comment.id
    ),
    [1010]
  );

  const markedTopLevelLongerUrl = await collect({
    pr: basePr({
      author: { login: "dev-master" },
      comments: [
        ownerTop(10, "2026-12-16T10:00:00Z"),
        ownerTop(1010, "2026-12-16T10:05:00Z"),
        {
          id: 301,
          author: { login: "dev-master" },
          authorAssociation: "MEMBER",
          body: `Fixed in abc123: https://example.test/comment/1010 ${BABYSIT_PR_MARKER}`,
          createdAt: "2026-12-16T10:20:00Z",
          url: "https://example.test/comment/301",
        },
      ],
    }),
  });
  assert.equal(markedTopLevelLongerUrl.status.signals.reviewFeedback.active, true);
  assert.deepEqual(
    markedTopLevelLongerUrl.status.signals.reviewFeedback.unaddressedComments.map(
      (comment) => comment.id
    ),
    [10]
  );

  const markedInlineLongerUrl = await collect({
    pr: basePr({
      author: { login: "dev-master" },
      comments: [
        {
          id: 302,
          author: { login: "dev-master" },
          authorAssociation: "MEMBER",
          body: `Fixed in abc123: https://github.com/dyegolara/example/pull/42#discussion_r1010 ${BABYSIT_PR_MARKER}`,
          createdAt: "2026-12-16T10:20:00Z",
          url: "https://example.test/comment/302",
        },
      ],
    }),
    reviewComments: [
      inlineComment(10, "2026-12-16T10:00:00Z"),
      inlineComment(1010, "2026-12-16T10:05:00Z"),
    ],
  });
  assert.equal(markedInlineLongerUrl.status.signals.reviewFeedback.active, true);
  assert.deepEqual(
    markedInlineLongerUrl.status.signals.reviewFeedback.unaddressedComments.map(
      (comment) => comment.id
    ),
    [10]
  );

  const markedIdOnly = await collect({
    pr: basePr({
      author: { login: "dev-master" },
      comments: [
        ownerTop(10, "2026-12-16T10:00:00Z"),
        {
          id: 303,
          author: { login: "dev-master" },
          authorAssociation: "MEMBER",
          body: `Fixed in abc123: #10 ${BABYSIT_PR_MARKER}`,
          createdAt: "2026-12-16T10:20:00Z",
          url: "https://example.test/comment/303",
        },
      ],
    }),
  });
  assert.equal(markedIdOnly.status.signals.reviewFeedback.active, true);
  assert.deepEqual(
    markedIdOnly.status.signals.reviewFeedback.unaddressedComments.map((comment) => comment.id),
    [10]
  );
});

test("stalled chain fires only for a draft PR idle for 2 hours, from its own activity", async () => {
  const oldDraft = await collect({
    pr: basePr({
      isDraft: true,
      createdAt: "2026-12-16T06:00:00Z",
      commits: [{ oid: "commit-1", committedDate: "2026-12-16T09:00:00Z" }],
      comments: [
        {
          id: 20,
          author: { login: "dyegolara" },
          authorAssociation: "OWNER",
          createdAt: "2026-12-16T09:30:00Z",
        },
      ],
    }),
  });
  assert.equal(oldDraft.status.signals.stalledChain.active, true);
  assert.equal(oldDraft.status.signals.stalledChain.isDraft, true);
  assert.equal(oldDraft.status.signals.stalledChain.lastActivityAt, "2026-12-16T09:30:00.000Z");
  assert.equal(oldDraft.status.signals.stalledChain.thresholdHours, 2);

  const recentDraft = await collect({
    pr: basePr({
      isDraft: true,
      commits: [{ oid: "commit-2", committedDate: "2026-12-16T11:00:00Z" }],
    }),
  });
  assert.equal(recentDraft.status.signals.stalledChain.active, false);

  const readyOld = await collect({
    pr: basePr({
      isDraft: false,
      commits: [{ oid: "commit-1", committedDate: "2026-12-16T06:00:00Z" }],
    }),
  });
  assert.equal(readyOld.status.signals.stalledChain.active, false);
  assert.equal(STALLED_CHAIN_THRESHOLD_MS, 7200000);
});

test("the CLI prints one JSON entry per signal with GitHub mocked on PATH", () => {
  const dir = mkdtempSync(join(tmpdir(), "pr-status-cli-"));
  try {
    const prFile = join(dir, "pr.json");
    const versionsFile = join(dir, "versions.json");
    const commentsFile = join(dir, "comments.json");
    writeFileSync(prFile, JSON.stringify(basePr()));
    writeFileSync(versionsFile, JSON.stringify({ [HEAD_SHA]: "2.1.0", [BASE_SHA]: "2.1.0" }));
    writeFileSync(commentsFile, "[]");
    const ghPath = join(dir, "gh");
    writeFileSync(
      ghPath,
      `#!/usr/bin/env node
const fs = require("node:fs");
const args = process.argv.slice(2);
if (args[0] === "pr" && args[1] === "view") {
  process.stdout.write(fs.readFileSync(process.env.PR_STATUS_PR_FILE, "utf8"));
} else if (args[0] === "api") {
  const path = args[1];
  if (path.includes("/contents/VERSION")) {
    const ref = decodeURIComponent(path.split("ref=")[1].split("&")[0]);
    const versions = JSON.parse(fs.readFileSync(process.env.PR_STATUS_VERSIONS_FILE, "utf8"));
    process.stdout.write(JSON.stringify({ content: Buffer.from(versions[ref]).toString("base64") }));
  } else if (path.includes("/pulls/") && path.includes("/comments")) {
    process.stdout.write(fs.readFileSync(process.env.PR_STATUS_COMMENTS_FILE, "utf8"));
  }
}
`
    );
    chmodSync(ghPath, 0o755);
    const script = join(dirname(fileURLToPath(import.meta.url)), "pr-status.mjs");
    const result = spawnSync(process.execPath, [script, "dyegolara/example", "42"], {
      encoding: "utf8",
      env: isolateEnv({
        ...process.env,
        PATH: `${dir}:${process.env.PATH}`,
        PR_STATUS_PR_FILE: prFile,
        PR_STATUS_VERSIONS_FILE: versionsFile,
        PR_STATUS_COMMENTS_FILE: commentsFile,
      }),
    });
    assert.equal(result.status, 0, result.stdout + result.stderr);
    const output = JSON.parse(result.stdout);
    assert.deepEqual(Object.keys(output.signals), [
      "conflict",
      "versionCollision",
      "ciFailure",
      "reviewFeedback",
      "stalledChain",
    ]);
    assert.equal(output.signals.versionCollision.active, true);
    assert.equal(output.signals.conflict.active, false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

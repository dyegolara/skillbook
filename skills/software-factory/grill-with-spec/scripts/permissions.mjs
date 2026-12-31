/**
 * permissions.mjs — the one source for the per-stage permissions table and
 * the ready Claude Code settings block.
 *
 * Each entry keeps the human text shown in the table and the Claude Code
 * permission rules derived from it beside each other, so both renderers read
 * one table. Other Agents keep their own permission mechanism; the table is
 * the shared statement of what each stage reads outside the repo, runs and
 * writes. No multiplexer host name appears here: permissions are the same on
 * every multiplexer host.
 */

const item = (text, allow = []) => Object.freeze({ text, allow: Object.freeze([...allow]) });

const READ_INSTALLED = (skills) =>
  item(`installed skills in ~/.claude/skills/** or ~/.agents/skills/** (${skills})`, [
    "Read(~/.claude/skills/**)",
    "Read(~/.agents/skills/**)",
  ]);
const READ_PONYTAIL = item(
  "the file named by PONYTAIL_SKILL_PATH when it names a readable file, else /opt/ponytail/.claude/skills/ponytail/SKILL.md when that is a readable file",
  ["Read(**)"]
);
const NODE_HELPERS = (...scripts) =>
  item(`node <skill-dir>/scripts/${scripts.join(", ")}`, ["Bash(node:*)"]);
const SKILL_CALLS = (skills) => item(`the Skill tool: ${skills}`);
const GIT_READ = item("git status, log, diff, fetch, merge-base", ["Bash(git:*)"]);
const GIT_WRITE = item(
  "git status, log, diff, fetch, merge-base, commit, rebase, push",
  ["Bash(git:*)"]
);
const GH_ISSUE_WRITE = item(
  "gh issue / gh label / gh api (publish and update issues)",
  ["Bash(gh issue:*)", "Bash(gh label:*)", "Bash(gh api:*)"]
);
const GH_ISSUE_READ = item(
  "gh issue view / gh api (read spec and tickets)",
  ["Bash(gh issue view:*)", "Bash(gh api:*)"]
);
const GH_ISSUE_COMMENT = item(
  "gh issue comment (the ponytail miss comment on the spec issue)",
  ["Bash(gh issue comment:*)"]
);
const GH_ISSUE_CREATE = item(
  "gh issue create / gh issue view / gh label",
  ["Bash(gh issue create:*)", "Bash(gh issue view:*)", "Bash(gh label:*)"]
);
const GH_PR_READ = item("gh pr view / gh pr list", ["Bash(gh pr view:*)", "Bash(gh pr list:*)"]);
const GH_PR_WRITE = item(
  "gh pr create / edit / ready / comment / view / list",
  [
    "Bash(gh pr create:*)",
    "Bash(gh pr edit:*)",
    "Bash(gh pr ready:*)",
    "Bash(gh pr comment:*)",
    "Bash(gh pr view:*)",
    "Bash(gh pr list:*)",
  ]
);
const GH_API = item("gh api (PR checks, closing links, issue links)", ["Bash(gh api:*)"]);
const TESTS = item("project test and build commands (npm, pnpm, npx)", [
  "Bash(npm:*)",
  "Bash(pnpm:*)",
  "Bash(npx:*)",
]);
const WRITE_REPO = item("worktree files and git commits on the integration branch", [
  "Edit(**)",
  "Write(**)",
  "Bash(git:*)",
]);
const WRITE_SCRATCH = item(
  ".scratch/software-factory/** (handoffs, review reports, launch scripts, stalled markers, logs)",
  ["Edit(**)", "Write(**)"]
);
const WRITE_ISSUES = item("GitHub issues, sub-issues, labels and comments via gh", [
  "Bash(gh issue:*)",
  "Bash(gh label:*)",
  "Bash(gh api:*)",
]);
const WRITE_PR = item("GitHub PR body, ready state, comments and closing links via gh", [
  "Bash(gh pr create:*)",
  "Bash(gh pr edit:*)",
  "Bash(gh pr ready:*)",
  "Bash(gh pr comment:*)",
  "Bash(gh api:*)",
]);

export const STAGE_PERMISSIONS = Object.freeze({
  GRILL: Object.freeze({
    label: "GRILL (grill-with-spec, untangle-with-spec)",
    reads: Object.freeze([
      READ_INSTALLED(
        "grill-with-docs, grilling, domain-modeling, to-spec, handoff, dev-flow, untangle-codebase"
      ),
    ]),
    commands: Object.freeze([
      NODE_HELPERS("launch-stage.mjs", "open-status-place.mjs", "preflight.mjs"),
      GH_ISSUE_WRITE,
      GIT_READ,
      SKILL_CALLS("grill-with-docs, grilling, domain-modeling, to-spec, handoff"),
    ]),
    writes: Object.freeze([
      item("docs/adr/** and GLOSSARY.md in the worktree", ["Edit(**)", "Write(**)"]),
      WRITE_SCRATCH,
      WRITE_ISSUES,
    ]),
  }),
  DEV_FLOW: Object.freeze({
    label: "DEV_FLOW (dev-flow)",
    reads: Object.freeze([
      READ_INSTALLED("to-tickets, handoff, implement-spec (prompt pointer only)"),
      READ_PONYTAIL,
    ]),
    commands: Object.freeze([
      NODE_HELPERS("launch-stage.mjs", "preflight.mjs"),
      GH_ISSUE_WRITE,
      SKILL_CALLS("to-tickets-step, handoff-step"),
    ]),
    writes: Object.freeze([WRITE_SCRATCH, WRITE_ISSUES]),
  }),
  IMPLEMENT_SPEC: Object.freeze({
    label: "IMPLEMENT_SPEC (implement-spec)",
    reads: Object.freeze([
      READ_INSTALLED("implement-spec, tdd, handoff, code-review-loop, dev-flow"),
      READ_PONYTAIL,
    ]),
    commands: Object.freeze([
      NODE_HELPERS("launch-stage.mjs", "preflight.mjs"),
      GIT_WRITE,
      GH_ISSUE_READ,
      GH_ISSUE_COMMENT,
      item("gh pr create / gh pr view (draft PR after the first merge)", [
        "Bash(gh pr create:*)",
        "Bash(gh pr view:*)",
      ]),
      TESTS,
      SKILL_CALLS("implement-spec, tdd, handoff"),
    ]),
    writes: Object.freeze([
      WRITE_REPO,
      WRITE_SCRATCH,
      item("the ponytail miss comment on the spec issue", ["Bash(gh issue comment:*)"]),
      item("GitHub draft PR after the first merge", ["Bash(gh pr create:*)", "Bash(gh api:*)"]),
    ]),
  }),
  CODE_REVIEW_LOOP: Object.freeze({
    label: "CODE_REVIEW_LOOP (code-review-loop)",
    reads: Object.freeze([
      READ_INSTALLED("code-review, handoff, dev-flow, create-pr, grill-with-spec (prompt pointers)"),
    ]),
    commands: Object.freeze([
      NODE_HELPERS("launch-stage.mjs", "open-grill-session.mjs", "preflight.mjs"),
      GIT_READ,
      GH_PR_READ,
      GH_ISSUE_CREATE,
      SKILL_CALLS("code-review (two axis sub-agents), handoff"),
    ]),
    writes: Object.freeze([
      WRITE_SCRATCH,
      item("GitHub follow-up issues labelled follow-up", [
        "Bash(gh issue create:*)",
        "Bash(gh label:*)",
      ]),
    ]),
  }),
  CREATE_PR: Object.freeze({
    label: "CREATE_PR (create-pr)",
    reads: Object.freeze([READ_INSTALLED("pr, handoff, babysit-pr (prompt pointer)")]),
    commands: Object.freeze([
      NODE_HELPERS("list-shortcuts.mjs", "launch-stage.mjs", "preflight.mjs"),
      item("git diff, merge-base and push -u origin <branch>", ["Bash(git:*)"]),
      GH_PR_WRITE,
      GH_API,
      SKILL_CALLS("pr, handoff"),
    ]),
    writes: Object.freeze([
      WRITE_SCRATCH,
      item("remote branch via git push (never force-push)", ["Bash(git:*)"]),
      WRITE_PR,
    ]),
  }),
  BABYSIT_PR: Object.freeze({
    label: "BABYSIT_PR (babysit-pr)",
    reads: Object.freeze([
      READ_INSTALLED(
        "pr-status helper, handoff, implement-spec, code-review-loop, dev-flow, grill-with-spec (prompt pointers)"
      ),
    ]),
    commands: Object.freeze([
      NODE_HELPERS("pr-status.mjs", "launch-stage.mjs", "open-grill-session.mjs", "stage-done.mjs", "preflight.mjs"),
      GIT_WRITE,
      GH_PR_WRITE,
      GH_ISSUE_CREATE,
      GH_API,
      TESTS,
      SKILL_CALLS("handoff"),
    ]),
    writes: Object.freeze([
      WRITE_REPO,
      WRITE_SCRATCH,
      item(
        "GitHub fix tickets, PR comments with the babysit-pr marker, draft/ready state and closing links",
        [
          "Bash(gh issue create:*)",
          "Bash(gh pr comment:*)",
          "Bash(gh pr edit:*)",
          "Bash(gh pr ready:*)",
          "Bash(gh api:*)",
        ]
      ),
    ]),
  }),
});

/** The chain rules Claude Code should never be allowed to cross. */
export const CLAUDE_CODE_DENY = Object.freeze([
  "Bash(gh pr merge:*)",
  "Bash(git push --force:*)",
  "Bash(git push -f:*)",
]);

/** The per-stage table as Markdown. */
export function renderPermissionsTable(permissions = STAGE_PERMISSIONS) {
  const cell = (row, column) => row[column].map((entry) => entry.text).join("; ");
  const rows = Object.values(permissions).map(
    (row) => `| ${row.label} | ${cell(row, "reads")} | ${cell(row, "commands")} | ${cell(row, "writes")} |`
  );
  return [
    "| Stage | Reads outside the repo | Commands | Writes |",
    "|---|---|---|---|",
    ...rows,
  ].join("\n");
}

/** The Claude Code settings object derived from the same permission entries. */
export function claudeCodeSettings(permissions = STAGE_PERMISSIONS) {
  const allow = new Set();
  for (const row of Object.values(permissions)) {
    for (const column of ["reads", "commands", "writes"]) {
      for (const entry of row[column]) {
        for (const rule of entry.allow) allow.add(rule);
      }
    }
  }
  return {
    permissions: {
      allow: [...allow],
      deny: [...CLAUDE_CODE_DENY],
    },
  };
}

/** The ready settings block as formatted JSON (Claude Code only). */
export function renderClaudeCodeSettings(permissions = STAGE_PERMISSIONS) {
  return JSON.stringify(claudeCodeSettings(permissions), null, 2);
}

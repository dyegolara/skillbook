---
name: code-review-loop
description: "Software-factory chain stage: two-axis code review of the integration branch (full diff on round 1, delta plus findings ledger on later rounds), written to an untracked local report, then routed — normal findings to dev-flow, a clean review to create-pr, decision-forcing findings to grill-with-spec, which pauses the chain on the maintainer. Use for /code-review-loop or any independent review that must pick the next stage."
disable-model-invocation: true
license: MIT
metadata:
  model: opencode-go/mimo-v2.6-pro
  effort: high
---

# code-review-loop

In helper commands, replace `<skill-dir>` with the absolute directory containing
this loaded `SKILL.md`; keep the shared worktree as the working directory.

Independent review of the integration branch, then route to the next stage.
You did not write this code. Read durable artifacts only; do not reconstruct
the implementer's reasoning from the handoff doc.

**Model pin**: `opencode-go/mimo-v2.6-pro`, `--thinking high` — the model's
highest available effort (`max` clamps to it). It runs headless as a
session on the Agent of the Provider slot it launches with — the first filled
slot — launched by the pack helper into a visible place the multiplexer host opens
from the shared worktree; if an early failure steps to a later filled slot, it runs as
that slot's Agent. Started at the end of the implement-spec conversation or
standalone with `/code-review-loop`.

**Standalone entry**: `/code-review-loop` without a task or a spec asks the
user which one — the spec issue, or the tracker issue at hand — before it
pins the fixed point. The answer names the run's subject. Opening the next
stage follows [ADR-0022](../../../docs/adr/0022-the-running-conversation-starts-the-next-assistant.md)
and the §Handoff rules below — this conversation does not list conversations
in the folder to derive ids. The pack helper resolves the launch on the
multiplexer host. When the multiplexer host cannot open the new conversation,
say here that it cannot be opened and stop after the handoff.

**Ponytail**: Ponytail is not used in this stage or in its Standards and Spec
axis sub-agents.

**Persistent reviewer**
([ADR-0024](../../../docs/adr/0024-reuse-one-reviewer-conversation-across-review-rounds.md)):
The coordinator conversation for this stage persists across rounds on the same
spec and integration branch. The first round starts it through the pack helper
as today. Later rounds are delivered into that same conversation through the
multiplexer host's adapters; the helper injects a fresh launch script instead
of opening a new place. When no multiplexer is hosting the conversation, the
no-multiplexer host still starts a new conversation each launch. This
conversation is the coordinator only — the Standards and Spec axis sub-agents
start fresh every round. The coordinator keeps a ledger across rounds, dedupes
axis findings against it, checks that earlier findings are fixed, and does not
re-raise a finding it closed or one the maintainer decided. Each review report
lists the open, fixed, and dropped findings from every earlier round. When the
reviewer conversation is gone, the next round starts a fresh coordinator that
reads the earlier `.scratch/software-factory/review-*.md` reports and says so.

**Review rounds converge**
([ADR-0024](../../../docs/adr/0024-reuse-one-reviewer-conversation-across-review-rounds.md)):
There is no round cap. When the same finding stays open for three consecutive
rounds with no progress on the branch, stop and report the stall to the
maintainer instead of routing to `dev-flow` again.

## Where you run

This stage runs in whatever environment the chain was started in, and the installed pack carries only this skill text and its scripts. Before the first launch, run the preflight from the shared worktree; it prints the detected environment and multiplexer host, why it was chosen, how a person reaches the stage there, the filled Provider slots and Agent binaries, the packs the chain calls, the chain files folder, the issue tracker check, and the permissions table plus the Claude Code settings block:

```bash
node "<skill-dir>/scripts/preflight.mjs" [spec]
```

The long form — one section per environment, the pack install commands, the minimum variables and the permissions table — is the environment guide in the skillbook repo at `skills/software-factory/docs/environments.md`.

## Endings

A launched stage ends only by launching the next stage through the pack helper, by opening the decision-forcing pause on the person, or, for the last stage only, by declaring done through the stage-done command (`skills/software-factory/scripts/stage-done.mjs`). A question in the final message is not an ending. The stage never ends its turn while a sub-agent is running.

## Process

### 1. Pin the fixed point

Read the handoff doc; it points at the spec issue, the tickets, the PR (when
one exists) and the worktree. The fixed point is the merge-base with
`origin/main`:

```bash
git fetch origin
git merge-base origin/main HEAD
```

When a PR exists, its base ref names the base branch. Read it with
`gh pr view --json baseRefName`; the fixed point is the merge-base with it:
`git merge-base origin/<baseRefName> HEAD`.
Confirm the ref resolves and `git diff <fixed-point>...HEAD` is non-empty
before spawning reviewers.

### 2. Review

**Scope by round.** Round 1 is the first `code-review-loop` report for this
spec on this integration branch (no earlier `.scratch/software-factory/review-*.md`
for this spec here, or the coordinator treats this run as round 1). Round 1
reviews the **whole branch** against the fixed point:

```bash
git diff <fixed-point>...HEAD
```

From round 2 on, read the previous round's report and take its **last reviewed
HEAD** — the `HEAD` commit SHA it recorded. The coordinator must (a) check
whether each **open** finding from that report is fixed on the current branch,
and (b) review the **delta since the last reviewed HEAD**:

```bash
git diff <last-reviewed-head>...HEAD
```

Pass the diff command and scope from this step to `code-review`.

Call the Skill tool for `code-review` with that scope. It runs the
Standards and Spec axes as parallel sub-agents — fresh context every round —
and reports them side by side. Keep the axes separate: do not merge or rerank
their findings before the coordinator aggregates them. The coordinator drops
findings that repeat its ledger and does not re-raise findings it closed or
the maintainer decided. It checks that earlier findings are fixed on the
branch before opening new ones.

**Follow-ups in unchanged code.** When an axis surfaces a finding whose cited
location did not change in the delta since the last reviewed HEAD, record it in
the report as a **follow-up**, not a normal finding. File it as a separate
GitHub issue labelled `follow-up`; do not publish it as a fix ticket or route
it to `dev-flow`. correctness, security, or data-loss defects still classify and route as normal
findings even when the code did not change this round.

### 3. Write the review report

Write the aggregated report to an untracked local markdown file in the shared
worktree, for example `.scratch/software-factory/review-<spec>-<short-sha>.md`
(create the parent directory; never `git add` the file and never commit it).
The report is the durable artifact every later stage reads. Include the round
number, the fixed point, the **last reviewed HEAD** at the end of this round
(the current `HEAD` SHA), the diff command used this round, every finding
labelled `Standards` or `Spec`, any follow-ups filed (issue numbers), and a
ledger section listing open, fixed, and dropped findings from every earlier
round of this spec on this integration branch. When this round started in a
fresh coordinator because the reviewer conversation was gone, say so and cite
the earlier `review-*.md` files you read.

### 3b. Ponytail `shortcut:` comments

A line marked `shortcut: <limit>, <when to upgrade>` is **accepted debt**, not
a review finding. Do not report it on either axis.

Treat it as a **normal finding** only when the shortcut weakens trust-boundary
validation, data-loss handling, security, or accessibility — then route it with
the other findings.

### 4. Route

Classify the findings, then take exactly one route. Follow-ups and the
three-round stall rule above are handled in this stage — they do not route to
`dev-flow`.

- **Normal findings** — the fix is obvious and derivable from the code, the
  task or the spec, and the finding is not a follow-up. Route to `dev-flow`,
  which publishes them as fix tickets and hands off to implement-spec.
- **Clean review** — no findings on either axis. Route to `create-pr`, which
  ships the verified branch.
- **Decision-forcing findings** — the fix is not obvious, or the needed
  decision cannot be derived from the code, the task or the spec. Route to
  `grill-with-spec`, which opens the grilling conversation and pauses the
  chain on the maintainer. Classify conservatively: if the resolution
  would overturn a decision the user already made, it is decision-forcing.
  A finding is decision-forcing also when the fix would change one of the
  project's commitments — what the project *is* or *promises* — instead of
  satisfying them:

  - the spec, the glossary, the decision records;
  - the dependencies — installing, upgrading, removing; the runtime and
    toolchain;
  - the data — schema, migrations, transformations, deletions;
  - the public interfaces consumers rely on;
  - what the project exposes — auth, secrets, permissions, endpoints;
  - how the project builds, ships and runs;
  - the external services and the costs it takes on;
  - the licenses;
  - anything irreversible — deletions of published or user-owned artifacts.

  A fix that **satisfies** these commitments is normal — classify
  conservatively as before.

### 5. Hand off

Always call the Skill tool for `handoff-step` first, tailored to the chosen stage.
It points at the review report, the spec issue, the tickets and the PR.

- **dev-flow** — open a new conversation on the first filled Provider slot's
  Agent:

  ```bash
  node "<skill-dir>/scripts/launch-stage.mjs" dev-flow <spec> 'Run the dev-flow skill for spec #<n>: read ~/.claude/skills/dev-flow/SKILL.md or ~/.agents/skills/dev-flow/SKILL.md and follow it. Do not call the Skill tool for dev-flow. Read the handoff doc at <path> and the review report at <path>. Publish the findings as fix tickets.'
  ```

- **create-pr** — open a new conversation on the first filled Provider slot's
  Agent:

  ```bash
  node "<skill-dir>/scripts/launch-stage.mjs" create-pr <spec> 'Run the create-pr skill for spec #<n>: read ~/.claude/skills/create-pr/SKILL.md or ~/.agents/skills/create-pr/SKILL.md and follow it. Do not call the Skill tool for create-pr. Read the handoff doc at <path> and the review report at <path>.'
  ```

- **grill-with-spec** — actuate the pause instead of waiting to be noticed.
  Run:

  ```bash
  node "<skill-dir>/scripts/open-grill-session.mjs" <spec> 'Run the grill-with-spec skill for spec #<n>: read ~/.claude/skills/grill-with-spec/SKILL.md or ~/.agents/skills/grill-with-spec/SKILL.md and follow the Re-entry section. Do not call the Skill tool for grill-with-spec. Read the handoff doc at <path>, the review report at <path>, the spec issue #<n> and the decision-forcing finding.'
  ```

  The helper hands the re-entry prompt to the selected multiplexer host's
  interactive grill on that Provider slot's Agent, labels it
  `chain #<spec>: grill-with-spec`, pins the grill's model and effort, and
  sends the re-entry prompt; where the multiplexer host has no interactive
  grill or a person cannot reach the place, the multiplexer host's pause route
  applies. The
  re-entry prompt tells that grill conversation to read
  ~/.claude/skills/grill-with-spec/SKILL.md or
  ~/.agents/skills/grill-with-spec/SKILL.md and follow the Re-entry section.
  It does not call the Skill tool for grill-with-spec. The prompt carries
  the pointers: the handoff doc path, the review report path, the spec
  issue and the decision-forcing finding.
  The helper prints the pause — the finding, the handoff path and the exact
  resume command — in the launching conversation wherever the selected
  multiplexer host cannot guarantee a person reaches the grill place; the
  maintainer can answer in the grill place or re-enter with `/grill-with-spec`
  in the launching conversation. The pause ends when grill-with-spec hands off
  to dev-flow. The environment guide and the multiplexer host's own notes
  describe how each multiplexer host opens the grill and answers the pause.

Every route but the last opens the next stage as a new conversation. The route
to grill-with-spec opens the pause itself: the grilling conversation opens,
and the durable report plus the handoff doc are the state it resumes from.
Where the multiplexer host cannot show the place to a person, the pause also
prints in the launching conversation for a manual `/grill-with-spec` re-entry.

## Handoff rules

The chain's rules apply at this stage and every later one:

- Run `handoff-step` before launching the next stage. It follows the installed
  `handoff` skill, which writes the compacted doc under
  `.scratch/software-factory/` of the shared worktree; the next conversation
  reads it by pointer.
- Context travels as pointers to durable artifacts — the spec issue, tickets,
  ADRs, `GLOSSARY.md`, the review report — never as conversation.
- Opening the next stage: this conversation opens it as a new conversation in
  whatever is hosting this one, and starts the Agent from the saved Provider
  order there. That conversation has not seen this one. Say here whether the
  start happened. If the new conversation cannot be opened, say so and stop;
  do not try another Agent. If it opens and the Agent does not get as far as
  starting, try the next filled slot in the saved order as a new conversation
  again; when no filled slot is left, say so and stop. An order with no filled
  slot already fails before a program starts; that failure is said here too.
  Do not list the conversations in the folder, take the first of them, or stop
  because a neighbor has nothing attached. A place a person opened with no
  Agent is not a stage. Skillbook does not name that new conversation as a
  session, a terminal, or a tab — dev-server owns those words.
  [ADR-0022](../../../docs/adr/0022-the-running-conversation-starts-the-next-assistant.md)
  records the decision.
- When the stage commits, the commits land on the integration branch this
  conversation is already on, and the stage does not stop to ask permission to
  commit.
  [ADR-0023](../../../docs/adr/0023-a-factory-stage-commits-without-asking.md)
  records the decision.
- Every stage is a new conversation in whatever is hosting this one. No stage
  inherits this conversation's context, except a later `code-review-loop` round
  on the same spec and integration branch reuses the existing reviewer
  conversation ([ADR-0024](../../../docs/adr/0024-reuse-one-reviewer-conversation-across-review-rounds.md)).
  Routes from `code-review-loop` to `dev-flow`, `create-pr`, and
  `grill-with-spec` still open a new conversation.
- Each launch stage starts on the first filled Provider slot and launches
  through the pack helper from the shared worktree:
  `node "<skill-dir>/scripts/launch-stage.mjs" <stage> <spec> '<pointers>'`.
  The helper opens the next place and injects the slot's command under the retry
  wrapper. The wrapper walks the filled slots in order, so the stage runs as the Agent
  of the slot it ends on. A program that fails in its first minute, before the stage has
  begun its work, steps to the next filled slot. A program that fails after that stays
  on its Provider for 5 attempts with exponential backoff, about 10 minutes. On the last
  failure it leaves a loud FAILED marker with the Provider, the launch error, the stage,
  the spec, and the exact resume command, and actuates a wake on that slot's Agent
  carrying that resume command. After injection, the helper confirms the wrapper
  started. A connection-level failure before the place exists launches the first slot's
  command unwrapped and reports that path. A failure after the place exists stays a hard
  error. The unwrapped path preserves `error.message` and reports which path it took.
- Every spawned command — the launch and each sub-agent — passes the launching
  slot's explicit pins when the slot carries them; for `pi` that is
  `--provider`, plus `--model` and `--thinking` when the stage sets those
  variables. When a slot omits its model or effort, the command passes no
  such value for that pin and the program uses its own default (ADR-0019).
  Never drop a pin the slot carries (the kimi-k3 incident: three un-pinned
  spawns burned the most expensive model in the account — the ambient default
  is an environment fact, not a chain decision). The one exception is the
  Effort on an Agent that offers no effort surface: neither an effort flag
  nor a model id carrying the `#variant` suffix. A `hermes` slot's present
  Effort does not ride the command: it drops deliberately, and the program
  runs at its own default effort (ADR-0019). The `opencode` row has no effort
  flag either, but its emitted model id is a surface: the Effort rides
  `--model provider/model#variant` (ADR-0011).
- Sub-agents run in the foreground inside their stage's terminal, on the Agent
  of the slot their stage launched with and carrying that slot's pin — one
  terminal per stage, none per sub-agent. The coordinator's turn does not end
  while a sub-agent is running.
- Every stage shares one git worktree.

[ADR-0006](../../../docs/adr/0006-chain-skills-cross-model-handoffs.md) is the
canonical record of the shared chain rules and the pins they carry; this copy
stays for self-containment.

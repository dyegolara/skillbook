---
name: grill-with-spec
description: "Software-factory chain entry: grill a design to shared understanding while writing ADRs and glossary terms, then synthesize and publish a ready-for-agent spec and hand off to dev-flow. Re-entry: refine a decision-forcing review finding into new ADRs and comments on the original spec, then resume the chain. Use for /grill-with-spec, starting the factory chain, or resuming it when the maintainer's decision is needed."
disable-model-invocation: true
license: MIT
metadata:
  model: opencode-go/glm-5.3
  effort: max
---

# grill-with-spec

In helper commands, replace `<skill-dir>` with the absolute directory containing
this loaded `SKILL.md`; keep the shared worktree as the working directory.

The software-factory chain starts and resumes here. It is the only interactive
stage: every other stage runs headless and comes back when a finding cannot be
resolved from the code, the task or the spec.

**Model pin**: `opencode-go/glm-5.3`, effort max. Run this stage as a Kepler
session — rich input and output are the point.

**Chain position**: `grill-with-spec → dev-flow → implement-spec →
code-review-loop → (dev-flow | create-pr → babysit-pr | this skill)`. The full map is in
[`../README.md`](../README.md).

**Ponytail**: Ponytail is not used in this stage.

## Status place

A headless stage prints nothing until it finishes, so the chain keeps a live
view in its own place. `chain #<spec>: status` refreshes the branch log, the
fix tickets, the chain places, and the failed stages every 30 seconds. The
failed-stages check skips the status place and matches the marker as printed.
Fresh start opens the place once the spec is published. Re-entry checks that
the place is alive when the chain resumes. A live place on the worktree is
reused.

The repo, worktree, and task id triple has one resolution point, this helper.
On a resume it reads the triple from the live status place. On a fresh chain
that has the triple, it prints `CHAIN-IDS <repoId> <worktreeId> <taskId>`
before it opens the place, so Fresh start step 4 can pass those values as
`--repo-id`, `--worktree-id`, and `--task-id`. An empty resolution on that
path exits non-zero before the echo, so empty values never reach the flags.
A chain with no id triple opens the status place and prints no `CHAIN-IDS`
line. With `SPEC` set to the spec issue number, run:

```bash
SPEC=<spec> node "<skill-dir>/scripts/open-status-place.mjs" "$SPEC"
```

## Fresh start

### 1. Grill

Call the Skill tool for `grill-with-docs-step`. It runs `grilling` and
`domain-modeling`, so glossary terms and ADRs are written down as decisions
land, not after. Work the design tree in rounds until the frontier is empty
and the user confirms shared understanding.

### 2. Spec

Call the Skill tool for `to-spec-step`. The chain removes to-spec's seam
confirmation question — grilling already settled it. Accept the seams and
document them in the spec's Testing Decisions: prefer existing seams, test at
the highest one that observes the behavior, and propose a new seam only when
none exists. Say what each seam catches and what it misses.

Publish the spec to the project issue tracker with the `ready-for-agent`
label. Do not ask questions after grilling. A question at this point means a
decision was missed, and its answer is another grilling round, not a spec
comment thread.

### 3. Status place

Open the `chain #<spec>: status` place per [Status place](#status-place)
once the spec is published. It is the live view of the headless stages.

### 4. Hand off

Call the Skill tool for `handoff-step`, compacting this conversation for the
dev-flow stage. The doc carries pointers only: the spec issue, the ADRs,
`GLOSSARY.md`, the worktree.

Open dev-flow as a new conversation in whatever is hosting this one, per
[ADR-0022](../../../docs/adr/0022-the-running-conversation-starts-the-next-assistant.md)
and [ADR-0006](../../../docs/adr/0006-chain-skills-cross-model-handoffs.md).
This conversation starts the Agent of the first filled Provider slot there,
says here whether the start happened, and passes pointers only. Launch through
the pack helper from the shared worktree. The launch starts on that slot; a
program that fails before the stage has begun its work steps to the next filled
slot, and the stage then runs as that slot's Agent. When step 3 prints
`CHAIN-IDS <repoId> <worktreeId> <taskId>`, substitute those values and run
the flagged command. When step 3 prints no triple, run the command with three
positionals and no id flags. Run one of the two commands.

```bash
node "<skill-dir>/scripts/launch-stage.mjs" dev-flow <spec> 'Run the dev-flow skill on spec issue #<spec> in this worktree: read ~/.claude/skills/dev-flow/SKILL.md or ~/.agents/skills/dev-flow/SKILL.md and follow it. Do not call the Skill tool for dev-flow. Read the handoff doc at <path> first.' --repo-id <repoId> --worktree-id <worktreeId> --task-id <taskId>
node "<skill-dir>/scripts/launch-stage.mjs" dev-flow <spec> 'Run the dev-flow skill on spec issue #<spec> in this worktree: read ~/.claude/skills/dev-flow/SKILL.md or ~/.agents/skills/dev-flow/SKILL.md and follow it. Do not call the Skill tool for dev-flow. Read the handoff doc at <path> first.'
```

## Re-entry

Entered from `code-review-loop` when a decision-forcing finding arrives: the
fix is not obvious, or the needed decision cannot be derived from the code,
the task or the spec — or the fix would change one of the project's
commitments instead of satisfying them (the list in `code-review-loop` §4).
The chain is paused while you work — the maintainer is the only actor who can
settle the decision, and Re-entry exists so the decision gets settled before
an implementation guesses at it.

The entry prompt carries the review report path, the original spec issue, the
tickets and the PR.

When `open-grill-session.mjs` actuates the re-entry, its prompt also carries the
allowlisted non-secret run pins. Apply the supplied `env ...` prefix unchanged
to the first launch-helper command; empty values intentionally select the
shared defaults, and the helper propagates the configuration to later stages
and resumes. Provider credentials are never part of this context.

### 1. Status place

Make sure the `chain #<spec>: status` place is alive on resume, per
[Status place](#status-place). The check reuses the live place and
starts one only when it has exited or is gone.

### 2. Grill the decision

Call the Skill tool for `grill-with-docs-step` on the decision-forcing finding, not
the whole design. Write new ADRs with `domain-modeling` as decisions land.

### 3. Refine scope

Refine the scope as comments on the original spec issue. Name the finding,
settle the decision, and say what changes in scope. List the decision's
**open gaps** — what it deliberately leaves undecided — so the implementer
fills them in-ticket and records them in the ADR; an unnamed gap becomes the
implementer's own design call, and a later review reads it as a deviation. Do
not run `to-spec` and do not write a new spec.

### 4. Resume

Call the Skill tool for `handoff-step` for a fresh dev-flow conversation, then
launch dev-flow through the pack helper from the shared worktree like every
mid-chain launch, with no id flags. The stage launch anchors on the live
`chain #<spec>: status` place that step 1 guarantees. Use the same
`launch-stage.mjs` dev-flow prompt as Fresh start step 4 — read
`~/.claude/skills/dev-flow/SKILL.md` or `~/.agents/skills/dev-flow/SKILL.md`
and do not call the Skill tool for dev-flow — with the handoff doc path
filled in. The loop pause ends when this hands off to dev-flow.

## Handoff rules

Both entries follow the same rules, and so does every later stage:

- Run `handoff-step` before launching the next stage. It follows the installed
  `handoff` skill, which writes the compacted doc to the OS temp directory;
  the next conversation reads it by pointer.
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
- Sub-agents run headless inside their stage's terminal, on the Agent of the
  slot their stage launched with and carrying that slot's pin — one terminal
  per stage, none per sub-agent.
- Every stage shares one git worktree. The worktree outlives this session;
  the context does not.

[ADR-0006](../../../docs/adr/0006-chain-skills-cross-model-handoffs.md) is the
canonical record of the shared chain rules and the pins they carry; this copy
stays for self-containment.

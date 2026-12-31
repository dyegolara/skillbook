---
name: dev-flow
description: "Software-factory chain stage: break a published spec into tracer-bullet tickets with blocking edges, publish them as ready-for-agent sub-issues of the spec, then hand off to a fresh implement-spec conversation. No granularity quiz. Use for /dev-flow, spec-to-tickets work, or when code-review-loop routes findings back as new fix tickets."
disable-model-invocation: true
license: MIT
metadata:
  model: opencode-go/glm-5.3
  effort: max
---

# dev-flow

In helper commands, replace `<skill-dir>` with the absolute directory containing
this loaded `SKILL.md`; keep the shared worktree as the working directory.

Turn a published spec into tracer-bullet tickets and hand off to
implementation. The stage is non-interactive: the spec is the authority, the
blocking edges are the review, and there is no granularity quiz.

**Model pin**: `opencode-go/glm-5.3`, `--thinking max`. It runs headless as a
session on the Agent of the Provider slot it launches with — the first filled
slot — launched by the pack helper into a visible place the multiplexer host opens
from the shared worktree; if an early failure steps to a later filled slot, it runs as
that slot's Agent. Started by `grill-with-spec` or directly with `/dev-flow` on
a spec issue.

**Standalone entry**: `/dev-flow` without a task or a spec asks the user
which one — the spec issue, or the tracker issue at hand — before it starts.
The answer names the issue this run turns into tickets. Opening the next
stage follows [ADR-0022](../../../docs/adr/0022-the-running-conversation-starts-the-next-assistant.md)
and the §Handoff rules below — this conversation does not list conversations
in the folder to derive ids. The pack helper resolves the launch on the
multiplexer host. When the multiplexer host cannot open the new conversation,
say here that it cannot be opened and stop after the handoff — the published
tickets stay.

**Ponytail**: Read `PONYTAIL_SKILL_PATH` when it names a readable file, else
`/opt/ponytail/.claude/skills/ponytail/SKILL.md` when that is a readable file,
and follow that skill at level `full` for the whole stage. When neither is a
readable file, continue without ponytail and say in the report that ponytail
was not loaded; the stage must not fail for that reason. On a miss, add
exactly one comment to the spec issue whose first line is
`Ponytail was not loaded in <stage>` (for this stage,
`Ponytail was not loaded in dev-flow`), followed by the paths it tried; a
repeated run of the same stage adds no second comment, and the stage report
keeps the ponytail line.

## Where you run

This stage runs in whatever environment the chain was started in, and the installed pack carries only this skill text and its scripts. Before the first launch, run the preflight from the shared worktree; it prints the detected environment and multiplexer host, why it was chosen, how a person reaches the stage there, the filled Provider slots and Agent binaries, the packs the chain calls, the chain files folder, the issue tracker check, and the permissions table plus the Claude Code settings block:

```bash
node "<skill-dir>/scripts/preflight.mjs" [spec]
```

The long form — one section per environment, the pack install commands, the minimum variables and the permissions table — is the environment guide in the skillbook repo at `skills/software-factory/docs/environments.md`.

## Endings

A launched stage ends only by launching the next stage through the pack helper, by opening the decision-forcing pause on the person, or, for the last stage only, by declaring done through the stage-done command (`skills/software-factory/scripts/stage-done.mjs`). A question in the final message is not an ending. The stage never ends its turn while a sub-agent is running.

## Process

1. Read the spec issue, its comments and the handoff doc. The doc points at
   the spec, the ADRs and `GLOSSARY.md`; use the glossary's vocabulary in
   every ticket.

2. Call the Skill tool for `to-tickets-step` on the spec, with one change: skip
   step 4, "Quiz the user". Publish one ticket per vertical slice, in
   dependency order (blockers first), as a **sub-issue of the spec issue**.
   Set the tracker's native blocked-by edges and the `ready-for-agent` label,
   and give every ticket its acceptance criteria. Do not close or modify the
   parent spec.

3. Re-entry from `code-review-loop`: the process is the same, with the review
   report as the source. Its normal findings become fix tickets, each a
   sub-issue of the original spec, blocked by the tickets it depends on and
   blocking the fixes that follow. The spec keeps its scope; the report is the
   evidence.

4. Call the Skill tool for `handoff-step` for the implement-spec stage. Pointers
   only: the spec issue, the tickets, the ADRs, the worktree.

5. Launch implement-spec through the pack helper from the shared worktree:

   ```bash
   node "<skill-dir>/scripts/launch-stage.mjs" implement-spec <spec> 'Run the implement-spec skill in this worktree for spec #<n>: read ~/.claude/skills/implement-spec/SKILL.md or ~/.agents/skills/implement-spec/SKILL.md and follow it. Do not call the Skill tool for implement-spec. Read PONYTAIL_SKILL_PATH when it names a readable file, else /opt/ponytail/.claude/skills/ponytail/SKILL.md when that is a readable file, and follow that skill at level full for the whole stage; when neither is a readable file, continue without ponytail and say in the report that ponytail was not loaded; the stage must not fail for that reason. On a miss, add exactly one comment to the spec issue whose first line is Ponytail was not loaded in <stage> (Ponytail was not loaded in implement-spec), followed by the paths it tried; a repeated run of the same stage adds no second comment, and the stage report keeps the ponytail line. Pass the same instruction to every implementer sub-agent you start. Run sub-agents in the foreground; the coordinator does not end its turn while a sub-agent is running. End the stage only by launching the next stage through the pack helper, by opening the decision-forcing pause on the person, or, for the last stage only, by declaring done through the stage-done command (skills/software-factory/scripts/stage-done.mjs). A question in the final message is not an ending. Never end the turn while a sub-agent is running. Read the handoff doc at <path> and the fix tickets published as sub-issues of the spec issue. Work the ticket frontier. When you commit, commit on the integration branch this conversation is already on, and do not stop to ask permission to commit. Run implement-spec through its complete process including its own inline review and the draft PR after the first merge. When it completes, call the Skill tool for handoff-step for code-review-loop, or read ~/.claude/skills/handoff/SKILL.md or ~/.agents/skills/handoff/SKILL.md on a harness with no Skill tool, then read ~/.claude/skills/code-review-loop/SKILL.md or ~/.agents/skills/code-review-loop/SKILL.md and launch code-review-loop as a new conversation per its chain rules.'
   ```

6. Report the ticket numbers and the launch line the helper printed, then stop.
   The implement-spec conversation owns the rest: it runs its complete process
   in this same worktree, including its own inline review and the draft PR
   after the first merge. It commits on the integration branch this conversation
   is already on and does not stop to ask permission to commit. At the end it
   launches `code-review-loop` as a new conversation with pointers only.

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

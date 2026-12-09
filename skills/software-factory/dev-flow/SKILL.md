---
name: dev-flow
description: "Software-factory chain stage: break a published spec into tracer-bullet tickets with blocking edges, publish them as ready-for-agent sub-issues of the spec, then hand off to a fresh implement-spec session. No granularity quiz. Use for /dev-flow, spec-to-tickets work, or when code-review-loop routes findings back as new fix tickets."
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
slot — launched by the pack helper into a visible Kepler terminal from the
shared worktree; if an early failure steps to a later filled slot, it runs as
that slot's Agent. Started by `grill-with-spec` or directly with `/dev-flow` on
a spec issue.

**Standalone entry**: `/dev-flow` without a task or a spec asks the user
which one — the spec issue, or the tracker issue at hand — before it starts.
The answer names the issue this run turns into tickets, and the ids resolve
from the answer's context: the standalone session's own Kepler metadata
(`GET /agent/sessions`, filtered by the worktree) is the source when the
harness registers it, and a live worktree entry (`GET /terminal/list`,
chain-labeled preferred) is the fallback. All three ids ride the helper's
explicit `--repo-id/--worktree-id/--task-id` flags on the implement-spec
launch; the helper's no-anchor-no-flags hard error stands as the standalone
path — standalone invocations are outside the chain's contract — so a run
that resolves no ids stops instead of guessing.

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
   node "<skill-dir>/scripts/launch-stage.mjs" implement-spec <spec> 'Run the implement-spec skill in this worktree for spec #<n>: read ~/.claude/skills/implement-spec/SKILL.md or ~/.agents/skills/implement-spec/SKILL.md and follow it. Do not call the Skill tool for implement-spec. Read the handoff doc at <path>. Work the ticket frontier. Run implement-spec through its complete process including its own inline review and the draft PR after the first merge. When it completes, call the Skill tool for handoff-step for code-review-loop, or read ~/.claude/skills/handoff/SKILL.md or ~/.agents/skills/handoff/SKILL.md on a harness with no Skill tool, then read ~/.claude/skills/code-review-loop/SKILL.md or ~/.agents/skills/code-review-loop/SKILL.md and launch code-review-loop as a fresh session per its chain rules.'
   ```

6. Report the ticket numbers and the launch line the helper printed, then stop.
   The implement-spec session owns the rest: it runs its complete process in
   this same worktree, including its own inline review and the draft PR after
   the first merge, and at the end launches `code-review-loop` as a fresh
   session with pointers only.

## Handoff rules

The chain's rules apply at this stage and every later one:

- Run `handoff-step` before launching the next stage. It follows the installed
  `handoff` skill, which writes the compacted doc to the OS temp directory;
  the next session reads it by pointer.
- Context travels as pointers to durable artifacts — the spec issue, tickets,
  ADRs, `GLOSSARY.md`, the review report — never as conversation.
- Every stage is a new session. No stage inherits this session's context.
- Each launch stage starts on the first filled Provider slot and launches
  through the pack helper from the shared worktree:
  `node "<skill-dir>/scripts/launch-stage.mjs" <stage> <spec> '<pointers>'`.
  The helper starts a visible `chain #<spec>: <stage>` Kepler terminal, injects
  the slot's command under a retry wrapper and prints the terminal id. The
  wrapper is Agent-agnostic — no binary is load-bearing — and walks the filled
  slots in order, so the stage runs as the Agent of the slot it ends on. A
  program that fails before the stage has begun its work
  (its first minute) steps to the next filled slot; a program that fails after
  that stays on its Provider for 5 attempts with exponential backoff (a
  ~10-minute window). On the last failure it leaves a loud FAILED marker in
  the terminal buffer (Provider, launch error, stage, spec, the exact resume
  command) and actuates a wake on that slot's Agent — an unread session on the
  task carrying that resume command. A launch that never executes is caught by
  the helper's post-injection check, which confirms the wrapper started after
  injection and recovers. The detached `nohup` fallback fires only on a
  connection-level failure to the terminal API and never after
  `POST /terminal/start` succeeded — a reachable API never silently degrades —
  and it preserves `error.message` while reporting which path it took.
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
- Every stage shares one git worktree.

[ADR-0006](../../../docs/adr/0006-chain-skills-cross-model-handoffs.md) is the
canonical record of the shared chain rules and the pins they carry; this copy
stays for self-containment.

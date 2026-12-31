---
name: create-pr
description: "Software-factory chain stage: push the verified integration branch, write the PR body with the pr skill, apply that body on every finish path — draft (edit then ready), already-ready PR, or a new ready PR against main when there is none, never a draft — close the spec and its tickets, then hand off to babysit-pr to keep the ready PR mergeable until it merges. Use for /create-pr or shipping a reviewed chain run."
disable-model-invocation: true
license: MIT
metadata:
  model: opencode-go/muse-spark-1.3-contributor
  effort: xhigh
---

# create-pr

Ship verified work: push the integration branch and open — or finish — a ready
PR against `main` that closes the spec and its tickets, then hand off to
babysit-pr.

**Model pin**: `opencode-go/muse-spark-1.3-contributor`, `--thinking xhigh`
(the provider's cap). It runs headless as a session on the Agent of the
Provider slot it launches with — the first filled slot — launched by the pack
helper into a visible place the multiplexer host opens from the shared
worktree; if an early failure steps to a later filled slot, it runs as that
slot's Agent. Started by
`code-review-loop` after a clean review.

**Standalone entry**: `/create-pr` without a task or a spec asks the user
which one — the spec issue, or the tracker issue at hand — before it reads
the handoff doc; the answer names the run's subject and the issues the PR
closes. Opening the next stage follows
[ADR-0022](../../../docs/adr/0022-the-running-conversation-starts-the-next-assistant.md)
and the §Handoff rules below — this conversation does not list conversations
in the folder to derive ids. The pack helper resolves the launch on the
multiplexer host. When the multiplexer host cannot open the new conversation,
say here that it cannot be opened and stop after the handoff.

**Ponytail**: This stage does not load ponytail.

## Where you run

This stage runs in whatever environment the chain was started in, and the installed pack carries only this skill text and its scripts. Before the first launch, run the preflight from the shared worktree; it prints the detected environment and multiplexer host, why it was chosen, how a person reaches the stage there, the filled Provider slots and Agent binaries, the packs the chain calls, the chain files folder, the issue tracker check, and the permissions table plus the Claude Code settings block:

```bash
node "<skill-dir>/scripts/preflight.mjs" [spec]
```

The long form — one section per environment, the pack install commands, the minimum variables and the permissions table — is the environment guide in the skillbook repo at `skills/software-factory/docs/environments.md`.

## Endings

A launched stage ends only by launching the next stage through the pack helper, by opening the decision-forcing pause on the person, or, for the last stage only, by declaring done through the stage-done command (`skills/software-factory/scripts/stage-done.mjs`). A question in the final message is not an ending. The stage never ends its turn while a sub-agent is running.

## Chain rules

- Sub-agents run in the foreground inside their stage's terminal, on the Agent
  of the slot their stage launched with and carrying that slot's pin — one
  terminal per stage, none per sub-agent. The coordinator's turn does not end
  while a sub-agent is running.

## Process

1. Read the handoff doc and its pointers: the spec issue, the tickets, the
   integration branch, the review report. Confirm the review is clean and
   that every ticket is either closed or covered by the PR's closing links.

2. Push the branch: `git push -u origin <branch>`. Never force-push.

3. List every `shortcut:` comment the integration branch added since the review
   fixed point (the same merge-base `code-review-loop` used:
   `git diff <merge-base>...HEAD`). From the shared worktree:

   ```bash
   node "<skill-dir>/scripts/list-shortcuts.mjs" <merge-base>
   ```

   Include the script output verbatim in a **Deliberate shortcuts** section of
   the PR body — one entry per added `shortcut:` line with file, line, and
   comment text, so the maintainer sees the full list before merge.

4. Call the Skill tool for `pr`. Write the body to a file and pass it with
   `--body-file`. Use the vocabulary in `GLOSSARY.md`. Evidence is the review
   report's clean result plus the test runs from the implementation; Merge
   Danger states whether the merge is a one-way or two-way door. The body must
   include the **Deliberate shortcuts** section from step 3. Read the spec
   issue comments for ponytail miss comments whose fixed first line is
   `Ponytail was not loaded in <stage>`; when one or more misses exist, name
   those stages in the body. With no miss comment, the body says nothing about
   ponytail.

5. Finish the PR: use the branch's PR in whichever state it is — a branch
   that already has one never gets a second. Read it first:
   `gh pr list --head <branch> --state open --json number,isDraft --limit 1`.
   An empty result means there is no open PR for the branch; otherwise the
   single returned row supplies its `number` and `isDraft`.

   - **Draft** — the open result is a draft. Apply the written body with
     `gh pr edit <number> --body-file <path>`, then mark it ready:
     `gh pr ready <number>`.
   - **Ready** — the open result is ready. Apply the written body to that PR
     with `gh pr edit <number> --body-file <path>`, and never create a second
     one.
   - **No PR** — the open-only lookup returned an empty result. Create a ready
     one against `main`:
     `gh pr create --base main --head <branch> --title <title> --body-file <path>`.
     Never open a draft.

   Closed and merged PRs are not reused; when no open PR exists, create a new
   ready PR for the branch.

6. Close the spec and its tickets through the body's closing keywords — one
   `Closes #<n>` line per issue, the spec and every ticket — or set the same
   links with `gh pr edit`. Verify with
   `gh pr view --json closingIssuesReferences`.

7. Report the PR URL, the branch and the closing links.

## Handoff

Call the Skill tool for `handoff-step` for the babysit-pr stage. Pointers
only: the spec issue, the tickets, the ready PR URL, the review report, the
worktree, and the closing links.

Open babysit-pr as a new conversation in whatever is hosting this one, per
[ADR-0022](../../../docs/adr/0022-the-running-conversation-starts-the-next-assistant.md)
and the §Handoff rules below. This conversation starts the Agent of the first
filled Provider slot there, says here whether the start happened, and passes
pointers only. Launch through the pack helper from the shared worktree:

```bash
node "<skill-dir>/scripts/launch-stage.mjs" babysit-pr <spec> 'Run the babysit-pr skill for spec #<n>: read ~/.claude/skills/babysit-pr/SKILL.md or ~/.agents/skills/babysit-pr/SKILL.md and follow it. Do not call the Skill tool for babysit-pr. Read the handoff doc at <path>, the ready PR at <url> and the review report at <path>; keep PR #<pr> mergeable until it merges or closes.'
```

Report the launch line the helper printed, then stop. The babysit-pr
conversation owns the PR from there until it is merged or closed.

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

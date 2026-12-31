---
name: babysit-pr
description: "Software-factory chain stage: keep one ready PR mergeable until it merges — run pr-status.mjs for conflicts, version collisions, CI failures, review feedback and stalled chains, then react through the chain (rebase and re-bump, fix tickets, grill re-entry or resume) while guarding no merge, no deploy, draft-before-force-push, a 3-attempt cap and debounce. Use for /babysit-pr or when create-pr hands off a ready PR."
disable-model-invocation: true
license: MIT
metadata:
  model: opencode-go/glm-5.3
  effort: max
---

# babysit-pr

In helper commands, replace `<skill-dir>` with the absolute directory containing
this loaded `SKILL.md`; keep the shared worktree as the working directory.

Keep one open PR mergeable from the moment it is ready until it is merged or
closed. The stage starts when `create-pr` finishes with the PR open and ready
and stays attached to that one PR — one babysitter per PR, holding a lock
keyed by `owner/repo#number`. It covers every open PR of the covered repos:
every PR in the house repos is Dev Master's. The dependabot-only legacy repos
(`owen-client`, `linting`, `frontend`) and `swapido-app` are out of scope.

**Model pin**: `opencode-go/glm-5.3`, `--thinking max`. It runs headless as a
session on the Agent of the Provider slot it launches with — the first filled
slot — launched by the pack helper into a visible place the multiplexer host
opens from the shared worktree; if an early failure steps to a later filled
slot, it runs as that slot's Agent. Started by `create-pr` or directly with `/babysit-pr` on a
PR.

**Standalone entry**: `/babysit-pr` without a PR asks the user which open PR
it watches before it reads the handoff doc; the answer names `owner/repo` and
the PR number. Opening the next stage follows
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

## Signals

Read the signals only by running the pack script — never by eyeballing the PR
or guessing from the conversation:

```bash
node "<skill-dir>/scripts/pr-status.mjs" <owner/repo> <number>
```

It prints JSON with one entry per watched signal: `conflict` (CONFLICTING or
DIRTY mergeability, with UNKNOWN retried with bounded backoff),
`versionCollision` (PR head `VERSION` at or below the base branch `VERSION`,
even when the files do not conflict), `ciFailure` (any failed check run or
status on the PR head sha), `reviewFeedback` (`CHANGES_REQUESTED` reviews and
review or top-level comments from the owner or a house agent with no reply or
commit addressing them), and `stalledChain` (draft PR with no pushes, comments
or review activity for 2 hours). Act only on the entries that are active. An
entry with `resolved: false` is not clean: re-run `pr-status.mjs` before
standing down rather than treating that pass as clean.

## Reactions

Always react through the chain, on the project's dev-server:

- **Conflict or version collision** — mark the PR draft, send the owner one message stating the cause and that the fix
  started (decision 5, for example `#<n> volvió a draft: conflicto tras el
  merge de #<base>; ya lo estoy arreglando`), rebase on the base branch,
  re-pick a semver bump above the base `VERSION` and update every version
  location, rerun the tests, then mark the PR ready (`gh pr ready`) when
  clean and send the usual ready-to-merge message. `code-review-loop` runs
  only when the conflict resolution touched code beyond `VERSION`,
  `CHANGELOG.md` and the other version locations (decision 3); a pure rebase
  plus version re-bump reruns the tests only.
- **CI failure** — mark the PR draft, send the owner the cause-and-started
  message, and publish the fix ticket yourself before the launch below: a
  `ready-for-agent` sub-issue of the spec issue through the repo's issue
  tracker (GitHub Issues via `gh`, per
  [docs/agents/issue-tracker.md](../../../docs/agents/issue-tracker.md)). The
  route runs `implement-spec` → `code-review-loop` → ready. Call the Skill tool
  for `handoff-step`, then launch implement-spec from the shared worktree:

  ```bash
  node "<skill-dir>/scripts/launch-stage.mjs" implement-spec <spec> 'Run the implement-spec skill in this worktree for spec #<n>: read ~/.claude/skills/implement-spec/SKILL.md or ~/.agents/skills/implement-spec/SKILL.md and follow it. Do not call the Skill tool for implement-spec. Read PONYTAIL_SKILL_PATH when it names a readable file, else /opt/ponytail/.claude/skills/ponytail/SKILL.md when that is a readable file, and follow that skill at level full for the whole stage; when neither is a readable file, continue without ponytail and say in the report that ponytail was not loaded; the stage must not fail for that reason. On a miss, add exactly one comment to the spec issue whose first line is Ponytail was not loaded in <stage> (Ponytail was not loaded in implement-spec), followed by the paths it tried; a repeated run of the same stage adds no second comment, and the stage report keeps the ponytail line. Pass the same instruction to every implementer sub-agent you start. Run sub-agents in the foreground; the coordinator does not end its turn while a sub-agent is running. End the stage only by launching the next stage through the pack helper, by opening the decision-forcing pause on the person, or, for the last stage only, by declaring done through the stage-done command (skills/software-factory/scripts/stage-done.mjs). A question in the final message is not an ending. Never end the turn while a sub-agent is running. Read the handoff doc at <path> and the fix ticket #<ticket> for the CI failure on PR <url>.'
  ```

  When the fix is implemented, hand off with `handoff-step` and launch
  code-review-loop through the same helper:

  ```bash
  node "<skill-dir>/scripts/launch-stage.mjs" code-review-loop <spec> 'Run the code-review-loop skill for spec #<n>: read ~/.claude/skills/code-review-loop/SKILL.md or ~/.agents/skills/code-review-loop/SKILL.md and follow it. Do not call the Skill tool for code-review-loop. Read the handoff doc at <path>, the review report at <path> and the PR at <url>.'
  ```

- **Review feedback** — each unaddressed comment becomes a fix ticket
  (`dev-flow` re-entry):

  ```bash
  node "<skill-dir>/scripts/launch-stage.mjs" dev-flow <spec> 'Run the dev-flow skill for spec #<n>: read ~/.claude/skills/dev-flow/SKILL.md or ~/.agents/skills/dev-flow/SKILL.md and follow it. Do not call the Skill tool for dev-flow. Read the handoff doc at <path>, the review feedback and the PR at <url>.'
  ```

  A decision-forcing comment pauses on the owner (`grill-with-spec`
  re-entry): call the Skill tool for `handoff-step`, then actuate the pause
  with the grill helper:

  ```bash
  node "<skill-dir>/scripts/open-grill-session.mjs" <spec> 'Run the grill-with-spec skill for spec #<n>: read ~/.claude/skills/grill-with-spec/SKILL.md or ~/.agents/skills/grill-with-spec/SKILL.md and follow the Re-entry section. Do not call the Skill tool for grill-with-spec. Read the handoff doc at <path>, the review report at <path>, the spec issue #<n> and the decision-forcing finding.'
  ```

  Every comment gets a reply that names the comment it answers — that
  comment's URL (`html_url`) — plus the commit that addresses it. Every PR
  comment or reply the Stage writes — each per-comment reply and any other PR
  comment it posts — carries `<!-- babysit-pr -->` in its body, so the house
  receiver lists it without waking Dev Master and `pr-status.mjs` clears
  exactly the named comment.
- **Stalled chain** — resume from the last artifact: the handoff doc or the
  latest review report. Call the Skill tool for `handoff-step`, then launch
  the next stage through the pack helper with the three positionals
  `node "<skill-dir>/scripts/launch-stage.mjs" <stage> <spec> '<pointers>'`.

## Guards

- Never merge, never deploy, and never force-push a branch the owner is
  reviewing without marking the PR draft first.
- One babysitter run per PR at a time: hold the lock keyed by
  `owner/repo#number`.
- Retry cap: 3 consecutive failed fix attempts on the same signal → stop,
  leave the PR draft, and tell the owner.
- Debounce: after a base-branch push, wait about 2 minutes before recomputing,
  so a burst of merges triggers one pass.
- The stage stays attached to the same PR until it is merged or closed; it
  never opens a second PR.

## Done

This is the last stage of the chain. When the PR has merged or closed, the
stage's work is finished: declare it done by running the stage-done helper from
the shared worktree:

```bash
node "<skill-dir>/scripts/stage-done.mjs"
```

The helper writes the stage ending record for this launched attempt. A
decision-forcing pause ends through `open-grill-session.mjs`, and a route back
to an earlier stage ends by launching that stage through `launch-stage.mjs`;
both helpers write the stage ending record.

## Handoff

Call the Skill tool for `handoff-step` before launching the next stage, and report the launch line the helper printed. The rules below apply to this stage and every stage it opens.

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

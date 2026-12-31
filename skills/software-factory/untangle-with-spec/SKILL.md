---
name: untangle-with-spec
description: "Software-factory chain entry from codebase analysis: follow installed untangle-codebase steps 1–3, settle decisions, publish an Untangle map and the first Block spec, then hand off to dev-flow. Start a new refactor with /untangle-with-spec [area or concern]; continue with /untangle-with-spec #<map> or with no argument when one open map exists. Decision-forcing review findings still re-enter through grill-with-spec. Use for /untangle-with-spec or starting the chain from a structural refactor analysis."
disable-model-invocation: true
license: MIT
metadata:
  model: opencode-go/glm-5.3
  effort: max
---

# untangle-with-spec

In helper commands, replace `<skill-dir>` with the absolute directory containing
this loaded `SKILL.md`; keep the shared worktree as the working directory.

The software-factory chain's second entry starts here from a codebase analysis
instead of an idea. `grill-with-spec` remains the other entry and keeps its
current behaviour. This stage is interactive like grilling; every later stage
runs headless.

**Model pin**: `opencode-go/glm-5.3`, effort max. Run this stage interactively
in a place the multiplexer host opens — rich input and output are the point.

**Chain position**: `untangle-with-spec → dev-flow → implement-spec →
code-review-loop → (dev-flow | create-pr → babysit-pr | grill-with-spec)`.
The `grill-with-spec` entry shares the same tail. The full map is in
[`../README.md`](../README.md).

**Ponytail**: Ponytail is not used in this stage.

## Where you run

This stage runs in whatever environment the chain was started in, and the installed pack carries only this skill text and its scripts. Before the first launch, run the preflight from the shared worktree; it prints the detected environment and multiplexer host, why it was chosen, how a person reaches the stage there, the filled Provider slots and Agent binaries, the packs the chain calls, the chain files folder, the issue tracker check, and the permissions table plus the Claude Code settings block:

```bash
node "<skill-dir>/scripts/preflight.mjs" [spec]
```

The long form — one section per environment, the pack install commands, the minimum variables and the permissions table — is the environment guide in the skillbook repo at `skills/software-factory/docs/environments.md`.

## Preconditions

Start only from a **clean worktree on a new branch at the latest `main`**. If
the worktree is dirty, or the branch is not a fresh branch at the latest
`main`, say so and stop.

Start the skill in one of three ways:

- **`/untangle-with-spec [area or concern]`** — a **new refactor**. The optional
  area or concern scopes `untangle-codebase` steps 1 to 3 to that part of the
  repo (paths, modules, or a concern named by the person). Follow [Fresh start](#fresh-start).
- **`/untangle-with-spec #<map>`** — continue the numbered Untangle map issue.
  Follow [Continue an Untangle map](#continue-an-untangle-map).
- **No argument** when the repo already has one open Untangle map — continue that
  map. Follow [Continue an Untangle map](#continue-an-untangle-map).

There is **one open Untangle map per repo**. The map's title starts with
`Untangle map`, and the skill finds it by searching open issues for that title
prefix. If a new refactor is asked for while a map is open, name the open map,
publish nothing, and tell the maintainer to continue it or close it first.

## Installed `untangle-codebase`

Read the installed `untangle-codebase` skill
(`~/.claude/skills/untangle-codebase/SKILL.md` or
`~/.agents/skills/untangle-codebase/SKILL.md`). Follow its steps **1 to 3 only**
(Ask; List every problem; Redesign from first principles). **Stop before step 4**
(Fix everything on the list). **Do not follow step 5** (Check, and repeat until
done). Do not complete the refactor in this conversation. Nothing from
`untangle-codebase` is copied into this repo.

If `untangle-codebase` is not installed, stop and tell the user to install it:

```bash
npx skills@latest add caldoai/skills --skill untangle-codebase
```

## Status place

A headless stage prints nothing until it finishes, so the chain keeps a live
view in its own place. `chain #<spec>: status` refreshes the branch log, the
fix tickets, the chain places, and the failed stages every 30 seconds. The
failed-stages check skips the status place and matches the marker as printed.
Fresh start opens the place once the first Block spec is published. A live place
on the worktree is reused.

The helper opens the live status place on the worktree and reuses a live one.
With the **Block spec** issue number as `<spec>`, run:

```bash
node "<skill-dir>/scripts/open-status-place.mjs" <spec>
```

## Fresh start

### 1. Analyse (untangle-codebase steps 1–3)

Follow the installed `untangle-codebase` steps 1 to 3 only, as scoped above.

The step 1 question about **Comments** and **Tests** is asked **once per map**,
and the answer is saved in the Untangle map issue body.

Confirm **each problem against the current code** before it enters the map. No
product code changes in this stage. Glossary terms and ADRs may be written, as
`grill-with-spec` does.

### 2. Settle decisions

The analysis runs without questions. After it, call the Skill tool for
`grill-with-docs-step` only on what you cannot settle from the code, the ADRs,
or `GLOSSARY.md`: a behaviour change, a data migration, a conflict with an ADR,
a public contract, or a fix whose cost may not be worth it.

The maintainer **confirms the Blocks and their order** before anything is
published. Block order: missing tests that protect touched behaviour first, then
the Block with the most leverage, Tests cleanup last if chosen. A Block too
large for one person to review is split. A small repo may have one Block; the
map is still published. **One Block is in progress at a time**; the next Block
starts after the previous PR is merged.

### 3. Publish the Untangle map

Publish **one Untangle map issue** in the project issue tracker. It holds:

- The commit the analysis was read at
- The decision log in the format of `untangle-codebase`
- The ordered Blocks
- The settled decisions
- Discarded items with their reason
- A checkbox per Block with room for its spec and PR links
- The Comments/Tests choice from step 1

The **Untangle map never carries `ready-for-agent`**, so the whole refactor is
not scheduled as one headless stage run.

### 4. First Block spec

Call the Skill tool for `to-spec-step` for the **first Block only**. Publish
that spec with `ready-for-agent` as a **sub-issue of the Untangle map**, not of
the map's parent. After publishing the Block spec, put its link in that Block's
checkbox line in the Untangle map.

The Block spec lists **intended behaviour changes**, or says there are none.
Any other behaviour change is a regression. Its acceptance criteria include the
problems the Block closes and the special cases that must be gone or stay with a
reason. **Tests at the entry points come before the code moves.** It says that
`path:line` evidence is a **snapshot**: the implementer confirms each problem and
drops it, with the reason, if it is no longer true.

### 5. Status place

Open the `chain #<spec>: status` place per [Status place](#status-place) once the
first Block spec is published, using the Block spec issue number as `SPEC`.

### 6. Hand off

Call the Skill tool for `handoff-step`, compacting this conversation for the
dev-flow stage. The doc carries pointers only: the Block spec issue, the Untangle
map, the ADRs, `GLOSSARY.md`, the worktree.

Open dev-flow as a new conversation in whatever is hosting this one, per
[ADR-0022](../../../docs/adr/0022-the-running-conversation-starts-the-next-assistant.md)
and [ADR-0006](../../../docs/adr/0006-chain-skills-cross-model-handoffs.md).
This conversation starts the Agent of the first filled Provider slot there,
says here whether the start happened, and passes pointers only. Launch through
the pack helper from the shared worktree. Run the launch command with three
positionals and no id flags:

```bash
node "<skill-dir>/scripts/launch-stage.mjs" dev-flow <spec> 'Run the dev-flow skill on spec issue #<spec> in this worktree: read ~/.claude/skills/dev-flow/SKILL.md or ~/.agents/skills/dev-flow/SKILL.md and follow it. Do not call the Skill tool for dev-flow. Read the handoff doc at <path> first.'
```

`untangle-with-spec` has **no re-entry of its own**. A decision-forcing review
finding still goes to `grill-with-spec`. The chain does **not** start the next
Block by itself — the maintainer runs this skill again when the previous Block
PR is merged.

## Continue an Untangle map

A run on **`/untangle-with-spec #<map>`**, or with **no argument** when the repo
already has one open Untangle map, continues that map. Find the open map the
same way, by searching open issues for the title prefix `Untangle map`.

1. **Mark merged Blocks** (checkboxes and PR links) from the map body.
2. **Refresh problems** against the current `main`: remove ones that are gone;
   add new ones. Confirm each remaining problem against the code.
3. If a Block spec or its PR is still open, **stop**. Do not publish the next
   Block spec. **One Block is in progress at a time**; the next Block starts
   only after the previous Block PR is merged. The maintainer runs this skill
   again after that merge.
4. If Blocks remain (every published Block's PR is merged), the maintainer
   confirms order (split large Blocks as needed). Publish the next Block spec
   with `to-spec-step` and `ready-for-agent` as a sub-issue of the map, put its
   link in that Block's checkbox line in the map, then status place and
   dev-flow hand-off like [Fresh start](#fresh-start) steps 4–6.
5. When **no Block is left**, analyse the codebase once more with
   `untangle-codebase` steps 1 to 3 only (still **stop before step 4**; **do
   not follow step 5**). **Reuse the Comments and Tests answer saved in the map**
   — do not ask the step 1 question again. If something is worth fixing, add a
   Block and stop for maintainer confirmation before publishing. If not,
   **close the map** with a short result: special cases before and after, and
   what was left on purpose.

The chain does not start the next Block by itself.

## Handoff rules

Fresh start and continue runs follow the same rules as every later stage:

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
- Every stage shares one git worktree. The worktree outlives this session;
  the context does not.

[ADR-0006](../../../docs/adr/0006-chain-skills-cross-model-handoffs.md) is the
canonical record of the shared chain rules and the pins they carry; this copy
stays for self-containment.
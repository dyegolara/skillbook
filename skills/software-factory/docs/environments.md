# Environments

The software-factory chain runs in more than one environment. One host contract
(ADR-0032) lets the same six chain skills run with hc on a dev-server, with
Kepler, with tmux only, or with no multiplexer at all (CI or a cloud container).
This guide is the long form for each environment: how to start the chain, how
to see the stages, how a person answers a pause, and what does not exist there.
Every stage skill carries a short "Where you run" section that points to the
preflight; the guide lives in the skillbook repo at
`skills/software-factory/docs/environments.md`.

## Before you start

### Install the packs

The chain calls three packs. Install all three with the non-interactive flags
`-g -a <agent> -s '*' -y`. Replace `<agent>` with the skills CLI agent id (the
id of a supported Agent, for example `claude-code`):

```bash
npx skills@latest add dyegolara/skillbook -g -a <agent> -s '*' -y
npx skills@latest add mattpocock/skills -g -a <agent> -s '*' -y
npx skills@latest add caldoai/skills -g -a <agent> -s '*' -y
```

The preflight checks that the skills from each pack are installed under
`~/.claude/skills/` or `~/.agents/skills/` and prints these same commands when
one is missing.

### Variables

The minimum variables are `DEV_ENV_PROVIDER` and
`DEV_ENV_MODEL_<STAGE>`. The general Provider order has three slots:
`DEV_ENV_PROVIDER`, `DEV_ENV_PROVIDER_FALLBACK_1` and
`DEV_ENV_PROVIDER_FALLBACK_2`; a stage can set its own order with the
`<STAGE>` suffix. There is no default Provider: an order with no filled slot is
a hard error naming the variable. The model variable for the Provider slot is
`DEV_ENV_MODEL_<STAGE>`; fallback slots use
`DEV_ENV_MODEL_FALLBACK_1_<STAGE>` and `DEV_ENV_MODEL_FALLBACK_2_<STAGE>`, and
`DEV_ENV_EFFORT_<STAGE>` is optional. Authentication is user-managed: log in
for each Provider's Agent before running the chain.

### Preflight

Run the preflight from the shared worktree before the first launch:

```bash
node "<skill-dir>/scripts/preflight.mjs" [spec]
```

`[spec]` is optional and only fills the example attach command. The preflight
prints the detected multiplexer host and why, how a person reaches a place
there, the filled Provider slots and each Agent binary on `PATH`, the three
packs and whether they are installed, the chain files folder, the issue
tracker check, and the permissions table plus the Claude Code settings block.
It exits non-zero with the full list of what is missing. It makes no model
call and starts no Agent.

### Multiplexer host selection

`SKILLBOOK_HOST` overrides detection and wins; an unknown value or a
multiplexer host not usable in the process is a hard error before any launch.
With `SKILLBOOK_HOST` unset, the detection order is: hc when its terminal
variable names a live terminal; tmux when the process runs inside a tmux
session; Kepler when its data directory is readable; tmux when only the binary
is on PATH; none. The registry's `resolveHost(deps)` also accepts a
caller-injected multiplexer host in `deps.host` for tests and flow observers;
it is not an environment setting.

### Chain files

The chain's own files live under `.scratch/software-factory/` of the shared
worktree: handoff docs, review reports, launch scripts, stalled markers, and
the stage logs of the none multiplexer host. They are untracked and never
committed. An ephemeral container loses the shared worktree as well —
including those chain files — unless the worktree or its branch is pushed.
Push the branch before the container goes away if the chain must survive it.

## hc on a dev-server

### Starting the chain

Open the shared worktree in the dev-server's hosting application and select hc
(its live terminal variable is set, or set `SKILLBOOK_HOST=hc`). Run the
preflight, then start `/grill-with-spec` or `/untangle-with-spec`. The chain
helpers run from the shared worktree and open places in the hosting
application.

### Seeing the stages

hc places open in the hosting application. List them with `hc ls --json` and
read one with `hc read <address> --json`. Each place is labelled
`chain #<spec>: <stage>`. The `chain #<spec>: status` place runs the status view
in a loop every 30 seconds; `node "<skill-dir>/scripts/status-view.mjs" <spec>`
prints one pass with the branch log, fix tickets, chain places and failed
stages.

### Answering a pause

A decision-forcing finding delivers the re-entry prompt into a live Agent grill
place as a new turn, or frees a bare-shell grill holder and opens a new
interactive grill with the same name. A wake opens an interactive Agent place
on the Agent of the slot that gave up, with the wake prompt on the argv, and
stays open as a visible notice. The pause is not printed in the launching
conversation on hc; the person answers in the grill place.

### What does not exist there

There is no detached session or attach command, and no stage-log folder or
printing pause in the launching conversation. A process without the hosting
application's live terminal is not hc; use tmux or none there.

## Kepler

### Starting the chain

On the instance that uses Kepler, make its data directory readable from the
shared worktree (or set `SKILLBOOK_HOST=kepler`), run the preflight, then start
`/grill-with-spec` or `/untangle-with-spec`. The Kepler multiplexer host
resolves its ids inside its own module; stage launches have no id flags.

### Seeing the stages

Open Kepler on the task and pick the place labelled `chain #<spec>: <stage>`.
The `chain #<spec>: status` place runs the status view in a loop every 30
seconds; `node "<skill-dir>/scripts/status-view.mjs" <spec>` prints one pass.
The Kepler API notes live in the pack's `docs/` folder.

### Answering a pause

A decision-forcing finding creates a session labelled
`chain #<spec>: grill-with-spec` on the task, on the first filled Provider
slot's Agent, pinned to the grill model and effort, and leaves it unread on the
maintainer's task. A wake creates an unread session on the task on the Agent of
the slot that gave up, carrying the exact resume command. The pause is not
printed in the launching conversation on Kepler.

### What does not exist there

There are no tmux windows, no detached session or attach command, no stage-log
folder for the none multiplexer host, and no printed pause in the launching
conversation. A machine with no readable Kepler data directory and no forced
multiplexer host does not detect Kepler.

## tmux only

### Starting the chain

Install tmux on `PATH` (the tmux multiplexer host works with no TTY). Inside a
tmux session the windows open in the current session; outside one the
multiplexer host creates a detached session named `skillbook-chain-<spec>` if
it is missing and prints the attach command. Run the preflight, then start
`/grill-with-spec` or `/untangle-with-spec` from the shared worktree. Set
`SKILLBOOK_HOST=tmux` to force this multiplexer host when another multiplexer
host is also available.

### Seeing the stages

Attach with `tmux attach -t skillbook-chain-<spec>`; each stage is a tmux
window named after its chain label, and the result line prints the attach
command when the session is detached. List windows with
`tmux list-windows -a`. The `chain #<spec>: status` window runs the status view
in a loop every 30 seconds; `node "<skill-dir>/scripts/status-view.mjs" <spec>`
prints one pass.

### Answering a pause

A decision-forcing finding opens an interactive grill window (or delivers into
a live Agent grill window, freeing a bare-shell one) and a wake opens an
interactive Agent window on the slot's Agent. Because nobody may be attached to
the place, the pause also prints in the conversation that launched: the finding
or failure, the handoff path, and the exact resume command. The person can
attach and answer there, or use the printed resume command.

### What does not exist there

There is no hc hosting application, no Kepler task session, and no stage-log
folder for the none multiplexer host. There is no separate live view outside
the tmux windows and the status window. A process inside no tmux session and
with no tmux binary on `PATH` does not detect tmux; set `SKILLBOOK_HOST=tmux`
only when tmux is usable.

## No multiplexer (CI or a cloud container)

### Starting the chain

With no multiplexer available the registry selects none, or set
`SKILLBOOK_HOST=none`. Run the preflight, then start `/grill-with-spec` or
`/untangle-with-spec` from the shared worktree. Stages run detached with their
output in stage logs under `.scratch/software-factory/stage-logs/`; the launch
line reports the log path. No place opens.

### Seeing the stages

`node "<skill-dir>/scripts/status-view.mjs" <spec>` prints the branch log, fix
tickets, chain places (none) and failed stages. Running
`node "<skill-dir>/scripts/open-status-place.mjs" <spec>` on none prints that
status command and the path of the stage logs instead of opening a place. Read
the logs under `.scratch/software-factory/stage-logs/` to follow a running
stage.

### Answering a pause

A decision-forcing grill and a wake both print the pause in the conversation
that launched: the finding or failure, the handoff path, and the exact resume
command. No interactive place opens; the person re-enters with
`/grill-with-spec` or resumes the chain with that exact command.

### What does not exist there

There is no place, terminal or window to attach to, no status place loop, and
no interactive grill or wake place. There is no live screen beyond the stage
logs and the status command. Because the chain files live in the shared
worktree, an ephemeral container loses the handoff docs, launch scripts, none
stage logs and stalled markers as well unless the worktree or branch is pushed.

## Adding a multiplexer host

A new multiplexer host is one module that fills the host contract plus one
registry entry in `skills/software-factory/scripts/host-registry.mjs`. The
module lives beside the other multiplexer hosts under
`skills/software-factory/scripts/` and implements every operation in
`HOST_CONTRACT_OPERATIONS` (detect and say why, installed reason, usable,
validate args, open a place, send text, read the place text, close, find by
label, list places, report failed stages, free a finished place's name, open
an interactive Agent, say how a person reaches a place and how to operate
there, supply the place environment, its own result line, and any person-pause
lines). Every place record and place result carries the multiplexer host's id
for the place in `placeId`; no second id field duplicates it, and result lines
and callers read `placeId`. The registry adds the multiplexer host to detection
order; the multiplexer host's own ids, vocabulary and words stay inside its
module and its `<name>-*` support modules. The verifier derives the multiplexer host
names, their packaged modules and `<name>-*` support modules from the registry
imports. A multiplexer host name outside its own module, its support modules,
the registry, this guide, its own notes, or the tests fails the verifier. The
no-multiplexer host module filename fails the verifier in a helper, a stage
skill, the pack README or GLOSSARY outside its module, the registry, this
guide and the tests; the bare word `none` is not scanned. The conformance test
runs against every registered multiplexer host; a new multiplexer host must
pass it, the contract flows, and the tmux-style real-program checks where
applicable. Add the multiplexer host's section to this guide and keep its API
notes in `skills/software-factory/docs/`.

## Permissions

The per-stage permissions table and the ready Claude Code settings block are
generated from one source,
`skills/software-factory/scripts/permissions.mjs`, through
`renderPermissionsTable()` and `renderClaudeCodeSettings()`. The preflight
prints both verbatim, and this guide carries the same output; the verifier
checks that they cannot drift. The table states what each stage reads outside
the repo, which commands it runs, and what it writes. Other Agents keep their
own permission mechanism; the settings block below is ready for Claude Code
only.

| Stage | Reads outside the repo | Commands | Writes |
|---|---|---|---|
| GRILL (grill-with-spec, untangle-with-spec) | installed skills in ~/.claude/skills/** or ~/.agents/skills/** (grill-with-docs, grilling, domain-modeling, to-spec, handoff, dev-flow, untangle-codebase) | node <skill-dir>/scripts/launch-stage.mjs, open-status-place.mjs, preflight.mjs; gh issue / gh label / gh api (publish and update issues); git status, log, diff, fetch, merge-base; the Skill tool: grill-with-docs, grilling, domain-modeling, to-spec, handoff | docs/adr/** and GLOSSARY.md in the worktree; .scratch/software-factory/** (handoffs, review reports, launch scripts, stalled markers, logs); GitHub issues, sub-issues, labels and comments via gh |
| DEV_FLOW (dev-flow) | installed skills in ~/.claude/skills/** or ~/.agents/skills/** (to-tickets, handoff, implement-spec (prompt pointer only)); the file named by PONYTAIL_SKILL_PATH when it names a readable file, else /opt/ponytail/.claude/skills/ponytail/SKILL.md when that is a readable file | node <skill-dir>/scripts/launch-stage.mjs, preflight.mjs; gh issue / gh label / gh api (publish and update issues); the Skill tool: to-tickets-step, handoff-step | .scratch/software-factory/** (handoffs, review reports, launch scripts, stalled markers, logs); GitHub issues, sub-issues, labels and comments via gh |
| IMPLEMENT_SPEC (implement-spec) | installed skills in ~/.claude/skills/** or ~/.agents/skills/** (implement-spec, tdd, handoff, code-review-loop, dev-flow); the file named by PONYTAIL_SKILL_PATH when it names a readable file, else /opt/ponytail/.claude/skills/ponytail/SKILL.md when that is a readable file | node <skill-dir>/scripts/launch-stage.mjs, preflight.mjs; git status, log, diff, fetch, merge-base, commit, rebase, push; gh issue view / gh api (read spec and tickets); gh issue comment (the ponytail miss comment on the spec issue); gh pr create / gh pr view (draft PR after the first merge); project test and build commands (npm, pnpm, npx); the Skill tool: implement-spec, tdd, handoff | worktree files and git commits on the integration branch; .scratch/software-factory/** (handoffs, review reports, launch scripts, stalled markers, logs); the ponytail miss comment on the spec issue; GitHub draft PR after the first merge |
| CODE_REVIEW_LOOP (code-review-loop) | installed skills in ~/.claude/skills/** or ~/.agents/skills/** (code-review, handoff, dev-flow, create-pr, grill-with-spec (prompt pointers)) | node <skill-dir>/scripts/launch-stage.mjs, open-grill-session.mjs, preflight.mjs; git status, log, diff, fetch, merge-base; gh pr view / gh pr list; gh issue create / gh issue view / gh label; the Skill tool: code-review (two axis sub-agents), handoff | .scratch/software-factory/** (handoffs, review reports, launch scripts, stalled markers, logs); GitHub follow-up issues labelled follow-up |
| CREATE_PR (create-pr) | installed skills in ~/.claude/skills/** or ~/.agents/skills/** (pr, handoff, babysit-pr (prompt pointer)) | node <skill-dir>/scripts/list-shortcuts.mjs, launch-stage.mjs, preflight.mjs; git diff, merge-base and push -u origin <branch>; gh pr create / edit / ready / comment / view / list; gh api (PR checks, closing links, issue links); the Skill tool: pr, handoff | .scratch/software-factory/** (handoffs, review reports, launch scripts, stalled markers, logs); remote branch via git push (never force-push); GitHub PR body, ready state, comments and closing links via gh |
| BABYSIT_PR (babysit-pr) | installed skills in ~/.claude/skills/** or ~/.agents/skills/** (pr-status helper, handoff, implement-spec, code-review-loop, dev-flow, grill-with-spec (prompt pointers)) | node <skill-dir>/scripts/pr-status.mjs, launch-stage.mjs, open-grill-session.mjs, stage-done.mjs, preflight.mjs; git status, log, diff, fetch, merge-base, commit, rebase, push; gh pr create / edit / ready / comment / view / list; gh issue create / gh issue view / gh label; gh api (PR checks, closing links, issue links); project test and build commands (npm, pnpm, npx); the Skill tool: handoff | worktree files and git commits on the integration branch; .scratch/software-factory/** (handoffs, review reports, launch scripts, stalled markers, logs); GitHub fix tickets, PR comments with the babysit-pr marker, draft/ready state and closing links |

Ready Claude Code settings:

```json
{
  "permissions": {
    "allow": [
      "Read(~/.claude/skills/**)",
      "Read(~/.agents/skills/**)",
      "Bash(node:*)",
      "Bash(gh issue:*)",
      "Bash(gh label:*)",
      "Bash(gh api:*)",
      "Bash(git:*)",
      "Edit(**)",
      "Write(**)",
      "Read(**)",
      "Bash(gh issue view:*)",
      "Bash(gh issue comment:*)",
      "Bash(gh pr create:*)",
      "Bash(gh pr view:*)",
      "Bash(npm:*)",
      "Bash(pnpm:*)",
      "Bash(npx:*)",
      "Bash(gh pr list:*)",
      "Bash(gh issue create:*)",
      "Bash(gh pr edit:*)",
      "Bash(gh pr ready:*)",
      "Bash(gh pr comment:*)"
    ],
    "deny": [
      "Bash(gh pr merge:*)",
      "Bash(git push --force:*)",
      "Bash(git push -f:*)"
    ]
  }
}
```

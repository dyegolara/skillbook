# Dojo Mojo Skillbook

Agent skills in the standard Agent Skills format. Markdown first; the only
code is small reference scripts shipped inside skill folders so agents can
run them directly.

## Language

### Skillbook core

**Skill**:
A self-contained folder with a `SKILL.md` (instructions, frontmatter) plus
optional scripts and resources, loadable by any agent.
_Avoid_: plugin, extension, prompt.

**Referenced skill**:
A skill that lives in another repo and is consumed by reference (npm /
skills.sh / ClawHub) — never copied into this skillbook. A skill copied in
is a Ported skill instead.
_Avoid_: external skill, dependency skill.

**Own skill**:
A skill whose canonical source is this repo (`skills/<category>/<name>`).
_Avoid_: local skill.

**Script standard**:
The rule that every script authored in this repo's skill folders is plain
ESM JavaScript (`.mjs`), run directly by Node, with no build step. Ported
tooling keeps its upstream TypeScript and runs on Node's native type
stripping. See `docs/adr/0002` and `docs/adr/0004`.
_Avoid_: (do not call it "the TS standard" — earlier drafts did)

### Skill chains

**Chain**:
A sequence of own skills where each, on completing, starts the next as a
new conversation in whatever is hosting this one, on its pinned agent and
model, except a later `code-review-loop` round on the same spec and
integration branch reuses the reviewer coordinator (ADR-0024). When a stage
commits, the commits land on the integration branch that conversation is
already on, and the stage does not stop to ask permission to commit. The user
enters at `grill-with-spec` or at `untangle-with-spec`.
_Avoid_: pipeline, workflow.

**Untangle map**:
One issue per structural refactor that holds the commit the analysis was read
at, the `untangle-codebase` decision log, ordered Blocks, settled decisions,
discarded items with reasons, and a checkbox per Block for its spec and PR. It
never carries `ready-for-agent`. There is one open map per repo.
_Avoid_: refactor epic, master ticket.

**Block**:
A group of fixes from an Untangle map that ships as one spec and one PR and
leaves `main` working. One Block is in progress at a time; the next starts after
the previous PR merges.
_Avoid_: wave, phase.

**Place**:
The new conversation a stage opens for the next assistant, in whatever is
hosting this one. Skillbook does not name that place after the program that
opened it (ADR-0022).
_Avoid_: session, terminal, tab

**Multiplexer host**:
The program that opens places for a chain, or none when the stage runs
detached with a log. A multiplexer host is one module behind the host
contract, and the helpers name none of them (ADR-0032). `SKILLBOOK_HOST`
picks one; unset, the registry detects it. The environment guide covers each
environment.
_Avoid_: backend, driver; bare "host" (copilot-review-smart uses it for a
different thing).

**Host contract**:
The operations every multiplexer host fills, listed in
`HOST_CONTRACT_OPERATIONS` (ADR-0032): `detect`, `detectReason`,
`installedReason`, `usable`, `validateArgs`, `openPlace`, `sendText`,
`readPlaceText`, `close`, `findPlaceByLabel`, `listPlaces`, `failedStages`,
`freeFinishedPlaceName`, `openAgent`, `reachPlace`, `reachGuidance`,
`operateGuidance`, `placeEnv`, `resultLine`, and `pauseLines`. A multiplexer
host may add extension operations; adding a multiplexer host is one module
that fills the listed operations plus one registry entry. Every place record
and place result carries the multiplexer host's id for the place in `placeId`,
with no second id field.

**Environment**:
Where an agent that runs the chain lives: which multiplexer host it has,
whether a person can see its places, and which tools it may call. The
environment guide and the preflight describe each one.

**Stub agent**:
A local program the suite launches in place of a model. It writes a handoff
file and exits 0. The start line comes from the wrapper, not from the stub.
It is not a provider (ADR-0027).
_Avoid_: fake provider, mock agent

**Effort**:
The reasoning effort of one stage on one slot. When that slot sends it, the
launch passes it through the Agent's effort surface — the row's effort flag,
or, for a row with no effort flag (`opencode`), the emitted model id,
`--model provider/model#variant` (ADR-0011). Only an Agent with no effort
surface — neither a flag nor a model id that carries the `#variant` suffix —
drops a sent effort, and then the Agent runs at its own default (ADR-0019;
`hermes` is that Agent today). When the slot omits it, the launch passes no
effort. A set value must be a shell-safe token — letters, digits, underscore,
and `@%+=:,./-` only — or the launcher hard-errors naming the variable.
Skillbook defines no Effort list and enforces no minimum Effort.
_Avoid_: thinking level, effort level.

**Model pin**:
The model id and effort a stage runs with on one slot. A missing model id
leaves the program on its own default model. A missing effort is not passed.
_Avoid_: model config, model setting.

**Provider**:
The service a chain stage runs models against. The definition binds one Agent
to each Provider: `openrouter` runs as `pi`, `opencode-go` as `opencode`,
`openai` as `codex`, `xai` as `grok-build`, `anthropic` as `claude-code`,
`copilot` as `copilot`, and `nousresearch/portal` as `hermes`. The general
slots are `DEV_ENV_PROVIDER`, `DEV_ENV_PROVIDER_FALLBACK_1` and
`DEV_ENV_PROVIDER_FALLBACK_2`; the slot names live in `PROVIDER_SLOTS` and the
per-stage names derive from them through `stageProviderVarName`, both in
`skills/software-factory/scripts/env-defaults.mjs`. A stage can set its own
three with `DEV_ENV_PROVIDER_<STAGE>`,
`DEV_ENV_PROVIDER_FALLBACK_1_<STAGE>` and
`DEV_ENV_PROVIDER_FALLBACK_2_<STAGE>`; when any is set for that stage, only
those three count for it and an unset position is an empty slot. An empty slot
is absent. An order with no filled slot does not launch.
_Avoid_: model vendor, engine.

**Provider key**:
The API key that authenticates one provider for one docker. The variable
name lives in `PROVIDER_KEY_VARS` in
`skills/software-factory/scripts/env-defaults.mjs`. The chain never sends
the key to the multiplexer host or to a launched agent.
_Avoid_: api secret, key file.

**Model id**:
The exact `provider/model` string a stage runs on for one slot of the provider
order. It belongs to the Provider in its prefix: a present id whose prefix is
not the slot's Provider fails that slot before the program starts. It is
emitted in the form that Provider's Agent accepts.
_Avoid_: model name, model slug.

**Agent**:
The program a Provider runs as. Every Stage that runs that Provider uses the
same program.
_Avoid_: adapter, harness, model, agent step, per-stage agent

**Stage**:
One of the six chain positions — `GRILL`, `DEV_FLOW`, `IMPLEMENT_SPEC`,
`CODE_REVIEW_LOOP`, `CREATE_PR`, `BABYSIT_PR`. Each filled slot has a model id and an
effort for that stage. The agent is the Provider's.
_Avoid_: pipeline stage, phase.

**Stage assignment**:
The binding of one stage on one slot to a model id and an effort. The
provider and the agent are not part of it.
_Avoid_: preset, mapping.

**Definition**:
skillbook owns the definition. It is the variable names, the legal value lists,
the stage set and the defaults in
`skills/software-factory/scripts/env-defaults.mjs`, plus the Agent set and the
emission rules in `skills/software-factory/scripts/agent-commands.mjs`. The
generated artifact is `contracts/dev-env.contract.json`. The dashboard reads
that artifact directly and keeps no copy of it.
_Avoid_: pin, vendored copy.

**Values**:
The dashboard owns the values. They are the provider order, the model id and
effort of each stage, and the provider keys. The operator does not choose an
agent. Those choices are rows in the dashboard's database. The dashboard's UI
edits the rows. skillbook's files do not store them.
_Avoid_: defaults, env file.

**Provider-environment pattern**:
The chain's key rule for its launched stages — dev-flow, implement-spec,
code-review-loop, create-pr and babysit-pr: each docker sets `DEV_ENV_PROVIDER` plus
that provider's own key variable, carrying its own account. The variable
names live in `PROVIDER_KEY_VARS` in
`skills/software-factory/scripts/env-defaults.mjs`. A deprecated alias of the
same provider's variable lives in `PROVIDER_KEY_ALIASES` in that file and is
still read during the transition. The provider's variable is the only key
mechanism — no generic key and no use of another Provider's variable.
The chain does not check that key before launch. A failed launch, or a
program that asks for login, is how a missing account shows up.
_Avoid_: universal key, generic API key, opt-in pair.

**User-invoked skill**:
A skill a person starts.
_Avoid_: locked skill, seguro, user-only skill

**Agent step**:
An own skill a chain stage names in order to run one user-invoked referenced skill. The referenced skill remains the procedure. It starts no session and carries no model pin.
_Avoid_: clone, wrapper, copy, proxy, stage

**Handoff doc**:
The compacted-conversation document the `handoff` skill writes under
`.scratch/software-factory/` of the shared worktree; the next chain stage's
conversation reads it by pointer.
_Avoid_: handoff file, handoff note.

**Review report**:
The two-axis findings document `code-review-loop` writes to an untracked
local file for the next stage to read. It records the round, the fixed point,
the last reviewed HEAD, the diff command for that round, labelled findings,
follow-ups filed, and the findings ledger (open, fixed, and dropped across
rounds on the same spec and integration branch).
_Avoid_: review comment, findings note.

**Findings ledger**:
The coordinator's cross-round record of review findings on one spec and
integration branch — open, fixed, and dropped — carried in the persistent
reviewer conversation and mirrored in each review report (ADR-0024).
_Avoid_: finding list, review memory.

**Last reviewed HEAD**:
The `HEAD` commit SHA a `code-review-loop` round recorded at the end of its
review. Later rounds diff from this commit to current `HEAD` instead of
re-reviewing the whole branch (ADR-0024).
_Avoid_: reviewed sha, checkpoint commit.

**Follow-up finding**:
A review finding in code that did not change since the last reviewed HEAD.
Recorded in the report and filed as a separate issue labelled `follow-up`;
not published as a fix ticket. Correctness, security, or data-loss defects
are not follow-ups — they route as normal findings (ADR-0024).
_Avoid_: deferred finding, nit backlog.

**Decision-forcing finding**:
A review finding whose resolution cannot be derived from the code, the
task or the spec — the fix is not obvious, or it overturns what the user
already decided, or it would change the project's commitments (its spec,
glossary or decision records; its dependencies; its data; its public
interfaces; what it exposes; how it ships; the services and costs it takes
on; its licenses; anything irreversible) instead of satisfying them. Routes
the loop to `grill-with-spec`.
_Avoid_: blocking finding, critical finding.

**Loop pause**:
The state of a chain while `grill-with-spec` waits on the user over
decision-forcing findings. A multiplexer host that keeps places by name may
deliver the re-entry prompt into a live Agent grill place as a new turn, or
free a bare-shell grill holder and open a new interactive grill with the same
name; on multiplexer hosts where nobody may be attached, the pause also prints
in the launching conversation with the finding, the handoff path and the exact
resume command (ADR-0032). The chain resumes when grill-with-spec hands off to
dev-flow.
_Avoid_: loop stop, halt.

**Fresh start**:
`grill-with-spec`'s from-scratch entry: grill the design, `to-spec` and
publish the spec, then hand off to `dev-flow`. Its stage launch uses the same
command as every other launch, with no id flags; the multiplexer host resolves
what it needs.
_Avoid_: new chain.

**Re-entry**:
`grill-with-spec`'s decision-forcing entry, entered from `code-review-loop`:
grill the decision, write new ADRs, refine the original spec's scope in
comments — no `to-spec`, no new spec — then hand off to `dev-flow`. Its
stage launch uses the same command as every other launch, with no id flags;
the multiplexer host resolves what it needs.
_Avoid_: resume, decision form.

**Stage ending**:
The record `.scratch/software-factory/stage-ending-<spec>.json` in the
shared worktree a launched stage leaves when it ends through a helper: it
launched the next stage, paused the chain on the person, or was the last
stage and declared done through `stage-done.mjs`. The retry wrapper takes an
attempt that exits 0 as a success only with this record (ADR-0033).
_Avoid_: done flag, success marker.

**Ended without a handoff**:
An attempt that exits 0 and left no stage ending. The wrapper runs the stage
once more with a fixed notice; a second one gives up with the `FAILED`
marker whose reason is `ended without a handoff`, the stalled marker reason
`ended-without-handoff`, and the wake (ADR-0033).
_Avoid_: silent stop, empty run.

**Wake**:
A notice the retry wrapper actuates when a stage gives up: it opens on the
Agent of the Provider slot the stage was on, carrying that stage's exact
resume command. It is not a stage and pins no model or effort. On a
multiplexer host with interactive places, the wake starts that Agent
interactively with the wake prompt on the argv (never print mode with an empty
prompt) and stays open as a visible notice; on multiplexer hosts where nobody
may be attached, it also prints in the launching conversation with the resume
command (ADR-0032). How each multiplexer host shows the wake is in the
environment guide and the multiplexer host's own notes.
_Avoid_: alert, notification (the wake is a notice, not a ping).

**Finished place**:
A place whose stage has ended and whose foreground is a bare shell with
no agent and no running launch script. A multiplexer host that keeps places
by name may send `exit`, wait until the place is finished, and reuse its name
for the next launch of that stage (ADR-0025, ADR-0032). An agent or running
launch script is not a finished place.
_Avoid_: stale tab, empty session.

**Usage-limit wait**:
The retry wrapper's hold when an attempt exits non-zero with a recognised
usage-limit or exhausted-balance signal and no later slot is filled. It prints
`WAITING: chain #<spec> <stage> on <provider> usage limit until <UTC time>`
and sleeps until a parsed reset plus two minutes, or thirty minutes when no
reset parses, capped at six hours total, then retries the same slot. When that
time has already passed, the first retry comes after one second; a limit hit
again after a wait, with the time still passed, waits thirty minutes.
_Avoid_: rate-limit crash, limit give-up.

### pstack pack

**Ported skill**:
A skill copied from another repository under its license and adapted to this
book; this repo becomes its canonical source.
_Avoid_: forked skill, vendored skill, imported skill, copy.

**Adaptation**:
The deliberate changes applied while porting a skill (capability fallbacks,
path mapping, frontmatter normalization), as opposed to upstream content kept
as-is.
_Avoid_: rewrite, conversion.

**Upstream pin**:
The upstream repository revision recorded when a skill is ported; the fixed
baseline a drift check compares against.
_Avoid_: snapshot, vendor commit.

### copilot-review-smart

**Watched repo**:
A GitHub repo whose open PRs the monitor loop drives toward a Copilot clean
bill of health. Always passed via `PR_MONITOR_REPOS`, never defaulted.
_Avoid_: target repo, monitored project.

**Transcript**:
The full paginated PR comment history (issue comments + inline comments, any
author). It is the source of truth for what was asked and answered.
_Avoid_: partial comments, just-Copilot view.

**Ping**:
A comment posted on GitHub mentioning `@copilot` asking it to act
(review / fix / resolve conflicts).
_Avoid_: message, request (a request can also be a human's).

**Ack**:
A Copilot quote-line reply that repeats a prior request. It counts as neither
a new request nor progress.
_Avoid_: work done, pending request.

**Dirty gate**:
The deterministic rule that a PR with merge conflicts with main
(`mergeable_state == "dirty"` or `mergeable == false`) never gets reviewed —
it first goes through the conflict-resolution retry policy.
_Avoid_: rebase gate (the gate is about conflicts, not the strategy).

**Active work**:
A branch whose last commit is < 3h old. Hold all pings while active work is in
flight (`notify_ready` is exempt because it never touches GitHub).
_Avoid_: idle branch.

**Signature cache**:
A hash of a PR's observable state (head sha, Copilot feedback timestamps,
transcript digest…) that, when unchanged between ticks, lets the loop reuse
the previous decision instead of calling the LLM.
_Avoid_: cache key (it is a cache *of* a decision, keyed by state).

**Notify-ready**:
The one action that never touches GitHub: the loop tells the owner a PR is
ready for human review. Fired by an All-clear; at most once per head sha.
_Avoid_: approval (Copilot posting `APPROVED` is a review state, not this).

**All-clear**:
The LLM's judgement, from the PR transcript, that the reviewer (Copilot or
a human) left no unaddressed comments on the current head. The signal that
triggers Notify-ready and ends a loop.
_Avoid_: approval, done (done is the loop's terminal state, this is the signal).

**Stuck PR**:
A conflicted PR that exhausted its conflict-resolution pings (3 per head
sha); the loop escalates to the owner once and retries weekly.
_Avoid_: dead PR, blocked PR (blocked is a GitHub `mergeable_state`).

**Needs-human**:
A terminal state of a loop: the bot can do nothing more on the PR —
Copilot repeatedly ignored its pings (e.g. out of credits) or could not
resolve the conflicts. The loop escalates to the owner once and stops.
_Avoid_: stuck PR (stuck describes the PR, this is the loop's state),
blocked (a GitHub `mergeable_state`).

**Escalation**:
A single owner notification that the loop cannot safely advance on its own for
the current head sha (stuck conflicts or recurring LLM/API failure).
_Avoid_: repeated alerts.

**Host**:
The machine where the skill runs — listener, state and timers live there. The
skill never assumes a platform, VPS or container runtime; choosing a host is
deployment, not design.
_Avoid_: server, VPS, runner, node.

**Tick**:
One invocation of the watchdog over a scope (a repo set or a single PR):
deterministic gates first, at most one LLM decision and one GitHub action per
PR. One invocation = exactly one tick.
_Avoid_: run, pass, cycle, iteration.

**Stage**:
A named step of one Tick's decision pipeline over one PR, in order `collect`,
`check`, `reuse`, `decide`, `act`, `schedule`. At any moment a stage is past,
current or next.
_Avoid_: step, phase, pass, substage (stages of parallel products do not nest).

**Listener**:
The long-running HTTP process shipped by the skill: it receives GitHub
deliveries, verifies their signature, filters and coalesces them, and spawns
ticks. It holds no decision logic.
_Avoid_: server, daemon, receiver, webhook endpoint.

**Hook**:
The GitHub-side webhook registration on a watched repo. It is permanent —
updated by id, never recreated — and removed only by an explicit teardown.
_Avoid_: webhook (the hook is the registration; a delivery is one POST),
subscription.

**Delivery**:
One signed POST from GitHub carrying one event, identified by
`X-GitHub-Delivery`. Deliveries that fail while no Listener is up are not
retried by GitHub; the Startup tick is the recovery.
_Avoid_: event (the payload), notification.

**Echo**:
A delivery caused by the Listener's own ping comment. Ignored by author, never
counted as progress.
_Avoid_: feedback loop, self-trigger.

**Flow**:
The monitored lifecycle of one PR: it opens when the loop starts watching the
PR and closes at All-clear (Notify-ready) or when the PR is closed or merged.
Needs-human does not close it — it keeps its weekly retry.
_Avoid_: run, session, job.

**Expectation**:
The deadline a tick arms for a Flow — "something is worth re-checking at
`next_check_at`". The Listener fires a Fallback tick if no Delivery arrives
first; no expectations means the loop is asleep.
_Avoid_: timer, poll, sweep.

**Fallback tick**:
A tick triggered by an expired Expectation, not by a Delivery and not by a
schedule.
_Avoid_: cron, sweep, retry.

**Startup tick**:
The single full-scope tick a Listener runs at start, to recover deliveries
missed while it was down.
_Avoid_: sweep, catch-up poll.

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
new session on its pinned agent and model. The user enters at the first
skill only.
_Avoid_: pipeline, workflow.

**Effort**:
A per-stage variable of the model pin — its reasoning effort:
`DEV_ENV_EFFORT_<STAGE>`, with defaults in `env-defaults.mjs`, overridable
per run, allowed values `max`, `xhigh` and `high`. Renamed from `thinking`
(spec #160, ticket #168); only the pi command's `--thinking` flag keeps the
flag's own name. Not fixed at the model's highest available effort.
_Avoid_: thinking level, effort level.

**Model pin**:
The model a chain stage is invoked with, plus the stage's effort; both are
per-stage variables with defaults in `env-defaults.mjs`, overridable per run
(`DEV_ENV_MODEL_<STAGE>`, `DEV_ENV_EFFORT_<STAGE>`). The effort is no longer
fixed at the model's highest available effort.
_Avoid_: model config, model setting.

**Provider**:
The service a chain stage runs models against — `openrouter`, `opencode-go`,
`openai`, `xai`, `anthropic`. `DEV_ENV_PROVIDER` names it once per docker and
the model id carries it per stage.
_Avoid_: model vendor, engine.

**Provider key**:
The API key that authenticates one provider for one docker. The variable
name lives in `PROVIDER_KEY_VARS` in
`skills/software-factory/scripts/env-defaults.mjs`. The chain never sends
the key to kepler-server or to a launched agent.
_Avoid_: api secret, key file.

**Model id**:
The exact `provider/model` string a stage runs on, resolved from
`DEV_ENV_MODEL_<STAGE>` and emitted in the form the stage's agent accepts.
_Avoid_: model name, model slug.

**Agent**:
The program one chain stage runs as. Each stage has its own.
_Avoid_: adapter, harness, model, agent step

**Stage**:
One of the five chain positions — `GRILL`, `DEV_FLOW`, `IMPLEMENT_SPEC`,
`CODE_REVIEW_LOOP`, `CREATE_PR` — each resolving its own model, effort and
agent.
_Avoid_: pipeline stage, phase.

**Stage assignment**:
The binding of one stage to a provider, model id, effort and agent. The unit a
settings surface edits and the chain resolves at launch.
_Avoid_: preset, mapping.

**Definition**:
skillbook owns the definition. It is the variable names, the legal value lists,
the stage and agent sets, the defaults, and the emission rules in
`skills/software-factory/scripts/env-defaults.mjs`. The generated artifact is
`contracts/dev-env.contract.json`. The dashboard reads that artifact directly
and keeps no copy of it.
_Avoid_: pin, vendored copy.

**Values**:
The dashboard owns the values. They are the provider, model id, effort, and
agent an operator chooses for each stage, and the provider keys. Those choices
are rows in the dashboard's database. The dashboard's UI edits the rows.
skillbook's files do not store them.
_Avoid_: defaults, env file.

**Provider-environment pattern**:
The chain's key rule for its launched stages — dev-flow, implement-spec,
code-review-loop and create-pr: each docker sets `DEV_ENV_PROVIDER` plus
that provider's own key variable, carrying its own account. The variable
names live in `PROVIDER_KEY_VARS` in
`skills/software-factory/scripts/env-defaults.mjs`. A deprecated alias of the
same provider's variable lives in `PROVIDER_KEY_ALIASES` in that file and is
still read during the transition. The provider's variable is the only key
mechanism — no generic key and no fallback to another Provider's variable.
A missing key is a hard error naming the provider and the variable to set.
The grill stage runs as an interactive Kepler agent session on its own
configured auth and runs no key preflight.
_Avoid_: universal key, generic API key, opt-in pair.

**User-invoked skill**:
A skill a person starts.
_Avoid_: locked skill, seguro, user-only skill

**Agent step**:
An own skill a chain stage names in order to run one user-invoked referenced skill. The referenced skill remains the procedure. It starts no session and carries no model pin.
_Avoid_: clone, wrapper, copy, proxy, stage

**Handoff doc**:
The compacted-conversation document the `handoff` skill writes to the OS
temp directory; the next chain stage's session reads it by pointer.
_Avoid_: handoff file, handoff note.

**Review report**:
The two-axis findings document `code-review-loop` writes to an untracked
local file for the next stage to read.
_Avoid_: review comment, findings note.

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
decision-forcing findings. The chain resumes when grill-with-spec hands
off to dev-flow.
_Avoid_: loop stop, halt.

**Fresh start**:
`grill-with-spec`'s from-scratch entry: grill the design, `to-spec` and
publish the spec, then hand off to `dev-flow`. It bootstraps the
repo/worktree/task ids, so its stage launch passes all three as explicit
`--repo-id/--worktree-id/--task-id` flags.
_Avoid_: new chain.

**Re-entry**:
`grill-with-spec`'s decision-forcing entry, entered from `code-review-loop`:
grill the decision, write new ADRs, refine the original spec's scope in
comments — no `to-spec`, no new spec — then hand off to `dev-flow`. Its
stage launch anchors like every mid-chain launch: no id flags.
_Avoid_: resume, decision form.

**Wake**:
An unread session on the task, opened on the exhausted stage's agent, carrying
that stage's exact resume command. A notice on the task, not a stage: it pins
no model or effort. The retry wrapper actuates it.
_Avoid_: alert, notification (the wake is a session on the task, not a ping).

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

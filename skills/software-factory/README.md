# software-factory pack

Six own chain skills that wrap the referenced Matt Pocock skill pack into one
path from a rough idea or a codebase analysis to a PR that stays mergeable until it merges. Every stage
is a new conversation in whatever is hosting the chain, on the Agent its
Provider slot pairs with and on that slot's model and effort, except a later
`code-review-loop` round on the same spec and integration branch reuses the
existing reviewer coordinator ([ADR-0024](../../docs/adr/0024-reuse-one-reviewer-conversation-across-review-rounds.md)).
The
definition pairs one Agent with each Provider (ADR-0019); the dashboard stores
the three Provider slots, and a slot's stage assignment is overridable per run
(see Configuration). The chain pauses on the maintainer only for
decision-forcing findings.

Start with `grill-with-spec` (idea) or `untangle-with-spec` (codebase analysis)
and follow the map. The chain mechanism is
recorded in
[`docs/adr/0006`](../../docs/adr/0006-chain-skills-cross-model-handoffs.md);
the pins and their defaults live in
[`scripts/env-defaults.mjs`](scripts/env-defaults.mjs). The environment guide
([`docs/environments.md`](docs/environments.md)) covers each environment, the
pack install commands, the minimum variables and the per-stage permissions.

## Chain map

```text
grill-with-spec ────────┐
                        ├──► dev-flow ──► implement-spec ──► code-review-loop
untangle-with-spec ─────┘              │
      ▲                                  │             decision-forcing findings
      │                                  │ normal findings
      └──────────── (pause) ◄────────────┤
                                         └──► create-pr ──► ready PR ◄──► babysit-pr
```

| Stage | Skill | Runtime | Model pin (default) | Effort (default) |
|---|---|---|---|---|
| Grill and spec | `grill-with-spec` | Provider's Agent (interactive place) | `opencode-go/glm-5.3` | max |
| Untangle and first Block | `untangle-with-spec` | Provider's Agent (interactive place) | `opencode-go/glm-5.3` | max |
| Tickets | `dev-flow` | Provider's Agent (place opened by the multiplexer host) | `opencode-go/glm-5.3` | max |
| Implement | `implement-spec` (referenced) | Provider's Agent (place opened by the multiplexer host) | `opencode-go/deepseek-v4.1-flash` | max |
| Review | `code-review-loop` | Provider's Agent (place opened by the multiplexer host) | `opencode-go/mimo-v2.6-pro` | high |
| PR | `create-pr` | Provider's Agent (place opened by the multiplexer host) | `opencode-go/muse-spark-1.3-contributor` | xhigh |
| Babysit PR | `babysit-pr` | Provider's Agent (place opened by the multiplexer host) | `opencode-go/glm-5.3` | max |

The definition pairs one Agent with each Provider: `openrouter` runs as `pi`,
`opencode-go` as `opencode`, `openai` as `codex`, `xai` as `grok-build`,
`anthropic` as `claude-code`, `copilot` as `copilot`, and
`nousresearch/portal` as `hermes`. Every stage on a Provider uses that Agent.
There is no per-stage agent variable: a set `DEV_ENV_AGENT_<STAGE>` is
ignored.

Each `Model pin`/`Effort` above is the stage's default suggestion from
[`scripts/env-defaults.mjs`](scripts/env-defaults.mjs). The launch reads the
slot's own `DEV_ENV_MODEL[_FALLBACK_N]_<STAGE>` and
`DEV_ENV_EFFORT[_FALLBACK_N]_<STAGE>`; when the slot omits one, the launch
passes no flag and the program uses its own default.

`code-review-loop` review scope ([ADR-0024](../../docs/adr/0024-reuse-one-reviewer-conversation-across-review-rounds.md)):

- **Round 1** — whole branch diff against the merge-base with the PR base (or
  `origin/main`).
- **Round 2 and later** — check each open finding from the previous report;
  review only the delta since that report's **last reviewed HEAD**. The
  persistent reviewer carries the findings ledger; axis sub-agents start fresh
  each round.
- **Follow-ups** — a new finding in unchanged code is filed as an issue labelled
  `follow-up`, not a fix ticket, unless it is a correctness, security, or
  data-loss defect.
- **Stall** — no round cap; three consecutive rounds with the same open
  finding and no branch progress stop and report the stall.

Routes out of `code-review-loop`:

| Finding | Next stage |
|---|---|
| Normal — the fix is obvious and derivable from the code, task or spec | `dev-flow` (fix tickets) |
| Clean — nothing on either review axis | `create-pr` |
| Decision-forcing — the fix is not obvious, or the decision is not in the code, task or spec, or it would change the project's commitments instead of satisfying them | `grill-with-spec` (re-entry), which pauses the chain on the maintainer |

## Configuration

The Provider order is three slots, in order: `DEV_ENV_PROVIDER`,
`DEV_ENV_PROVIDER_FALLBACK_1`, `DEV_ENV_PROVIDER_FALLBACK_2`. An empty or
blank slot is absent. The launch starts on the first filled slot and runs as
that slot's Agent with that slot's stage model and effort; there is no default
Provider, and an order with no filled slot does not launch. The wrapper walks
the filled slots in order: a program that fails before the stage has begun its
work steps to the next filled slot, and the stage then runs as that slot's
Agent. The last failure names the Provider and wakes on that slot's Agent.

Each stage can also choose its own Provider order with
`DEV_ENV_PROVIDER_<STAGE>`, `DEV_ENV_PROVIDER_FALLBACK_1_<STAGE>` and
`DEV_ENV_PROVIDER_FALLBACK_2_<STAGE>`. The per-stage names derive from
`PROVIDER_SLOTS` through `stageProviderVarName` in
[`scripts/env-defaults.mjs`](scripts/env-defaults.mjs). When a stage sets at
least one of those three, only those three count for that stage and an unset
position is an empty slot; when it sets none, the general `DEV_ENV_PROVIDER*`
variables apply as above. The Provider still determines its one Agent; an
off-list per-stage Provider is refused naming the variable that was read.

Each slot has its own stage variables. The Provider slot keeps
`DEV_ENV_MODEL_<STAGE>` and `DEV_ENV_EFFORT_<STAGE>`; fallback 1 uses
`DEV_ENV_MODEL_FALLBACK_1_<STAGE>` and `DEV_ENV_EFFORT_FALLBACK_1_<STAGE>`;
fallback 2 spells the same with `FALLBACK_2`. The slot's model id must carry
its Provider's prefix; a crossed id fails that slot before the program starts.

Authentication is user-managed: log in to each provider for its Agent before
running the chain. The launch does not check a key and does not check that a
login exists — a missing account shows up as the program failing or asking you
to sign in, and a login prompt stays on screen. The launch helper does not
transmit API keys to the multiplexer host or the launched agent, and the
detached fallback removes the known provider API-key and credential-like
variables from the child environment. The repo root's [`.env.example`](../../.env.example) lists
pin variables only and remains commented and source-safe.

An off-list provider is a hard error naming the variable and listing the
allowed values. An unsafe Effort token is a hard error naming the variable
and the shell-safe token rule. Skillbook defines no Effort list. A model id
whose prefix is not the slot's Provider fails
that slot and names the model and the Provider.

## How context travels between stages

- Each stage runs the `handoff` skill before starting the next one. The
  compacted doc goes under `.scratch/software-factory/` of the shared worktree;
  the next conversation reads it by pointer.
- Context never travels as conversation. The durable artifacts are the spec
  issue, the tickets (sub-issues of the spec), the ADRs, `GLOSSARY.md`, the
  untracked review report, and the git worktree the whole chain shares.
- Every stage is a new conversation, so no stage inherits another stage's
  context — except later `code-review-loop` rounds on the same spec and
  integration branch, which reuse the reviewer coordinator (ADR-0024). Routes
  from review to `dev-flow`, `create-pr`, or `grill-with-spec` still open a new
  conversation. The reviewer sees only pointers, never the implementer's
  reasoning.
- An actuated grill re-entry carries the allowlisted, non-secret run-pin
  environment in its prompt. Its first launch applies that exact configuration;
  later stages and resumes preserve it without carrying credentials.
- Sub-agents run in the foreground inside their stage's terminal, on the Agent
  of the slot their stage launched with and carrying that slot's pin — one
  terminal per stage, none per sub-agent. The coordinator's turn does not end
  while a sub-agent is running.
- A launched stage ends only through one of three helpers, each writing the
  stage ending record in the chain files for the running attempt: launching
  the next stage through `launch-stage.mjs`, opening the decision-forcing
  pause on the person through `open-grill-session.mjs`, or, for the last stage
  only, declaring done through `stage-done.mjs`. A question in the final
  message is not an ending.
- Each launch stage starts on the first filled Provider slot and launches
  through the pack helper from the shared worktree:
  `node "<skill-dir>/scripts/launch-stage.mjs" <stage> <spec> '<pointers>'`.
  `<skill-dir>` is the absolute directory of the loaded skill, not the shared
  worktree. Each launching skill ships its own standalone helper; the copies
  match the shared sources in `scripts/`, enforced by the pack verifier.
  The helper opens a `chain #<spec>: <stage>` place on the first round of a
  stage, injects the slot's command under a retry wrapper, and prints the
  multiplexer host's result line. A later `code-review-loop` round on the same
  spec and branch delivers into the existing reviewer place instead of starting
  a second one (ADR-0024).
  The wrapper is Agent-agnostic — no binary is load-bearing — and walks the
  filled slots in order, so the stage runs as the Agent of the slot it ends
  on. A program that exits non-zero before the stage has begun its
  work (its first minute) steps to the next filled slot; a program that exits
  non-zero after that stays on its Provider for 5 attempts with exponential
  backoff (a ~10-minute window). Separately from those retries and from the
  slot step, an attempt that exits 0 without the current attempt's stage
  ending record has ended without a handoff: the wrapper prints one greppable
  `RETRY:` line and runs the stage once more on the same Provider slot with
  this fixed notice appended to the prompt: "Notice: The stage ended without
  handing off. Nobody answers questions in this place. Inspect what was left
  half-done — uncommitted work, ticket worktrees, open tickets — finish the
  work, and end through a helper. If a decision of the person is really
  needed, use the pause." If the second attempt also exits 0 without the
  record, the wrapper gives up through the same route as any failure: the
  FAILED marker names `ended without a handoff`, the stalled marker is written
  with reason `ended-without-handoff`, and the wake is actuated on that slot's
  Agent. On the last failure it leaves a loud FAILED marker in the place text
  (Provider, launch error, stage, spec, the exact resume command) and actuates
  a wake on that slot's Agent — an interactive notice place on a multiplexer
  host that has one, or a printed pause in the launching conversation carrying
  that resume command where a person cannot reach the place. A launch that
  never executes is caught by the helper's post-injection check, which confirms
  the wrapper started after injection and recovers. A connection-level failure
  before a place exists takes the multiplexer host's own fallback and reports
  which path it took, preserving `error.message`.
  `grill-with-spec` is the one interactive stage; it opens as an interactive
  place on the first filled Provider slot's Agent.
  [ADR-0006](../../docs/adr/0006-chain-skills-cross-model-handoffs.md) is the
  canonical record of the shared chain rules and the pins they carry; this copy
  stays for self-containment.
- API notes for a multiplexer host live in the pack's `docs/` folder; the
  environment guide ([`docs/environments.md`](docs/environments.md)) covers
  each environment and how to add a multiplexer host.

## Where to watch a chain run

A headless stage prints nothing until it finishes, so a running chain is
watched through:

- **The place text.** On a multiplexer host with places, a stage place keeps
  its text after the stage exits: it holds the launch command plus the stage's
  final response. On the none multiplexer host, read the stage logs under
  `.scratch/software-factory/stage-logs/`.
- **The transcripts.** Each stage's full transcript lives in its Agent's own
  session store — for `pi`, `~/.pi/agent/sessions/<worktree>`.
- **The live view.** Live progress is the artifacts — commits on the shared
  worktree and the spec's tickets — plus the status place
  `chain #<spec>: status` on a multiplexer host with places.
  `grill-with-spec` checks it once the spec is published in the Fresh start
  and when the chain resumes;
  the status place runs the status view every 30 seconds. The status view
  command, `node "<skill-dir>/scripts/status-view.mjs" <spec>`, prints one pass
  in every environment.

## Runtime availability

The six chain skills and the four agent steps are registered in
[`.claude-plugin/plugin.json`](../../.claude-plugin/plugin.json), so a plugin
install gets them. In local development they must also load through the Skill
tool before that install path exists, so each skill folder is symlinked into
the user-level skills directory:

```bash
ln -s "$PWD/skills/software-factory/grill-with-spec"       ~/.agents/skills/grill-with-spec
ln -s "$PWD/skills/software-factory/untangle-with-spec"    ~/.agents/skills/untangle-with-spec
ln -s "$PWD/skills/software-factory/dev-flow"              ~/.agents/skills/dev-flow
ln -s "$PWD/skills/software-factory/code-review-loop"      ~/.agents/skills/code-review-loop
ln -s "$PWD/skills/software-factory/create-pr"             ~/.agents/skills/create-pr
ln -s "$PWD/skills/software-factory/babysit-pr"            ~/.agents/skills/babysit-pr
ln -s "$PWD/skills/software-factory/handoff-step"          ~/.agents/skills/handoff-step
ln -s "$PWD/skills/software-factory/to-tickets-step"       ~/.agents/skills/to-tickets-step
ln -s "$PWD/skills/software-factory/to-spec-step"          ~/.agents/skills/to-spec-step
ln -s "$PWD/skills/software-factory/grill-with-docs-step"  ~/.agents/skills/grill-with-docs-step
```

Point the links at the shared worktree's copy — per-ticket worktrees are
deleted after merge. The links resolve as soon as the pack is on the shared
worktree's branch; re-point them at a canonical checkout when that worktree
is retired.

## Dependencies

The chain calls skills from the referenced Matt Pocock pack, installed from
skills.sh and never copied: `grill-with-docs` (`grilling` + `domain-modeling`),
`to-spec`, `to-tickets`, `handoff`, `implement-spec` (`tdd`), `code-review`,
and `pr`. The book's install command and publishing check cover the pack; see
the referenced-skills rows in the [root README](../../README.md).

`handoff`, `to-tickets`, `to-spec`, `grill-with-docs`, and `implement-spec`
are **user-invoked skills**: Claude's Skill tool refuses them when an agent
asks. The chain leaves those skills on their published channel. Four **agent
steps** in this folder (`handoff-step`, `to-tickets-step`, `to-spec-step`,
`grill-with-docs-step`) read the installed `SKILL.md` and follow it. A fresh
stage session does the same for `implement-spec` and for the chain skills
themselves, which stay user-invoked. `grilling`,
`domain-modeling`, `code-review`, `pr`, `tdd`, and `codebase-design` allow
the Skill tool, so the chain calls them directly.

What is own: the six chain skills and the four agent steps in this folder.
What is referenced: everything else the chain calls (including `untangle-codebase`
from caldoai/skills for the analysis entry only).

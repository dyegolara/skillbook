# software-factory pack

Four own chain skills that wrap the referenced Matt Pocock skill pack into one
path from a rough idea to a ready PR. Every stage is a new session on its
pinned agent and model — the pins are defaults, overridable per run (see
Configuration); the chain pauses on the maintainer only for decision-forcing
findings.

Start with `grill-with-spec` and follow the map. The chain mechanism is
recorded in
[`docs/adr/0006`](../../docs/adr/0006-chain-skills-cross-model-handoffs.md);
the pins and their defaults live in
[`scripts/env-defaults.mjs`](scripts/env-defaults.mjs).

## Chain map

```text
grill-with-spec ──► dev-flow ──► implement-spec ──► code-review-loop
      ▲                                                    │
      │             decision-forcing findings              │ normal findings
      └────────────────────── (pause) ◄────────────────────┤
                                                           └──► create-pr ──► ready PR
```

| Stage | Skill | Harness | Model pin (default) | Effort (default) |
|---|---|---|---|---|
| Grill and spec | `grill-with-spec` | Kepler (interactive) | `opencode-go/glm-5.3` | max |
| Tickets | `dev-flow` | pi (Kepler terminal) | `opencode-go/glm-5.3` | max |
| Implement | `implement-spec` (referenced) | pi (Kepler terminal) | `opencode-go/deepseek-v4.1-flash` | max |
| Review | `code-review-loop` | pi (Kepler terminal) | `opencode-go/mimo-v2.6-pro` | high |
| PR | `create-pr` | pi (Kepler terminal) | `opencode-go/muse-spark-1.3-contributor` | xhigh |

Each `Model pin`/`Effort` above is the stage's default from
[`scripts/env-defaults.mjs`](scripts/env-defaults.mjs) — the pins are no
longer fixed in code. `DEV_ENV_MODEL_<STAGE>` and `DEV_ENV_EFFORT_<STAGE>`
retune one stage per run; `DEV_ENV_AGENT_<STAGE>` switches its agent.
The harness column documents the default agent's runtime.

Routes out of `code-review-loop`:

| Finding | Next stage |
|---|---|
| Normal — the fix is obvious and derivable from the code, task or spec | `dev-flow` (fix tickets) |
| Clean — nothing on either review axis | `create-pr` |
| Decision-forcing — the fix is not obvious, or the decision is not in the code, task or spec, or it would change the project's commitments instead of satisfying them | `grill-with-spec` (re-entry), which pauses the chain on the maintainer |

## Configuration

Every pin resolves from the environment; unset variables fall back to the
defaults in [`scripts/env-defaults.mjs`](scripts/env-defaults.mjs), so an
unset environment runs the chain with today's pins. Authentication is
user-managed: log in to each provider for each agent before running the chain.
The launch helper selects the provider/model but does not transmit API keys to
Kepler or the launched agent. When the caller supplies the selected provider's
key, the Kepler terminal verifies its inherited value with a one-use HMAC
challenge before the stage runs; a mismatch closes the terminal and stops the
launch. The detached fallback removes the known provider API-key and
credential-like variables from the child environment. The repo root's
[`.env.example`](../../.env.example) lists pin variables only and remains
commented and source-safe.

| Scope | Variables | Default |
|---|---|---|
| Per-docker provider — one provider per docker and run; the CLI-launched stages resolve their provider from it | `DEV_ENV_PROVIDER` | `opencode-go` |
| Stage pins — retune one stage at a time | `DEV_ENV_MODEL_<STAGE>`, `DEV_ENV_EFFORT_<STAGE>`, `DEV_ENV_AGENT_<STAGE>` | the chain map above |

An off-list provider, effort or agent value is a hard error naming the
variable and listing the allowed values. The model is a free non-empty
string, not cross-validated against the provider, so switching
`DEV_ENV_PROVIDER` also means setting that provider's models — the shipped
per-stage models name `opencode-go` ids.

## How context travels between stages

- Each stage runs the `handoff` skill before starting the next one. The
  compacted doc goes to the OS temp directory; the next session reads it by
  pointer.
- Context never travels as conversation. The durable artifacts are the spec
  issue, the tickets (sub-issues of the spec), the ADRs, `GLOSSARY.md`, the
  untracked review report, and the git worktree the whole chain shares.
- Every stage is a new session, so no stage inherits another stage's context.
  The reviewer in particular sees only pointers, never the implementer's
  reasoning.
- An actuated grill re-entry carries the allowlisted, non-secret run-pin
  environment in its prompt. Its first launch applies that exact configuration;
  later stages and resumes preserve it without carrying credentials.
- Each launch stage runs as the stage's agent and launches through the pack
  helper from the shared worktree:
  `node "<skill-dir>/scripts/launch-stage.mjs" <stage> <spec> '<pointers>'`.
  `<skill-dir>` is the absolute directory of the loaded skill, not the shared
  worktree. Each launching skill ships its own standalone helper; the copies
  match the shared sources in `scripts/`, enforced by the pack verifier.
  The helper starts a visible `chain #<spec>: <stage>` Kepler terminal,
  injects the stage's pinned command under a retry wrapper and prints the
  terminal id. The wrapper is harness-agnostic — whatever the harness, `pi` is
  not load-bearing — and gives the pinned command 5 attempts with exponential
  backoff (a ~10-minute window). On exhaustion it leaves a loud FAILED marker
  in the terminal buffer (stage, spec, the exact resume command) and actuates
  a wake — an unread session on the task carrying that resume command. A
  launch that never executes is caught by the helper's post-injection check,
  which confirms the wrapper started after injection and recovers. The detached
  `nohup pi` fallback fires only on a connection-level failure to the terminal
  API and never after `POST /terminal/start` succeeded — a reachable API never
  silently degrades —
  and it preserves `error.message` while reporting which path it took.
  `grill-with-spec` is the one interactive stage and runs as a Kepler session.
  [ADR-0006](../../docs/adr/0006-chain-skills-cross-model-handoffs.md) is the
  canonical record of the shared chain rules and the pins they carry; this copy
  stays for self-containment.
- The local Kepler API behind the helpers — every verified endpoint of the
  terminal and agent APIs, its request/response shape, and the probe recipe
  that settles a new endpoint — is documented in
  [`docs/kepler-api.md`](docs/kepler-api.md); reach it before building a new
  chain capability on Kepler's surface.

## Where to watch a chain run

A `pi --print` stage prints nothing until it finishes, so a running chain is
watched in three places:

- **The terminal buffer.** A stage terminal stays open after the stage exits:
  its buffer holds the launch command plus the stage's final response.
- **The transcripts.** Each stage's full transcript lives in the pi session
  files under `~/.pi/agent/sessions/<worktree>`.
- **The live view.** Live progress is the artifacts — commits on the shared
  worktree and the spec's tickets — plus a status terminal
  `chain #<spec>: status`. `grill-with-spec` launches it once the spec is
  published in the Fresh start and makes sure it is alive when the chain
  resumes; the status terminal refreshes every 30 seconds.

## Runtime availability

The four chain skills and the four agent steps are registered in
[`.claude-plugin/plugin.json`](../../.claude-plugin/plugin.json), so a plugin
install gets them. In local development they must also load through the Skill
tool before that install path exists, so each skill folder is symlinked into
the user-level skills directory:

```bash
ln -s "$PWD/skills/software-factory/grill-with-spec"       ~/.agents/skills/grill-with-spec
ln -s "$PWD/skills/software-factory/dev-flow"              ~/.agents/skills/dev-flow
ln -s "$PWD/skills/software-factory/code-review-loop"      ~/.agents/skills/code-review-loop
ln -s "$PWD/skills/software-factory/create-pr"             ~/.agents/skills/create-pr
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

What is own: the four chain skills and the four agent steps in this folder.
What is referenced: everything else the chain calls.

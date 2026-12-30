# Dojo Mojo Skillbook

[![skills.sh](https://skills.sh/b/dyegolara/skillbook)](https://skills.sh/dyegolara/skillbook)

> **Note:** This repository contains agent skills in the standard [Agent Skills](https://agentskills.io) format — a folder per skill with a `SKILL.md` of instructions, scripts and resources an agent loads dynamically for specialized tasks. Skills are self-contained, composable, and model-agnostic.

## Agent skills

### Issue tracker

Issues are tracked on GitHub Issues. See `docs/agents/issue-tracker.md`.

### Domain docs

Single-context layout. See `docs/agents/domain.md` and `docs/adr/`.

### Own skills

| Skill | Category | What it does |
|---|---|---|
| `copilot-review-smart` | engineering | Smart Copilot PR-review watchdog: reads review state + full comment transcript, checks merge conflicts first, and lets an LLM decide (rebase / review / fix / notify / wait) instead of pinging `@copilot code review` on a loop. Multi-repo. |
| `software-factory` pack | software-factory | Six chain skills — `grill-with-spec`, `untangle-with-spec`, `dev-flow`, `code-review-loop`, `create-pr`, `babysit-pr` — wrapping the referenced Matt Pocock pack into one path from idea or codebase analysis to a PR that stays mergeable until it merges. Entry points: `grill-with-spec` and `untangle-with-spec`. See `skills/software-factory/README.md`. |

### Ported skills

pstack is copied in under `skills/pstack/` and adapted to be harness-agnostic;
this repo is its canonical source. The port, its provenance, and its runtime
rules are described in `skills/pstack/README.md`, `docs/adr/0003`, and
`docs/adr/0004`. `poteto-mode` is the entry point; it routes to its 23 nested
playbooks and the standalone skills (23 principles plus 23 standalone skills,
47 skills in all).

### Referenced skills (published channels)

| Skill | Source | Category | What it does |
|---|---|---|---|
| `lnurl-auth` | `dyegolara/lnurl-auth-agents` (npm) | auth | LNURL-auth (LUD-04) signer — Sign in with Lightning for LLM agents. |
| `nostr-auth` | `dyegolara/nostr-auth-agents` (npm) | auth | Nostr sign-in (NIP-07) for LLM coding agents — no wallet, no extension. |
| Matt Pocock pack | `mattpocock/skills` (skills.sh) | software-factory | Matt Pocock's spec-driven engineering pack — grilling, domain modeling, to-spec, to-tickets, implement-spec, code-review, tdd, pr, handoff, and more. The `software-factory` chain's referenced skill. |
| `untangle-codebase` | `caldoai/skills` (skills.sh) | software-factory | Structural codebase analysis skill consumed by `untangle-with-spec` (steps 1–3 only). Installed from skills.sh, never copied into this repo. |

## Commands

| Command | What it checks |
|---|---|
| `npm run verify` | All of the below, in order. |
| `npm run verify:contract` | The `DEV_ENV` contract artifact: `contracts/dev-env.contract.json` must be the generator's output for the source it records. `scripts/emit-dev-env-contract.mjs` imports `env-defaults.mjs` and `agent-commands.mjs`, regenerates in memory and deep-compares every artifact value (a hand edit fails), and verifies every `source.files` digest against today's definition files (a missing or invalid entry fails); it also verifies `source.sha256` against `env-defaults.mjs`, and that the recorded commit is a full 40-hex SHA and carries the same pins bytes when that commit object is available locally (a present commit with different pins bytes fails). After a squash merge the pointer may name a branch commit that is still in the checkout but is not `git log -1` on the pins file, or a commit whose object is gone; when the check is clean either way, emit leaves the artifact unchanged instead of restamping. Offline; `npm run contract:emit` regenerates the artifact when the check is not clean. |
| `npm run verify:publishing` | Every referenced skill resolves on its published channel (network). |
| `npm run verify:upstream` | Upstream drift against the pstack pin (network). Fails on drift or an unreadable upstream; `npm run verify` runs it with `--report-only`, which never fails the gate, including on an unreadable upstream. |
| `npm run verify:pstack` | The pstack pack contract: frontmatter, cross-references, plugin registration, provenance, no required client couplings, Node smoke of the tooling. Offline except the tooling smoke, which may install tooling dependencies on first run (`npm run verify:pstack -- --skip-smoke` skips it). |
| `npm run verify:software-factory` | The software-factory pack contract: the five chain skills' frontmatter pins against `env-defaults.mjs`'s `DEFAULTS` table (read as source text, never literals), ADR-0006's documented pin rows (all six stages, including the frontmatter-less implement-spec) cross-checked against that same table in the ADR's own spellings, plugin registration, the pack README's existence and its chain-map pin rows (all six stages' model and effort) cross-checked against that same table, the book's table rows, the Matt Pocock dependency references, the pack helpers (`launch-stage.mjs` referenced by every stage launch with the exact `<stage> <spec> '<pointers>'` arity, `open-grill-session.mjs` by code-review-loop's and babysit-pr's decision-forcing routes, `pr-status.mjs` for the signal check, `open-wake-session.mjs`, `stage-ending.mjs` for the stage ending record, and `stage-done.mjs` for the last stage's done command — all packaged byte-identically to their shared sources, with `host-registry.mjs` and `host-tmux.mjs` packaged in every skill and `env-defaults.mjs` and `agent-commands.mjs` packaged byte-identically wherever the launch helper is, and the launch, grill and wake helpers going through the host contract — the launch and wake helpers importing the moved roster names from `agent-commands.mjs` directly, the grill helper selecting its multiplexer host through the registry and delegating to the host contract with no multiplexer host module named directly, the adapter table for the multiplexer host and grill pin resolved in the Kepler multiplexer host module, and the helpers carrying no literal pin or adapter tables), the command builder going through the resolved slot Agent's `AGENT_COMMANDS` row, the `pi` row still emitting the explicit `--provider/--model/--thinking` flags, the `grok-build` row launching the unified `grok` binary with `-p`, no row carrying a trust or approval flag, and the multiplexer host's grill pin resolving its adapter from the first filled slot's Agent, the explicit `--model` on spawn snippets checked separately from launch snippets, and the byte-identical `## Handoff rules` blocks closing `dev-flow`, `code-review-loop`, `babysit-pr` and `create-pr`, and the running-conversation flow in every stage that opens a next stage (the stage states the flow and does not regress to listing the worktree's conversations, taking the first of them, or stopping because a neighbor has nothing attached — in any spelling, while the stages' own prescriptive negations stay allowed — or naming the new place as a session, a terminal, or a tab), the environment guide and identical `## Where you run` section in every stage skill, the multiplexer-name leak check (multiplexer host names only in multiplexer host modules, the registry, the guide and multiplexer host notes, tests and historical records; the no-multiplexer host module filename also rejected in a helper, a stage skill, the pack README or GLOSSARY outside its module, the registry, the guide and the tests, without scanning the bare word "none"), and the guide's permissions table and Claude Code settings matching `permissions.mjs`, the stage endings check: every launched stage skill (`dev-flow`, `code-review-loop`, `create-pr`, `babysit-pr`) carries the same `## Endings` section naming the only endings (launching the next stage through the pack helper, opening the decision-forcing pause on the person, or last stage only declaring done through the stage-done command) with the rules that a question in the final message is not an ending and the stage never ends its turn while a sub-agent is running, every implement-spec launch prompt carries the same endings rules, and the last stage (`babysit-pr`) calls the stage-done command, while the interactive entry stages (`grill-with-spec`, `untangle-with-spec`) stay outside this contract, plus `verifyAgentSteps` on the four agent steps and their chain call sites (outside the five-stage fixture). Offline. |
| `npm test` | This repo's script and skill suites, then the ported tooling suite. The mux integration suite is separate. |
| `npm run test:integration` | The chain's place operations and flows on hc, Kepler, tmux, and no multiplexer host, with a stub agent and no model call. `MUX_HOSTS` picks a subset (`hc`, `kepler`, `tmux`, `none`). hc and Kepler run on the fakes unless `KEPLER_SERVER_ROOT` or `HC_LAB_BIN` is set, then on a throwaway real multiplexer host (ADR-0029); tmux runs as the real program on a throwaway socket and skips with a note when the binary is missing. At the same time as the suite, as far as the cores allow (`node --test` sets how many files run at once from the core count, so on one or two cores the two run one after the other), `temp-cleanup.test.mjs` checks that nothing is left in the temp directory, and no process under it, by the mux suite (passing, failing, or interrupted) or by a passing run of `harness.test.mjs`, the `launch-stage`, `host-place`, `host-hc` and `host-tmux` script suites, and the fake fixture (`harness/run_fixture.mjs`). |
| `npm run smoke:grok -- '<prompt>'` | One real `grok` launch, by hand only (ADR-0027). It spends a model request and needs `DEV_ENV_MODEL_DEV_FLOW` set to an `xai/` model. The real launch is not in `npm test` or CI; `npm test` runs the script only with a missing or stub `grok`. |
| `npm run test:pstack` | The ported tooling's upstream `bun:test` suite (Bun is a dev dependency). |
| `npm run typecheck:pstack` | TypeScript over the ported tooling (`verbatimModuleSyntax`, `erasableSyntaxOnly`). |

## Conventions

- Authored scripts inside skill folders are plain ESM JavaScript (`.mjs`), run
  directly by Node (ADR-0002). Ported tooling keeps its upstream TypeScript and
  runs on Node >= 22.18 via type stripping (ADR-0004).
- Do not commit `node_modules/`; the ported tooling installs its own
  dependencies on first use.
- When porting or adapting skills, keep upstream names and record provenance in
  `skills/pstack/_upstream/upstream-manifest.json`.

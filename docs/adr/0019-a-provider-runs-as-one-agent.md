# ADR 0019: A provider runs as one agent

**Status**: Accepted

**Context**: Each stage resolved its own agent. Grill defaulted to `opencode` and the four launch stages defaulted to `pi`, both against `opencode-go`. A provider had no single program. The dashboard stores three provider slots per dev-server and does not send `DEV_ENV_AGENT_*`.

**Decision**: The definition binds one agent to each provider. Every stage that runs a provider uses that agent. A set `DEV_ENV_AGENT_<STAGE>` is ignored. No Agent row carries a workspace-trust or approval flag.

| Provider | Agent |
| --- | --- |
| `openrouter` | `pi` |
| `opencode-go` | `opencode` |
| `openai` | `codex` |
| `xai` | `grok-build` |
| `anthropic` | `claude-code` |
| `copilot` | `copilot` |
| `nousresearch/portal` | `hermes` |

`grok-build` launches the `grok` binary on the unified 2.x line (ADR-0017). `hermes` is pointed at Nous Portal with `--provider nous`; the Provider id stays `nousresearch/portal`, the one the dashboard stores. `cursor-cli` is not an agent. The contract publishes this map and the slot variable names. Those names are the ones the dashboard stores (its ADR-0011): `DEV_ENV_PROVIDER`, `DEV_ENV_PROVIDER_FALLBACK_1`, `DEV_ENV_PROVIDER_FALLBACK_2`. The definition's `PROVIDER_SLOTS` table in `skills/software-factory/scripts/env-defaults.mjs` is the one source of those names. The Provider slot keeps `DEV_ENV_MODEL_<STAGE>` and `DEV_ENV_EFFORT_<STAGE>`. Fallback 1 uses `DEV_ENV_MODEL_FALLBACK_1_<STAGE>` and `DEV_ENV_EFFORT_FALLBACK_1_<STAGE>`. Fallback 2 uses the same pattern with `FALLBACK_2`. An empty slot omits its provider variable and every model and effort variable. A filled slot launches even when its model or effort variable is absent: the command passes no model and no effort, so the program uses its own defaults. The per-stage defaults are not substituted.

An order with no filled slot does not launch and names the missing provider. There is no default provider. A model id that arrives with another provider's prefix does not start that slot: the error names the model id and the provider, and the chain tries the next filled slot. The last slot stops the launch with that error. A slot that omits the model variable still launches, and the program uses its own default model. A slot that omits the effort variable still launches, and the command passes no effort. A slot that sets its effort variable on an Agent with no effort surface also launches, and the command drops that effort deliberately: the Agent runs at its own default effort. `hermes` is that Agent today. Recorded 2026-12-09, maintainer decision at the second pause (review finding Spec 3): the drop is a recorded exception, not a slot failure and not a silent loss — the row comment and the test that pins the drop are the code-side record, and the contract does not publish which Agents have an effort surface, so an effort saved on such a slot simply does not apply (deliberately left open). The launch does not fill either gap from the old per-stage defaults. The wake opens on the agent of the slot the stage was on (ADR-0016).

Amended 2026-12-24 (spec #426): a Stage can resolve its own Provider order. `resolveProviderSlots` reads, per position, that stage's `DEV_ENV_PROVIDER_<STAGE>`, `DEV_ENV_PROVIDER_FALLBACK_1_<STAGE>` and `DEV_ENV_PROVIDER_FALLBACK_2_<STAGE>`, derived from the `PROVIDER_SLOTS` table through `stageProviderVarName` in `skills/software-factory/scripts/env-defaults.mjs`. When a stage sets at least one of its three, only those three count for that stage and an unset position is an empty slot; when it sets none, the general `DEV_ENV_PROVIDER*` variables apply as above. An off-list per-stage Provider is refused naming the variable that was read. The Provider still binds its one Agent through `PROVIDER_AGENTS`; the per-stage names travel in `RUN_PIN_ENV_NAMES` and the resume command. The published contract keeps its shape and `contractVersion`; only its source hashes change.

A provider usage limit or exhausted balance is not a crash. The retry wrapper reads limit output through the per-Agent pattern table in `usage-limit.mjs` (spec #367 decision 3). On that signal from an attempt that exits non-zero, at any point of the run, it steps to the next filled Provider slot and re-runs the stage with the same pointers. When no later slot is filled, it waits until a parsed reset time plus two minutes — capped at six hours — or, when no reset parses, thirty minutes between retries up to the same cap, printing `WAITING: chain #<spec> <stage> on <provider> usage limit until <UTC time>`. A reset whose two minutes have also passed is retried after one second; hit again after a wait, it counts as no reset (#422). Non-limit failures keep today's first-minute slot step and five-attempt give-up (ADR-0020). An attempt that exits 0 is a success and its output is not read for a limit (#421).

Amended 2026-12-30, spec #492 (ADR-0033): the exit-0 sentence above is amended for a launched stage. A launched stage that exits 0 succeeds only when its attempt left its stage ending record; an attempt that exits 0 without the record ended without a handoff and is not a success. The output is still never read for the decision. The earlier sentence stays as the history of the earlier rule.

**Consequences**: Every Stage on a Provider runs that Provider's one program. A dev-server that puts two Stages on one Provider uses one account for both, and a stage assignment is a model and an effort, not a program. `DEV_ENV_AGENT_<STAGE>` picks nothing: a set value is ignored without an error, so a dev-server that still sets it silently runs the Provider's Agent instead. The contract publishes the Provider-to-Agent map and the slot variable names at version 2. That version is the breaking edge the dashboard reads, because `defaultProvider` is gone and the Agent roster changed. The grill and the wake open on that same program. A Provider whose Agent has no Kepler adapter stops the grill and the wake before a session exists; `hermes` is that Agent.

## Considered options

- Keep a per-stage agent pin. Rejected. The dashboard no longer sends it, and two stages on one provider would still be two programs.
- Fill an empty order with `opencode-go`. Rejected. Each dev-server chooses its own slots.
- Bind `opencode-go` to `pi` so the launch stages stay on `pi`. Rejected. `opencode-go` runs as `opencode`.
- Keep `cursor-cli` beside `grok`. Rejected. Both are Grok Build (ADR-0017).
- Skip a slot whose model variable is absent, or fill a missing effort from the stage default. Rejected. The program starts on its own default model, and a missing effort is omitted.
- Fail the slot whose present effort cannot ride its Agent's command, like a crossed model id, and step. Rejected 2026-12-09, the second pause: the maintainer kept the launch running — an effort choice on a no-effort-surface Agent is tolerated and recorded, not fatal.
- Invent an effort flag for `hermes`. Rejected. Its docs list no effort flag, the binary was not installed to verify one, and the no-invention logic that rejected its API key (story 34) applies to its command shape.

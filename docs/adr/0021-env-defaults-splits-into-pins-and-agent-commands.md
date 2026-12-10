# ADR 0021: env-defaults splits into pin resolution and agent commands

**Status**: Accepted

**Context**: `skills/software-factory/scripts/env-defaults.mjs` grew 370 → 547 lines in the #257 wave (8 commits), crossing ADR-0002's ~500-line threshold under a total-lines reading. The review at `9e692e1` (report `.scratch/software-factory/review-257-9e692e1.md`, Standards 1) classified the crossing decision-forcing: ADR-0002's literal remedy — extraction into its own npm package — collides with the criterion that chose the format, agent portability, the tension already diagnosed in #166; much of the growth is data tables (`AGENT_COMMANDS`, `PROVIDER_SLOTS`, `PROVIDER_AGENTS`) rather than "real logic", so the breach is arguable (227 of the 547 lines are comments and 30 blank; 173 of the 291 code lines sit inside the literal tables, 118 outside them); and tracking as diagnosis-only is the disposition `launch-stage.mjs` already carries in #166.

**Decision**: Recorded 2026-12-09, maintainer decision at the third pause on spec #257. The definition splits in place into two modules, each with one task.

- `env-defaults.mjs` keeps the pin definition and its resolution: `PROVIDERS`, `PROVIDER_AGENTS`, `PROVIDER_SLOTS`, `EFFORTS`, `DEFAULTS`, `LAUNCH_STAGES`, `PROVIDER_KEY_VARS`, `PROVIDER_KEY_ALIASES`, the key-name helpers, and the resolvers (`resolveValue`, `stageDefaults`, `stageKey`, `providerAgent`, `slotVariableName`, `modelBelongsToProvider`, `resolveProviderSlots`, `STAGE_FIELDS`, `resolveStageField`, `resolveModel`, `resolveEffort`). ~342 lines.
- `agent-commands.mjs` takes the agent launch table: `AGENTS`, `AGENT_COMMANDS`, `MODEL_ID_FORMATS`, `buildAgentCommand`, `flag` and `isAbsent`. ~205 lines.
- `agent-commands.mjs` joins the packaged byte-identical set (`PACKAGED_HELPERS` in `scripts/verify-software-factory.mjs`): packaged wherever `launch-stage.mjs` and `env-defaults.mjs` already go — `code-review-loop`, `dev-flow` and `grill-with-spec` script dirs, beside the shared source.
- `launch-stage.mjs`, `open-wake-session.mjs`, `scripts/emit-dev-env-contract.mjs` and the tests import `agent-commands.mjs` directly. `open-grill-session.mjs` resolves its adapter through the launch helper's `keplerAdapterId` check with the slot's Agent, so it no longer imports `agent-commands.mjs` after #276/#278. `env-defaults.mjs` does not re-export its names — a re-export would be the Middle Man shape the same review's Standards 5 removes.
- The contract's `source` record lists both definition files in `source.files`, each with its digest — `env-defaults.mjs` first, then `agent-commands.mjs`; `source.path`, `source.sha256` and `source.commit` remain the pins file's pointer (ADR-0010).
- The split rides to the implementation wave as a fix ticket; this ADR is written at the pause and committed by that ticket.

**Consequences**: Each module stays under the ~500-line threshold under every counting reading, total lines included, and ADR-0008's per-script-or-module rule applies to each. The two growth directions no longer inflate one file: adding an Agent extends `agent-commands.mjs`; adding a slot, a stage or a key extends `env-defaults.mjs`. The packaged copy set gains one file in each of the three launching skill folders, and the copy check, the verifier's import checks and the AGENTS.md `verify:software-factory` row extend to it. The contract's source record covers both modules after #275's split, so adding an Agent changes the recorded `agent-commands.mjs` digest as well as the artifact body. This decision does not settle how ADR-0002's "real logic" counts data tables and comments: the split resolves this file without deciding that letter, and a future file that crosses re-litigates it then.

## Considered options

- Extract `env-defaults.mjs` into its own npm package, ADR-0002's literal remedy. Rejected. It spends the portability criterion that chose plain ESM (the tension diagnosed in #166) and adds an install step to a file every chain stage imports.
- Read the data tables out of the threshold — "real logic" excludes tables, so 118 logic lines are no breach. Rejected 2026-12-09, the third pause. The maintainer chose a small file that does not depend on how the counting letter is read.
- Track as diagnosis-only, the disposition `launch-stage.mjs` carries in #166. Rejected. It accumulates tracked debt for a file the split makes small.
- Move every literal table out into a tables module. Rejected. It fragments the pin definition from its own tables; the cohesive seam is the agent launch table with its formats and its builder.
- Keep growing in place past the threshold. Rejected. The file feeds every launch, and the wave that grew it crossed the line ADR-0008 measures per script or module.

# 0010 — The `DEV_ENV_*` contract ships as generated JSON

**Status**: Accepted

**Context**: The dashboard consumes this repo's chain pins — providers, efforts, agents, defaults, provider key variables — to validate what a settings surface may save. It cannot import this repo's ESM at runtime: the two run in separate containers and separate repos. Copying the literal lists by hand is what produced the `OPENCODE_GO_API_KEY` drift, where a variable name existed in two places and only one of them was real.

**Decision**: `scripts/emit-dev-env-contract.mjs` generates `contracts/dev-env.contract.json` from the definition modules: `env-defaults.mjs` (the pins) and `agent-commands.mjs` (the Agent launch table and its emission). The artifact records `source` as the repo and `source.files`: every definition file, in fixed order — `skills/software-factory/scripts/env-defaults.mjs` first, then `skills/software-factory/scripts/agent-commands.mjs` — each with the SHA-256 of its bytes. `source.path`, `source.sha256` and `source.commit` remain the pins file's record: the last commit that touched `env-defaults.mjs`, the commit that introduced those bytes, not `HEAD` at generation time. `source.repo` is read from the `repository` field in `package.json`. The check verifies `source.commit` when that object is available, and always verifies every `source.files` digest against today's bytes. `source.sha256` remains the pins file's reference after a squash merge, when the recorded commit object may be gone.

Amended 2026-11-12, ticket #190. This record supersedes the commitment to pin the artifact where it is consumed and to fail CI when a pinned copy disagrees with this repo. `docs/adr/0012-contract-ships-definitions-dashboard-owns-values.md` replaces that commitment.

**Consequences**: Regeneration on the same history rewrites nothing. A consumer can say which contract it validated against from the recorded `source`, and which definition bytes it was generated from from `source.files`. The check verifies `source.commit` when the object is available and every `source.files` digest against today's bytes; a missing or invalid `files` entry is a problem. Adding an Agent changes `agent-commands.mjs`, so regeneration and the check see the new digest instead of leaving the record intact. `source.sha256` is the pins file's reference that survives a squash merge. `source.repo` comes from `package.json`. A fork checkout passes the check. Emit fails when `env-defaults.mjs` has no commit or a definition file is missing. Emit fails when the `repository` field is missing or malformed. The pin-and-check commitment is retired. ADR-0012 replaces it.

## Considered Options

Consumers importing `env-defaults.mjs` directly (impossible across repo boundaries); each consumer keeping its own copy of the lists (silent drift, already burned us); reading the contract at runtime from a dev-server's installed skillbook (couples a UI to whatever version each dev-server happens to carry).

# ADR 0016: The wake opens on the stage's agent

**Status**: Accepted

**Context**: ADR-0006 says the wake creates an opencode session and pins no model or effort. `createLabeledSession` defaults its adapter to opencode, and the wake is the caller that uses that default. A stage whose agent is pi or cursor-cli can then fail and open OpenCode. On 2026-12-07 the dev-flow stage for spec 61 ran as pi against an empty OpenCode Go account, and the wake opened OpenCode.

**Decision**: The wake opens on the exhausted stage's agent. That agent is `DEV_ENV_AGENT_<STAGE>`, or the default in `env-defaults.mjs` when the variable is unset. The four launch stages default to pi. The wake sends no model and no effort. The account of that agent supplies the model. The parent session keeps its own agent. `createLabeledSession` has no opencode default. The wake resolves the agent the same way the launch command does, from `env-defaults.mjs` plus `DEV_ENV_AGENT_<STAGE>`, and passes that adapter in. Skill text that calls a launch a pi session, or calls the wake or the grill an opencode session, names the stage's agent.

**Considered options**:

- Leave the wake on opencode. Rejected. The failure notice then runs in a different program from the stage.
- Copy the parent session's agent when `DEV_ENV_AGENT_<STAGE>` is unset. Rejected. The stage's agent is its pin. An unset pin stays on the table default.
- Give the wake the stage's model and effort. Rejected. The wake is a notice. Those pins would send the notice through the account that just failed the stage.

**Consequences**: ADR-0006's wake sentence is amended by this decision. The grill still resolves its own agent. The glossary entries **Agent** and **Wake** record the same terms. Tests of the wake and of `createLabeledSession` cover the adapter the stage resolved. The packaged copies of the launch scripts stay identical.

Amended 2026-12-08, after the review of `9d1de83`: the historical sentence in ADR-0006 stays. It is edited so that it cites this ADR as the current rule for the wake's agent. The 2026-12-07 amendment stays. Neither sentence is deleted. The extra spaces before "It pins" are a typo, not a second rule. The edited historical sentence reads: «It creates an opencode session on the task (ADR-0016 is the current rule for the wake's agent), labels it `chain #<spec>: wake — <stage>` (spec and stage are explicit arguments, never parsed from another label), and sends the wake prompt» — the wake-prompt and pinning sentences that follow are unchanged.

Amended 2026-12-08, with ADR-0019: the wake still opens on the program the stage was running, and it still sends no model and no effort. That program is the Agent of the Provider slot the stage was on when it gave up. `DEV_ENV_AGENT_<STAGE>` is not read. The sentences above stay as the history of the earlier rule.

Amended 2026-12-19, spec #367: on the hc multiplexer host,
`open-wake-session.mjs` starts the giving-up slot's Agent interactively with
the wake prompt on the argv (never print mode with an empty prompt), so the
notice stays open in Herdr. The Kepler multiplexer host keeps the session API
path above. The hc grill conversation starts the first filled Provider slot's
Agent interactively with that slot's grill model and effort when present
(`open-grill-session.mjs` via `host-hc.mjs`).

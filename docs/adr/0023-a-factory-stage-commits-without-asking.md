# ADR 0023: A factory stage commits without asking

**Status**: Accepted

**Context**: The implement stage stopped to ask permission before committing on the integration branch the conversation was already on. A headless stage hangs on that wait: its terminal keeps running and the chain stops without anyone being told. Commit `3880140` answered by writing the policy into the #281 delivery's records — the `GLOSSARY.md` Chain entry, a paragraph inside ADR-0022's Decision, the three stage instructions, and two required phrases in `scripts/verify-software-factory.mjs` — but no spec asked for it: spec #281 and tickets #282/#283 say nothing about commits, and the spec bounds its own delivery. The two-axis review of `dbb637d` routed it as decision-forcing: ratifying or reverting changes the glossary and the decision record, so an implementer must not guess. The maintainer settled it on the chain's re-entry, recorded as comments on issue #281: ratify as its own decision, recorded here.

**Decision**: When a stage commits, the commits land on the integration branch the conversation is already on. The stage does not stop to ask permission to commit. A harness rule that waits for a person before committing does not apply inside a factory stage. Stopping there is the same failure as stopping before the next assistant starts: this conversation was asked to carry the work through.

**Considered options**:

- Revert the policy from #281's delivery. Rejected. The operational failure is real: a headless stage that waits for a person hangs the chain, and the revert reintroduces it.
- Keep the paragraph inside ADR-0022. Rejected. That record holds the running-conversation decision; two decisions in one record leaves neither addressable.
- Ratify with its own decision record. Chosen. The behavior is already live on `main`; this record makes it a first-class decision instead of unrequested scope creep.

**Consequences**: The `GLOSSARY.md` Chain entry keeps the commit sentences as part of the chain's vocabulary, and the five stage instructions keep them with the verifier phrases. ADR-0022 returns to its own subject; the paragraph commit `3880140` placed there moves here. The settlement left the exact wording of the re-attributed citation lines as an open gap for the implementer's in-ticket call; this delivery (#312) fills it: the opening-flow bullet closes with [ADR-0022](0022-the-running-conversation-starts-the-next-assistant.md), and a separate commit-policy bullet closes with this ADR, keeping the four byte-identical `## Handoff rules` blocks and their fixture in `scripts/verify-software-factory.test.mjs` in sync. It bumps `VERSION` at patch level with a `CHANGELOG.md` section — the maintainer's conscious call over the review's minor suggestion — riding version 2.2.2 over `main`'s 2.2.1 at delivery time. Open gap: this policy's own spec, which the maintainer opens post-hoc (a chain re-entry writes comments, not specs).

# ADR 0024: Reuse one reviewer conversation across code-review-loop rounds

**Status**: Accepted

**Context**: Spec #346 (ponytail chain) settled that every `code-review-loop` round
today starts a reviewer with no memory of earlier rounds. The reviewer re-litigates
closed findings and raises new nitpicks, so the loop takes extra rounds.
ADR-0022 requires every factory stage to open the next assistant in a new place
that has not seen the prior conversation. That rule fits routes between stages;
the review stage is different because the coordinator must remember its own
ledger while still running fresh Standards and Spec axis sub-agents each round.

**Decision**: The first `code-review-loop` round for a spec on an integration
branch starts the reviewer conversation as the stage does today. A later round
for the same spec and the same integration branch is delivered into that
conversation through the `host-hc.mjs` and `host-kepler.mjs` adapters: reuse the
existing place labeled `chain #<spec>: code-review-loop` on the worktree and inject
a fresh launch script instead of `POST /terminal/start` or `hc run`. When no
multiplexer is hosting the conversation, `host-none.mjs` keeps today's behaviour
and starts a new conversation each launch.

The persistent conversation is the coordinator only. The axis sub-agents start
fresh every round. The coordinator dedupes their findings against its ledger,
checks that earlier findings are fixed, and does not re-raise findings it closed
or ones the maintainer decided. Each round's `.scratch/software-factory/review-*.md`
report lists open, fixed, and dropped findings from every earlier round. When the
reviewer conversation is gone, the next round starts a fresh coordinator that
reads the earlier reports and says so.

**Review convergence** (spec #367, decision 5): Round 1 reviews the whole branch
diff against the merge-base. From round 2, the coordinator checks each open
finding from the previous report and reviews only the delta since the **last
reviewed HEAD** recorded there. A new finding in code outside that delta is a
**follow-up**: filed as its own issue labelled `follow-up`, not a fix ticket,
unless it is a correctness, security, or data-loss defect, which still routes
as a normal finding. There is no round cap. When the same finding stays open
for three consecutive rounds with no branch progress, the stage stops and
reports the stall.

Routes from `code-review-loop` to `dev-flow`, `create-pr`, and `grill-with-spec`
still open a new conversation. Every other stage still opens a new conversation.
Reviewer reuse on hc and Kepler, and decision-forcing grill delivery into a
live Agent grill on hc (spec #367 decision 2, ADR-0025), are the exceptions to
ADR-0022.

**Considered options**:

- Keep ADR-0022 literally and persist state only in review reports. Rejected.
  Without a persistent coordinator the ledger lives only in files the model may
  not re-read reliably each round.
- Reuse the implementer's conversation for review. Rejected. The reviewer must
  stay independent of implementer reasoning.
- Reuse every stage's conversation across rounds. Rejected. Only the review
  coordinator needs cross-round memory; other stages stay fresh.

**Consequences**: The pack README, the stage skills, and the shared `## Handoff
rules` block record the exception. `scripts/verify-software-factory.mjs` accepts
the review-stage reuse prose and still fails forbidden running-conversation
regressions. The launch helpers implement reuse in `host-kepler.mjs` and
`host-hc.mjs` only for `code-review-loop`.
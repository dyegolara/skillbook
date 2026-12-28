# ADR 0031: untangle-with-spec as the second chain entry

**Status**: Accepted

**Context**: After many changes a repo needs a structural refactor.
`untangle-codebase` finds structural problems and fixes, but it edits the
whole codebase in one conversation with no spec, tickets, or independent
review. The software-factory chain has those pieces, but `grill-with-spec` only
starts from an idea, not from a codebase analysis.

**Decision**:

- Add `untangle-with-spec` as a second interactive chain entry beside
  `grill-with-spec`. Both hand off to the same tail:
  `dev-flow → implement-spec → code-review-loop → …`.
- Reuse the **GRILL** stage model and effort pins. There is no new stage key
  and no new `DEV_ENV_*` variable or contract change.
- Publish an **Untangle map** issue (never `ready-for-agent`) and ship **one
  Block per PR**: each Block is a spec sub-issue of the map; the chain does not
  start the next Block automatically.
- The skill follows installed `untangle-codebase` steps 1–3 only and stops
  before step 4; nothing is copied from caldoai/skills into this repo.
- Decision-forcing review findings still re-enter through `grill-with-spec`;
  `untangle-with-spec` has no re-entry route of its own.

**Consequences**:

- The pack gains a sixth chain skill, referenced `untangle-codebase` on
  skills.sh, and verifier checks for the stop-before-step-4 rule.
- Maintainers choose the entry: idea (`grill-with-spec`) or analysis
  (`untangle-with-spec`).
- Large refactors span multiple PRs with an explicit map instead of one
  monolithic agent session.
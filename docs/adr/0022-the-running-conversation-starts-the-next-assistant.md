# ADR 0022: The running conversation starts the next assistant

**Status**: Accepted

**Context**: On 2026-12-08, standalone `/dev-flow` for dev-server spec #136 published tickets and wrote the handoff, then stopped before the next stage started. The stage instructions told the agent to list conversations on the worktree; a neighbor with no piece of work attached made the lookup look empty, so the run stopped without telling this conversation (issue #256). dev-server [ADR-0017](https://github.com/dyegolara/dev-server/blob/main/docs/adr/0017-the-open-conversation-carries-the-work.md) already says the conversation that is open carries the work; kepler-server, hc, and Rex are optional multiplexers, and none of them is the default.

**Decision**: The conversation that was asked starts the next assistant from the provider order this server already has saved. A multiplexer does not have to be present, and another conversation in the same folder does not stop the start. The stage instructions do not list conversations in the folder, take the first of them, or stop because a neighbor has nothing attached.

When a stage commits, the commits land on the integration branch the conversation is already on. The stage does not stop to ask permission to commit. A harness rule that waits for a person before committing does not apply inside a factory stage. Stopping there is the same failure as stopping before the next assistant starts: this conversation was asked to carry the work through.

The next assistant starts in a new place that has not seen this conversation. This conversation stays to say whether that start happened. Every step of the factory does this, with a multiplexer or without one. If the new place cannot be opened, this conversation says so and stops. It does not try another assistant. If the place opens and the assistant does not get as far as starting, this conversation tries the next assistant in the saved order, each attempt in a new place that has not seen this one. When the order runs out, it says so and stops. An order with no filled slot already fails before a program starts; that failure is said here too.

kepler-server, hc, and Rex fill the same role, and one of them is in use at a time. Skillbook does not name the place each one opens. That naming belongs to dev-server. The flow here is only this: the conversation already working opens a new place in whatever is hosting it, and starts the assistant from the saved order there. A place a person opens with no assistant is not a factory phase. Amended 2026-12-16 (spec #288): create-pr opens babysit-pr, the per-PR stage that keeps the ready PR mergeable until it merges; create-pr no longer ends the chain at the ready PR. The new place receives pointers only — the spec, the tickets, and the handoff doc — not this conversation's memory. The Provider-to-Agent pairing and the first-minute signal inside the existing launch wrapper stay as they are (spec #257, ADR-0020).

**Considered options**:

- Ask a multiplexer to name which conversation may continue, and stop when a neighbor has nothing attached. Rejected. That caused the December stop and contradicts dev-server ADR-0017.
- Require hc or Rex when Kepler is absent. Rejected. The factory is multiplexer-agnostic.
- Retry another assistant when the new place cannot be opened. Rejected. There is nowhere to put the program until the place exists.

**Consequences**: The Chain glossary and every stage that opens a next stage state this flow (spec #281). The software-factory verifier reads those instructions as the regression seam. Open gap, left to dev-server: the command a host uses to open the new place, and the signal a host uses for "the assistant did not get as far as starting" when that host is not the existing launch wrapper.
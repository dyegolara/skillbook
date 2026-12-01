# ADR 0014: Agent steps read the referenced skill

**Status**: Accepted

**Context**: A chain stage on Claude asks the skill tool to run referenced skills such as `handoff`, `to-tickets`, `to-spec`, `grill-with-docs`, and `implement-spec`. Those skills are user-invoked. Claude refuses the call, and the stage stops. The same refusal hits the chain's own stages when a fresh session is told to load one through the skill tool.

**Decision**: A chain stage that must run a user-invoked referenced skill names an agent step. The agent step is an own skill the stage may invoke. Its body tells the agent to read that referenced skill's installed file and follow it, applying whatever change the caller stated. The referenced skill stays on its published channel and remains the procedure.

A fresh session that must run a user-invoked stage, including `implement-spec`, is handed the installed file in its prompt. That prompt is not an agent step. The chain's own stages stay user-invoked.

Referenced skills a person does not have to start (`grilling`, `domain-modeling`, `code-review`, `pr`, `tdd`, `codebase-design`) stay direct skill-tool calls. `grill-with-docs` is user-invoked, so it has an agent step. The file that step reads still calls `grilling` and `domain-modeling` directly.

**Considered options**:

- Copy each referenced skill into an own skill that drops the user-invoked flag. Rejected. A referenced skill is never copied, and the copy would drift from the published channel.
- Have the agent step call the skill tool on the referenced skill. Rejected. The refusal is on that skill, so the inner call fails the same way.

**Consequences**: The pack gains one agent step per user-invoked referenced skill a loaded stage must reach: `handoff`, `to-tickets`, `to-spec`, and `grill-with-docs`. The pack contract keeps those steps invocable by an agent and keeps the chain from asking the skill tool for the user-invoked names. A missing install stops the agent step and tells the person to install the Matt Pocock pack. Whether a live Claude session follows the file as reliably as a skill-tool call is unproven here.

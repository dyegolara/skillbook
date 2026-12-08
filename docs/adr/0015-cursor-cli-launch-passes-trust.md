# ADR 0015: The cursor-cli launch passes --trust

**Status**: Accepted

**Context**: Spec #233 covers agent steps for user-invoked skills. It does not mention the stage launch command. The prototype on this branch adds `--trust` to the `cursor-cli` row of `AGENT_COMMANDS`. `agent --help` documents that flag as trusting the workspace without prompting, and defaults it to false. Print mode cannot answer a prompt. Review paused the chain on whether to keep the flag, because keeping it changes the command a cursor-cli stage runs.

The maintainer kept the flag and put it on the agent row. Each CLI has its own flags. The help texts split into two ideas. Workspace trust is the directory prompt that runs before the agent starts. Tool approval is a later prompt that lets the agent run commands.

**Decision**: A stage launch passes a workspace-trust flag only on the agent row whose CLI has one. Today that row is `cursor-cli`, and the flag is `--trust`. The pack contract fails if that row drops `--trust`. It does not require a trust flag on a row whose CLI has none.

`claude -p` already skips the workspace trust dialog, so the `claude-code` row gains no flag. `pi --approve`, `opencode run --auto`, `grok --always-approve`, and `claude --dangerously-skip-permissions` approve project files or tool runs. Those flags stay off the launch table. The `codex` row stays as it is until `codex exec --help` is read on a machine where the binary is installed.

**Considered options**:

- Remove `--trust` and leave the launch inside #233's written scope. Rejected. This run pins `cursor-cli` for every stage, and `--trust` is that CLI's non-interactive workspace trust.
- Add each agent's nearest approval flag. Rejected. Those flags are not the workspace-trust dialog.
- Treat the flag as a setting of this git branch. Rejected. It belongs on the agent row in `AGENT_COMMANDS`.

**Consequences**: #233's scope grows by the `cursor-cli` `--trust` argument, the test that expects it, and the contract check that the row keeps it. The other agent rows stay as they were on `origin/main`.

Open gaps, for the implementer to close in a ticket and record in this ADR:

- This session did not run `agent -p` without `--trust`. The row comment says the CLI exits until the directory is trusted. `agent --help` only says the flag trusts the workspace without prompting.
- A directory already trusted in Cursor might proceed without the flag.
- `agent --help` does not say whether `--trust` lasts past that process.
- `codex` was not installed here, so that row was not checked for a workspace-trust flag.

Superseded 2026-12-08 by ADR-0017 and ADR-0019: `cursor-cli` leaves the roster, and no Agent row carries a trust or approval flag. The pack contract now fails if a row carries one. The decision above stays as the history of the earlier rule.

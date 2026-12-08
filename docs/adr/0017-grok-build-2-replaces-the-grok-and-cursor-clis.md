# ADR 0017: Grok Build 2 is the xAI coding agent

**Status**: Accepted

**Context**: The chain listed two programs for this vendor: `grok` and `cursor-cli` (`agent`). On 2026-11-30 Cursor and the Grok CLI became one product, Grok Build. The unified CLI keeps the `grok` binary and runs Cursor's agent harness under it.

**Decision**: xAI's agent is Grok Build on the unified line. The binary is `grok`. `grok --version` starts with `2.`. Checked 2026-12-08: the published check is that `2.` prefix ([docs.grok.com/build/whats-new](https://docs.grok.com/build/whats-new), page dated 2026-12-02), and this machine reports `grok 2.0.15 (f5c6f2a85b5a, public 1.0.106) [unified]`. Headless is `grok -p` (`--single`), as in [the headless page](https://docs.x.ai/build/cli/headless-scripting). A legacy Grok install moves with `grok update --channel unified`. The legacy Cursor install moves with `cursor-agent update --channel grok`. Install from scratch with `https://x.ai/cli/unified/install.sh`.

**Consequences**: `agent` and `cursor-agent` are the legacy channel. This machine still has them at `2026.12.04-3564be9`. Automations that call `agent` keep working, and they are not a second agent. `--trust` is that legacy binary's flag. Grok Build 2 spells permissions as `--permission-mode` and `--always-approve`. No Agent row passes a trust or approval flag (ADR-0019).

## Considered options

- Keep `cursor-cli` as its own agent. Rejected. It is the old channel of Grok Build.
- Stay on the pre-2 Grok CLI. Rejected. The current line is the unified CLI, version `2.`.

# ADR 0032: Every multiplexer is an adapter behind one host contract

**Status**: Accepted

**Context**: ADR-0022 says the factory is multiplexer-agnostic, and spec #287 added a seam with one module per host. The code still treats Kepler as the default. The launch, status, grill and wake helpers branch on hc and on no host, and everything else falls through to Kepler calls. Detection imports the hc and Kepler modules by name in a fixed order. Kepler ids are part of the launch command line and of the stage instructions, and the Agent table carries a Kepler adapter column. The stage skills tell the reader to run "as a Kepler session". On 2026-12-28 a chain ran in a cloud container that had neither Kepler nor hc, only tmux and a shell without a TTY. The stages started detached, there was no status view, and a decision-forcing route had nowhere to reach the person.

**Decision**: A host is one module that fills one contract: detect itself, open a place, send text, read the place text, close, find a place by label, free a finished place's name, open an interactive Agent with a prompt, and say how a person reaches a place. A registry lists the hosts in detection order. The launch, status, grill and wake helpers call the contract and name no multiplexer. A host's own vocabulary (ids, adapter ids, labels, API paths) lives only in that host's module.

`SKILLBOOK_HOST` names the host and wins. With it unset the order is: hc when its terminal variable names a live terminal; tmux when this process runs inside a tmux session; Kepler when its data directory is readable; tmux when only the binary is installed; none. An unknown `SKILLBOOK_HOST`, or one whose host is not usable here, is a hard error before any launch.

tmux is a host with the same operations as hc. A place is a window named after the chain label. Inside a tmux session the window opens in that session. Outside one, the host creates a detached session named `skillbook-chain-<spec>` and prints the attach command `tmux attach -t skillbook-chain-<spec>`. The finished-place rule of ADR-0025 applies to a tmux window whose foreground is a bare shell.

On tmux and on no host, a pause on the person (decision-forcing grill, wake) is also printed in the conversation that launched, with the finding, the handoff path and the resume command. Nobody may be attached to the place, so the launching conversation is the one channel that is known to reach the person. Recorded from the maintainer decisions of the grill for this spec (2026-12-29).

**Filled gaps** (2026-12-30, spec #444): the preflight command is `node "<skill-dir>/scripts/preflight.mjs" [spec]` (`spec` optional); the detached tmux session is `skillbook-chain-<spec>` with attach command `tmux attach -t skillbook-chain-<spec>`. The one environment guide lives at `skills/software-factory/docs/environments.md`; each stage skill carries the same short "Where you run" section pointing to the preflight. The per-stage permissions table and ready Claude Code settings block come from one source, `skills/software-factory/scripts/permissions.mjs`, through `renderPermissionsTable()` and `renderClaudeCodeSettings()`; the preflight prints both and the guide carries their verbatim output, and the verifier checks that the guide cannot drift from the renderers.

**Considered options**:

- Add a tmux branch beside the hc branch in each helper. Rejected. It is the fourth copy of the same branching and keeps Kepler as the fallthrough.
- Drop Kepler. Rejected. One instance still uses it, and the maintainer keeps it everywhere.
- Test tmux against an in-repo fake. Rejected. tmux is free, local and scriptable with a throwaway socket, so the suite runs the real program.

**Consequences**: A new multiplexer is one module and one registry line. The verifier fails when a host's name appears in a helper outside its module or in a stage skill. The integration flows are the acceptance: every flow passes on every host. Tests that assert the shape of the Kepler module from the launch helper are replaced by tests against the contract. The contract file keeps its `agentAdapters` key; its source moves into the Kepler host. The place where a stage runs as a sub-agent of the launching conversation is a later host on this contract and is not built here.

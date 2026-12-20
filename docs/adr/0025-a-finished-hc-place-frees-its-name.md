# ADR 0025: A finished hc place frees its name

**Status**: Accepted

**Context**: Spec #367. When a chain stage ends on hc, the place often stays live
with a bare shell in the foreground. The next launch of the same stage name fails
with `name_taken`, the stage prints a handoff, and the chain stalls silently.
ADR-0022 requires later factory stages to open a new conversation; it does not
require reusing a stale bare shell as that conversation.

**Decision**: Before `hc run` with a chain stage name, the hc host looks up a live
terminal with that name. When its foreground is a bare shell (`bash`, `sh`, or
`zsh` with no agent and no running launch script), the host sends `exit`, waits
until the terminal is finished (bounded, ten seconds), and opens the new place
with the same name. Scrollback stays in hc history; the host saves nothing extra.
When the foreground is an agent or a running launch script, the launch keeps
today's hard error so two stages never share one place.

**Consequences**: `host-hc.mjs` implements the check; packaged copies stay
byte-identical. Decision-forcing grill delivery (spec #367 decision 2) reuses the
same foreground classification: when the route finds a live grill place whose
foreground is an Agent TUI, it delivers the re-entry prompt (round report path,
handoff path, and the instruction to re-enter grill-with-spec) with a forced
`hc send` into that place instead of failing with `name_taken`; a bare-shell
grill is freed like any other bare shell and a new interactive grill opens. The
route prints which terminal holds the grill.
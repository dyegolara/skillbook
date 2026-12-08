# ADR 0015: The cursor-cli launch passes --trust

**Status**: Superseded

- **Superseded by**: ADR-0017 and ADR-0019
- **Superseded at**: 2026-12-08
- **Reason for supersession**: `cursor-cli` leaves the agent roster; the unified Grok Build line replaces it (ADR-0017), and one Agent runs each Provider with no trust or approval flag on any row (ADR-0019). The pack contract now fails if a row carries one. The decision above stays as the history of the earlier rule.

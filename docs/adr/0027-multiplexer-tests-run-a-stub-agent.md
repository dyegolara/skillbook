# ADR 0027: Multiplexer tests run a stub agent

**Status**: Accepted

**Context**: A chain test that launches a real model spends tokens and can flake. A test that only hits the in-repo fake never checks that the hosting program accepted the launch.

**Decision**: The shared suite and the flow scenarios launch a stub agent: a local program that writes a handoff file and exits 0. The suite never calls a model. There is no calendar that launches one. A separate command launches the real `grok` once, and only when a person runs that command. It stays out of the suite, out of GitHub, and out of the lab schedule. The stub is not a new provider in the provider order. Recorded from the maintainer decision on issue #359, amended 2026-12-18 when the weekly smoke was dropped.

**Considered options**:

- Run a real model on every integration test. Rejected. Cost and flake rate hide failures of the hosting program.
- Add a provider row that exists only for tests. Rejected. The provider order is a product contract.
- Schedule a weekly launch of a cheap model. Rejected. That call spends a model request, and the stub already covers the hosting program. The real binary is checked by hand when someone wants that.

**Consequences**: The suite needs no model account. A test points the stub at the slot by placing an executable of the slot's binary name first on `PATH`. The xai slot's binary name is `grok`. The wrapper prints the start line. The stub prints nothing in that launch; it writes the handoff file and exits 0. The file holds what the stub was given, so a flow can check that a wake or grill prompt reached the agent. The flow scenarios are part of the skillbook spec and run this stub, on the fake in GitHub and on the real server when the lab env is set. Nobody sits in front of them. The first-minute slot step uses a throwaway provider order. A Kepler wake or grill creates an agent session, and the server runs the slot's adapter: `grok agent stdio`, which speaks ACP over stdio. In that mode the stub answers `initialize` and `session/new`, gives an empty result for every other request, writes the handoff file when `session/prompt` arrives, and ends the turn. It still calls no model (ticket #393). The manual command is `npm run smoke:grok -- '<prompt>'`. Its behavior is fixed: one real `grok`, off unless a person invokes it.

# ADR 0029: Lab probes use a throwaway server

**Status**: Accepted

**Context**: The chain talks to whatever Kepler data directory is the default on the machine. A test that does the same would start or write the server the operator is already using. The current server also accepts a loopback caller with no token, and rejects a foreign Origin with 401. `host-kepler.mjs` sends no token.

**Decision**: A Kepler probe starts the build in `KEPLER_SERVER_ROOT` with that tree's `node`, `--host 127.0.0.1`, `--isolated`, and a data directory the test creates. The test passes that data directory into the adapter. The adapter does not read the default data directory. Calls carry no token. One probe sends a foreign Origin and expects 401. The version under test is the `VERSION` file in that tree. The server runs with `HOME` and the `XDG_*` directories inside the test's temp directory too: it unpacks its place runtime under `HOME`, and every open place keeps a runtime process that outlives the server. Teardown kills every process that names the temp directory in its arguments or environment, then removes it. An hc probe sets `HOME` and `XDG_CONFIG_HOME`, `XDG_STATE_HOME`, and `XDG_DATA_HOME` to a directory the test creates. Recorded from the maintainer confirmation on issue #359 (2026-12-18).

**Considered options**:

- Probe the server already running for the operator. Rejected. The test would read and write that server's data.
- Send `server.token` on every request. Rejected. The chain does not send it. Loopback is the grant the chain uses.
- Fail the suite when `KEPLER_SERVER_ROOT` is unset. Rejected. GitHub has no lab server. The fake suite is the run that must stay green there.

**Consequences**: The token file in the throwaway directory stays out of the repo. A probe cannot see the operator's places, and it cannot attach to them by accident. GitHub runs the fake suite. A real Kepler probe runs only when `KEPLER_SERVER_ROOT` is set. A real hc probe runs only inside the throwaway `HOME` and `XDG_*` directories. When that setup is absent, the probe is skipped and the run stays green. Recorded from the maintainer confirmation on issue #359 (2026-12-18).

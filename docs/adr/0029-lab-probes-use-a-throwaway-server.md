# ADR 0029: Lab probes use a throwaway server

**Status**: Accepted

**Context**: The chain talks to whatever Kepler data directory is the default on the machine. A test that does the same would start or write the server the operator is already using. The current server also accepts a loopback caller with no token, and rejects a foreign Origin with 401. `host-kepler.mjs` sends no token.

**Decision**: A Kepler probe starts the build in `KEPLER_SERVER_ROOT` with that tree's `node`, `--host 127.0.0.1`, `--isolated`, and a data directory the test creates. The test passes that data directory into the adapter. The adapter does not read the default data directory. Calls carry no token. One probe sends a foreign Origin and expects 401. The version under test is the `VERSION` file in that tree. The server runs with `HOME` and the `XDG_*` directories inside the test's temp directory too: it unpacks its place runtime under `HOME`, and every open place keeps a runtime process that outlives the server. Teardown kills every process that names the temp directory in its arguments or environment, then removes it. An hc probe sets `HOME` and `XDG_CONFIG_HOME`, `XDG_STATE_HOME`, and `XDG_DATA_HOME` to a directory the test creates. Recorded from the maintainer confirmation on issue #359 (2026-12-18).

**hc probe depth** (open gap from the re-entry on issue #359, ticket #391, 2026-12-20): the real hc probe runs the full set of place operations the chain uses on hc, not only `hc ls`. It runs when `HC_LAB_BIN` names an hc binary and is skipped otherwise. In order:

1. It sets the four home variables to the test's directory and `HC_SESSION` to a fixed short name. It drops `HC_SOCKET`, `HC_SCOPE`, `HC_TERMINAL_ID`, `HC_TERMINAL_SOCKET`, `XDG_RUNTIME_DIR`, and `DBUS_SESSION_BUS_ADDRESS`. Inside a hosted terminal those point at the operator's core. hc's own manual says tests need their own `HC_SESSION` and scratch XDG paths.
2. `hc server start` starts the throwaway core with that env. The start is explicit because an implicit start captures the login environment, and the stub agent would then be missing from the place's `PATH`. The probe asserts that the socket is under the throwaway state dir and that the core reports zero live and zero finished terminals. A core with places in it is not a throwaway core, and the probe fails before any place operation.
3. It opens a host terminal labelled `herdr.space` and sets `HC_TERMINAL_ID` to it, so detection and the space copy run as they do in the chain.
4. `launchStage` runs on the hc path with the stub agent. That opens the Place, sends the launch line, and waits for the start line.
5. The probe reads the Place, checks for the start line, finds the Place by its title label with `findHcPlaceByTitle`, checks both labels, closes it with `hcClose`, and checks that the Place is gone.
6. It stops the throwaway core before it deletes the directory, and does so on failure too. A core started in a deleted home keeps running otherwise. The earlier `hc ls` probe left one behind on every run.

Before choosing this depth, the throwaway env was checked by hand: hc 0.1.23 with only these variables put its socket, lock, and log under the throwaway state dir, and reported a core with no terminals whose id file was new in that dir. The operator's core was not run against. The full depth was kept because nothing in it reaches outside the throwaway home.

**Flows on the real host** (ticket #393, 2026-12-20). The flow scenarios use the same setup as the probes. With `KEPLER_SERVER_ROOT` set, each flow starts its own throwaway server, creates a task with the sequence in ADR-0028, and hands the adapter that data directory and the task's id and folder. With `HC_LAB_BIN` set, each flow starts its own throwaway core with the probe's isolated env and host terminal. Otherwise the flow runs on the fake. The stub agent's `PATH` and handoff variable go into the server's or the core's env, so every place it opens runs the stub. Two findings from the first lab run:

- The server refuses an agent launch whose env names its install tree (`Agent launch still references replaceable installation files (env KEPLER_SERVER_ROOT)`). The throwaway server's env drops `KEPLER_SERVER_ROOT`.
- An agent adapter finds its agent's home through that agent's own variable (`GROK_HOME`, `CLAUDE_CONFIG_DIR`, and the others the server honors). Without one, it falls back to the login home from the password database, not `HOME`. A throwaway server without those variables listed the operator's own grok sessions. With `GROK_HOME` set, the server created a `hooks` directory there, so it writes into whatever agent home it resolves. The throwaway server sets each of these variables to a directory under its temp root.

The Kepler status place stays stubbed on the lab server. `kepler-status.sh` reads the default data directory under `HOME`, and a fresh chain there needs a session whose task has a repo and a worktree. On the fake the flow runs the real script and reads the status label back from the terminal list.

**Considered options**:

- Probe the server already running for the operator. Rejected. The test would read and write that server's data.
- Send `server.token` on every request. Rejected. The chain does not send it. Loopback is the grant the chain uses.
- Fail the suite when `KEPLER_SERVER_ROOT` is unset. Rejected. GitHub has no lab server. The fake suite is the run that must stay green there.
- Keep the hc probe at `hc ls`. Rejected. It proves the binary starts and nothing about the place operations the chain depends on (ledger item 3, round 3).
- Run the real hc probe whenever `hc` is on `PATH`. Rejected. Every machine with hc installed would start a core during a test run. An opt-in variable matches `KEPLER_SERVER_ROOT`.

**The fakes are cut off too** (ticket #394, 2026-12-21). A stage that fails runs the wake helper, which detects its host from the environment, so a fake flow that inherited the operator's variables opened a real place. Every environment the harness, the suite, and the script tests give a child process now comes from `isolateEnv` in `harness/isolated_env.mjs`: it drops the hc variables listed in step 1 and `HC_SESSION`, and sets `HOME` and the three `XDG_*_HOME` directories to a throwaway directory. A variable that names a fake or throwaway hc host is set on its result. The one exception is `smoke:grok`, which is a real launch by hand (ADR-0027).

**Consequences**: The token file in the throwaway directory stays out of the repo. A probe cannot see the operator's places, and it cannot attach to them by accident. GitHub runs the fake suite. A real Kepler probe runs only when `KEPLER_SERVER_ROOT` is set. A real hc probe runs only when `HC_LAB_BIN` is set, and only inside the throwaway `HOME` and `XDG_*` directories with its own `HC_SESSION`. When that setup is absent, the probe is skipped and the run stays green. Recorded from the maintainer confirmation on issue #359 (2026-12-18).

# ADR 0025: Kepler stays on the build the client installs

**Status**: Accepted

**Context**: The software-factory chain calls the Kepler server installed beside the client. That server updates on its own. Pinning a version in skillbook would freeze a contract the client has already left. The fakes in this repo follow the routes skillbook expects, so a green suite can hide a server that no longer answers those calls.

**Decision**: Skillbook does not pin a Kepler version. The lab suite runs against the server build installed in the lab. When that build fails the suite, the lab run alerts. Recorded from the maintainer decision on issue #359 (2026-12-18).

**Considered options**:

- Pin the server version in this repo and test only that pin. Rejected. The client updates the server by itself, so a pin would test a server the lab is no longer running.
- Trust the in-repo fake as the contract. Rejected. The fake records our expectation, so drift stays invisible until a chain fails in use.

**Consequences**: A green fake is not evidence the chain works on the installed server. The suite has to run against that server. Skillbook owns that suite. The lab schedule and the alert are a follow-up in dev-server (issue #359, maintainer confirmation 2026-12-18).

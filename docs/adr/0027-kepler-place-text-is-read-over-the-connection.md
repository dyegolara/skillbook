# ADR 0027: Kepler place text is read over the connection

**Status**: Accepted

**Context**: `host-kepler.mjs` reads the place text with `GET /terminal/buffer`. On the current Kepler server that call returns 404, so the chain cannot see the start line. A string search of the server bundle misses routes whose paths are built from the operation name. Probed on the current server, list, start, input, close, session create, rename, and send-prompt still answer. The route table exposes place text through the `/ws` connection: the server assigns a connection id, and view attach requires that id.

**Decision**: The Kepler adapter reads place text over `/ws`. List, start, input, close, and the session calls stay on the HTTP routes that still answer. The adapter speaks only the frames needed to obtain that text. It does not speak geometry, answering, or renew. The recorded contract is the server's route table plus one live call per operation the adapter uses. A path string missing from the bundle is not evidence that the route is gone. Recorded from the maintainer confirmation on issue #359 (2026-12-18).

The wire contract is recorded on issue #359 (2026-12-18): `_hello` on connect; place text via `terminal.attachView` on the same socket; scrollback arrives as `terminal-output-v2` frames; `GET /terminal/buffer` is 404 on the current server. The fake replays that recording.

**Considered options**:

- Move every Kepler call onto the view routes. Rejected. The HTTP calls the chain already uses still answer.
- Keep `GET /terminal/buffer`. Rejected. The current server returns 404, and the chain never sees the start line.

**Consequences**: The first real-server test is red on the place-text read and green on the HTTP calls that still answer. The fake grows a `/ws` replay for that read and stops treating a buffer GET as success.

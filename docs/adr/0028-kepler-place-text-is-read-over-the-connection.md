# ADR 0028: Kepler place text is read over the connection

**Status**: Accepted

**Context**: `host-kepler.mjs` reads the place text with `GET /terminal/buffer`. On the current Kepler server that call returns 404, so the chain cannot see the start line. A string search of the server bundle misses routes whose paths are built from the operation name. Probed on the current server, list, start, input, close, session create, rename, and send-prompt still answer. The route table exposes place text through the `/ws` connection: the server assigns a connection id, and view attach requires that id.

**Decision**: The Kepler adapter reads place text over `/ws`. List, start, input, close, and the session calls stay on the HTTP routes that still answer. The adapter speaks only the frames needed to obtain that text. It does not speak geometry, answering, or renew. The recorded contract is the server's route table plus one live call per operation the adapter uses. A path string missing from the bundle is not evidence that the route is gone. Recorded from the maintainer confirmation on issue #359 (2026-12-18).

The wire contract was first recorded on issue #359 (2026-12-18) as "scrollback arrives as `terminal-output-v2` frames". A live session on a throwaway 0.28.0 server (2026-12-20, ticket #386) showed that record was wrong, and the installed 0.27.0 build behaves the same. The corrected contract:

- On connect the server sends `_hello`. The client may send its attach right away.
- The client sends `{"type":"terminal.attachView","data":{"requestId":…,"terminalId":…,"request":{"viewId":…,"lifecycleBound":true}}}`. It sends no `claim`: a claim resizes the place to the claimed geometry and keeps it there, and the adapter speaks no geometry.
- The server answers with one `terminal.attachView.result` frame carrying the same `requestId`. The replayed scrollback is inside it, as one string at `data.attachment.replay.data`. `replay.fromSeq` and `replay.throughSeq` give its sequence range. There are no separate replay frames. An attach failure is the same frame with `data.error`.
- `terminal-output-v2` frames carry only live output after the replay. Their text is `data.data`, and their `fromSeq` is `replay.throughSeq + 1`. No frame carries `data.text`, `data.delta`, or `data.chunk`.
- The replay is a bounded tail of the place, not its full history: the screen plus the scrollback above it. On 0.28.0 (tickets #397 and #398, 2026-12-21, throwaway server) a start line and 5,000 lines after it came back whole. After 6,000 lines the start line was gone, and after 20,000 lines the last 5,772 were left, whether each line was 11 or 71 characters. The bound counts rows, and it is a measurement, not a contract. A start line can therefore fall out of the replay, but not by scrolling off the screen alone.
- `GET /terminal/buffer` is 404 on both builds, and neither build's route table has a buffer route.
- When the place has printed less than a screen, the replay is padded with blank rows to about the place's height (0.28.0, ticket #393), so a later read is not a byte prefix extension of an earlier one. The reused reviewer place (ADR-0024) may still show an earlier round's identical start line. Comparing the later read with one taken before the injection cannot tell the two apart when a prompt is redrawn or the screen scrolls past the earlier read (ticket #396). So on a reused place, on Kepler and on hc, a start line counts only below the line this launch typed. That line names a fresh launch script, so no earlier round typed it. A screen that does not show the typed line does not confirm the launch.

**The buffer route on 0.27.0** (ticket #387, 2026-12-20). The installed build was not started or written. A throwaway server ran from a copy of the 0.27.0 tree, with its own data directory, `HOME`, and port. On a place opened there with the task sequence below, `GET /terminal/buffer?terminalId=…` answered 404 `{"error":"Not Found"}`, and the `/ws` attach result carried the start line. So 0.27.0 does not need the buffer path. The adapter reads place text only over `/ws` (`readTerminalPlaceText`), it never sends `GET /terminal/buffer`, and a buffer 200 does not count as a read.

**Stop rule.** The attach result for the reader's `requestId` is the end of the replayed scrollback. The reader returns the ANSI-stripped `replay.data` from that frame and closes the socket. It does not wait for later frames, and it does not poll on a clock. A result without replay text, a socket that closes before the result, or no result within the verification timeout is a hard error. The caller's sentinel wait re-attaches on each poll, so a one-shot read is enough.

**A place on an empty data directory.** `POST /terminal/start {}` returns 500 there (`Provided value cannot be bound to SQLite parameter 1`): the server looks up `taskId`, and none is given. The route table has `createTask` at `POST /api/tasks`, and its body needs all four keys `name`, `prompt`, `projectId`, `worktrees`. One live call on the throwaway server confirmed the sequence the lab test uses:

1. `POST /api/tasks {"name":…,"prompt":"","projectId":null,"worktrees":[]}` → 200 with the task's `id` and `folderPath`.
2. `POST /terminal/start {"taskId":<id>,"worktreeId":"","repoId":"","label":…}` → 200 with `terminalId`. With both `worktreeId` and `repoId` empty the place opens in the task's folder. The adapter's extra `worktreePath` key is ignored.

A place in a repo's worktree needs its repo registered first, and the task created on the checkout (confirmed on a throwaway 0.28.0 server, ticket #400):

1. `POST /api/repos {"path":…,"name":…}` → 200 with the repo's `id`. Without `name` it returns 500.
2. `GET /git/worktrees?repoPath=…&repoId=…` → 200 with each checkout's `id` and `path`.
3. `POST /api/tasks` with `"worktrees":[{"repoId":…,"worktreeId":…}]`. A place or a session started with those ids lists all three of them and the checkout as its `worktreePath`.

The fake replays this recording: the attach result carries the scrollback in `attachment.replay`, and nothing else is sent for the read. The fake keeps only the last 30 rows. That is stricter than the server on purpose, so a test can show a start line that is no longer in the replay.

**The start line is held** (ticket #398, 2026-12-21). A stage that prints more than the replay holds before the next poll would push its start line out, and the launch check would relaunch a running stage. The wrapper waits one second after the start line and prints nothing until the wait ends. One second covers a 250 ms poll interval and the reads around it. On a reused place the typed line and the start line are then in the same read. The wait is in the shared wrapper, so it does not depend on how much text a multiplexer host's read returns, on Kepler or on hc. With no multiplexer host the log keeps the start line and the wait is not needed, but the wrapper stays the same on every multiplexer host.

**Considered options**:

- Move every Kepler call onto the view routes. Rejected. The HTTP calls the chain already uses still answer.
- Keep `GET /terminal/buffer`. Rejected. The current server returns 404, and the chain never sees the start line.
- Try `GET /terminal/buffer` first and read over `/ws` only on a 404. Rejected (ticket #387). Neither 0.27.0 nor 0.28.0 answers the buffer route, so a 200 could only come from something other than Kepler, and it would pass the start-line check without a real read.

**Consequences**: The first real-server test is red on the place-text read and green on the HTTP calls that still answer. The fake grows a `/ws` replay for that read and has no buffer route: a buffer GET gets the 404 every unknown route gets. A unit test shows a buffer 200 that holds the start line does not satisfy the read. The lab test opens a place on a throwaway server with the task sequence above and reads the start line through the adapter; with the reader that waited for `terminal-output-v2` text it read nothing.

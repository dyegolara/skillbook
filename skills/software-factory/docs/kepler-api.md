# Kepler local API — the endpoints the pack wraps

The Kepler server exposes an HTTP API on loopback, plus a `/ws` connection.
Access is conditional: a loopback caller with no token and no cross-site
`Origin` header is accepted, and a foreign `Origin` gets 401
([ADR 0029](../../../docs/adr/0029-lab-probes-use-a-throwaway-server.md)). The
helpers send no token. They read the server's address from
`~/.kepler-server/data/server.host` and `server.port` (`readKeplerApiBase()` in
[`../scripts/launch-stage.mjs`](../scripts/launch-stage.mjs)). This surface
is internal to Kepler, not a published contract: everything below was verified
by probe (2026-10-08/10, build 0.12.0, except where an entry names a later
build or an ADR); re-verify with the probe recipe when Kepler's build moves.

## Terminal API — `launch-stage.mjs`

- `GET /terminal/list` → array of terminals; each carries `id`, `label`,
  `worktreePath`, `repoId`, `worktreeId`, `taskId`, `exited`, `closing`,
  `lastActiveAt`. The id source for new terminals.
- `POST /terminal/start` — body: `taskId` (an existing task), `worktreeId` and
  `repoId`, plus `label`, `shell`, `cols`, `rows` (optional) → `{terminalId}`.
  `worktreeId` and `repoId` may both be the empty string: the call answers 200
  and the terminal opens in the task's folder. The helpers also send
  `worktreePath`; the server ignores it. An empty body gives a 500 with a
  SQLite binding error, because the server looks up `taskId`; inconsistent ids
  give "Worktree … does not belong to task …". The recording is in
  [ADR 0028](../../../docs/adr/0028-kepler-place-text-is-read-over-the-connection.md).
- `POST /terminal/input` — body `{terminalId, input}` — types into the
  terminal's bash (a real PTY). Append `\n` to run the line.
  When the caller supplies the selected provider's key, `launch-stage.mjs`
  checks the terminal's inherited value with a random-nonce HMAC before the
  retry wrapper runs. The input carries only the one-use proof, never the key;
  a mismatch closes the terminal and stops the launch.
- Place text (a bounded tail of the scrollback) is read over the `/ws`
  connection, not over HTTP. Send `terminal.attachView` with a fresh
  `requestId` and `viewId`; the `terminal.attachView.result` frame for that
  `requestId` carries the replayed scrollback as one string at `data.attachment.replay.data`, raw
  text with ANSI escapes (strip them before grepping). The full wire contract
  and stop rule are in
  [ADR 0028](../../../docs/adr/0028-kepler-place-text-is-read-over-the-connection.md).
  `GET /terminal/buffer` answers 404 on builds 0.27.0 and 0.28.0 (probed
  2026-12-20 on throwaway servers); the helpers never call it.
- `POST /terminal/close` — body `{terminalId}`. (`/terminal/resize` also
  exists on the server surface — unverified here.)

## Agent API — `open-grill-session.mjs`

- `GET /agent/sessions` → sessions; each carries `id`, `adapterId`,
  `worktreePath`, `repoId`, `worktreeId`, `taskId`, `state` (`initialized`,
  `running`, `idle`, `unread`, …), `label`, and `configOptions` — the
  `id: "model"` option's `currentValue`/`options` are the selectable models.
- `POST /agent/sessions` — body: `adapterId` (`"opencode"`), `worktreePath`,
  `repoId`, `worktreeId`, and `taskId` (task sessions) → `{sessionId,
  promptDelivered: false}`. Extra body fields are **ignored** — the label and
  the model never come from this call; they need the two endpoints below.
- `POST /agent/rename-session` — body `{sessionId, name}` — sets the label
  the Kepler UI shows.
- `POST /agent/session-config-option` — body `{sessionId, configId, value}`
  — `configId: "model"` pins the model (verified with `opencode-go/glm-5.3`);
  `configId: "effort"` pins the thought level (verified 2026-10-10 with the
  helper's exact sequence: a fresh session defaults to `effort: "low"`; after
  `model` then `effort: "max"`, GET `/agent/sessions` reports
  `effort.currentValue: "max"` among `low`/`high`/`max`, category
  `thought_level`).
- `POST /agent/send-prompt` — body `{sessionId, prompt}` (also
  `attachments`, `promptId`) — delivers the first prompt; the session
  processes it and then sits waiting on the user.
- `DELETE /agent/session` — **JSON body** `{sessionId}`, not a query param —
  deletes the session row.
- `GET /agent/session-history?sessionId=…` — the session's update stream.

## Probe recipe

The API is not published. Run every probe on a throwaway server, never on the
installed one
([ADR 0029](../../../docs/adr/0029-lab-probes-use-a-throwaway-server.md)). The
evidence for an operation is its entry in the server's route table plus one
live call
([ADR 0028](../../../docs/adr/0028-kepler-place-text-is-read-over-the-connection.md)).

1. Run the suite from the repo root. `KEPLER_SERVER_ROOT` names a copy of the
   build's server tree, the directory that holds `VERSION`, `bin/node`, and
   `server/index.js`:

   ```bash
   export KEPLER_SERVER_ROOT=<copy of the server tree>
   MUX_HOSTS=kepler npm run test:integration
   ```

   Each lab test starts its own server on a free loopback port, with a
   temporary data directory and `HOME`, and removes them at the end. Check that
   the output has `lab tree VERSION` with the build you mean to test, and
   `ran on lab` for the flows. `ran on fake` is not evidence about Kepler. The
   run makes these live calls:

   | Test | Operations |
   |---|---|
   | `KEPLER_SERVER_ROOT lab test` | `POST /api/tasks`; `GET /terminal/list`, also with a foreign `Origin` (401); `POST /terminal/start` and `/terminal/input`; `GET /terminal/buffer` (404); the `/ws` place-text read, which must return the start line; `POST /terminal/close` at the end (answer not checked) |
   | setup of each `flow … on kepler` | `POST /api/repos`, `GET /git/worktrees`, and `POST /api/tasks` |
   | each `flow … on kepler` | `POST /terminal/start` and `/terminal/input`; the `/ws` place-text read; `GET /terminal/list` for the place label |
   | `flow resume on kepler` | `GET /terminal/list` finds the reviewer's place, and the second round goes into it with `POST /terminal/input` |
   | `flow close on kepler` | `POST /terminal/close`: the closed place is no longer open in `GET /terminal/list` |
   | `flow statusPlace on kepler` | `POST /agent/sessions`, for a session that stands for this conversation; then `kepler-status.sh`: `GET /terminal/list`, `GET /agent/sessions` for the ids, `POST /terminal/start` and `/terminal/input`; its loop in the place calls `GET /terminal/list` and reads `/ws` |
   | `flow wake on kepler` | `POST /agent/sessions`, `/agent/rename-session`, and `/agent/send-prompt`; `GET /agent/sessions` for the label |
   | `flow grillPlace on kepler` | the same as the wake, plus `POST /agent/session-config-option` (only that it answers without an error) |

   These are all the operations the helpers and `kepler-status.sh` call. The
   run does not call `/terminal/resize`, `DELETE /agent/session`, or
   `GET /agent/session-history`, and does not check every field listed above.
   Use steps 2 and 3 for those and for a new endpoint.
2. Find the operation in the route table. In build 0.28.0 the table is in the
   minified `server/main.js`, keyed by operation name, and an entry lists the
   body or query keys:

   ```bash
   grep -aoE 'renameSession:[^}]*}' "$KEPLER_SERVER_ROOT/server/main.js"
   ```

   An entry without a `path` gets one built from its group and name:
   `renameSession` in `agent` is `/agent/rename-session`. So search for the
   operation name, not the path. A path missing from the server's or the web
   app's bundle does not show that the route is gone.
3. Make one live call on a throwaway server. From the repo root, with the
   `fetch` changed to the call under test:

   ```bash
   node --input-type=module -e '
   import { ownTempRoot } from "./skills/software-factory/harness/isolated_env.mjs";
   import { createKeplerTask, startThrowawayKepler } from "./skills/software-factory/integration/kepler_lab.mjs";
   ownTempRoot();
   const lab = await startThrowawayKepler(process.env.KEPLER_SERVER_ROOT);
   try {
     const api = `http://${lab.ready.host}:${lab.ready.port}`;
     const { flags } = await createKeplerTask(api, "probe");
     const response = await fetch(`${api}/terminal/start`, {
       method: "POST",
       headers: { "content-type": "application/json" },
       body: JSON.stringify({ ...flags, label: "probe" }),
     });
     console.log(response.status, await response.text());
   } finally {
     await lab.stop();
   }'
   ```

   The agent CLIs on this server are stubs, so it cannot show a real agent's
   models or effort levels.
4. Read the answer:
   - In build 0.28.0, an unknown path under `/api/`, `/git/`, `/agent/`,
     `/sync/`, `/terminal/`, or `/tunnel/` gets a JSON 404,
     `{"error":"Not Found"}`, as `GET /terminal/buffer` does. Any other unknown
     path goes to the web app: its HTML with a 200, or a plain-text 404 when
     the path has a file extension. The prefixes and the web app rule were read
     in `server/main.js`; the `/terminal/buffer` 404 was a live call.
   - The error for a minimal body can name a required field ("Unknown adapter:
     undefined" → `adapterId`; "requires non-empty worktreePath" →
     `worktreePath`; both seen on 0.12.0). It does not always: see
     `POST /terminal/start` above.
   - A 200 does not show that a body field worked. Extra fields are silently
     ignored (the label and model on `/agent/sessions`). Verify with the
     corresponding GET, or set them through their own endpoint.

## Pinned-model effort caps — probed

Spec #55's story 20 pins each stage's model at its highest available effort; two pins
carry a cap claim. Both were probed 2026-10-10 (pi 1.1.0, Kepler build
0.12.0) — each pin sits at its model's cap, so no re-pin moved.

**Probe A — pi RPC, the surface the pins run under.** The level is set at
startup, then read back (`--thinking max` asks for the highest; the harness
clamps to what the model exposes):

```bash
printf '{"id":"s1","type":"get_state"}\n{"id":"q1","type":"get_available_thinking_levels"}\n' \
  | pi --mode rpc --no-session --no-tools --provider opencode-go --model opencode-go/mimo-v2.6-pro --thinking max
printf '{"id":"s1","type":"get_state"}\n{"id":"q1","type":"get_available_thinking_levels"}\n' \
  | pi --mode rpc --no-session --no-tools --provider opencode-go --model opencode-go/muse-spark-1.3-contributor --thinking max
```

Observed:

- `mimo-v2.6-pro` (code-review-loop, `--thinking high`) — `get_state` reports
  `"thinkingLevel":"high"`; `get_available_thinking_levels` reports
  `{"levels":["off","minimal","low","medium","high"]}` → `high` is the cap;
  `max` clamps to it.
- `muse-spark-1.3-contributor` (create-pr, `--thinking xhigh`) — `get_state`
  reports `"thinkingLevel":"xhigh"` and the model's
  `"thinkingLevelMap":{"off":null,"minimal":"minimal","low":"low","medium":"medium","high":"high","xhigh":"xhigh","max":null}`;
  `get_available_thinking_levels` reports
  `{"levels":["minimal","low","medium","high","xhigh"]}` → `xhigh` is the cap;
  `max` is not exposed.
- Set-then-verify at the pins: the same command with `--thinking high`
  (mimo) and `--thinking xhigh` (muse) reports `"thinkingLevel":"high"` and
  `"thinkingLevel":"xhigh"` — the pinned level is accepted exactly.

**Probe B — Kepler config options (corroboration).** A scratch opencode
session, model set, then deleted. The recipe above cannot repeat this probe,
because its agents are stubs:

- `muse-spark-1.3-contributor` — after the model set, the `effort` option's
  `options` are `["minimal","low","medium","high","xhigh"]`; setting
  `effort: "xhigh"` verifies as `effort.currentValue: "xhigh"`; setting
  `"max"` returns `{"error":"Invalid params: effort not found: max"}` and
  leaves `xhigh` selected. Corroborates the cap.
- `mimo-v2.6-pro` — after the model set, `configOptions` carry `model` and
  `mode` only: no `effort` option appears, and setting it returns
  `{"error":"Invalid params: effort not found: high"}` (`max` likewise).
  This surface cannot read mimo's cap — probe B is a gap for mimo, recorded
  like `/terminal/resize`; probe A settles it.

Together the probes prove both pins invoke their models at the highest effort
those models expose (spec #55 story 20), so no re-pin was needed.

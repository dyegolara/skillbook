# 0006 — Chain skills hand off across pinned agent/model sessions

**Status**: Accepted

**Context**: The software-factory chain (grill-with-spec, dev-flow, code-review-loop,
create-pr) wraps the referenced Matt Pocock skills and needs each stage on a
different model — reasoning on the grill/spec stage, a fast workhorse on
implementation, an independent reviewer, a cheap shipper. Within one session a
skill cannot change agent or model, and a reviewer sharing the implementer's
context is not independent.

**Decision**:

- Every stage runs as a new session; the finishing stage launches the next
  one. The pi stages (dev-flow, implement-spec, code-review-loop, create-pr)
  run inside a visible Kepler terminal, launched from the shared worktree
  with the packaged helper: `node "<skill-dir>/scripts/launch-stage.mjs"
  <stage> <spec> '<pointers>'`. The helper calls Kepler's local
  terminal API (loopback HTTP, no auth, as decided then; access and
  transport are superseded by the 2026-12-21 amendment below), derives the
  terminal's
  repo/worktree/task ids from an existing terminal on the same worktree
  (`GET /terminal/list`, preferring a chain-labeled one so the terminal
  attaches to the chain's own task) or from explicit
  `--repo-id/--worktree-id/--task-id` arguments — the fresh-run bootstrap,
  where grill-with-spec is the one stage holding the ids — creates a
  terminal labeled `chain #<spec>: <stage>` with the spec number taken from
  the explicit argument, never parsed from another label, injects the
  stage's pinned command — `pi --print --provider opencode-go --model <pin>
  --thinking <flag> '<pointers>'` — under the retry wrapper the
  error-route bullet records, and prints the terminal id. The terminal
  stays open after the stage exits; its buffer is the stage log.
  The `nohup` fallback fires only on a connection-level failure to the API
  and never after `POST /terminal/start` succeeded — a reachable API never
  silently degrades — and it preserves `error.message` while reporting which
  path it took. The opencode stage (grill-with-spec, the one interactive
  stage) runs as a Kepler session for rich input/output. Amended during the
  dogfood run: Kepler's `create_session` refuses model/effort pins on `pi`
  until its catalog is cached; pi is lighter and runs headless in the
  background. Amended 2026-10-08, maintainer decision after the Kepler
  terminal-API discovery: the detached `nohup` launch is replaced by
  visible Kepler terminals — the same pinned `pi` command and handoff doc,
  now live in the Kepler UI; `nohup` survives only as the helper's
  fallback. Amended 2026-10-10, maintainer decision after the first
  terminal-mechanism review: the spec number is an explicit helper
  argument, the id anchor prefers a chain-labeled terminal but accepts any
  terminal on the worktree, fresh runs bootstrap with explicit id flags,
  and the fallback is connection-level only. Amended 2026-10-13, after the
  wave-7 review (ticket #100): fresh launches — and Re-entry,
  which launches dev-flow exactly as the Fresh start — wire the decided
  bootstrap flags, whose values come from the grilling session's own Kepler
  metadata (`GET /agent/sessions` filtered by the worktree);
  grill-with-spec remains the one stage holding the ids. Amended
  2026-10-13, maintainer decision (fifth, the same review's
  decision-forcing route — this note corrects ticket #100's note above):
  the explicit id flags are scoped to fresh runs only; the Re-entry's
  stage launch anchors like every mid-chain launch — its step 1 guarantees
  the live status terminal that seeds the anchor, and the anchor's
  chain-label preference yields the same triple the session would resolve.
  The flags' values travel once: the §Status terminal snippet is the one
  resolution point — its check line extracts the triple from the matched
  terminal's entry on a resume, the grilling session's own metadata
  resolves it on a fresh chain, and a single echo closes both paths — and
  the Fresh start's stage launch passes the echoed triple as the three
  flags, with no second curl in the launch snippet. Standalone entry
  without a task or spec asks the user for one; the helper's
  no-anchor-no-flags hard error stands as the standalone path. Ticket
  #100's re-entry clause and its in-snippet curl are corrected by the next
  fix wave. Amended 2026-10-13, in-ticket design (ticket #115, fifth
  decision `6135580212`'s fix-ticket scope item 1): the correction the
  pending sentence anticipated has landed — the Fresh start's step 4
  passes the §Status echo's triple as the three explicit
  `--repo-id/--worktree-id/--task-id` flags with no inline curl, and
  re-entry step 4 anchors with no flags.
  Amended 2026-10-13, in-ticket design (ticket #117, fifth
  decision `6135580212`'s fix-ticket scope item 3) filling open gap (ii):
  the standalone path resolves ids from the user's answer to the helper's
  explicit flags. The answer names the issue the run acts on — the spec
  issue, or the tracker issue at hand — and its number rides the run's
  `<spec>` positional, never parsed from a label. The
  `repoId/worktreeId/taskId` triple is not the issue number, and a
  standalone invocation has no chain terminal to anchor on and no status
  snippet: the stage resolves its own Kepler context once — its session's
  `GET /agent/sessions` entry filtered by the worktree, or, when the
  harness registers no session there, a worktree `GET /terminal/list`
  entry, chain-labeled preferred — and passes all three as
  `--repo-id/--worktree-id/--task-id` on every helper launch on that path.
  The chain's one resolution point stays the status snippet; the standalone
  path is outside the chain's contract and resolves once, before the
  launch, from the two sources the chain's fresh path and the helper's
  anchor already read — no new mechanism and no anchor re-lookup. A
  standalone run whose context yields no triple forms no flags, and the
  helper's no-anchor-no-flags hard error stands: the run stops instead of
  guessing. The 0-or-3 rule is untouched; a standalone resolution always
  passes all three flags together. The ask-the-user sentence lands in the
  three standalone-invocable SKILL.md files (`dev-flow`,
  `code-review-loop`, `create-pr`).
  Amended 2026-10-21, spec #160's fix wave (review finding 8, ticket
  #168): two launch-helper behaviors the review flagged as un-ticketed
  are kept deliberately. The helper's stage guard accepts only the four
  launch stages — `GRILL` is rejected before any launch or wake path,
  because grill launches go through the grill helper
  (`open-grill-session.mjs` `grillPin`), which resolves the stage
  through the same `env-defaults.mjs` tables without entering a launch
  or wake; the split answers the inline review's regression finding (a
  `grill` launch built a command instead of erroring) and stays. The
  injected command's shell token rules are boundary shell-safety, not
  cosmetics: the string is a shell command injected into a terminal, so
  command names and flag values stay unquoted while pointers and
  anything unsafe are single-quoted (`shellQuote`/`shellToken`/
  `commandWithPointer`, whose explicit `pointers` parameter is always
  quoted). Both are part of the helper's contract, not anomalies.
  Recorded 2026-10-21, spec #160's fix wave (review finding 2, ticket
  #174): a third keep is the stage-key preflight seam — `resolveStageKey`
  delegates to `env-defaults.mjs`'s `resolveKey`, and its docblock carries
  the unconditional-before-any-fetch/spawn contract; inlining it would
  move that contract back into the launch path.
- A stage that fails to run or dies mid-run does not stall the chain
  silently. The injected command is a retry wrapper around the stage's
  pinned agent command — whatever the harness, `pi` is not load-bearing —
  running 5 attempts with exponential backoff (~10 min) (amended 2026-12-30
  by ADR-0033: see the wraparound retry below), the pinned
  command inside unchanged with its explicit pins. The resume command is
  the launch invocation — `cd <worktree> && node "<skill-dir>/scripts/
  launch-stage.mjs" <stage> <spec> '<pointers>'` — so a resume
  re-enters the retry wrapper and the helper's post-injection check instead
  of running the bare pinned command. On exhaustion the
  wrapper leaves a loud FAILED marker in the terminal buffer (stage,
  spec, the exact resume command) and actuates a wake — an unread
  session on the task carrying that resume command — the same
  no-waiting-on-notice principle as the pause path. A launch that never
  executes is caught by the helper's post-injection check: it confirms the
  wrapper started after injection and recovers. Decided 2026-10-12, maintainer
  decision (fourth) from run experience: a provider 429 at stage launch
  left the chain parked with no route — the routes are decided by the
  review after it runs, so a stage that never runs fires none. Gaps (i)
  and (ii) are filled (#95, orchestrator steer): the
  execution-verification signal is the wrapper sentinel — the wrapper
  prints `CHAIN-STAGE-START: chain #<spec> <stage>` as its first action
  (before attempt 1), and the helper polls (as decided then; the read is
  superseded by the 2026-12-21 amendment below)
  `GET /terminal/buffer?terminalId=…`, parsing the bare JSON string and
  stripping ANSI escapes, every 250 ms until the sentinel appears on its
  own line or a 5000 ms timeout elapses (the PTY echoes the injected
  command, so only a standalone line proves execution; a process probe
  has no verified endpoint). The wedge recovery closes the wedged
  terminal (`POST /terminal/close`), relaunches it with the same ids,
  worktree and label (`POST /terminal/start`) and injects the same input
  into the new terminal, bounded to one relaunch; a second timeout, a
  close failure or a start failure is a hard error carrying
  `error.message`. Closing the wedged terminal is what makes the
  no-double-launch guarantee structural: a late first injection cannot
  run a second stage command in a closed terminal. Any
  verification failure that is not a wedge — a buffer-read HTTP error, a
  connection failure to a reachable API, a malformed buffer body — is a
  hard error, not a silent pass. Amended 2026-12-21, spec #359 (ticket
  #403): on Kepler the place text is read over the `/ws` connection, not
  `GET /terminal/buffer`, which answers 404 (ADR-0028 is the current rule
  for the read). The other terminal and session calls stay on HTTP. Access
  is conditional, not absent: Kepler accepts a loopback caller with no
  token, which is how the helpers call it, and answers a foreign `Origin`
  with 401 (ADR-0029). Each poll attaches to the terminal with
  `terminal.attachView` and takes the replayed scrollback from the one
  result frame, ANSI escapes stripped. The standalone-line match, the
  250 ms interval, the 5000 ms timeout and the one relaunch stand. Only a
  sentinel wait that runs out while the reads succeed is a wedge. A failed
  read is a hard error with no relaunch: an attach error, a result without
  replay text, a socket that fails or closes before the result, or no
  result within the verification timeout. A reused reviewer terminal
  (ADR-0024) is the exception to the close: only a sentinel below the line
  this launch typed counts (ADR-0028), and a wedge keeps the terminal open
  and injects the same input into it once more, so the closed-terminal
  guarantee does not cover it. After the sentinel the wrapper waits one
  second before attempt 1, so the stage's output cannot push the sentinel out
  of the read between two polls (ADR-0028, ticket #398). The wake gap is filled (#93): a new
  sibling helper,
  `open-wake-session.mjs`, packaged byte-identically beside
  `launch-stage.mjs` in every launching skill, actuated by the wrapper
  as `node "<skill-dir>/scripts/open-wake-session.mjs" <stage> <spec>
  '<resume command>' --agent <agent> --outcome <code>` — the wrapper passes
  the Agent of the slot that gave up (ADR-0016) and the give-up outcome it
  names (`chain_retries_exhausted=2`, `chain_slot_step=3`), not a failure
  mode of `open-grill-session.mjs`,
  because the wake has its own label, prompt and session config and a
  mode flag would couple two routes in one module. It creates an
  opencode session on the task (ADR-0016 is the current rule for the wake's
  agent), labels it `chain #<spec>: wake —
  <stage>` (spec and stage are explicit arguments, never parsed from
  another label), and sends the wake prompt — `WAKE NOTICE — this session is
  a notice for the maintainer; do not run any command or tool.` then `The
  chain parked: the <stage> stage gave up on spec #<spec> — <the route's
  sentence>. The maintainer resumes it with this exact command:` plus the
  resume command verbatim. The route's sentence is picked by the handed
  outcome: after a slot step (a pre-work failure or a crossed model id
  stopped the last filled slot) it reads `the chain tried the filled
  Provider slots in order, and the last failure stopped it`; after exhausted
  retries — the stage's work had begun on that Provider — it reads `its work
  had begun on the Provider it launched with, and its retries stopped it`,
  with no claim to slots the chain never tried. The notice wording is
  deliberate: send-prompt starts an
  agent turn, so the prompt forbids tools and names the maintainer as the
  actor, instead of inviting the wake session to resume the chain itself.
  Recorded 2026-12-09, spec #257's fix wave (ticket #279): the wake takes
  the wrapper's named give-up outcome and the parked sentence follows that
  route. It pins
  no model or effort: the wake is a notice on the task, not a stage, so
  the pin-every-spawn rule does not reach it. Amended 2026-12-07,
  maintainer decision (ADR-0016): the wake opens on the exhausted stage's
  agent. It no longer creates an opencode session by default. It still
  pins no model or effort. Ids reuse the launch
  helper's anchor and bootstrap flags. A connection-level failure
  before a session exists is the only fallback, and it prints
  `error.message` plus the resume command so it is never lost; every
  failure after the session exists is a hard error carrying its id.
  Amended 2026-12-30, spec #492 (ADR-0033): for a launched stage, an attempt
  that exits 0 succeeds only with its attempt's stage ending record; one
  that exits 0 without the record ended without a handoff. The wrapper runs
  the stage once more on the same Provider slot, after printing one
  greppable line, with a fixed notice in the second attempt's prompt: the
  stage ended without handing off, nobody answers questions in this place,
  inspect what was left half-done, finish the work, and end through a helper;
  if a decision of the person is really needed, use the pause. This
  wraparound retry is separate from the five attempts and the slot step: it
  does not consume them and they do not consume it; a non-zero exit keeps
  the five-attempt schedule above. If the second attempt also exits 0
  without the record, the wrapper gives up through the existing route: the
  `FAILED` line names the reason `ended without a handoff`, the stalled
  marker carries the reason value `ended-without-handoff`, the wake actuates
  on the slot's Agent with outcome `endedWithoutHandoff` (code 4), and the
  resume command is the usual one. The five attempts above are therefore not
  the whole retry schedule for an exit 0.
- Each stage's `SKILL.md` pins its model and a default effort from
  `DEFAULTS` (used when the slot omits that variable, not an allowed list):
  - grill-with-spec — `opencode-go/glm-5.3` (effort max)
  - dev-flow — `opencode-go/glm-5.3` (`--thinking max`)
  - implement-spec — `opencode-go/deepseek-v4.1-flash` (`--thinking max`)
  - code-review-loop — `opencode-go/mimo-v2.6-pro` (`--thinking high` — the model's cap: `max` clamps to it)
  - create-pr — `opencode-go/muse-spark-1.3-contributor` (`--thinking xhigh`, provider cap)
  - babysit-pr — `opencode-go/glm-5.3` (`--thinking max`)
  Amended 2026-10-16, spec #160: this list is the default table now recorded
  in `skills/software-factory/scripts/env-defaults.mjs` (each `SKILL.md`
  frontmatter documents the same default, and the verifier compares them);
  `DEV_ENV_MODEL_<STAGE>`, `DEV_ENV_EFFORT_<STAGE>` and
  `DEV_ENV_AGENT_<STAGE>` override model, effort and agent per stage, so the
  effort is no longer fixed at the model's cap. Recorded 2026-10-21, fix
  wave of spec #160 (ticket #173): the agent table's `adapterId` deliberately
  deviates from the spec's "same table" line — `cursor-cli` maps to Kepler's
  `cursor` adapter, not `cursor-cli`, per the local `GET /agent/adapters`
  registry (verified 2026-10-16 and named in the `AGENT_COMMANDS` row
  comment); matching the spec text would break the registry contract.
  Amended 2026-12-16, spec #318: Effort on
  `DEV_ENV_EFFORT[_FALLBACK_N]_<STAGE>` is any shell-safe token; skillbook
  defines no Effort list. `EFFORTS` and the contract's top-level `efforts`
  field are removed. The pin rows above stay as stage defaults, not an allowed
  list. Tokens outside the shell-safe set still hard-error naming the variable.
- Every spawned `pi` command — the stage launch and each sub-agent —
  carries the pins of the slot that launches it: `--provider`, `--model`
  and `--thinking` when the slot supplies them, and the Agent row omits the
  flag a slot does not carry (ADR-0019); never rely on pi's ambient default
  (the kimi-k3 incident: three un-pinned spawns burned the most expensive
  model in the account — the ambient default is an environment fact, not a
  chain decision). Amended 2026-12-09, spec #257's second pause: the
  carried-pin rule has one recorded exception — an Agent with no effort
  surface, no effort flag and no model id carrying the `#variant` suffix,
  drops a supplied effort deliberately. `hermes` has no effort surface, so a
  slot's present effort does not ride the command and the program runs at its
  own default effort (ADR-0019 records the decision and its rejected
  alternatives). The `opencode` row has no effort flag either, but its
  emitted model id is a surface: the effort rides
  `--model provider/model#variant` (ADR-0011, amended with #269). Sub-agents
  run in the foreground inside their stage's terminal — one terminal per
  stage, none per sub-agent — carrying the launching slot's pins; the
  coordinator's turn does not end while a sub-agent is running. Amended
  2026-12-30, spec #492 (ticket #494): the launch of a Claude Code slot sets
  `CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS=0` in the stage program's environment
  so print mode does not stop background tasks after ten minutes; launches on
  other Agents are unchanged.
- The pause path needs no MCP (pi has none configured): on a
  decision-forcing finding the terminal chain stops with a durable review
  report and handoff doc, and the pausing stage opens the grilling session
  itself. `open-grill-session.mjs` creates an opencode session on the task
  through Kepler's agent API (the same loopback server): create the
  session, label it `chain #<spec>: grill-with-spec`, pin its model to the
  grill pin, send the re-entry prompt — so a fresh grilling session sits
  waiting on the maintainer instead of waiting to be noticed. If the agent
  API is unreachable, the stage prints the pause and the maintainer
  re-enters via `/grill-with-spec` manually. Amended 2026-10-10, maintainer
  decision: the pause actuates the grilling session; a passive pause once
  left a settled chain stopped and unnoticed overnight.
- grill-with-spec launches a `chain #<spec>: status` terminal when it
  resumes a chain, and in the Fresh start once the spec is published: a
  plain bash loop (branch log, fix tickets, chain terminals) refreshed
  every 30 seconds — live progress in the Kepler UI, because
  `pi --print` is silent until a stage finishes. Each stage's transcript
  lives in the pi session files under `~/.pi/agent/sessions/<worktree>`.
  Amended 2026-10-10, maintainer decision on the review of `52f6c84`
  (spec #55 finding S3): the timing was decided "when it starts or
  resumes a chain"; amended to the shipped timing — the label and the
  loop's fix-ticket filter both need the spec number, which exists only
  once `to-spec` publishes, and the Fresh start's grilling phase is the
  one interactive stage (the maintainer in the conversation is its live
  view; the headless stages the terminal watches begin after
  publication). Open gaps, left undecided: mid-chain liveness — nothing
  re-launches an exited status terminal between the start/resume
  checkpoints — and the label key assumes one chain per worktree.
  Amended 2026-10-13, maintainer decision (fifth, the wave-7 review's
  S2/B3): the recipe stays this SKILL.md's bash recipe — "one mechanism"
  means the helper is the one stage-launch mechanism, the status terminal
  is not a stage launch, and the scope line decided in the same comment
  as the bootstrap contract (`grill-with-spec/SKILL.md` launches the
  status bash-loop terminal) stands; a helper status mode was rejected —
  it would amend that scope line and grow the helper a mode with no
  model pin and a second internal id source (ticket #103, the extraction
  of the recipe into a helper, was closed as superseded by this
  decision). The snippet's id resolution is the documented two-phase
  flow — on a fresh chain the grilling session's own metadata is the only
  source (`GET /agent/sessions`); the created status terminal seeds the
  anchor; on a resume the check line reads the triple from the matched
  terminal's `GET /terminal/list` entry — session → status terminal →
  anchor, one seeded holder rather than two competing mechanisms, so B3
  is suppressed by documented standard, like B1. Amended 2026-10-13,
  in-ticket design (ticket #114, fifth decision `6135580212`'s fix-ticket
  scope item 2) filling open gap (iii): the single echo sits after the
  triple's resolution and before the fresh path's `POST /terminal/start`
  — both paths print it once, and when that start fails on a reachable
  API the triple is already on the buffer, so the Fresh start's stage
  launch still passes the three explicit flags. A failed status terminal
  costs the live view, not the id bootstrap the fresh launch depends on;
  the recipe does not retry the start — the missing terminal is the
  liveness gap (i), not a bootstrap failure.
- Context travels by pointers, never by conversation: each stage runs the
  `handoff` skill (compacted doc under `.scratch/software-factory/` of the
  shared worktree) and the next session reads
  durable artifacts — the spec issue, tickets, ADRs, `GLOSSARY.md`, the
  untracked review report. The git worktree is shared by every stage. Amended
  2026-10-13, maintainer decision (seventh, `6153458701`): the work stays on
  the branch and the PR it started on — no new branches or PRs mid-work
  unless the maintainer explicitly asks for one; development is forced onto
  the same branch/PR where the work began. A Fresh start creating the
  integration branch and its PR is a start, not a fork; every fix ticket,
  re-entry and wave after it lands there.
- grill-with-spec ends with `to-spec` and no post-grilling questions (seams
  auto-accepted, documented in the spec). On decision re-entry it takes a
  reduced form — new ADRs plus scope-refining comments on the original spec
  issue, no `to-spec`.
- code-review-loop routes: normal findings → dev-flow; clean → create-pr;
  decision-forcing findings (the fix is not obvious, or the needed decision
  cannot be derived from the code, task or spec) → grill-with-spec, which
  pauses the chain on the user. Amended 2026-10-13, maintainer decision
  (sixth): decision-forcing also covers a fix that would change the target
  project's commitments — what the project is or promises — rather than
  satisfy them (the enumerated list and its principle live in
  code-review-loop/SKILL.md §4 and GLOSSARY.md).
- Pins are hardcoded in v1 — a deliberate opencode+kepler-specific exception
  to the book's model-agnostic stance; remote/dynamic pin configuration is
  deferred to #54. Amended 2026-10-16, spec #160 (which closes #54): the pins
  stop being fixed. Every pin resolves from the `DEV_ENV_*` environment
  variables with defaults equal to the v1 pins in the single in-code file
  `skills/software-factory/scripts/env-defaults.mjs`; the v1 fixed-pins
  wording is superseded. An unset environment behaves exactly as v1. The
  per-docker pattern sets `DEV_ENV_PROVIDER` plus `DEV_ENV_API_KEY` with the
  docker's own account; the provider-specific key variables are a manual
  override only. The helpers and the verifier resolve against the one file,
  never against literals, and the operator docs are the repo root's
  `.env.example` plus the pack README.
  Amended 2026-10-21, maintainer decision at the decision-forcing pause of
  spec #160's review (findings 1–2): API keys are provider-environment
  scoped, never environment-generic. `DEV_ENV_API_KEY` is removed from the
  design — the 2026-10-16 sentences above that carry it (the per-docker
  pairing and the manual-override rule) are superseded. A key is carried by
  the provider's own variable. The variable names live in `PROVIDER_KEY_VARS`
  in `skills/software-factory/scripts/env-defaults.mjs`. The value is the
  account for that provider on that docker. Resolution is that one variable:
  set and non-empty after trim wins, and a missing key is a hard error
  naming the provider and the variable to set — no fallback chain, no
  opt-in gate. Zero exposure:
  no API key value ever lands in `env-defaults.mjs`, `.env.example` or any
  git-tracked file; the defaults file carries non-secret values only
  (provider, models, agents, and per-stage default pins). Because the key lives in the
  environment under the provider's own variable, it reaches the launched
  stage already paired with the provider — the built command stays
  byte-identical to the fixed-pins era (ticket #162's tracer bullet). The
  per-docker pattern is `DEV_ENV_PROVIDER` plus the provider's key variable.
  Two open gaps the pause left are filled here. Key transport is
  environment-inherent, not a per-agent mechanism: the environment carries
  the key under the provider's own variable, so the API-path terminal and
  the `nohup`-fallback child both inherit it already paired with the
  resolved provider; an agent that reads a different variable name is an
  implementation detail, not a design change. "The provider requires a key"
  stays hardcoded for v1 — all five allowed providers require one; a
  per-provider requires-key table is deferred until a keyless provider
  exists. The key check is a preflight validation only: the built stage
  command carries no key and no variable prefix, so it is byte-identical
  whether the key resolves or not (the `VAR='key'` prefix mechanism is
  gone). That preflight is the CLI-launched stages' contract. The grill
  stage is an interactive Kepler agent session on its own configured auth;
  it resolves no provider and no key, so it runs no key preflight, while
  its model, effort and agent pins still resolve through `env-defaults.mjs`
  and `DEV_ENV_*`. The deleted opt-in gate's `isSet` helper died with the
  gate it served — deleted, not shared — which is the disposition of review
  finding 7's `isSet`/`readEnv` duplication.
  Recorded 2026-10-21, fix wave of spec #160 (ticket #169, open gap 3):
  the wave's live environment still carried `DEV_ENV_API_KEY` from ticket
  #163, which nothing reads. The wave's own environment file (`~/.dev-env`,
  outside the repo and never committed) now exports the
  provider-environment pattern. That pattern is `DEV_ENV_PROVIDER` plus the
  provider's own key variable. The variable's name lives in
  `PROVIDER_KEY_VARS` in `skills/software-factory/scripts/env-defaults.mjs`.
  The file carries the account under that name and no longer exports
  `DEV_ENV_API_KEY`. `PROVIDER_KEY_VARS` in
  `skills/software-factory/scripts/env-defaults.mjs` does not list that name.
  An already-running process keeps the stale
  variable in its inherited environment until the docker or shell restarts;
  nothing reads it, so it has no effect.
  Amended 2026-10-21, maintainer instruction: provider authentication is
  configured manually for each agent and is never provisioned by the chain.
  The helper selects provider/model pins but does not transmit API keys to
  Kepler or agent commands; its detached fallback removes provider API-key
  and credential-like variables from the child environment. The API path
  uses the Kepler server's user-configured agent login, not a key from the
  helper's invocation environment.
  Amended 2026-10-23, ticket #185: `OPENCODE_API_KEY` is the documented
  name in `PROVIDER_KEY_VARS` in
  `skills/software-factory/scripts/env-defaults.mjs`. `OPENCODE_GO_API_KEY`
  is the deprecated alias in `PROVIDER_KEY_ALIASES` in that file. The credential
  guard compares trimmed keys. `providerCredentialGuard` in
  `skills/software-factory/scripts/launch-stage.mjs` hashes `String(k).trim()`
  in the terminal probe. Spec #184's review, row 7, called that `k.trim()`
  comparison scope creep. The caller hashes the trimmed value from
  `resolveProviderKey`. The test "the provider credential guard compares
  the trimmed key on both sides" passes a non-empty key padded with
  spaces. The guard still runs. The command and the header do not contain
  the key text. A terminal that holds the same padded value makes the
  guard exit 0 and print nothing. The test appends `printf MATCH` and
  reads that sentinel from stdout.
  Amended 2026-12-08, ticket #258: the credential guard is deleted (ADR-0018).
  The launch sends no guard header, waits for no mismatch marker and closes no
  terminal on one. A resolved, missing or whitespace-only provider key changes
  nothing about the launch. The command still carries no key, and the child
  environment still strips every provider key variable, aliases included. The
  paragraphs above stay as the history of the earlier rule.
  Amended 2026-12-08, ticket #261: the grill resolves the Agent of the first
  filled Provider slot and copies that Agent's Kepler adapter (ADR-0019);
  there is no per-stage agent pin. It still runs no key preflight. Its model
  and effort still resolve from the stage defaults and
  `DEV_ENV_MODEL_GRILL`/`DEV_ENV_EFFORT_GRILL`. The paragraphs above stay as
  the history of the earlier rule.
- `GLOSSARY.md` replaces `CONTEXT.md`, adopting the referenced pack's glossary
  convention; ADRs keep living in `docs/adr/`.

Rejected options:

- **Same-session skill chaining**: a session cannot change agent or model per
  stage, and the reviewer would inherit the implementer's context.
- **Sub-agent fan-out per stage**: no fresh top-level context and no durable
  handoff artifacts between stages.
- **npm dependency on the Matt Pocock skills**: they are not on npm;
  skills.sh is their published channel, so they join as referenced skills —
  porting is reserved for skills with no published channel.
- **Helper-packaging registry (one source plus a sync step)**: every skill
  folder must ship its helpers runnable as-is in any agentic environment
  (AGENTS.md: "Skills are self-contained"), so the byte-identical copies
  stand and the pack verifier enforces byte identity against the shared
  sources instead — the accepted cost is a helper fix hand-applied across
  the copies, with drift caught only when `verify` runs.
- Amended 2026-12-19, spec #367: on the hc multiplexer host the wake route
  (`open-wake-session.mjs` via `host-hc.mjs`) starts the giving-up slot's Agent
  interactively with the wake prompt on the argv — never print mode with an
  empty prompt — so the notice stays open until dismissed (ADR-0016 records the
  agent rule). The hc grill conversation
  starts the first filled Provider slot's Agent interactively with that slot's grill
  model and effort when present. Decision-forcing grill delivery is recorded in
  ADR-0025 and GLOSSARY **Loop pause**.

**Consequences**:

- Every stage starts with a clean context; the chain is resumable stage by
  stage.
- The terminal mechanism supersedes the "every hop is a new Kepler session
  (`create_session`)" phrasing in spec #55's Implementation Decisions —
  every stage is still a new session, now a visible terminal one; the
  scope-refining comment on the spec records the decision.
- A pause no longer waits to be noticed: the grilling session opens pinned
  and labeled, and sits `unread` on the task waiting for the maintainer.
- Kepler's `create_session` naming a model or effort for `pi` is refused
  until pi's catalog is cached — moot for the chain, whose pi stages launch
  via the terminal per the launch mechanism above.
- The four own skills must be Skill-tool-loadable in the running environment;
  local dev symlinks them into the user-level skills dir.
- Uncommitted glossary/ADR work sitting in the shared worktree is committed by
  the chain's first ticket.

# Changelog

## 3.8.1

- **Ponytail fixed-path fallback** (#468, #469): `dev-flow`, the
  `implement-spec` launch prompts and the `babysit-pr` launch prompt read
  `PONYTAIL_SKILL_PATH` when it names a readable file, else
  `/opt/ponytail/.claude/skills/ponytail/SKILL.md` when that is a readable
  file, and follow the skill at level `full`. When neither is readable they
  continue without ponytail and say so in the stage report. On a miss, the
  stage adds one comment to the spec issue whose first line is
  `Ponytail was not loaded in <stage>` followed by the paths it tried; a
  repeated run of the same stage adds no second comment. No contract change.
- **Ponytail miss in the pull request** (#468, #470, #471): `create-pr` reads
  the spec issue comments for those miss comments and names the stages that
  ran without ponytail in the pull request body; with no miss the body says
  nothing about it. The pack verifier requires the fixed fallback path, the
  miss comment and the `create-pr` report, and still refuses ponytail in the
  stages where it is off.

## 3.8.0

- **Stage ending record and one wraparound retry** (#493): a launched stage
  attempt now gets `SKILLBOOK_CHAIN_SPEC`, `SKILLBOOK_CHAIN_STAGE`,
  `SKILLBOOK_CHAIN_ATTEMPT` and `SKILLBOOK_CHAIN_WORKTREE`, and its helpers
  write `.scratch/software-factory/stage-ending-<spec>.json` in the shared
  worktree when it launches the next stage, pauses on the person, or declares
  done. On exit 0 the retry wrapper reads only that attempt's record and never
  the output (#421 stays fixed): without the record it prints one `RETRY:`
  line and runs the stage once more on the same Provider slot with a fixed
  notice in the prompt; a second exit 0 without the record gives up through
  the existing route with `FAILED: launch error: ended without a handoff`, the
  stalled marker reason `ended-without-handoff`, the wake and the resume
  command. A record from an earlier attempt or run never counts, and a helper
  run outside a launched stage writes none.
- **Foreground sub-agents** (#494): the chain rules and implement-spec launch
  prompts tell every stage to run sub-agents in the foreground and not end the
  coordinator's turn while one runs; a Claude Code slot's stage program gets
  `CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS=0` so print mode does not stop
  background tasks after ten minutes.
- **Pause and last-stage endings** (#495): `open-grill-session.mjs` writes the
  `pause` stage ending, the new `stage-done.mjs` helper (no arguments, identity
  from the environment) writes `done`, and `babysit-pr` calls it when the PR
  has merged or closed.
- **Status view reason** (#496): the status view lists a stage that ended
  without a handoff among failed stages with its `ended without a handoff`
  reason from the stalled marker, and ignores quoted or echoed `FAILED` lines.
- **Stage endings in stage skills and verifier** (#497): every launched stage
  skill carries the same `## Endings` section, every implement-spec launch
  prompt carries the endings rules, and the verifier fails when a launched
  stage lacks the section or the last stage does not call `stage-done.mjs`.
- **End-to-end give-up flow** (#498): the integration suite runs the exit 0
  without a handoff to give-up and status view route on every multiplexer
  host, with the stub agent.

## 3.7.0

- **Host contract and registry** (#445): hc, Kepler, tmux and none are peers
  behind one host contract and registry (ADR-0032), in detection order. The
  launch, status, grill and wake helpers call the contract only and name no
  multiplexer. `SKILLBOOK_HOST` (`hc`, `tmux`, `kepler`, `none`) picks the
  multiplexer host and wins; an unknown value or a multiplexer host not usable
  in this process is a hard error before any launch path. With
  `SKILLBOOK_HOST` unset, detection is: hc when its terminal variable names a
  live terminal, tmux when inside a tmux session, Kepler when its data
  directory is readable, tmux when only its binary is on `PATH`, then none.
  Kepler resolves its ids inside its own
  module; the Agent table drops its Kepler adapter column and the contract
  artifact keeps its shape and `agentAdapters` values. Stage instructions carry
  one launch command with no `CHAIN-IDS` step or id flags, while the old id
  flags stay accepted and pass through to the multiplexer host unchanged. A
  conformance test runs against every registered multiplexer host, and the
  packaged copies in every stage folder stay byte-identical with the shared
  scripts.
- **tmux multiplexer host** (#446): tmux fills the same contract as hc. A
  place is a tmux window named from the chain label, not a pane or one session
  per stage. Inside a tmux session the window opens in that session; outside
  one the multiplexer host creates the detached session
  `skillbook-chain-<spec>` if it is missing and prints the attach command
  `tmux attach -t skillbook-chain-<spec>`. It works with no TTY and talks to
  tmux only through its command line. It keeps the
  start-line check with one relaunch, reviewer-place reuse across
  `code-review-loop` rounds, the status, grill and wake places, and the
  finished-place rule of ADR-0025 (a bare-shell window frees its name; an agent
  or a running launch script is a hard error). The integration suite runs the
  real tmux program on a throwaway socket for its flows, skips tmux cases with a
  note when the binary is missing, and CI installs tmux.
- **Status view and status place** (#447): `status-view.mjs <spec>` prints the
  view once: branch log, fix tickets, chain places and failed stages.
  Multiplexer hosts with places run that one command in a loop every 30
  seconds in the `chain #<spec>: status` place and reuse a live place. On none
  the status place prints the status command and the stage-log path instead.
  The Kepler-only `kepler-status.sh` script is removed; every packaged copy
  matches the shared script.
- **Pause on the person** (#448): on tmux and none, a decision-forcing grill
  route and a wake also print the pause in the conversation that launched: the
  finding or failure, the handoff path and the exact resume command (ADR-0032).
  On tmux the interactive grill or wake place still opens; hc and Kepler keep
  their existing behavior.
- **Chain files in the shared worktree** (#449): the chain's own files live
  under `.scratch/software-factory/` of the shared worktree instead of the OS
  temp directory: launch scripts, none multiplexer host stage logs, stalled
  markers, the Kepler `nohup` fallback log, and the handoff docs written by
  handoff-step. The environment guide states plainly that an ephemeral
  container loses the worktree and those files as well unless the worktree or
  its branch is pushed.
- **Preflight** (#450): `node "<skill-dir>/scripts/preflight.mjs" [spec]` ships
  in every stage pack. It prints the detected multiplexer host and reason, how
  a person reaches a place there and how to operate the chain, each stage's
  filled Provider slots with each Agent binary on `PATH`, the three packs the
  chain
  calls with their non-interactive install commands (`-g -a <agent> -s '*' -y`),
  whether the chain files folder is writable, the `gh issue list` tracker check,
  the per-stage permissions table and the ready Claude Code settings block from
  the single source `permissions.mjs`. It lists every missing item and exits
  non-zero, reports a missing Provider order first, makes no model call and
  starts no Agent; launch still hard-errors naming the missing Provider variable.
- **Environment guide and Where you run** (#451): one guide at
  `skills/software-factory/docs/environments.md` covers hc on a dev-server,
  Kepler, tmux only, no multiplexer (CI or a cloud container) and adding a
  multiplexer host, with the pack install steps, the minimum `DEV_ENV_PROVIDER`
  and `DEV_ENV_MODEL_<STAGE>` variables, multiplexer host selection, chain
  files and the permissions table. Every stage skill carries the same short
  "Where you run" section pointing to the preflight.
- **Multiplexer-neutral docs and multiplexer-name verifier** (#451): the stage
  skills, pack README and glossary stop naming a multiplexer where they
  describe the chain; text specific to a multiplexer host lives in the guide
  and that multiplexer host's notes. ADR-0022 and ADR-0025 are amended for
  every multiplexer host, and ADR-0032 records the filled gaps
  (preflight command, detached tmux session, guide path, permissions source).
  The verifier fails when a multiplexer name appears in a helper outside its
  multiplexer host module or registry, in a stage skill, the pack README or the
  glossary, and checks the guide, the identical "Where you run" sections and
  that the permissions table and Claude Code settings cannot drift from
  `permissions.mjs`.

## 3.6.0

- **untangle-with-spec** (#429): second software-factory chain entry beside
  `grill-with-spec`. It follows installed `untangle-codebase` steps 1–3,
  publishes an Untangle map (never `ready-for-agent`) and the first Block spec,
  and hands off to `dev-flow` on the same tail as grilling. Reuses `GRILL`
  model and effort pins with no contract change. References `untangle-codebase`
  from `caldoai/skills` (skills.sh). ADR-0031 records the entry, one Block per
  PR, and the shared pins.
- **Untangle map and status place** (#441, #442): `untangle-with-spec`
  recognises the open map by the `Untangle map` title prefix, names it and
  publishes nothing when a new refactor is asked for while one is open, and
  links each published Block spec in its map checkbox line on Fresh start and
  Continue. Both entry skills pass the spec number directly to
  `open-status-place.mjs`, which now refuses an empty or non-numeric spec with
  its usage error; every packaged copy matches the shared script.

## 3.5.0

- **Per-stage Provider** (#426, #427): each Stage can resolve its own Provider
  order from `DEV_ENV_PROVIDER_<STAGE>`,
  `DEV_ENV_PROVIDER_FALLBACK_1_<STAGE>` and
  `DEV_ENV_PROVIDER_FALLBACK_2_<STAGE>`. When a stage sets at least one of its
  three variables, only those three count for that stage and an unset position
  is an empty slot; when it sets none, the general `DEV_ENV_PROVIDER*`
  variables apply as before. The Provider still binds its one Agent, the
  per-stage names travel in the carried pin environment and the resume
  command, and an off-list per-stage Provider is refused naming the variable
  read. ADR-0019 records the amendment; the contract keeps its shape and
  version while regenerating its source hashes.

## 3.4.0

- **Mux integration suite** (#359–#365, ADR-0026–0030): `npm run test:integration`
  runs chain place operations across hc, Kepler, and no multiplexer host with a mux filter
  (`MUX_HOSTS`: any subset of `hc`, `kepler`, `none`; default all three). GitHub
  runs it on the fakes for every pull request. The Kepler adapter reads place
  text over `/ws`; lab probes use throwaway servers and skip when env is unset.
  The xai stub agent (`grok` on `PATH`) and nine flow scenarios run unattended.
  `npm run smoke:grok` launches one real Grok Build invocation by hand, outside
  CI and the suite.
- **Stage start check** (#359): on every multiplexer host, each stage now waits one second
  after its start line before the agent starts, so the launch check can read the
  line before the agent's output scrolls it away. When a later review round
  reuses its reviewer place on hc or Kepler, a start line counts only below the
  line that launch typed, so one left on the screen by an earlier round does not.
- **Kepler status panel** (#359): a chain place whose text cannot be read is
  listed as `(unreadable)` under failed stages, no longer passed over as if it
  had not failed. When the terminal list itself cannot be read, both terminal
  sections show `(unreadable)`. The fix-ticket list works again: it shows the
  spec's open tickets, where the `gh` call used to fail and list none.
- **Wrapper Node path** (#359): with `CHAIN_NODE` unset, the stage wrapper kept
  literal quotes around its Node path, so the path named no program. Each helper
  the wrapper runs through it failed: the usage-limit classifier, the stalled
  marker, and the wake after the last failure. They now run.
- **Second usage limit** (#359): on the last Provider slot, the retry after a
  usage-limit wait lost its output on GNU `mktemp`, so a second limit counted as
  an ordinary failure. It now waits again.
- **Successful stage** (#421): a stage that exits 0 is a success, whatever its
  output says. A stage that only mentioned a usage limit, such as one working on
  this code, ran again: at once on the next filled Provider slot, or after a wait
  on the last one.
- **Old reset time** (#422): the reset time of a usage limit can be read from an
  old timestamp in the output, such as a log prefix. A passed reset gave a
  one-second wait every time, so the agent was relaunched about once a second
  until six hours of waiting were used up. It is still retried after one second
  the first time; hit again after a wait, it now waits thirty minutes, up to the
  same cap.

## 3.3.0

- **Chain unstick** (#367): finished hc places with a bare shell free their name
  before a later stage launch (ADR-0025); decision-forcing grill routes deliver
  into a live grill agent or free a bare-shell holder; provider usage limits step
  to the next filled Provider slot or wait with a `WAITING:` line instead of
  exhausting retries; hc grill and wake start interactively with the prompt on
  the argv; give-ups and hard `name_taken` writes
  `.scratch/software-factory/stalled-<spec>.json`; later `code-review-loop`
  rounds review the delta since the last reviewed HEAD and file unchanged-code
  nits as `follow-up` issues (ADR-0024). Closes #358.

## 3.1.0

- **Ponytail load** (#347, #346): `dev-flow` reads `PONYTAIL_SKILL_PATH` and
  follows that skill at level `full` for the whole stage; implement-spec launches
  pass the same instruction to every implementer sub-agent. When the variable
  is unset or not a file, the stage continues, reports that in its stage
  report, and must not fail.
  `grill-with-spec`, `create-pr`, and `babysit-pr` do not load ponytail.
- **Shortcut PR section and review treatment** (#348, #346): `create-pr` lists
  added `shortcut:` comments with `list-shortcuts.mjs` and includes a
  **Deliberate shortcuts** section in the PR body. `code-review-loop` treats
  those lines as accepted debt, not findings, unless the shortcut weakens
  trust-boundary validation, data-loss handling, security, or accessibility.
- **Persistent reviewer** (#349, #346, ADR-0024): a later `code-review-loop`
  round on the same spec and integration branch reuses the existing reviewer
  conversation through the multiplexer host's adapters; axis sub-agents still start fresh each
  round. Routes to `dev-flow`, `create-pr`, and `grill-with-spec` still open a
  new conversation. When the reviewer conversation is gone, the next round
  starts a fresh coordinator that reads earlier review reports.
- **create-pr shortcut lister** (#352, #346): `shortcut-debt.mjs` ships beside
  `list-shortcuts.mjs` in create-pr's script folder; the pack verifier fails when
  that sibling is missing.
- **Reused reviewer sentinel** (#353, #346): on hc and Kepler reuse paths,
  stage start confirmation matches the sentinel only in text appended after
  injection, so scrollback from an earlier round does not count.
- **Kepler reviewer reuse** (#354, #346): `findLabeledTerminal` matches live
  list entries by documented `id` and skips exited or closing terminals; when
  none match, the round starts a fresh terminal.
- **implement-spec ponytail miss** (#355, #346): every implement-spec launch
  prompt states that a missing ponytail path is reported in the stage report and
  that the stage must not fail; the pack verifier rejects the short wording.
- **create-pr body on every finish path** (#356, #346): draft, ready, and
  no-open-PR finish paths all apply the written PR body with `--body-file`
- **Shortcut comment classifier** (#357, #346): the lister and
  code-review-loop accepted-debt path match only comment-introduced `shortcut:`
  markers (`//`, `#`, `/*`, ` *`, `--`, `<!--`, `;`), not the word in prose,
  string literals, or regex sources.
  (draft runs `gh pr edit` before `gh pr ready`); the pack verifier rejects a
  finish path of that class that omits the body-file write.

## 3.0.5

- Re-bump above main 3.0.4 (#341) so this pull request stays mergeable. No behavior change. The #281 frontier notes stay under 3.0.3.

## 3.0.4

- `copilot-review-smart`: compare real paths in the tick entry guard so invocations
  through a symlinked skill directory or a path containing spaces reach the normal
  missing-scope failure instead of exiting silently (#337, #338).
- Scrub concrete dev-server identifiers from the public watchdog research note,
  replacing them with placeholders while keeping conclusions and command shapes
  (#337, #339).
- Factor shared symlink setup for tick entry missing-scope tests in
  `copilot-review-smart` (#344).

## 3.0.3

- Land ADR-0023, "A factory stage commits without asking": the maintainer
  ratified the commit-without-asking policy as its own decision. ADR-0022 no
  longer carries the commit-permission paragraph and returns to its
  running-conversation subject. The five software-factory stage instructions
  re-attribute their Handoff rules commit sentences to ADR-0023 while the
  opening-flow sentences keep ADR-0022; the byte-identical Handoff rules blocks
  and their fixture move together. The glossary's Chain entry and the
  verifier's required phrases are unchanged (#312).

## 3.0.1

- CI and contract-provenance fix: the `DEV_ENV` contract gate stays green after
  squash merges that regenerate the artifact on a PR branch (#326, #327, #328).
  Nothing changes for skill users or dev-server sessions — the contract body is
  unchanged; only `source.commit` moves or is kept as provenance when the
  Definition bytes still match.

## 3.0.0

- The stage launcher accepts any non-empty Effort that passes the same
  shell-safe token rule `chain-wrapper.mjs` uses for flag values; unsafe tokens
  still hard-fail with an injection-safety error (#318, #319).
- Remove `EFFORTS` from `env-defaults.mjs` and the top-level `efforts` field
  from the published `contracts/dev-env.contract.json` (#318, #320). Skillbook
  no longer publishes an effort list; stages run with whatever effort they are
  given. Stage `DEFAULTS` are unchanged.
- Update the glossary, software-factory pack README, ADRs, grill helper help,
  `.env.example`, verifier fixtures, and the rest of the tracked tree so no
  line states or implies a closed Effort set; stage `DEFAULTS` pin rows stay as
  defaults (#318, #321, #324, #325).
- This is a **major** release because the published DEV_ENV contract drops
  `efforts`. Merge only after the dashboard stops requiring
  `definition.efforts` (see
  [dashboard#155 comment](https://github.com/dyegolara/dashboard/issues/155#issuecomment-7784705745)
  and [dashboard#159](https://github.com/dyegolara/dashboard/pull/159)).

## 2.2.1

- Fix the CI `verify` gate when the GitHub API rate-limits the upstream drift
  check: the workflow now passes its GitHub token to the check so its API reads
  run authenticated, and `--report-only` never fails the gate, including when
  the upstream cannot be read (it prints a `[WARN ]` and skips the drift check).
  The docs now describe that report-only behavior. This is a CI-only fix:
  nothing changes for participants of Agora or users of the skills (#304, #305,
  #306, #307, #308).

## 2.2.0

- Add the `babysit-pr` software-factory Stage: it starts when `create-pr`
  finishes with the PR open and ready and stays attached to that one PR — one
  babysitter per PR, locked by `owner/repo#number` — until it is merged or
  closed. It watches conflicts, version collisions, CI failures, review
  feedback and stalled chains; reacts through the Chain (draft + one owner
  message + rebase/version re-bump/tests, CI failures published as
  `ready-for-agent` sub-issue fix tickets before an `implement-spec` →
  `code-review-loop` run, review feedback through `dev-flow` re-entry,
  decision-forcing comments through `grill-with-spec` re-entry, or resume from
  the last handoff doc or review report); every PR comment or reply it writes
  carries `<!-- babysit-pr -->`, and each reply names the comment it answers
  by URL alongside the commit that addresses it; and guards no merge, no
  deploy, draft before force-push, a 3-attempt retry cap and a 2-minute
  base-push debounce. Its decision-forcing grill re-entry prompt reads the
  grill-with-spec `SKILL.md` paths, follows its Re-entry section, and carries
  the handoff doc, the review report, the spec issue and the decision-forcing
  finding. Its Model pin is `opencode-go/glm-5.3` at max Effort
  (#290, #292, #297, #298, #299, #303).
- Add the deterministic `pr-status.mjs` signal check any multiplexer host can poll for
  one PR: it emits JSON with one entry per watched signal (conflict with
  `UNKNOWN` mergeability retried with bounded backoff, version collision even
  without file conflicts, CI failure on the head sha, unaddressed owner or
  house-agent review feedback, and a draft PR idle for 2 hours), with a
  mocked-GitHub test suite in the `test:scripts` gate (#289).
  The helper ships only with `babysit-pr`, the one Stage that runs it; the pack
  verifier keys it the way it keys `open-grill-session.mjs` (#294). An entry
  with `resolved: false` is not clean: `babysit-pr` re-runs `pr-status.mjs`
  before standing down (#296). A comment carrying `<!-- babysit-pr -->` is
  never new review feedback and clears only the comments whose URL it names;
  an earlier PR-author comment never suppresses later owner or house-agent
  feedback; a later top-level comment naming an inline review comment by its
  URL or `#<id>` is its reply and addresses it; `#<id>` and comment URL
  naming match on a digit boundary so `#101` never addresses `#10`
  (#298, #299, #301, #302).
- `create-pr` no longer ends the Chain at the ready PR: after the closing
  links are set it calls `handoff-step` and launches `babysit-pr` through the
  pack helper with pointers to the ready PR, review report and spec. ADR-0022
  records the handoff, and the pack verifier checks the new stage's pins and
  packaged helpers on every cross-checked surface (#291). The verifier also
  holds `babysit-pr` to the Chain's `handoff-step` call and its three launch
  prompt reads, as it does every other chain call site; each call site's reads
  are checked inside its fenced launch and re-entry snippets, never across the
  whole text or prose alone, and `code-review-loop`'s re-entry fence carries
  its `grill-with-spec/SKILL.md` read (#295, #300).
- The DEV_ENV contract is regenerated for the `BABYSIT_PR` Stage and its
  `babysit-pr` launch name; the glossary counts six chain positions, and the
  book's tables and documentation follow the five chain skills.

## 2.1.0

- The pack helper opens the next place through the multiplexer hosting this
  conversation. Kepler, hc, and a conversation with no multiplexer are peers
  behind one contract, and the launch helper splits into the chain script and
  those multiplexer host modules (ADR-0022, #166, #286). An hc place copies the hosting
  terminal's `herdr.space` label, keeps this conversation as its parent, and
  starts the Agent where Kepler leaves an unread session.

## 2.0.1

- The conversation that was asked starts the next stage as a new conversation
  in whatever is hosting it, and says here whether that start happened. It
  does not list the conversations in the folder or stop because a neighbor
  has nothing attached. When a stage commits, the commits land on the
  integration branch that conversation is already on, and the stage does not
  stop to ask permission (ADR-0022, #256, #281).

## 2.0.0

- A Provider runs as one Agent (`openrouter`/`pi`, `opencode-go`/`opencode`,
  `openai`/`codex`, `xai`/`grok-build`, `anthropic`/`claude-code`,
  `copilot`/`copilot`, `nousresearch/portal`/`hermes`). The launch reads the
  three Provider slots and walks them in order; a set `DEV_ENV_AGENT_<STAGE>`
  is ignored, and there is no default Provider. The grill and the wake open on
  the slot's Agent, the wake receives it from the retry wrapper, and a program
  that fails before the stage began its work steps to the next filled slot
  (ADR-0019, ADR-0020, #257). The contract is version 2 and publishes the
  pairs and the slot names; `cursor-cli` leaves the roster and the launch no
  longer preflights the provider account (ADR-0017, ADR-0018).
- When every filled Provider slot carries a crossed model id, the one-command
  form stops on the last slot's problem — its model id and Provider — matching
  the retry wrapper and ADR-0019 (#266).
- The review's derivable maintenance, with no behavior change: the Agent
  launch table's "an absent model id or effort drops its flag" shape lives
  once, in a helper the rows call; the launch helper's slot resolvers are
  named for what they return (`stageSlots`, `firstUsableSlot`); and the
  test-only `resolveProvider` middle man is gone (#267).
- The opencode launch row emits the reasoning effort on the model id —
  `--model provider/model#variant` — because the installed `opencode run`
  (2.4.6) has no `--variant` flag. A missing effort drops the suffix; a
  missing model passes neither, since the id is the effort's only carrier
  (ADR-0011, #269).
- A stage launch writes the retry wrapper byte-identically to a temp file and
  injects one short `bash <file>` line instead of the ~9 KB wrapper line the
  terminal's input path silently truncated, leaving the shell at a
  continuation prompt. The sentinel check, stepping, retries, FAILED markers
  and the `resume with:` command are unchanged (#257, #268).
- A hermes grill — the Provider's Agent has no Kepler adapter — falls back to
  the manual re-entry pause before any fetch: the pause names hermes and
  prints the re-entry prompt, while every other pin failure stays a hard
  error (ADR-0019, #257, #261).
- A slot's present Effort drops deliberately when its Agent has no effort
  surface: `hermes` runs at its own default effort, with no step and no
  error. The row comment, the test and the chain rules' exception clause carry
  the code-side record; a stage's sub-agents are recorded as running headless
  inside its terminal, on the launching slot's Agent and pin (ADR-0019, #270).
- The docs that spell the slot variable scheme — the `.env.example` header,
  the glossary's Provider entry and ADR-0019 — point at the owner,
  `PROVIDER_SLOTS` in `skills/software-factory/scripts/env-defaults.mjs`; no
  name changes and no doc becomes a second definition (ADR-0012, #271).
- The glossary's Model id entry matches the definition: a present id whose
  prefix is not the slot's Provider fails that slot before the program
  starts, and nothing grants ownership by catalog listing (story 26, #272).
- The chain scripts' derivable maintenance, second round: the missing-Provider
  and no-Kepler-adapter errors live once in the launch helper and the grill
  and wake call them, the retry wrapper's outcome codes are named where it
  compares them, and the terminal input's per-line guard is documented as the
  defensive bound it is — no stepping, retry, marker, wake or grill behavior
  changes (#273).
- The wake's parked notice describes the real give-up route: the chain tried
  the filled Provider slots in order, and the last failure stopped it. It no
  longer claims retries a pre-work failure or an all-crossed order never made;
  the resume command still travels verbatim (stories 24–25, #274).
- The definition splits along its two tasks, with no behavior change: the Agent
  launch table and its emission (`AGENTS`, `AGENT_COMMANDS`,
  `MODEL_ID_FORMATS`, `buildAgentCommand`, `flag`, `isAbsent`) live in
  `agent-commands.mjs`, while the pin definition and its resolution stay in
  `env-defaults.mjs`. The launch and wake helpers, the contract generator,
  the harness and the tests import the new module directly; the grill resolves
  its adapter through the launch helper's check with the slot's Agent. It
  joins the packaged byte-identical set, and neither module re-exports the
  other's names (ADR-0021, #275).
- The launch helper's adapter check takes the Agent and looks its own row up
  in the Agent launch table. The grill and the wake hand it the Agent only —
  not the row they already resolved — and every failure keeps its text and
  code: the grill names the slot's Provider, the wake's unknown Agent fails
  first with its own message, and hermes still fails before any session
  (ADR-0019, #276).
- The flag helper's hook is named for what it does: its `shape` argument
  shapes the emitted flag value and may read a second slot field the row
  supplies. The `opencode` row's model flag deliberately folds the slot's
  Effort into the id, its only carrier (ADR-0011 as amended, #269), and a
  reader now sees the fold named at the hook and at the row. The same argv,
  the same missing-Effort and missing-model drops (#277).
- The grill helper stops re-exporting the launch helper's no-Kepler-adapter
  code: its callers import the code from `launch-stage.mjs`, where the check
  and the error live, and the grill's route still catches that shared code.
  A hermes grill still pauses before any session exists, naming the Agent, and
  the manual re-entry route is unchanged (#278).
- The wake's parked sentence is picked by the give-up route the retry wrapper
  hands it as `--outcome`: a slot step keeps the walked-slots story, and
  exhausted retries tell the stayed story — the stage's work had begun on the
  Provider it launched with, and its retries stopped it. The notice still
  names the stage and the spec, hands the resume command verbatim and tells
  the maintainer to run nothing (#257, #279).
- The recorded Effort drop rule takes ADR-0011's formulation: a slot's
  present Effort drops deliberately only when its Agent has no effort
  surface — neither a flag nor a model id carrying the `#variant` suffix —
  and `hermes` runs at its own default effort. The `opencode` row's emitted
  model id is a surface, so its Effort rides `--model provider/model#variant`.
  The glossary, ADR-0006's carried-pin amendment and the chain skills' rule
  sentence say it the same way, with no behavior change (spec #257, #280).

## 1.5.1

- A failed chain stage opens its wake on that stage's agent. An empty
  `DEV_ENV_AGENT_<STAGE>` still launches the default agent. The wake pins
  no model and no effort (ADR-0016, #246).
- The DEV_ENV contract records the commit that last touched
  `env-defaults.mjs` on this history. The previous stamp named the
  pre-squash commit, so a fresh emit rewrote the artifact.

## 1.5.0

- A chain stage runs a user-invoked skill through an agent step
  (`handoff-step`, `to-tickets-step`, `to-spec-step`,
  `grill-with-docs-step`). The step reads the installed skill file, so a
  harness that refuses the Skill tool can still follow `handoff` and the
  other locked skills (ADR-0014, #233).
- Headless `cursor-cli` stages pass `--trust`. The pack contract fails if
  that flag is dropped, so a launch does not stop on the workspace-trust
  prompt (#233).

## 1.4.9

- The three `package.json` repository errors interpolate one shared
  `REPOSITORY_REMEDIATION` constant, so the remediation message is spelled
  once. Thrown strings are unchanged (#216).

## 1.4.8

- `repoFromRepositoryField` judges the repository url with `isNonBlankString`,
  the predicate the check already uses. The predicate's test is unchanged (#210).

## 1.4.7

- The contract tests' fixture-root helper is `sourceFixtureRoot`, naming the
  `package.json` and committed source it builds. Assertions are unchanged
  (#217).

## 1.4.6

- The contract tests' `gitRoot` takes the `package.json` to write, defaulting to
  the repository fixture, so `packageJsonRoot` passes its argument through and
  each fixture root writes `package.json` once. Assertions are unchanged (#211).

## 1.4.5

- A test pins the check's silence on byte-only drift when a hand edit blanks
  `source.repo` and the commit stays usable: the one problem is the repository
  mismatch, not a false "content matches the generator" claim (#214).

## 1.4.4

- `sourceCommitProblems` switches on the frozen `SOURCE_AT_COMMIT_STATES`
  map. The switch has no `default` branch. `SAME` returns no problems.
  `ABSENT` and `DIFFERENT` keep their `REGENERATE_ARTIFACT` strings. An
  unhandled state fails when `checkContract` spreads the return (#215).

## 1.4.3

- A hand edit that blanks `source.repo` now names the non-source drift beside
  the repository mismatch: the check regenerates from the `package.json`
  repository without a `source` record, like the unusable-commit path (#213).
- The contract check's rebuild block carries one named usable-source-record
  decision, `regenerationSource`, so the repo fallback and the both-usable
  branch condition are answered once. Problems, branch conditions, and the
  `reportDrift` path are unchanged (#218).
- The contract check binds the full 40-hex commit SHA test once. The bad-commit
  problem and the usable-source decision share `commitIsUsable` (#229).
- The contract check names its usable source record `usableSourceRecord`, apart
  from the artifact's `source` field ({repo, path, commit, sha256}) (#230).

## 1.4.2

- The contract check reports drift on its rebuild path through one
  unexported `reportDrift` closure. Problem strings and their order are
  unchanged (#212).

## 1.4.1

- `contract:emit` records `source.commit` as the last commit that touched
  `skills/software-factory/scripts/env-defaults.mjs`, and reads `source.repo`
  from `package.json`'s `repository` field. Regenerating on the same history
  rewrites nothing. On this history the recorded commit moves to `d83ae67`
  and `source.sha256` stays (ADR-0010, #190).
- skillbook publishes the definition in `contracts/dev-env.contract.json`.
  The dashboard owns the values in its database and reads that artifact
  directly. It keeps no vendored copy, and this repo adds no cross-repo
  drift check (ADR-0012, #191).
- CI runs `npm run verify && npm test` on pull requests and on pushes to
  `main`. `verify:contract` inside that gate fails a hand edit of the
  artifact (#191).
- The glossary defines definition and values. ADR-0006 points at the code
  that owns provider key variables, records the #185 rename, and notes the
  credential guard's tested trim. ADR-0010 and ADR-0011 use the numbered
  heading form (#192).
- `buildContract` takes one `source` object, and the check's problem
  strings share one remediation message (#193).

## 1.4.0

- The `opencode-go` Provider key is `OPENCODE_API_KEY` — the name every harness
  and the model catalog read. `OPENCODE_GO_API_KEY` stays a deprecated alias
  read during the transition, so an existing dev-server keeps its key; the
  documented spelling wins when both are set (#185).
- Model ids are emitted in the form each agent accepts: `provider/model` for
  `pi` and `opencode`, the bare model id for `claude-code`, `codex`, `grok`
  and `cursor-cli`. `DEV_ENV_MODEL_<STAGE>` keeps one canonical form and the
  shape rule lives at emission, next to each `AGENT_COMMANDS` row's flag
  evidence (ADR-0011, #186).
- The `DEV_ENV` contract ships as generated
  `contracts/dev-env.contract.json`: `contractVersion`, the source
  repo/path/commit and source SHA-256 digest it was generated from, the allowed
  Providers, Effort values and agents, each Provider's key variable, the
  agent→adapter map, the launch stage set and every Stage's default assignment
  (ADR-0010, #187).
- `npm run verify:contract` is the offline drift check: it regenerates the
  contract from `env-defaults.mjs` and fails on any drift or hand edit, and
  `npm run verify` keeps it in its network-free core; `npm run contract:emit`
  regenerates the artifact (#187).

## 1.3.0

- Add `skills/software-factory/scripts/env-defaults.mjs`: the single source of
  the chain's pins and resolution rules, so every pin resolves from the
  environment (`DEV_ENV_*`) and falls back to the current values (#161, #162).
- Route every launch helper pin through that resolver; the verifier follows the
  file and `.env.example` documents the provider-environment pattern (ADR-0006
  amendment, #163).
- API keys are provider-environment scoped: each docker sets
  `DEV_ENV_PROVIDER` plus that provider's own key variable; a missing key is a
  hard error naming the provider and the variable to set, and nothing is
  injected into the launch command (#167, #169). The key preflight is the
  CLI-launched stages' contract — the grill stage runs as an interactive
  Kepler agent session on its own configured auth.
- Rename the generic command builder to `buildStageCommand` and the pin field
  to `effort`; the GRILL-rejection and shell-quoting rationale is recorded in
  ADR-0006 (#168).
- The fixture harness proves the key design end to end: byte-identical
  commands, missing-key hard errors, and the `nohup` fallback carrying the
  environment (#170).
- Extend the fixture harness so a `DEV_ENV_` launch produces the resolved pinned
  command end to end (#164, #165).
- `create-pr` step 4 uses the branch's PR in whichever state it is — draft or
  ready — and never opens a second one (#171).

## 1.2.1

- `copilot-review-smart`: newer Tick observations supersede stale closure
  evidence, and Listener Tick timeouts allow decision-command process groups
  to clean up before forced termination.

## 1.2.0

- `copilot-review-smart`: agent-native LLM decider — the three-layer decision
  source (explicit decision command, model + credential pair, auto-discovery
  of the invoking agent session, or the handled none case) records
  `decision_source` on every decision and treats a missing decider as a
  configuration gap instead of burning the failure budget or escalating
  (ADR-0007).
- `copilot-review-smart`: read-only observability surface — a separate
  loopback REST API (`/health`, `/timeline`, `/flows`,
  `/flows/:owner/:repo/:num`) that projects the persisted Tick and Listener
  state, plus a coloured TUI client of the same contract (ADR-0009).
  `next_check_at` and the per-PR Tick history are persisted so the Stage
  sequence and the schedule survive the process.
- Add the software-factory pack: grill-with-spec, dev-flow, code-review-loop,
  and create-pr, four chain skills that wrap the referenced Matt Pocock pack
  into one path from a rough idea to a ready PR. Each stage is a new session on
  a pinned agent and model; the chain mechanism is recorded in ADR-0006.
- Add the chain's launch mechanism under the four-piece contract:
  `launch-stage.mjs` starts each pi stage in a visible
  `chain #<spec>: <stage>` Kepler terminal (explicit spec argument,
  chain-labeled anchor preference, explicit id flags for fresh runs,
  connection-level-only `nohup` fallback), and `open-grill-session.mjs`
  actuates the decision-forcing pause by opening and pinning a fresh
  grilling session on the task. The injected command runs under a retry
  wrapper around the pinned agent command — 5 attempts with exponential
  backoff (~10-minute window) — and the helper's post-injection check polls
  the terminal buffer for the wrapper's sentinel, closing and relaunching a
  wedged terminal once; on exhaustion the wrapper leaves a FAILED marker
  (stage, spec, the exact resume command) and actuates a sibling wake helper,
  `open-wake-session.mjs`, an unread notice session on the task carrying
  that resume command. grill-with-spec keeps a live `chain #<spec>: status`
  terminal (a plain bash loop refreshed every 30 seconds).
- Add the Matt Pocock pack as referenced skills (published from skills.sh):
  one install command in the book's skills:install script, two
  published-channel checks in the publishing verify, and referenced-skills
  rows in the book's tables.
- Add verify:software-factory, the pack-contract check for the four chain
  skills' frontmatter and ADR-0006 model pins, plugin registration, the pack
  README and the book's table rows, and the Matt Pocock dependency
  references, wired into npm run verify. It also checks that the three
  packaged helpers (`launch-stage.mjs`, `open-grill-session.mjs`, and
  `open-wake-session.mjs`) exist and are
  referenced — all three are packaged byte-identically to their shared
  sources, `open-grill-session.mjs` by code-review-loop's decision-forcing
  route — that both pin tables match their records, that every launch
  snippet carries the exact `<stage> <spec> '<pointers>'` arity and, on
  grill-with-spec's Fresh start, the three explicit
  `--repo-id/--worktree-id/--task-id` flags, that the launch construction
  wraps the pinned command in the bounded retry wrapper (the wrapper's
  give-up path carries the FAILED marker and references the wake helper,
  and the pinned command inside it keeps the explicit
  `--provider/--model/--thinking` flags), that every spawn snippet carries
  an explicit --model — checked separately from the launch snippets — and
  that the `## Handoff rules` blocks closing `dev-flow` and
  `code-review-loop` are byte-identical. Offline.
- Document the Kepler local API the helpers wrap in the pack's
  `docs/kepler-api.md`: verified terminal and agent endpoints, their
  request/response shapes, and the probe recipe that settles a new endpoint.
- Teach the grill-with-spec Re-entry to list a decision's open gaps in
  its scope comment, so the implementer fills them in-ticket and records them
  in the ADR instead of making its own design call.
- Extend the decision-forcing rule: a fix that would change one of the
  project's commitments — what the project *is* or *promises* — instead of
  satisfying them routes to `grill-with-spec`; a fix that satisfies them
  stays normal.
- Migrate the glossary to GLOSSARY.md, replacing CONTEXT.md.

## 1.1.0

- Add copilot-review-smart v2.3.0's webhook-first Listener, Expectation
  fallback, lifecycle management, and deployment resources.

## 1.0.0

- Baseline: repo versioning introduced (VERSION + CHANGELOG + version-bump CI
  check). Collection state: own skills, copilot-review-smart (single-PR
  invocation + JSON tick reporting), the ported pstack pack, and pointers to
  dyegolara's published auth skills.

### Prior history (pre-versioning, by date)

- **2026-09-02** — Initial skillbook: `copilot-review-smart` as an Agent Skill
  + Claude Code marketplace plugin; auth skills (`lnurl-auth`, `nostr-auth`)
  added by reference to their published channels (npm + skills.sh), never by
  copying repos.
- **2026-09-04** — `nostr-auth` goes official: published to npm (v1.0.0),
  skills.sh and ClawHub; `copilot-review-smart` v1.2.0 rebase-retry policy
  (anti-deadlock) and the WIP/active-work guard (never interrupt a working
  agent).
- **2026-09-07** — Engineering-skills infrastructure (CLAUDE.md, docs/agents,
  docs/adr); `copilot-review-smart` v2.0.0 portable reference script +
  restructure; v2.1.0 migrates `pr_monitor` to `.mjs` with the script-standard
  ADR; loop README with mermaid diagrams; deployed cron migration docs.
- **2026-09-08** — `copilot-review-smart` v2.2.0: 6h conflict-retry window,
  English operator output, deterministic decision seam + domain ADRs (#8);
  offline unit coverage for deterministic decision gates and cache
  invalidation (#9); single-PR invocation + JSON tick reporting (#15).
- **2026-09-15** — `pstack` ported into the book as ported skills, upstream
  provenance tracked (#27).
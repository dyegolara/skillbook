#!/usr/bin/env node
/**
 * verify-software-factory.mjs — the software-factory pack contract.
 *
 * Checks over skills/software-factory as an artifact, fully offline:
 *   1. the five chain skills exist with spec-conformant frontmatter (name
 *      matches folder, description present and <=1024 characters) and carry
 *      the model and effort defaults recorded in env-defaults.mjs
 *      (DEFAULTS.stages.<STAGE>) — the verifier follows the file, never pins;
 *   2. every chain skill is registered in the plugin manifest;
 *   3. the pack README exists, its chain-map pin rows cross-check against the
 *      DEFAULTS table (every stage's model and effort, so a missing row, a
 *      malformed row or a drift is a pack-contract problem), and the book's
 *      tables carry the pack's rows (README "What's inside", AGENTS "Own
 *      skills");
 *   4. the referenced Matt Pocock pack is wired as a dependency: its row in
 *      both books' referenced-skills tables, both published-channel checks,
 *      and the skills:install command;
 *   5. the pack helpers exist and are referenced: every SKILL.md stage
 *      launch goes through launch-stage.mjs with the explicit `<stage> <spec>
 *      '<pointers>'` positionals, code-review-loop's decision-forcing route
 *      goes through open-grill-session.mjs, and every launching skill
 *      packages the helpers in PACKAGED_HELPERS byte-identically to their
 *      shared sources, with open-grill-session.mjs keyed to
 *      GRILL_ROUTE_SKILLS and pr-status.mjs keyed to PR_STATUS_SKILLS;
 *   6. the launch, grill and wake helpers resolve through env-defaults.mjs,
 *      agent-commands.mjs and the host contract: the helpers name no
 *      multiplexer host module directly, the Agent names import the launch
 *      table directly, and the adapter configured for the multiplexer host and
 *      its pin resolve in the multiplexer host module — the
 *      grill helper's resolved pin (model, effort, the grill agent's
 *      adapterId) comes from the same DEFAULTS tables the chain skills'
 *      frontmatter is checked against;
 *   7. every inline `pi` spawn snippet carries an explicit --model — checked
 *      separately from the launch check, so a pinned sub-agent spawn is not
 *      mistaken for a stage launch;
 *   8. the error route holds: the launch helper injects a bounded retry
 *      wrapper (buildRetryWrapper) around the resolved command (buildStageCommand),
 *      the wrapper's give-up path carries the FAILED marker and references the
 *      wake helper ADR-0006 names, the command builder goes through the
 *      resolved agent's AGENT_COMMANDS row, the pi row still emits the
 *      explicit --provider/--model/--thinking flags, the grok-build row
 *      launches the unified grok binary with -p, and no row carries a
 *      trust or approval flag;
 *   9. the shared `## Handoff rules` block is byte-identical between the
 *      block-carrying skills: dev-flow, code-review-loop, babysit-pr and
 *      create-pr close with the same block, and a drift between them is a
 *      pack-contract problem;
 *   10. ADR-0006's documented pin rows cross-check against the DEFAULTS table:
 *      every expected stage (the LAUNCH_STAGES map plus the grill stage) must
 *      have a parsed ADR row, and the verifier reads each row's model and
 *      effort, in the ADR's recorded spellings, to compare them to the same
 *      table the frontmatter is checked against — one of the two verifier-side
 *      guards for the implement-spec pin, which has no SKILL.md frontmatter
 *      (item 3's README chain-map check is the other), so a missing row, a
 *      malformed row or a drift is a pack-contract problem;
 *  11. the agent steps (`handoff-step`, `to-tickets-step`, `to-spec-step`,
 *      `grill-with-docs-step`) stay model-invokable, read the installed
 *      referenced skill's SKILL.md, and are what the chain calls.
 *      `verifyAgentSteps`
 *      runs from this file's entry point. It stays out of
 *      `verifySoftwareFactoryPack` so the fixture, which builds only the five
 *      chain skills, keeps passing;
 *  12. the running-conversation flow (ADR-0022, spec #281): stages that open
 *      a next stage state the flow, and do not regress to listing conversations
 *      on the worktree, taking the first of them, or stopping because a
 *      neighbor has nothing attached — in any spelling, while the stages' own
 *      prescriptive negations stay allowed — or naming the new place as a
 *      session, terminal, or tab;
 *  13. ponytail (spec #347, #468): dev-flow and implement-spec launch prompts
 *      in dev-flow and babysit-pr load PONYTAIL_SKILL_PATH or the fixed image
 *      path at level full, delegate to implementer sub-agents, and require the
 *      fixed miss comment with no repeat; create-pr reports misses in the PR
 *      body; grill-with-spec, untangle-with-spec and code-review-loop state
 *      ponytail is off (axis sub-agents included); create-pr and babysit-pr do
 *      not load it; no ponytail field in env-defaults.mjs or the dev-env
 *      contract artifact.
 *  14. shortcut debt (spec #348): create-pr lists branch-added `shortcut:`
 *      comments through list-shortcuts.mjs in a Deliberate shortcuts PR-body
 *      section; code-review-loop treats them as accepted debt unless they
 *      weaken trust-boundary validation, data-loss handling, security, or
 *      accessibility.
 *  15. reviewer reuse (spec #349, ADR-0024): later code-review-loop rounds
 *      reuse the labeled reviewer place on multiplexer hosts that keep places
 *      by name;
 *      handoff rules and code-review-loop prose document the ADR-0022
 *      exception; forbidden running-conversation regressions stay enforced.
 *  16. review convergence (spec #367, ADR-0024): round 1 reviews the whole
 *      branch; later rounds review the delta since the last reviewed HEAD and
 *      the findings ledger; follow-ups and the three-round stall rule stay in
 *      code-review-loop, the pack README, and ADR-0024.
 *  17. create-pr finish body (#356): every step-5 path that finishes the PR
 *      applies the written body with `gh pr edit … --body-file`; draft runs
 *      that edit before `gh pr ready`; the ready path must not skip the edit.
 *  18. environment docs and multiplexer-name leaks (spec #444, ADR-0032): a
 *      multiplexer name derived from the registry's multiplexer host imports
 *      appears only in its multiplexer host module, the registry, its own
 *      `<name>-*` support modules, the guide and multiplexer host notes under
 *      docs/**, tests, and historical records outside the pack — never in a
 *      stage skill, the pack README, GLOSSARY.md or a helper; the
 *      no-multiplexer host module filename is rejected in those scanned
 *      surfaces too, without scanning the bare word "none"; the registry's
 *      multiplexer host modules and their `<name>-*` support modules are
 *      checked as packaged helpers and sized modules too; every stage skill
 *      carries the same short
 *      "## Where you run" section pointing to preflight.mjs; the environment
 *      guide exists with one section per environment, the three pack install
 *      commands, the minimum variables, detection order, tmux session/attach
 *      names, the chain-files container note, and a permissions table and
 *      Claude Code settings block matching permissions.mjs's renderers.
 *  19. stage endings (ADR-0033): every launched stage skill the pack owns
 *      (dev-flow, code-review-loop, create-pr, babysit-pr) carries the same
 *      short "## Endings" section naming the only endings — launch the next
 *      stage through the pack helper, open the decision-forcing pause on the
 *      person, or last stage only declare done through the stage-done command
 *      — with the question and sub-agent rules; every implement-spec launch
 *      prompt carries the same endings rules and foreground sub-agent rule;
 *      and the last stage (babysit-pr)
 *      calls stage-done.mjs. The interactive entry stages (grill-with-spec,
 *      untangle-with-spec) stay outside this contract.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseFrontmatter } from "./verify-pstack.mjs";
import {
  renderClaudeCodeSettings,
  renderPermissionsTable,
} from "../skills/software-factory/scripts/permissions.mjs";

const DESCRIPTION_LIMIT = 1024;

// The five chain skills and the env-defaults stage key each one's frontmatter
// documents. The pin values themselves live only in env-defaults.mjs.
const CHAIN_SKILLS = [
  { name: "grill-with-spec", stage: "GRILL" },
  { name: "untangle-with-spec", stage: "GRILL" },
  { name: "dev-flow", stage: "DEV_FLOW" },
  { name: "code-review-loop", stage: "CODE_REVIEW_LOOP" },
  { name: "create-pr", stage: "CREATE_PR" },
  { name: "babysit-pr", stage: "BABYSIT_PR" },
];

const DEPENDENCY_CHANNELS = [
  "https://skills.sh/mattpocock/skills",
  "https://github.com/mattpocock/skills",
];

const CALDOAI_DEPENDENCY_CHANNELS = [
  "https://skills.sh/caldoai/skills",
  "https://github.com/caldoai/skills",
];

const HELPER_FILE = "skills/software-factory/scripts/launch-stage.mjs";
const GRILL_HELPER_FILE = "skills/software-factory/scripts/open-grill-session.mjs";
const WAKE_HELPER_FILE = "skills/software-factory/scripts/open-wake-session.mjs";
const DEFAULTS_FILE = "skills/software-factory/scripts/env-defaults.mjs";
const AGENT_COMMANDS_FILE = "skills/software-factory/scripts/agent-commands.mjs";
// The definition and the Agent launch table are packaged with the two helpers
// beside the launch helper in every skill that launches a stage.
export const PACKAGED_HELPERS = [
  "launch-stage.mjs",
  "chain-wrapper.mjs",
  "chain-context.mjs",
  "chain-files.mjs",
  "spec-number.mjs",
  "cli.mjs",
  "host-registry.mjs",
  "host-place.mjs",
  "host-shared.mjs",
  "host-kepler.mjs",
  // host-kepler.mjs imports the id/HTTP and /ws place-text readers beside itself.
  "kepler-ids.mjs",
  "kepler-ws-place-text.mjs",
  "host-hc.mjs",
  "host-tmux.mjs",
  "host-none.mjs",
  "open-status-place.mjs",
  "status-view.mjs",
  "open-wake-session.mjs",
  "env-defaults.mjs",
  "agent-commands.mjs",
  "usage-limit.mjs",
  "stalled-marker.mjs",
  "stage-ending.mjs",
  "stage-done.mjs",
  "preflight.mjs",
  "permissions.mjs",
];
const ADR_FILE = "docs/adr/0006-chain-skills-cross-model-handoffs.md";
const PACK_README_FILE = "skills/software-factory/README.md";
const GLOSSARY_FILE = "GLOSSARY.md";
export const ENVIRONMENT_GUIDE_FILE = "skills/software-factory/docs/environments.md";
// The grill stage is not a launch stage (LAUNCH_STAGES omits it), yet ADR-0006
// documents its pin row and the pack README's chain map repeats it; the
// expected pin-row set for both surfaces is this row plus the map.
const GRILL_STAGE = { stage: "grill-with-spec", key: "GRILL" };
const UNTANGLE_ENTRY_STAGE = { stage: "untangle-with-spec", key: "GRILL" };
// The launched stage skills the pack owns, in chain order. The interactive
// entry stages (grill-with-spec, untangle-with-spec) are not launched through
// the wrapper and carry no Endings section.
export const LAUNCHED_STAGE_SKILLS = ["dev-flow", "code-review-loop", "create-pr", "babysit-pr"];
// The skills that close with the shared `## Handoff rules` block.
const HANDOFF_RULES_SKILLS = LAUNCHED_STAGE_SKILLS;
const LAST_STAGE_SKILL = "babysit-pr";
const STAGE_DONE_FILE = "skills/software-factory/scripts/stage-done.mjs";
const ENDINGS_HEADING = "Endings";
const FOREGROUND_PROMPT_PHRASE =
  "Run sub-agents in the foreground; the coordinator does not end its turn while a sub-agent is running";
// The Endings rules, in the exact phrasing each surface uses: the stage skill
// section and the implement-spec launch prompt.
const ENDINGS_RULES = [
  {
    section: "launching the next stage through the pack helper",
    prompt: "launching the next stage through the pack helper",
  },
  {
    section: "opening the decision-forcing pause on the person",
    prompt: "opening the decision-forcing pause on the person",
  },
  { section: "for the last stage only", prompt: "for the last stage only" },
  {
    section: "stage-done command (`skills/software-factory/scripts/stage-done.mjs`)",
    prompt: "stage-done command (skills/software-factory/scripts/stage-done.mjs)",
  },
  {
    section: "A question in the final message is not an ending",
    prompt: "A question in the final message is not an ending",
  },
  {
    section: "never ends its turn while a sub-agent is running",
    prompt: "Never end the turn while a sub-agent is running",
  },
];
// Stages that hand off to the next stage carry the running-conversation flow.
const OPENING_NEXT_STAGE_SKILLS = [
  "grill-with-spec",
  "untangle-with-spec",
  "dev-flow",
  "code-review-loop",
  "babysit-pr",
  "create-pr",
];
// The stages whose decision-forcing route actuates the grill helper.
const GRILL_ROUTE_SKILLS = ["code-review-loop", "babysit-pr"];
// The only Stage that runs the deterministic signal check.
const PR_STATUS_SKILLS = ["babysit-pr"];
// create-pr lists ponytail shortcut comments for the maintainer before merge.
const LIST_SHORTCUTS_SKILLS = ["create-pr"];
const LIST_SHORTCUTS_HELPERS = ["list-shortcuts.mjs", "shortcut-debt.mjs"];

const RUNNING_CONVERSATION_REQUIRED = [
  "Opening the next stage:",
  "new conversation in whatever is hosting this one",
  "has not seen this one",
  "saved Provider",
  "cannot be opened",
  "do not try another Agent",
  "next filled slot",
  "Do not list the conversations in the folder",
  "Skillbook does not name that new conversation as a session, a terminal, or a tab",
  "the commits land on the integration branch this conversation is already on",
  "does not stop to ask permission to commit",
];

const RUNNING_CONVERSATION_NOUN = "(?:conversations?|sessions?|neighbou?rs?|places?|terminals?|tabs?)";
const RUNNING_CONVERSATION_LOCATION = "(?:worktree|work[\\s-]?tree|folder|workspace|directory)";
const RUNNING_CONVERSATION_CONTEXT = `(?:${RUNNING_CONVERSATION_NOUN}|agents?|${RUNNING_CONVERSATION_LOCATION})`;
const RUNNING_CONVERSATION_LISTABLE_NOUN = "(?:conversations?|sessions?|agents?)";
const RUNNING_CONVERSATION_ACTION_VERBS =
  "(?:list(?:s|ed|ing)?|enumerat(?:e|es|ed|ing)|fetch(?:es|ed|ing)?|quer(?:y|ies|ied|ying)|scan(?:s|ned|ning)?|inspect(?:s|ed|ing)?|discover(?:s|ed|ing)?|catalog(?:s|ed|ing)?|survey(?:s|ed|ing)?|pull(?:s|ed|ing)?|gather(?:s|ed|ing)?|retrieve(?:s|d|ing)?)";
const RUNNING_CONVERSATION_STAGE_NAMES = `(?:${[...OPENING_NEXT_STAGE_SKILLS, "implement-spec"].join("|")})`;
const STAGE_ENUMERATE_ACTION = RUNNING_CONVERSATION_ACTION_VERBS;
const WORKTREE_LISTING_ACTION = `(?:${RUNNING_CONVERSATION_ACTION_VERBS.slice(3, -1)}|read(?:s|ing)?|dump(?:s|ed|ing)?|collect(?:s|ed|ing)?|show(?:s|n|ing)?|get(?:s|ting)?|see(?:s|ing)?|check(?:s|ed|ing)?|ask(?:s|ed|ing)?|find(?:s|ing)?|search(?:es|ed|ing)?|curl(?:s|ed|ing)?|request(?:s|ed|ing)?|download(?:s|ed|ing)?|look(?:s|ed|ing)?\\s+up|lookup)`;
const RUNNING_CONVERSATION_LISTED_PASSIVE =
  "(?:listed|enumerated|fetched|queried|shown|returned|read|scanned|inspected|discovered|dumped|collected|catalogued|surveyed|pulled|downloaded|gathered|retrieved|looked\\s+up)";
const RUNNING_CONVERSATION_FIRST = "(?:first|1st|earliest|oldest|topmost)";
const RUNNING_CONVERSATION_FIRST_ACTION =
  "(?:take|takes|taking|pick|picks|picking|choose|chooses|choosing|select|selects|selecting|use|uses|using|grab|grabs|grabbing|return|returns|returning|claim|claims|claiming|adopt|adopts|adopting)";
const RUNNING_CONVERSATION_ABSENCE =
  "(?:nothing|no|without|not|none|zero|empty|missing|lack(?:s|ing)?)";
const RUNNING_CONVERSATION_ATTACHMENT =
  "(?:attached|attachment|work|task|piece|bound|linked|assigned|claimed)";
const RUNNING_CONVERSATION_NEIGHBOR_SUBJECT = `(?:${RUNNING_CONVERSATION_NOUN}|agents?|one\\s+of\\s+them)`;

/** Wrap a pattern fragment in word boundaries. */
function bound(pattern) {
  return `\\b${pattern}\\b`;
}

/** An ordered regex fragment with at most `gaps[i]` characters between each part. */
function orderedPattern(parts, gaps) {
  return parts
    .map((part, index) => (index === 0 ? part : `[\\s\\S]{0,${gaps[index - 1]}}${part}`))
    .join("");
}

/** Join ordered patterns into one alternation. */
function orderedAlternation(entries) {
  return entries.map(([parts, gaps]) => orderedPattern(parts, gaps)).join("|");
}

const RUNNING_CONVERSATION_LIST_PATTERN = `(?:${RUNNING_CONVERSATION_NOUN}[\\s-]+(?:list|listing|index))`;

// The forbidden behaviors are matched on sentences so a prescriptive negation
// ("Do not list conversations ..., take the first of them, or stop because a
// neighbor has nothing attached") covers each behavior it forbids, whatever
// wording a regression uses.
const RUNNING_CONVERSATION_FORBIDDEN = [
  {
    pattern: new RegExp(
      orderedAlternation([
        [
          [
            bound(WORKTREE_LISTING_ACTION),
            bound(RUNNING_CONVERSATION_NOUN),
            bound(RUNNING_CONVERSATION_LOCATION),
          ],
          [80, 100],
        ],
        [
          [
            bound(WORKTREE_LISTING_ACTION),
            bound(RUNNING_CONVERSATION_LOCATION),
            bound(RUNNING_CONVERSATION_NOUN),
          ],
          [60, 60],
        ],
        [
          [
            bound(RUNNING_CONVERSATION_LOCATION),
            bound(WORKTREE_LISTING_ACTION),
            bound(RUNNING_CONVERSATION_NOUN),
          ],
          [60, 80],
        ],
        [
          [
            bound(RUNNING_CONVERSATION_NOUN),
            bound(RUNNING_CONVERSATION_LOCATION),
            bound(RUNNING_CONVERSATION_LISTED_PASSIVE),
          ],
          [60, 60],
        ],
        [
          [
            bound(RUNNING_CONVERSATION_LOCATION),
            bound(RUNNING_CONVERSATION_NOUN),
            bound(RUNNING_CONVERSATION_LISTED_PASSIVE),
          ],
          [60, 60],
        ],
        [
          [
            bound(RUNNING_CONVERSATION_NOUN),
            bound(RUNNING_CONVERSATION_LISTED_PASSIVE),
            bound(RUNNING_CONVERSATION_LOCATION),
          ],
          [60, 60],
        ],
        [
          [bound(RUNNING_CONVERSATION_LIST_PATTERN), bound(RUNNING_CONVERSATION_LOCATION)],
          [60],
        ],
        [
          [bound(RUNNING_CONVERSATION_LOCATION), bound(RUNNING_CONVERSATION_LIST_PATTERN)],
          [60],
        ],
        [
          [
            bound(STAGE_ENUMERATE_ACTION),
            bound(RUNNING_CONVERSATION_LISTABLE_NOUN),
          ],
          [80],
        ],
      ]),
      "i"
    ),
    reason:
      "lists Kepler agent sessions filtered by the worktree or otherwise lists conversations on the worktree",
  },
  {
    pattern: /\bstops?\s+(?:instead\s+of|rather\s+than)\s+guessing\b/i,
    reason: "stops instead of guessing after a worktree session listing",
  },
  {
    pattern: new RegExp(
      [
        // `first` qualifying a conversation noun, e.g. "the first listed conversation"
        `\\b${RUNNING_CONVERSATION_FIRST}\\b(?:\\s+of\\s+the)?(?:\\s+[a-z-]+){0,2}\\s+${bound(RUNNING_CONVERSATION_NOUN)}`,
        // A selection verb plus `first` tied to a conversation or worktree context
        orderedPattern(
          [
            bound(RUNNING_CONVERSATION_FIRST_ACTION),
            `\\b(?:the\\s+)?${RUNNING_CONVERSATION_FIRST}\\b`,
            bound(RUNNING_CONVERSATION_CONTEXT),
          ],
          [40, 40]
        ),
        orderedPattern(
          [
            bound(RUNNING_CONVERSATION_CONTEXT),
            bound(RUNNING_CONVERSATION_FIRST_ACTION),
            `\\b(?:the\\s+)?${RUNNING_CONVERSATION_FIRST}\\b`,
          ],
          [80, 30]
        ),
        `\\b${RUNNING_CONVERSATION_NOUN}\\b[\\s\\S]{0,80}\\[\\s*0\\s*\\]`,
        `\\[\\s*0\\s*\\][\\s\\S]{0,80}\\b${RUNNING_CONVERSATION_NOUN}\\b`,
        // `head -n1` tied to a conversation/session/worktree selection
        orderedPattern(
          [bound(RUNNING_CONVERSATION_CONTEXT), "\\bhead\\s+-n?\\s*1\\b"],
          [160]
        ),
        orderedPattern(
          ["\\bhead\\s+-n?\\s*1\\b", bound(RUNNING_CONVERSATION_CONTEXT)],
          [160]
        ),
      ].join("|"),
      "i"
    ),
    reason: "takes the first agent session on the worktree",
  },
  {
    pattern: new RegExp(
      orderedAlternation([
        [
          [
            bound(RUNNING_CONVERSATION_NEIGHBOR_SUBJECT),
            bound(RUNNING_CONVERSATION_ABSENCE),
            bound(RUNNING_CONVERSATION_ATTACHMENT),
          ],
          [120, 80],
        ],
        [
          [
            bound(RUNNING_CONVERSATION_ABSENCE),
            bound(RUNNING_CONVERSATION_NEIGHBOR_SUBJECT),
            bound(RUNNING_CONVERSATION_ATTACHMENT),
          ],
          [80, 80],
        ],
        [
          [
            bound(RUNNING_CONVERSATION_ABSENCE),
            bound(RUNNING_CONVERSATION_ATTACHMENT),
            bound(RUNNING_CONVERSATION_NEIGHBOR_SUBJECT),
          ],
          [80, 120],
        ],
        [
          [bound(RUNNING_CONVERSATION_NEIGHBOR_SUBJECT), "\\b(?:is\\s+)?empty\\b"],
          [80],
        ],
        [
          ["\\bstop\\b", bound(RUNNING_CONVERSATION_NEIGHBOR_SUBJECT), "\\b(?:is\\s+)?empty\\b"],
          [80, 80],
        ],
      ]),
      "i"
    ),
    reason: "stops because a neighbor has nothing attached",
  },
  {
    pattern: new RegExp(
      [
        `\\b${RUNNING_CONVERSATION_STAGE_NAMES}\\b(?:\\s+(?:stage|conversation|agent))?\\s+(?:session|terminal|tab)s?\\b`,
        `\\bopens?\\s+(?:the\\s+|a\\s+|an\\s+)?(?:[\\w-]+\\s+){0,4}(?:session|terminal|tab)s?\\b`,
        `\\bnew\\s+(?:stage\\s+)?(?:session|terminal|tab)s?\\b`,
        `\\bnew\\s+conversation\\s+(?:as|is|a|an)\\s+(?:a\\s+|an\\s+)?(?:session|terminal|tab)\\b`,
        `\\b(?:start|open)s?\\s+(?:the\\s+)?next\\s+conversation\\s+in\\s+(?:a|an|the)\\s+(?:session|terminal|tab)\\b`,
        `\\b(?:the\\s+)?new\\s+place\\s+is\\s+(?:a|an|the)\\s+(?:session|terminal|tab)\\b`,
        `\\bname\\s+(?:the\\s+)?new\\s+place\\s+(?:a|an|the)\\s+(?:session|terminal|tab)\\b`,
      ].join("|"),
      "i"
    ),
    reason: "names the new place as a session, a terminal, or a tab",
  },
];

// A sentence that tells the stage not to do one of the forbidden behaviors is
// the stages' own rule, not a regression. The negation has to precede the
// matched behavior in the same clause; a clause after a semicolon, comma, or a
// conjunction is a new scope — except a leading "Do not …, …, or …" compound,
// where every comma-separated part stays under that prohibition. A prohibition
// that immediately follows the matched phrase in the same conjunct ("X is
// forbidden") is prescriptive; "is forbidden" elsewhere in the sentence does
// not exempt another match.
const RUNNING_CONVERSATION_NEGATION =
  /\b(?:do\s+not|don't|does\s+not|doesn't|did\s+not|didn't|must\s+not|mustn't|should\s+not|shouldn't|cannot|can't|never|not\s+to|avoid(?:s|ing)?|forbid(?:s|den|ding)?|prohibit(?:s|ed|ing)?|disallow(?:s|ed|ing)?)\b/i;
const RUNNING_CONVERSATION_CLAUSE_BOUNDARY =
  /,\s*|;\s*|—|--|\b(?:and|but|yet|so|however|whereas|while|though|although)\b/i;
const RUNNING_CONVERSATION_POSTFIX_PROHIBITION =
  /\b(?:is|are|be)\s+(?:forbidden|prohibited|not\s+allowed|disallowed)\b|\b(?:forbidden|prohibited)\s+to\b/i;

function runningConversationClauses(sentence) {
  const spans = [];
  let start = 0;
  const boundary = new RegExp(RUNNING_CONVERSATION_CLAUSE_BOUNDARY.source, "gi");
  let match;
  while ((match = boundary.exec(sentence)) !== null) {
    const end = match.index;
    if (end > start) spans.push({ start, text: sentence.slice(start, end) });
    start = boundary.lastIndex;
  }
  if (start < sentence.length) spans.push({ start, text: sentence.slice(start) });
  if (spans.length === 0) spans.push({ start: 0, text: sentence });
  return spans;
}

function clauseAt(sentence, index) {
  const clauses = runningConversationClauses(sentence);
  for (const clause of clauses) {
    const end = clause.start + clause.text.length;
    if (index >= clause.start && index < end) return { ...clause, end };
  }
  return clauses[clauses.length - 1];
}

function leadingDoNotCompoundCovers(sentence, matchIndex) {
  if (!/^\s*(?:do\s+not|don't)\b/i.test(sentence)) return false;
  const before = sentence.slice(0, matchIndex);
  return !/(?:;|—|--)\s*|\b(?:but|yet|however|whereas)\b/i.test(before);
}

export function verifySoftwareFactoryPack(packDir) {
  const problems = [];
  const repoRoot = resolve(packDir, "../..");
  const registered = readRegisteredSkills(repoRoot, problems);
  const defaults = readDefaults(packDir, problems);
  const agentCommandsText = readAgentCommands(packDir, problems);
  const launchStageEntries = readLaunchStages(packDir, problems);
  const launchStages = launchStageEntries.map((entry) => entry.stage);
  const PIN_STAGES = [GRILL_STAGE, ...launchStageEntries];
  const CHAIN_MAP_PIN_ENTRIES = [GRILL_STAGE, UNTANGLE_ENTRY_STAGE, ...launchStageEntries];

  for (const skill of CHAIN_SKILLS) {
    const label = `skills/software-factory/${skill.name}/SKILL.md`;
    const file = join(packDir, skill.name, "SKILL.md");
    if (!existsSync(file)) {
      problems.push(`${label}: missing`);
      continue;
    }
    const text = readFileSync(file, "utf8");
    const { data } = parseFrontmatter(text);
    checkLaunchSnippets(problems, label, text, skill.name, launchStages);
    checkPackagedHelpers(problems, packDir, skill.name, text);
    if (
      GRILL_ROUTE_SKILLS.includes(skill.name) &&
      !fencedCodeBlocks(text).some((block) => block.includes("open-grill-session.mjs"))
    ) {
      problems.push(`${label}: decision-forcing route does not reference ${GRILL_HELPER_FILE}`);
    }
    if (data.name !== skill.name) {
      problems.push(`${label}: name "${data.name ?? ""}" does not match folder "${skill.name}"`);
    }
    if (typeof data.description !== "string" || data.description.trim() === "") {
      problems.push(`${label}: missing description`);
    } else if (data.description.length > DESCRIPTION_LIMIT) {
      problems.push(`${label}: description longer than ${DESCRIPTION_LIMIT} characters`);
    }
    const defaultsForStage = defaults?.stages?.[skill.stage];
    if (defaultsForStage && data.metadata?.model !== defaultsForStage.model) {
      problems.push(
        `${label}: model pin "${data.metadata?.model ?? ""}" does not match ${DEFAULTS_FILE} DEFAULTS.stages.${skill.stage}.model "${defaultsForStage.model}"`
      );
    }
    if (defaultsForStage && data.metadata?.effort !== defaultsForStage.effort) {
      problems.push(
        `${label}: effort pin "${data.metadata?.effort ?? ""}" does not match ${DEFAULTS_FILE} DEFAULTS.stages.${skill.stage}.effort "${defaultsForStage.effort}"`
      );
    }
    if (!registered.has(`skills/software-factory/${skill.name}`)) {
      problems.push(`${label}: not registered in the plugin manifest`);
    }
  }

  checkAdrPins(problems, repoRoot, defaults, PIN_STAGES);
  checkReadmeChainMapPins(problems, repoRoot, defaults, CHAIN_MAP_PIN_ENTRIES);
  checkLaunchMechanism(problems, packDir, repoRoot, agentCommandsText);
  checkGrillMechanism(problems, packDir);
  checkWakeMechanism(problems, packDir);
  checkHandoffRules(problems, packDir);
  checkRunningConversationFlow(problems, packDir);
  checkPonytailProse(problems, packDir, repoRoot);
  checkUntangleWithSpecProse(problems, packDir);
  checkStatusPlaceCommands(problems, packDir);
  checkReviewReuseProse(problems, packDir, repoRoot);
  checkReviewConvergenceProse(problems, packDir, repoRoot);
  checkShortcutDebtProse(problems, packDir);
  checkCreatePrHandoff(problems, packDir);
  checkCreatePrFinishBody(problems, packDir);
  checkMultiplexerNames(problems, packDir, repoRoot);
  checkWhereYouRun(problems, packDir);
  checkEnvironmentGuide(problems, repoRoot);
  checkEndings(problems, packDir);
  checkImplementSpecEndings(problems, packDir);
  checkStageDoneCall(problems, packDir);

  if (!existsSync(join(packDir, "README.md"))) {
    problems.push(`${PACK_README_FILE}: missing`);
  }

  checkTableRow(problems, repoRoot, {
    file: "README.md",
    heading: "What's inside",
    prefix: "| `software-factory` pack ",
    what: "software-factory pack",
  });
  checkTableRow(problems, repoRoot, {
    file: "AGENTS.md",
    heading: "Own skills",
    prefix: "| `software-factory` pack ",
    what: "software-factory pack",
  });
  checkTableRow(problems, repoRoot, {
    file: "README.md",
    heading: "What's inside",
    prefix: "| Matt Pocock pack ",
    what: "Matt Pocock pack",
  });
  checkTableRow(problems, repoRoot, {
    file: "AGENTS.md",
    heading: "Referenced skills (published channels)",
    prefix: "| Matt Pocock pack ",
    what: "Matt Pocock pack",
  });
  checkTableRow(problems, repoRoot, {
    file: "README.md",
    heading: "What's inside",
    prefix: "| `untangle-codebase` ",
    what: "untangle-codebase",
  });
  checkTableRow(problems, repoRoot, {
    file: "AGENTS.md",
    heading: "Referenced skills (published channels)",
    prefix: "| `untangle-codebase` ",
    what: "untangle-codebase",
  });
  checkTableRow(problems, repoRoot, {
    file: "CLAUDE.md",
    heading: "Referenced skills (published channels)",
    prefix: "| `untangle-codebase` ",
    what: "untangle-codebase",
  });
  checkPublishedChannels(problems, repoRoot);
  checkInstallCommand(problems, repoRoot);

  return problems;
}

function checkPublishedChannels(problems, repoRoot) {
  const path = join(repoRoot, "scripts", "verify-publishing.mjs");
  if (!existsSync(path)) {
    problems.push("scripts/verify-publishing.mjs: missing");
    return;
  }
  const text = readFileSync(path, "utf8");
  for (const url of [...DEPENDENCY_CHANNELS, ...CALDOAI_DEPENDENCY_CHANNELS]) {
    if (!text.includes(url)) {
      problems.push(`scripts/verify-publishing.mjs: missing published-channel check ${url}`);
    }
  }
}

function checkInstallCommand(problems, repoRoot) {
  const path = join(repoRoot, "package.json");
  if (!existsSync(path)) {
    problems.push("package.json: missing");
    return;
  }
  try {
    const pkg = JSON.parse(readFileSync(path, "utf8"));
    const install = pkg.scripts?.["skills:install"];
    if (typeof install !== "string" || !install.includes("mattpocock/skills")) {
      problems.push("package.json: skills:install does not install mattpocock/skills");
    }
    if (typeof install !== "string" || !install.includes("caldoai/skills")) {
      problems.push("package.json: skills:install does not install caldoai/skills");
    }
    if (typeof install !== "string" || !install.includes("untangle-codebase")) {
      problems.push("package.json: skills:install does not install untangle-codebase");
    }
  } catch (error) {
    problems.push(`package.json: ${error.message}`);
  }
}

function fencedCodeBlocks(text) {
  const blocks = [];
  let current = null;
  for (const line of text.split("\n")) {
    if (current === null) {
      if (/^\s*```/.test(line)) current = [];
    } else if (/^\s*```\s*$/.test(line)) {
      blocks.push(current.join("\n"));
      current = null;
    } else {
      current.push(line);
    }
  }
  return blocks;
}

function launchPositionals(text) {
  const counts = [];
  const pattern = /launch-stage\.mjs["']?/g;
  let match;
  while ((match = pattern.exec(text)) !== null) {
    const rest = text.slice(match.index + match[0].length);
    if (!/^\s/.test(rest)) continue; // a bare mention, not an invocation
    const tokens = scanShellArgs(rest);
    if (tokens.length > 0) counts.push(positionalCount(tokens));
  }
  return counts;
}

/**
 * Scan the shell-ish argument tokens after a command name: quoted strings are
 * single tokens (backticks inside them are literal), and the scan stops at an
 * unquoted newline, backtick, shell operator, or end of text.
 */
function scanShellArgs(text) {
  const tokens = [];
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    if (ch === "\n" || ch === "`" || ch === ";" || ch === "&" || ch === "|" || ch === "#") break;
    if (/\s/.test(ch)) {
      i += 1;
      continue;
    }
    if (ch === "'" || ch === '"') {
      const quote = ch;
      let j = i + 1;
      while (j < text.length && text[j] !== quote) {
        if (quote === '"' && text[j] === "\\") j += 1;
        j += 1;
      }
      tokens.push(text.slice(i, Math.min(j + 1, text.length)));
      i = j + 1;
      continue;
    }
    let j = i;
    while (j < text.length && !/[\s`;&|]/.test(text[j])) j += 1;
    tokens.push(text.slice(i, j));
    i = j;
  }
  return tokens;
}

const LAUNCH_VALUE_FLAGS = new Set(["--repo-id", "--worktree-id", "--task-id"]);

/** Positionals only: the known id flags consume their value; other flags are ignored. */
function positionalCount(tokens) {
  let count = 0;
  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i];
    if (LAUNCH_VALUE_FLAGS.has(token)) {
      i += 1;
      continue;
    }
    if (token.startsWith("-")) continue;
    count += 1;
  }
  return count;
}

/** Fenced code blocks and inline code spans — where launch snippets live, prose excluded. */
function codeSegments(text) {
  const segments = fencedCodeBlocks(text);
  let inFence = false;
  for (const line of text.split("\n")) {
    if (/^\s*```/.test(line)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    for (const match of line.matchAll(/`([^`]+)`/g)) segments.push(match[1]);
  }
  return segments;
}

/**
 * The fenced snippets that carry a launch or re-entry prompt: stage-launch
 * blocks (the launch helper, a node stage launch, or a pinned spawn naming a
 * stage) plus the `open-grill-session.mjs` re-entry block. Prose and inline
 * code spans are excluded.
 */
function launchPromptSnippets(text, launchStages) {
  return fencedCodeBlocks(text).filter(
    (block) =>
      block.includes("launch-stage.mjs") ||
      block.includes("open-grill-session.mjs") ||
      isStageLaunch(block, piSpawnCommands(block), launchStages)
  );
}

function piSpawnCommands(block) {
  const commands = [];
  for (const line of block.replace(/\\\n\s*/g, " ").split("\n")) {
    for (const segment of line.split(/&&|\|\||[;|]/)) {
      const command = segment.trim().replace(/^nohup\s+/, "");
      if (/^pi(?:\s|$)/.test(command)) commands.push(command);
    }
  }
  return commands;
}

function isNodeStageLaunch(block, launchStages) {
  return block
    .replace(/\\\n\s*/g, " ")
    .split("\n")
    .some(
      (line) => /(?:^|[\s;&|])node\s/.test(line) && launchStages.some((stage) => line.includes(stage))
    );
}

/**
 * A block is a stage launch when it invokes the helper, runs a node command
 * naming a stage, or contains a `pi` command naming a stage. Any other `pi`
 * spawn is a sub-agent spawn: it passes the launch check and is subject only
 * to the explicit --model check. The stage names come from env-defaults.mjs.
 */
function isStageLaunch(block, spawns, launchStages) {
  return (
    block.includes("launch-stage.mjs") ||
    isNodeStageLaunch(block, launchStages) ||
    spawns.some((command) => launchStages.some((stage) => command.includes(stage)))
  );
}

function checkLaunchSnippets(problems, label, text, skill, launchStages) {
  for (const block of fencedCodeBlocks(text)) {
    const spawns = piSpawnCommands(block);
    if (isStageLaunch(block, spawns, launchStages) && !block.includes("launch-stage.mjs")) {
      problems.push(`${label}: launch snippet does not reference ${HELPER_FILE}`);
    }
    if (spawns.length > 0 && !spawns.every((command) => command.includes("--model"))) {
      problems.push(`${label}: spawn snippet lacks an explicit --model`);
    }
  }
  for (const segment of codeSegments(text)) {
    for (const count of launchPositionals(segment)) {
      if (count !== 3) {
        problems.push(
          `${label}: launch snippet invokes ${HELPER_FILE} with ${count} positional(s) — expected <stage> <spec> '<pointers>'`
        );
      }
    }
  }
}

function checkPackagedHelpers(problems, packDir, skill, text) {
  const helpers = [...new Set([...PACKAGED_HELPERS, ...registryHostHelperFiles(packDir)])];
  if (GRILL_ROUTE_SKILLS.includes(skill)) helpers.push("open-grill-session.mjs");
  if (PR_STATUS_SKILLS.includes(skill)) helpers.push("pr-status.mjs");
  if (LIST_SHORTCUTS_SKILLS.includes(skill)) helpers.push(...LIST_SHORTCUTS_HELPERS);
  for (const helper of helpers) {
    const label = `skills/software-factory/${skill}/scripts/${helper}`;
    const file = join(packDir, skill, "scripts", helper);
    if (!existsSync(file)) {
      problems.push(`${label}: missing packaged helper`);
    } else {
      const source = join(packDir, "scripts", helper);
      if (existsSync(source) && readFileSync(file, "utf8") !== readFileSync(source, "utf8")) {
        problems.push(`${label}: differs from the shared helper source`);
      }
    }
  }
  for (const segment of codeSegments(text)) {
    if (/node\s+(?:["']?skills\/software-factory\/scripts\/|["']?\.\.\/)/.test(segment)) {
      problems.push(`skills/software-factory/${skill}/SKILL.md: helper invocation escapes the installed skill folder`);
    }
  }
}

/** Parse the quoted `key: "value"` string fields from an entry's source text. */
function parseQuotedFields(fieldsText) {
  const fields = {};
  const fieldPattern = /(\w+)\s*:\s*"([^"]*)"/g;
  let field;
  while ((field = fieldPattern.exec(fieldsText)) !== null) fields[field[1]] = field[2];
  return fields;
}

/**
 * Read `DEFAULTS` from env-defaults.mjs source text — the verifier follows the
 * file, never importing the module it verifies. Contract: `export const
 * DEFAULTS = { stages: { <STAGE>: { model: "...", effort: "..." } } }` with
 * quoted string fields. The defaults carry no agent field: a Provider runs as
 * its one Agent (ADR-0019). There is no default Provider: the Provider order
 * comes from the slot variables.
 */
function parseDefaults(text) {
  const declaration = text.indexOf("export const DEFAULTS");
  if (declaration === -1) return null;
  const objectStart = text.indexOf("{", declaration);
  if (objectStart === -1) return null;
  const body = bracedBlock(text, objectStart);
  if (body === null) return null;
  const stagesMatch = /stages\s*:\s*\{/.exec(body);
  if (!stagesMatch) return null;
  const stagesBody = bracedBlock(body, body.indexOf("{", stagesMatch.index));
  if (stagesBody === null) return null;

  const stages = {};
  const entryPattern = /"?([A-Z_]+)"?\s*:\s*\{([^}]*)\}/g;
  let entry;
  while ((entry = entryPattern.exec(stagesBody)) !== null) {
    stages[entry[1]] = parseQuotedFields(entry[2]);
  }
  return Object.keys(stages).length > 0 ? { stages } : null;
}

/**
 * Read the DEFAULTS table from the shared defaults module; a missing or
 * unreadable module is reported here once and returns null.
 */
function readDefaults(packDir, problems) {
  const path = join(packDir, "scripts", "env-defaults.mjs");
  if (!existsSync(path)) {
    problems.push(`${DEFAULTS_FILE}: missing`);
    return null;
  }
  const defaults = parseDefaults(readFileSync(path, "utf8"));
  if (defaults === null) problems.push(`${DEFAULTS_FILE}: cannot read the DEFAULTS table`);
  return defaults;
}

/**
 * Read the shared agent-commands module's source text; a missing module is
 * reported here once and returns "".
 */
function readAgentCommands(packDir, problems) {
  const path = join(packDir, "scripts", "agent-commands.mjs");
  if (!existsSync(path)) {
    problems.push(`${AGENT_COMMANDS_FILE}: missing`);
    return "";
  }
  return readFileSync(path, "utf8");
}

/**
 * Read the `LAUNCH_STAGES` map's entries from env-defaults.mjs source text —
 * same source-text approach as `parseDefaults`, so the verifier follows the
 * file instead of pinning a second copy of the launch stage set. Both sides
 * are captured: the kebab name the helpers take and the DEFAULTS stage key.
 * Contract: `export const LAUNCH_STAGES = { "<kebab-stage>": "<STAGE_KEY>",
 * ... }`, optionally wrapped in `Object.freeze(...)`.
 */
function parseLaunchStages(text) {
  const declaration = text.indexOf("export const LAUNCH_STAGES");
  if (declaration === -1) return null;
  const objectStart = text.indexOf("{", declaration);
  if (objectStart === -1) return null;
  const body = bracedBlock(text, objectStart);
  if (body === null) return null;
  const stages = [];
  const entryPattern = /"?([A-Za-z][\w-]*)"?\s*:\s*"([^"]*)"/g;
  let entry;
  while ((entry = entryPattern.exec(body)) !== null) {
    stages.push({ stage: entry[1], key: entry[2] });
  }
  return stages.length > 0 ? stages : null;
}

/**
 * Read the `{ stage, key }` launch-stage entries from the shared defaults
 * module. A missing module is already reported by `readDefaults`; an
 * unreadable map is reported here once. An unreadable set leaves the
 * stage-launch detection without stage names rather than pinning a copy.
 */
function readLaunchStages(packDir, problems) {
  const path = join(packDir, "scripts", "env-defaults.mjs");
  if (!existsSync(path)) return [];
  const stages = parseLaunchStages(readFileSync(path, "utf8"));
  if (stages === null) problems.push(`${DEFAULTS_FILE}: cannot read the LAUNCH_STAGES map`);
  return stages ?? [];
}

/** The brace-matched body starting at `open`, or null when it is unclosed. */
function bracedBlock(text, open) {
  if (open === -1) return null;
  let depth = 0;
  for (let i = open; i < text.length; i += 1) {
    if (text[i] === "{") depth += 1;
    else if (text[i] === "}") {
      depth -= 1;
      if (depth === 0) return text.slice(open + 1, i);
    }
  }
  return null;
}

/**
 * The grill helper goes through the host contract: it selects its multiplexer
 * host through the registry and hands the route to openAgent. It carries no
 * pin or adapter table and names no multiplexer host module. The grill pin
 * (model, effort and the first filled slot's adapter) resolves in the
 * multiplexer host module.
 */
function checkGrillMechanism(problems, packDir) {
  const helperPath = join(packDir, "scripts", "open-grill-session.mjs");
  if (!existsSync(helperPath)) {
    problems.push(`${GRILL_HELPER_FILE}: missing`);
    return;
  }
  const text = readFileSync(helperPath, "utf8");
  if (!/from\s+"\.\/host-registry\.mjs"/.test(text)) {
    problems.push(`${GRILL_HELPER_FILE}: does not import the multiplexer host registry`);
  }
  if (!/\bchooseHost\b/.test(text) || !/\bopenAgent\b/.test(text)) {
    problems.push(`${GRILL_HELPER_FILE}: does not delegate the grill to the host contract`);
  }
  if (text.includes("GRILL_PIN")) {
    problems.push(`${GRILL_HELPER_FILE}: still carries the GRILL_PIN literal table`);
  }
  const hostImport = directHostImportPattern(packDir);
  if (hostImport?.test(text)) {
    problems.push(`${GRILL_HELPER_FILE}: names a multiplexer host module directly instead of the registry`);
  }
  const keplerPath = join(packDir, "scripts", "host-kepler.mjs");
  if (!existsSync(keplerPath)) return;
  const keplerText = readFileSync(keplerPath, "utf8");
  if (!keplerText.includes("KEPLER_ADAPTERS")) {
    problems.push("skills/software-factory/scripts/host-kepler.mjs: missing the Kepler adapter table");
  }
  if (functionBody(keplerText, "keplerAdapterId") === null) {
    problems.push("skills/software-factory/scripts/host-kepler.mjs: missing function keplerAdapterId");
  }
  const body = functionBody(keplerText, "grillPin");
  if (body === null) {
    problems.push("skills/software-factory/scripts/host-kepler.mjs: missing the grillPin resolver");
    return;
  }
  for (const source of ["resolveModel", "resolveEffort", "resolveProviderSlots"]) {
    if (!body.includes(source)) {
      problems.push(`skills/software-factory/scripts/host-kepler.mjs: grillPin does not resolve through ${source}`);
    }
  }
  if (!/\bkeplerAdapterId\(\s*slot\.agent\b/.test(body)) {
    problems.push("skills/software-factory/scripts/host-kepler.mjs: grillPin does not hand the adapter check the slot's Agent");
  }
  if (body.includes("AGENT_COMMANDS") || /\badapterId\s*:\s*["'`]/.test(body)) {
    problems.push("skills/software-factory/scripts/host-kepler.mjs: grillPin carries a literal adapter table");
  }
  if (body.includes("resolveAgent")) {
    problems.push("skills/software-factory/scripts/host-kepler.mjs: grillPin still resolves a per-stage agent");
  }
}

/**
 * The wake's handoff (ADR-0006): the launch helper's give-up path actuates the
 * wake with the slot's Agent and the give-up route (`--agent`, `--outcome`),
 * and the wake helper parses the outcome. The import check keeps the wake on
 * the moved Agent roster; these keep the documented invocation honest.
 */
function checkWakeMechanism(problems, packDir) {
  const helperPath = join(packDir, "scripts", "open-wake-session.mjs");
  if (!existsSync(helperPath)) {
    problems.push(`${WAKE_HELPER_FILE}: missing`);
    return;
  }
  const text = readFileSync(helperPath, "utf8");
  if (!/from\s+"\.\/agent-commands\.mjs"/.test(text)) {
    problems.push(`${WAKE_HELPER_FILE}: does not import ${AGENT_COMMANDS_FILE}`);
  }
  const owner = mechanismOwner(packDir, "buildRetryWrapper");
  const wrapper = owner === null ? null : functionBody(owner.text, "buildRetryWrapper");
  // The missing-invocation case belongs to checkWakeReference; when the
  // wrapper does call the wake, the documented flags must be on the call.
  const callsWake =
    wrapper !== null &&
    (wrapper.includes("open-wake-session.mjs") || /\bwakeHelperPath\s*\(/.test(wrapper));
  if (callsWake) {
    if (!wrapper.includes("--agent")) {
      problems.push(`${HELPER_FILE}: give-up path does not hand the wake the slot's Agent (--agent)`);
    }
    if (!wrapper.includes("--outcome")) {
      problems.push(`${HELPER_FILE}: give-up path does not hand the wake the give-up route (--outcome)`);
    }
  }
  if (functionBody(text, "parseOutcomeFlag") === null || !text.includes('"--outcome"')) {
    problems.push(`${WAKE_HELPER_FILE}: does not parse --outcome`);
  }
}

/**
 * The closing `## Handoff rules` block: the heading line to EOF, or null when
 * the file does not carry it. The block-carrying skills must carry
 * byte-identical copies; a one-byte drift between them is the pack-contract
 * problem this check pins.
 */
function handoffRulesBlock(text) {
  const match = /^## Handoff rules[ \t]*$/m.exec(text);
  return match === null ? null : text.slice(match.index);
}

function openingNextStageSection(text) {
  const match = /- Opening the next stage:[\s\S]*?(?=\n- [^\s]|\n## |\s*$)/.exec(text);
  return match ? match[0] : "";
}

/**
 * Sentences and wrapped list items — whitespace normalized. Fenced code is
 * collected line by line like prose and then split on sentence punctuation
 * with every other block; list markers and headings start a fresh item and a
 * blank line flushes the current one.
 */
function runningConversationBlocks(text) {
  const blocks = [];
  let block = [];
  let inFence = false;
  const flush = () => {
    if (block.length === 0) return;
    blocks.push({ inFence, text: block.join(" ").replace(/\s+/g, " ").trim() });
    block = [];
  };
  for (const rawLine of text.split("\n")) {
    const line = rawLine.trim();
    if (/^```/.test(line)) {
      flush();
      inFence = !inFence;
      continue;
    }
    if (line === "") {
      flush();
      continue;
    }
    if (!inFence && /^(?:[-*+]\s|#{1,6}\s|\d+\.\s)/.test(line)) {
      flush();
      block.push(line);
      continue;
    }
    block.push(line);
  }
  flush();
  return blocks;
}

function runningConversationProseSentences(prose) {
  const sentences = [];
  for (const piece of prose.split(/(?<=[.!?])\s+/)) {
    const sentence = piece.trim();
    if (sentence !== "") sentences.push(sentence);
  }
  return sentences;
}

/** Prose splits on sentences; fenced blocks stay whole so path dots are not clause breaks. */
export function runningConversationCheckUnits(text) {
  const units = [];
  for (const { inFence, text: item } of runningConversationBlocks(text)) {
    if (inFence) {
      if (item !== "") units.push(item);
      continue;
    }
    units.push(...runningConversationProseSentences(item));
  }
  return units;
}

function isPrescriptivelyNegated(sentence, matchIndex, matchText) {
  if (leadingDoNotCompoundCovers(sentence, matchIndex)) return true;
  const clause = clauseAt(sentence, matchIndex);
  const localIndex = matchIndex - clause.start;
  const clausePrefix = clause.text.slice(0, localIndex);
  const firstWord = /^\s*(\w+)/.exec(matchText)?.[1] ?? "";
  const scope = `${clausePrefix} ${firstWord}`.replace(/\s+/g, " ");
  if (RUNNING_CONVERSATION_NEGATION.test(scope)) return true;
  const after = clause.text.slice(localIndex + matchText.length);
  const sameConjunct = after.split(/\band\b/i)[0]?.slice(0, 72) ?? "";
  return RUNNING_CONVERSATION_POSTFIX_PROHIBITION.test(sameConjunct);
}

function matchesForbiddenBehavior(sentence, pattern) {
  const flags = pattern.flags.includes("g") ? pattern.flags : `${pattern.flags}g`;
  const global = new RegExp(pattern.source, flags);
  let match;
  while ((match = global.exec(sentence)) !== null) {
    if (!isPrescriptivelyNegated(sentence, match.index, match[0])) return true;
    if (match.index === global.lastIndex) global.lastIndex += 1;
  }
  return false;
}

/** Match forbidden behaviors per clause so ordered patterns cannot span a negation. */
function sentenceForbidsBehavior(sentence, pattern) {
  const clauses = runningConversationClauses(sentence);
  const entries = clauses.length > 0 ? clauses : [{ start: 0, text: sentence }];
  for (const [index, clause] of entries.entries()) {
    if (!matchesForbiddenBehavior(clause.text, pattern)) continue;
    if (index > 0 && leadingDoNotCompoundCovers(sentence, clause.start)) continue;
    return true;
  }
  if (!matchesForbiddenBehavior(sentence, pattern)) return false;
  if (entries.length === 1) return true;
  // Comma-spanning ordered patterns (e.g. "Of the conversations, pick the first")
  // without a leading Do-not / must-not compound that prescriptively covers the rest.
  if (
    /^\s*(?:do\s+not|don't)\b/i.test(sentence) ||
    /^\s*[^,]*\b(?:must\s+not|mustn't)\b/i.test(sentence)
  ) {
    return false;
  }
  return true;
}

function checkRunningConversationFlow(problems, packDir) {
  for (const skill of OPENING_NEXT_STAGE_SKILLS) {
    const label = `skills/software-factory/${skill}/SKILL.md`;
    const file = join(packDir, skill, "SKILL.md");
    if (!existsSync(file)) continue;
    const text = readFileSync(file, "utf8");
    const normalized = text.replace(/\s+/g, " ");
    for (const phrase of RUNNING_CONVERSATION_REQUIRED) {
      if (!normalized.includes(phrase.replace(/\s+/g, " "))) {
        problems.push(`${label}: running-conversation flow omits "${phrase}"`);
      }
    }
    const units = runningConversationCheckUnits(text);
    for (const { pattern, reason } of RUNNING_CONVERSATION_FORBIDDEN) {
      if (units.some((unit) => sentenceForbidsBehavior(unit, pattern))) {
        problems.push(`${label}: running-conversation flow ${reason}`);
      }
    }
    const opening = openingNextStageSection(text);
    if (opening !== "" && /\bnew (session|terminal|tab)\b/i.test(opening)) {
      problems.push(
        `${label}: running-conversation flow names the new place as a session, a terminal, or a tab`
      );
    }
  }
}

const PONYTAIL_FIXED_PATH = "/opt/ponytail/.claude/skills/ponytail/SKILL.md";
const PONYTAIL_MISS_LINE = "Ponytail was not loaded in <stage>";
const PONYTAIL_REPEAT_RULE = "repeated run of the same stage adds no second comment";

const PONYTAIL_DEV_FLOW_REQUIRED = [
  "PONYTAIL_SKILL_PATH",
  PONYTAIL_FIXED_PATH,
  "level `full`",
  "whole stage",
  "ponytail was not loaded",
  "must not fail",
  PONYTAIL_MISS_LINE,
  "paths it tried",
  PONYTAIL_REPEAT_RULE,
];

const PONYTAIL_OFF_STAGE_REQUIRED = {
  "grill-with-spec": ["Ponytail is not used in this stage"],
  "untangle-with-spec": ["Ponytail is not used in this stage"],
  "code-review-loop": [
    "Ponytail is not used in this stage",
    "Standards and Spec axis sub-agents",
  ],
};

const PONYTAIL_NO_LOAD_PHRASE = "does not load ponytail";

const PONYTAIL_CREATE_PR_REQUIRED = [
  PONYTAIL_MISS_LINE,
  "spec issue comments",
  "name those stages in the body",
  "With no miss comment, the body says nothing about ponytail",
];

const PONYTAIL_IMPLEMENT_SPEC_LAUNCH_SKILLS = ["dev-flow", "babysit-pr"];

const PONYTAIL_LAUNCH_PROMPT_REQUIRED = [
  "PONYTAIL_SKILL_PATH",
  PONYTAIL_FIXED_PATH,
  "level full",
  "in the report that ponytail was not loaded",
  "must not fail",
  "every implementer sub-agent",
  PONYTAIL_MISS_LINE,
  "paths it tried",
  PONYTAIL_REPEAT_RULE,
];

const PONYTAIL_OFF_SKILLS = ["grill-with-spec", "untangle-with-spec", "code-review-loop"];

const UNTANGLE_WITH_SPEC_REQUIRED = [
  "steps 1 to 3 only",
  "Stop before step 4",
  "Do not follow step 5",
  "untangle-codebase",
  "caldoai/skills",
  "Untangle map never carries `ready-for-agent`",
  "grill-with-docs-step",
  "to-spec-step",
  "handoff-step",
  "open-status-place.mjs",
  "launch-stage.mjs",
  "no re-entry of its own",
  "grill-with-spec",
  "one open Untangle map per repo",
  "title starts with `Untangle map`",
  "searching open issues for that title prefix",
  "name the open map",
  "publish nothing",
  "continue it or close it first",
  "Find the open map the same way",
  "path:line",
  "snapshot",
];

const UNTANGLE_BLOCK_LINK =
  "put its link in that Block's checkbox line";

const STATUS_PLACE_ASSIGNED_SPEC =
  /\bSPEC=\S+\s+node\b[^\n]*open-status-place\.mjs[^\n]*"\$SPEC"/;

const REVIEW_REUSE_ADR = "0024-reuse-one-reviewer-conversation-across-review-rounds.md";

const REVIEW_REUSE_REQUIRED = {
  "code-review-loop": [
    "Persistent reviewer",
    REVIEW_REUSE_ADR,
    "coordinator only",
    "fresh every round",
    "ledger",
    "open, fixed, and dropped",
    "reviewer conversation is gone",
    "review-*.md",
    "no-multiplexer host",
    "last reviewed HEAD",
    "labelled `follow-up`",
    "Round 1",
  ],
  README: [
    REVIEW_REUSE_ADR,
    "existing reviewer coordinator",
    "delivers into the existing reviewer",
  ],
};

const REVIEW_CONVERGENCE_ADR = REVIEW_REUSE_ADR;

const REVIEW_CONVERGENCE_REQUIRED = {
  "code-review-loop": [
    "whole branch",
    "last reviewed HEAD",
    "delta since the last reviewed HEAD",
    "follow-up",
    "correctness, security, or data-loss",
    "three consecutive rounds",
  ],
  README: [
    "last reviewed HEAD",
    "delta since",
    "follow-up",
    "three consecutive rounds",
  ],
  ADR: [
    "Review convergence",
    "last reviewed HEAD",
    "follow-up",
    "three consecutive rounds",
  ],
};

function checkReviewReuseProse(problems, packDir, repoRoot) {
  const reviewLabel = "skills/software-factory/code-review-loop/SKILL.md";
  const reviewFile = join(packDir, "code-review-loop", "SKILL.md");
  if (existsSync(reviewFile)) {
    const text = readFileSync(reviewFile, "utf8");
    const normalized = text.replace(/\s+/g, " ");
    for (const phrase of REVIEW_REUSE_REQUIRED["code-review-loop"]) {
      if (!normalized.includes(phrase.replace(/\s+/g, " "))) {
        problems.push(`${reviewLabel}: reviewer reuse prose omits "${phrase}"`);
      }
    }
  }
  const readmeLabel = PACK_README_FILE;
  const readmePath = join(packDir, "README.md");
  const readme = existsSync(readmePath) ? readFileSync(readmePath, "utf8") : "";
  if (readme !== "") {
    const normalized = readme.replace(/\s+/g, " ");
    for (const phrase of REVIEW_REUSE_REQUIRED.README) {
      if (!normalized.includes(phrase.replace(/\s+/g, " "))) {
        problems.push(`${readmeLabel}: reviewer reuse prose omits "${phrase}"`);
      }
    }
  }
  const adrPath = join(repoRoot, "docs", "adr", REVIEW_REUSE_ADR);
  if (!existsSync(adrPath)) {
    problems.push(`docs/adr/${REVIEW_REUSE_ADR}: missing`);
  }
}

function checkReviewConvergenceProse(problems, packDir, repoRoot) {
  const reviewLabel = "skills/software-factory/code-review-loop/SKILL.md";
  const reviewFile = join(packDir, "code-review-loop", "SKILL.md");
  if (existsSync(reviewFile)) {
    const text = readFileSync(reviewFile, "utf8");
    const normalized = text.replace(/\s+/g, " ");
    for (const phrase of REVIEW_CONVERGENCE_REQUIRED["code-review-loop"]) {
      if (!normalized.includes(phrase.replace(/\s+/g, " "))) {
        problems.push(`${reviewLabel}: review convergence prose omits "${phrase}"`);
      }
    }
  }
  const readmeLabel = PACK_README_FILE;
  const readmePath = join(packDir, "README.md");
  const readme = existsSync(readmePath) ? readFileSync(readmePath, "utf8") : "";
  if (readme !== "") {
    const normalized = readme.replace(/\s+/g, " ");
    for (const phrase of REVIEW_CONVERGENCE_REQUIRED.README) {
      if (!normalized.includes(phrase.replace(/\s+/g, " "))) {
        problems.push(`${readmeLabel}: review convergence prose omits "${phrase}"`);
      }
    }
  }
  const adrPath = join(repoRoot, "docs", "adr", REVIEW_CONVERGENCE_ADR);
  if (existsSync(adrPath)) {
    const text = readFileSync(adrPath, "utf8");
    const normalized = text.replace(/\s+/g, " ");
    for (const phrase of REVIEW_CONVERGENCE_REQUIRED.ADR) {
      if (!normalized.includes(phrase.replace(/\s+/g, " "))) {
        problems.push(`docs/adr/${REVIEW_CONVERGENCE_ADR}: review convergence prose omits "${phrase}"`);
      }
    }
  }
}

function implementSpecLaunchPrompts(text) {
  const prompts = [];
  const pattern = /launch-stage\.mjs" implement-spec <spec> '([^']*)'/g;
  let match;
  while ((match = pattern.exec(text)) !== null) {
    prompts.push(match[1]);
  }
  return prompts;
}

/** Stage bodies may delegate ponytail to implement-spec only inside launch prompts. */
function textWithoutImplementSpecLaunchPrompts(text) {
  return text.replace(/launch-stage\.mjs" implement-spec <spec> '[^']*'/g, "");
}

/**
 * Ponytail loads only in dev-flow and implement-spec (via launch prompts).
 * Grill and code-review-loop must not reference PONYTAIL_SKILL_PATH; create-pr
 * and babysit-pr state they do not load ponytail. No contract or DEFAULTS
 * field configures it (spec #347).
 */
function checkUntangleWithSpecProse(problems, packDir) {
  const label = "skills/software-factory/untangle-with-spec/SKILL.md";
  const file = join(packDir, "untangle-with-spec", "SKILL.md");
  if (!existsSync(file)) return;
  const normalized = readFileSync(file, "utf8").replace(/\s+/g, " ");
  for (const phrase of UNTANGLE_WITH_SPEC_REQUIRED) {
    if (!normalized.includes(phrase.replace(/\s+/g, " "))) {
      problems.push(`${label}: untangle-with-spec prose omits "${phrase}"`);
    }
  }
  const blockLinks = normalized.split(UNTANGLE_BLOCK_LINK).length - 1;
  if (blockLinks === 0) {
    problems.push(`${label}: untangle-with-spec prose omits "${UNTANGLE_BLOCK_LINK}"`);
  } else if (blockLinks < 2) {
    problems.push(
      `${label}: untangle-with-spec prose omits "${UNTANGLE_BLOCK_LINK}" on Fresh start or Continue`
    );
  }
}

function checkStatusPlaceCommands(problems, packDir) {
  for (const skill of CHAIN_SKILLS) {
    const label = `skills/software-factory/${skill.name}/SKILL.md`;
    const file = join(packDir, skill.name, "SKILL.md");
    if (!existsSync(file)) continue;
    const text = readFileSync(file, "utf8");
    if (STATUS_PLACE_ASSIGNED_SPEC.test(text)) {
      problems.push(
        `${label}: status place command uses the SPEC=<spec> node ... "$SPEC" form`
      );
    }
  }
}

function checkPonytailProse(problems, packDir, repoRoot) {
  const devFlowLabel = "skills/software-factory/dev-flow/SKILL.md";
  const devFlowFile = join(packDir, "dev-flow", "SKILL.md");
  if (existsSync(devFlowFile)) {
    const text = readFileSync(devFlowFile, "utf8");
    // The stage prose carries its own ponytail block; the launch prompt has
    // the same phrases, so check the prose without the prompt.
    const normalized = textWithoutImplementSpecLaunchPrompts(text).replace(/\s+/g, " ");
    for (const phrase of PONYTAIL_DEV_FLOW_REQUIRED) {
      if (!normalized.includes(phrase.replace(/\s+/g, " "))) {
        problems.push(`${devFlowLabel}: ponytail prose omits "${phrase}"`);
      }
    }
    const launchPrompts = implementSpecLaunchPrompts(text);
    if (launchPrompts.length === 0) {
      problems.push(`${devFlowLabel}: missing an implement-spec launch prompt`);
    }
    for (const prompt of launchPrompts) {
      const launchNorm = prompt.replace(/\s+/g, " ");
      for (const phrase of PONYTAIL_LAUNCH_PROMPT_REQUIRED) {
        if (!launchNorm.includes(phrase.replace(/\s+/g, " "))) {
          problems.push(
            `${devFlowLabel}: implement-spec launch prompt omits ponytail phrase "${phrase}"`
          );
        }
      }
    }
  }

  for (const skill of PONYTAIL_OFF_SKILLS) {
    const label = `skills/software-factory/${skill}/SKILL.md`;
    const file = join(packDir, skill, "SKILL.md");
    if (!existsSync(file)) continue;
    const text = readFileSync(file, "utf8");
    const normalized = text.replace(/\s+/g, " ");
    for (const phrase of PONYTAIL_OFF_STAGE_REQUIRED[skill]) {
      if (!normalized.includes(phrase.replace(/\s+/g, " "))) {
        problems.push(`${label}: ponytail prose omits "${phrase}"`);
      }
    }
    const offStageText = textWithoutImplementSpecLaunchPrompts(text);
    if (offStageText.includes("PONYTAIL_SKILL_PATH")) {
      problems.push(`${label}: must not load ponytail (references PONYTAIL_SKILL_PATH)`);
    }
    if (offStageText.includes(PONYTAIL_FIXED_PATH)) {
      problems.push(`${label}: must not load ponytail (references ${PONYTAIL_FIXED_PATH})`);
    }
  }

  for (const skill of ["create-pr", "babysit-pr"]) {
    const label = `skills/software-factory/${skill}/SKILL.md`;
    const file = join(packDir, skill, "SKILL.md");
    if (!existsSync(file)) continue;
    const text = readFileSync(file, "utf8");
    if (!text.includes(PONYTAIL_NO_LOAD_PHRASE)) {
      problems.push(`${label}: ponytail prose omits "${PONYTAIL_NO_LOAD_PHRASE}"`);
    }
    const offStageText = textWithoutImplementSpecLaunchPrompts(text);
    if (offStageText.includes("PONYTAIL_SKILL_PATH")) {
      problems.push(`${label}: must not load ponytail (references PONYTAIL_SKILL_PATH)`);
    }
    if (offStageText.includes(PONYTAIL_FIXED_PATH)) {
      problems.push(`${label}: must not load ponytail (references ${PONYTAIL_FIXED_PATH})`);
    }
    if (skill === "create-pr") {
      const normalized = text.replace(/\s+/g, " ");
      for (const phrase of PONYTAIL_CREATE_PR_REQUIRED) {
        if (!normalized.includes(phrase.replace(/\s+/g, " "))) {
          problems.push(`${label}: ponytail prose omits "${phrase}"`);
        }
      }
    }
  }

  for (const skill of PONYTAIL_IMPLEMENT_SPEC_LAUNCH_SKILLS) {
    if (skill === "dev-flow") continue;
    const label = `skills/software-factory/${skill}/SKILL.md`;
    const file = join(packDir, skill, "SKILL.md");
    if (!existsSync(file)) continue;
    const text = readFileSync(file, "utf8");
    const launchPrompts = implementSpecLaunchPrompts(text);
    if (launchPrompts.length === 0) {
      problems.push(`${label}: missing an implement-spec launch prompt`);
      continue;
    }
    for (const prompt of launchPrompts) {
      const launchNorm = prompt.replace(/\s+/g, " ");
      for (const phrase of PONYTAIL_LAUNCH_PROMPT_REQUIRED) {
        if (!launchNorm.includes(phrase.replace(/\s+/g, " "))) {
          problems.push(
            `${label}: implement-spec launch prompt omits ponytail phrase "${phrase}"`
          );
        }
      }
    }
  }

  const defaultsPath = join(packDir, "scripts", "env-defaults.mjs");
  if (existsSync(defaultsPath)) {
    const defaultsText = readFileSync(defaultsPath, "utf8");
    if (/ponytail|PONYTAIL/i.test(defaultsText)) {
      problems.push(`${DEFAULTS_FILE}: must not configure ponytail`);
    }
  }

  const contractPath = join(repoRoot, "contracts", "dev-env.contract.json");
  if (existsSync(contractPath)) {
    const contractText = readFileSync(contractPath, "utf8");
    if (/ponytail|PONYTAIL/i.test(contractText)) {
      problems.push("contracts/dev-env.contract.json: must not configure ponytail");
    }
  }
}

const CREATE_PR_TERMINAL_PHRASES = [
  "The chain ends here",
  "no next stage",
  "terminal stage",
  "launches nothing",
];

/**
 * create-pr is no longer the terminal stage: it runs handoff-step, reads
 * babysit-pr's SKILL.md in the launch prompt and launches babysit-pr through
 * its packaged copy of the launch helper. The old terminal-stage sentences
 * must be gone.
 */
const CREATE_PR_SHORTCUT_REQUIRED = [
  "list-shortcuts.mjs",
  "Deliberate shortcuts",
  "git diff <merge-base>...HEAD",
  "file, line, and comment text",
];

const CODE_REVIEW_LOOP_SHORTCUT_REQUIRED = [
  "accepted debt",
  "trust-boundary validation",
  "data-loss handling",
  "security",
  "accessibility",
];

/**
 * Ponytail shortcut comments are listed in create-pr and accepted in review
 * unless they weaken protected concerns (spec #348).
 */
function checkShortcutDebtProse(problems, packDir) {
  const createLabel = "skills/software-factory/create-pr/SKILL.md";
  const createFile = join(packDir, "create-pr", "SKILL.md");
  if (existsSync(createFile)) {
    const text = readFileSync(createFile, "utf8");
    const normalized = text.replace(/\s+/g, " ");
    for (const phrase of CREATE_PR_SHORTCUT_REQUIRED) {
      if (!normalized.includes(phrase.replace(/\s+/g, " "))) {
        problems.push(`${createLabel}: shortcut prose omits "${phrase}"`);
      }
    }
  }

  const reviewLabel = "skills/software-factory/code-review-loop/SKILL.md";
  const reviewFile = join(packDir, "code-review-loop", "SKILL.md");
  if (existsSync(reviewFile)) {
    const text = readFileSync(reviewFile, "utf8");
    const normalized = text.replace(/\s+/g, " ");
    for (const phrase of CODE_REVIEW_LOOP_SHORTCUT_REQUIRED) {
      if (!normalized.includes(phrase.replace(/\s+/g, " "))) {
        problems.push(`${reviewLabel}: shortcut prose omits "${phrase}"`);
      }
    }
  }
}

function checkCreatePrHandoff(problems, packDir) {
  const label = "skills/software-factory/create-pr/SKILL.md";
  const file = join(packDir, "create-pr", "SKILL.md");
  if (!existsSync(file)) return; // the chain-skill check reports the missing file
  const text = readFileSync(file, "utf8");
  for (const phrase of CREATE_PR_TERMINAL_PHRASES) {
    if (text.includes(phrase)) {
      problems.push(`${label}: still carries the terminal-stage phrase "${phrase}"`);
    }
  }
  if (
    !fencedCodeBlocks(text).some(
      (block) => block.includes("launch-stage.mjs") && block.includes("babysit-pr")
    )
  ) {
    problems.push(`${label}: Handoff does not launch babysit-pr through ${HELPER_FILE}`);
  }
}

/**
 * Decision 5 / #356: finishing the PR must always land the step-4 body file,
 * including on the chain's usual draft path.
 */
function checkCreatePrFinishBody(problems, packDir) {
  const label = "skills/software-factory/create-pr/SKILL.md";
  const file = join(packDir, "create-pr", "SKILL.md");
  if (!existsSync(file)) return;
  const text = readFileSync(file, "utf8");
  if (!text.includes("5. Finish the PR")) return;
  const { data } = parseFrontmatter(text);
  const description = typeof data.description === "string" ? data.description : "";
  if (
    description.includes("mark a draft ready") &&
    !description.includes("--body-file")
  ) {
    problems.push(
      `${label}: description finish path for a draft omits applying the body with --body-file`
    );
  }
  if (text.includes("If step 4 wrote a body")) {
    problems.push(
      `${label}: ready finish path may skip applying the written body ("If step 4 wrote a body")`
    );
  }
  const draftBullet = /\*\*Draft\*\* —([\s\S]*?)(?=\n   - \*\*Ready\*\*)/.exec(text)?.[1] ?? "";
  if (!/--body-file/.test(draftBullet) || !/gh pr edit/.test(draftBullet)) {
    problems.push(
      `${label}: draft finish path omits gh pr edit <number> --body-file <path>`
    );
  }
  const readyBullet = /\*\*Ready\*\* —([\s\S]*?)(?=\n   - \*\*No PR\*\*)/.exec(text)?.[1] ?? "";
  if (!/--body-file/.test(readyBullet) || !/gh pr edit/.test(readyBullet)) {
    problems.push(
      `${label}: ready finish path omits gh pr edit <number> --body-file <path>`
    );
  }
  const noPrBullet = /\*\*No PR\*\* —([\s\S]*?)(?=\n\n   Closed)/.exec(text)?.[1] ?? "";
  if (!/--body-file/.test(noPrBullet) || !/gh pr create/.test(noPrBullet)) {
    problems.push(
      `${label}: no-open-PR finish path omits gh pr create … --body-file`
    );
  }
}

/** The multiplexer host module files the registry imports (its multiplexer host entries). */
function registryHostModuleFiles(packDir) {
  const path = join(packDir, "scripts", "host-registry.mjs");
  if (!existsSync(path)) return [];
  return registryHostModulesFromText(readFileSync(path, "utf8"));
}

/** The relative `.mjs` imports in a module's source text with their bound names. */
function relativeImports(text) {
  const imports = [];
  for (const match of String(text).matchAll(
    /import\s+([\s\S]*?)\s+from\s+["']\.\/([a-z0-9-]+\.mjs)["']/gi
  )) {
    const clause = match[1];
    const bindings = [];
    const named = /\{([^}]*)\}/.exec(clause)?.[1] ?? "";
    for (const specifier of named.split(",")) {
      const binding = specifier.trim().split(/\s+as\s+/i)[0].trim();
      if (binding) bindings.push(binding);
    }
    const namespace = /\*\s+as\s+([A-Za-z_$][\w$]*)/i.exec(clause)?.[1];
    if (namespace) bindings.push(namespace);
    const defaultBinding = /^\s*([A-Za-z_$][\w$]*)\s*(?:,|$)/.exec(clause)?.[1];
    if (defaultBinding) bindings.push(defaultBinding);
    imports.push({ target: match[2], bindings });
  }
  return imports;
}

/** The relative `.mjs` import targets in a module's source text. */
function relativeImportTargets(text) {
  return relativeImports(text).map(({ target }) => target);
}

function registryHostModulesFromText(text) {
  const files = new Set();
  for (const { target, bindings } of relativeImports(text)) {
    if (!/^host-[a-z0-9-]+\.mjs$/i.test(target)) continue;
    if (!bindings.includes("host")) continue;
    files.add(target);
  }
  return [...files];
}

/** The multiplexer host name a registry-imported host module filename gives. */
function hostNameFromFile(file) {
  return /^host-(.+)\.mjs$/i.exec(file)?.[1] ?? null;
}

/** The registry's multiplexer host module files with the name each filename gives. */
function registryHostEntries(packDir) {
  return registryHostModuleFiles(packDir).map((file) => ({ file, name: hostNameFromFile(file) }));
}

/**
 * The multiplexer host support modules (`<name>-*`) the registry's multiplexer
 * host modules import, directly or through another support module. A new
 * multiplexer host's ids/vocabulary helpers are packaged and size-checked
 * without a verifier name list.
 */
function registryHostSupportFiles(packDir) {
  const scriptsDir = join(packDir, "scripts");
  const pending = [];
  for (const { file: hostFile, name } of registryHostEntries(packDir)) {
    if (!name) continue;
    const path = join(scriptsDir, hostFile);
    if (!existsSync(path)) continue;
    pending.push({ file: hostFile, name, text: readFileSync(path, "utf8") });
  }
  const seen = new Set();
  const support = new Set();
  while (pending.length > 0) {
    const { file, name, text } = pending.shift();
    if (seen.has(file)) continue;
    seen.add(file);
    for (const imported of relativeImportTargets(text)) {
      if (!imported.startsWith(`${name}-`)) continue;
      if (support.has(imported)) continue;
      support.add(imported);
      const importedPath = join(scriptsDir, imported);
      if (existsSync(importedPath)) {
        pending.push({ file: imported, name, text: readFileSync(importedPath, "utf8") });
      }
    }
  }
  return [...support];
}

/** The registry's multiplexer host modules and their `<name>-*` support modules. */
function registryHostHelperFiles(packDir) {
  return [...new Set([...registryHostModuleFiles(packDir), ...registryHostSupportFiles(packDir)])];
}

function escapeRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function directHostImportPattern(packDir) {
  const files = registryHostModuleFiles(packDir);
  if (files.length === 0) return null;
  return new RegExp(`from\\s+["']\\.\\/(?:${files.map(escapeRegExp).join("|")})["']`);
}

/**
 * The multiplexer host names and the files allowed to name them, derived from
 * the registry's multiplexer host imports rather than a hardcoded list. A
 * multiplexer host's own `<name>-*` support modules live beside it and are
 * allowed too; the no-multiplexer fallback module contributes no name to
 * scan, only its module filename.
 */
function multiplexerHostInfo(packDir) {
  const entries = registryHostEntries(packDir);
  const names = new Set(
    entries.map((entry) => entry.name).filter((name) => name && name !== "none")
  );
  const noneModuleFiles = entries
    .filter((entry) => entry.name === "none")
    .map((entry) => entry.file);
  const scriptsDir = join(packDir, "scripts");
  const allowedFiles = new Set([...entries.map((entry) => entry.file), "host-registry.mjs"]);
  if (existsSync(scriptsDir)) {
    for (const entry of readdirSync(scriptsDir)) {
      if (!entry.endsWith(".mjs") || entry.endsWith(".test.mjs")) continue;
      for (const name of names) {
        if (entry.startsWith(`${name}-`)) allowedFiles.add(entry);
      }
    }
  }
  return { names: [...names], noneModuleFiles, allowedFiles };
}

const WHERE_YOU_RUN_HEADING = "Where you run";
const WHERE_YOU_RUN_REQUIRED = [
  "preflight.mjs",
  'node "<skill-dir>/scripts/preflight.mjs" [spec]',
  "installed pack",
  "skills/software-factory/docs/environments.md",
];

const GUIDE_ENVIRONMENTS = [
  "hc on a dev-server",
  "Kepler",
  "tmux only",
  "No multiplexer (CI or a cloud container)",
];
const GUIDE_ENVIRONMENT_PARTS = [
  "### Starting the chain",
  "### Seeing the stages",
  "### Answering a pause",
  "### What does not exist there",
];
const GUIDE_INSTALL_COMMANDS = [
  "npx skills@latest add dyegolara/skillbook -g -a <agent> -s '*' -y",
  "npx skills@latest add mattpocock/skills -g -a <agent> -s '*' -y",
  "npx skills@latest add caldoai/skills -g -a <agent> -s '*' -y",
];
const GUIDE_REQUIRED_PHRASES = [
  "-g -a <agent> -s '*' -y",
  "DEV_ENV_PROVIDER",
  "DEV_ENV_MODEL_<STAGE>",
  "DEV_ENV_PROVIDER_FALLBACK_1",
  "no default Provider",
  'node "<skill-dir>/scripts/preflight.mjs" [spec]',
  "SKILLBOOK_HOST",
  "hc when its terminal variable names a live terminal",
  "tmux when the process runs inside a tmux session",
  "Kepler when its data directory is readable",
  "tmux when only the binary is on PATH",
  "skillbook-chain-<spec>",
  "tmux attach -t skillbook-chain-<spec>",
  ".scratch/software-factory/",
  "one module",
  "one registry entry",
  "conformance test",
  "renderPermissionsTable()",
  "renderClaudeCodeSettings()",
];

function walkFiles(dir, visit) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules") continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) walkFiles(full, visit);
    else visit(full, entry.name);
  }
}

function multiplexerScanFiles(packDir, repoRoot, allowedHostFiles) {
  const files = [];
  const add = (full) => {
    const rel = relative(repoRoot, full).replace(/\\/g, "/");
    files.push({ path: full, label: rel });
  };
  walkFiles(packDir, (full, name) => {
    if (name === "SKILL.md") {
      add(full);
      return;
    }
    const relFromPack = relative(packDir, full).replace(/\\/g, "/");
    if (relFromPack === "README.md") {
      add(full);
      return;
    }
    if (!name.endsWith(".mjs") || name.endsWith(".test.mjs")) return;
    if (!relFromPack.split("/").includes("scripts")) return;
    if (allowedHostFiles.has(name)) return;
    add(full);
  });
  const glossary = join(repoRoot, GLOSSARY_FILE);
  if (existsSync(glossary)) add(glossary);
  return files;
}

/**
 * Multiplexer host names live only in the multiplexer host modules, the
 * registry, their own support modules, the guide and multiplexer host notes
 * (docs/**), tests, and historical records outside the pack. A stage skill,
 * pack README, GLOSSARY or helper naming one is the coupling regression
 * ADR-0032 guards. The names and allowed files are derived from the registry's
 * multiplexer host imports, so a new multiplexer host is covered without
 * editing a list here.
 */
function checkMultiplexerNames(problems, packDir, repoRoot) {
  const { names, noneModuleFiles, allowedFiles } = multiplexerHostInfo(packDir);
  if (names.length === 0 && noneModuleFiles.length === 0) return;
  const namePattern =
    names.length === 0
      ? null
      : new RegExp(`\\b(?:${names.map(escapeRegExp).join("|")})\\b`, "i");
  const noneModulePattern =
    noneModuleFiles.length === 0
      ? null
      : new RegExp(`\\b(?:${noneModuleFiles.map(escapeRegExp).join("|")})\\b`, "i");
  for (const file of multiplexerScanFiles(packDir, repoRoot, allowedFiles)) {
    const text = readFileSync(file.path, "utf8");
    const match = namePattern?.exec(text) ?? null;
    if (match !== null) {
      problems.push(
        `${file.label}: names a multiplexer host ("${match[0]}") outside its multiplexer host module, the registry, the guide and the tests`
      );
      continue;
    }
    const noneMatch = noneModulePattern?.exec(text) ?? null;
    if (noneMatch !== null) {
      problems.push(
        `${file.label}: names the no-multiplexer host module ("${noneMatch[0]}") outside its module, the registry, the guide and the tests`
      );
    }
  }
}

function checkIdenticalSections(problems, packDir, skills, heading, requiredPhrases) {
  const sections = new Map();
  for (const skill of skills) {
    const label = `skills/software-factory/${skill}/SKILL.md`;
    const file = join(packDir, skill, "SKILL.md");
    if (!existsSync(file)) continue; // the chain-skill check reports the missing file
    const section = levelTwoSection(readFileSync(file, "utf8"), heading, {
      includeHeading: true,
    });
    if (section === null) {
      problems.push(`${label}: missing the "## ${heading}" section`);
      continue;
    }
    sections.set(label, section);
    const normalized = section.replace(/\s+/g, " ");
    for (const phrase of requiredPhrases) {
      if (!normalized.includes(phrase.replace(/\s+/g, " "))) {
        problems.push(`${label}: "## ${heading}" section omits "${phrase}"`);
      }
    }
  }
  if (sections.size !== skills.length) return;
  const [[firstLabel, firstSection], ...rest] = [...sections.entries()];
  for (const [label, section] of rest) {
    if (firstSection !== section) {
      problems.push(`${firstLabel}: "## ${heading}" section differs from ${label}`);
    }
  }
}

function checkWhereYouRun(problems, packDir) {
  checkIdenticalSections(
    problems,
    packDir,
    CHAIN_SKILLS.map((skill) => skill.name),
    WHERE_YOU_RUN_HEADING,
    WHERE_YOU_RUN_REQUIRED
  );
}

function missingEndingRules(normalized, surface) {
  return ENDINGS_RULES.map((rule) => rule[surface]).filter(
    (phrase) => !normalized.includes(phrase.replace(/\s+/g, " "))
  );
}

function checkEndings(problems, packDir) {
  checkIdenticalSections(
    problems,
    packDir,
    LAUNCHED_STAGE_SKILLS,
    ENDINGS_HEADING,
    ENDINGS_RULES.map((rule) => rule.section)
  );
}

function checkImplementSpecEndings(problems, packDir) {
  for (const skill of CHAIN_SKILLS) {
    const label = `skills/software-factory/${skill.name}/SKILL.md`;
    const file = join(packDir, skill.name, "SKILL.md");
    if (!existsSync(file)) continue;
    for (const prompt of implementSpecLaunchPrompts(readFileSync(file, "utf8"))) {
      const normalized = prompt.replace(/\s+/g, " ");
      if (!normalized.includes(FOREGROUND_PROMPT_PHRASE)) {
        problems.push(
          `${label}: implement-spec launch prompt omits foreground phrase "${FOREGROUND_PROMPT_PHRASE}"`
        );
      }
      for (const phrase of missingEndingRules(normalized, "prompt")) {
        problems.push(`${label}: implement-spec launch prompt omits endings phrase "${phrase}"`);
      }
    }
  }
}

function checkStageDoneCall(problems, packDir) {
  const label = `skills/software-factory/${LAST_STAGE_SKILL}/SKILL.md`;
  const file = join(packDir, LAST_STAGE_SKILL, "SKILL.md");
  if (!existsSync(file)) return; // the chain-skill check reports the missing file
  const text = readFileSync(file, "utf8");
  const invocation =
    /^\s*node\s+(?:"[^"]*\/scripts\/stage-done\.mjs"|'[^']*\/scripts\/stage-done\.mjs'|\S*\/scripts\/stage-done\.mjs)(?:\s|$)/;
  const callsStageDone = fencedCodeBlocks(text)
    .flatMap((block) => block.split("\n"))
    .some((line) => invocation.test(line));
  if (!callsStageDone) {
    problems.push(
      `${label}: last stage does not call the stage-done command (${STAGE_DONE_FILE})`
    );
  }
}

function levelTwoSection(text, heading, { includeHeading = false } = {}) {
  const lines = text.split("\n");
  const start = lines.findIndex((line) => line.trim() === `## ${heading}`);
  if (start === -1) return null;
  let end = start + 1;
  while (end < lines.length && !/^#{1,2}\s/.test(lines[end])) end += 1;
  const section = lines.slice(includeHeading ? start : start + 1, end).join("\n");
  return includeHeading ? section.replace(/\s+$/, "") : section;
}

function checkEnvironmentGuide(problems, repoRoot) {
  const path = join(repoRoot, ENVIRONMENT_GUIDE_FILE);
  if (!existsSync(path)) {
    problems.push(`${ENVIRONMENT_GUIDE_FILE}: missing`);
    return;
  }
  const text = readFileSync(path, "utf8");
  for (const heading of GUIDE_ENVIRONMENTS) {
    const section = levelTwoSection(text, heading);
    if (section === null) {
      problems.push(`${ENVIRONMENT_GUIDE_FILE}: environment guide omits the "${heading}" section`);
      continue;
    }
    for (const part of GUIDE_ENVIRONMENT_PARTS) {
      if (!section.split("\n").some((line) => line.trim() === part)) {
        problems.push(`${ENVIRONMENT_GUIDE_FILE}: "${heading}" section omits "${part}"`);
      }
    }
  }
  const normalizedText = text.replace(/\s+/g, " ");
  const addingHost = levelTwoSection(text, "Adding a multiplexer host");
  if (addingHost === null) {
    problems.push(
      `${ENVIRONMENT_GUIDE_FILE}: environment guide omits the "Adding a multiplexer host" section`
    );
  } else {
    const normalizedHost = addingHost.replace(/\s+/g, " ");
    for (const phrase of ["one module", "one registry entry", "conformance test"]) {
      if (!normalizedHost.includes(phrase)) {
        problems.push(
          `${ENVIRONMENT_GUIDE_FILE}: "Adding a multiplexer host" section omits "${phrase}"`
        );
      }
    }
  }
  for (const command of GUIDE_INSTALL_COMMANDS) {
    if (!text.includes(command)) {
      problems.push(
        `${ENVIRONMENT_GUIDE_FILE}: environment guide omits the install command "${command}"`
      );
    }
  }
  for (const phrase of GUIDE_REQUIRED_PHRASES) {
    if (!normalizedText.toLowerCase().includes(phrase.replace(/\s+/g, " ").toLowerCase())) {
      problems.push(`${ENVIRONMENT_GUIDE_FILE}: environment guide omits "${phrase}"`);
    }
  }
  if (!/ephemeral container/i.test(text) || !/\bpushed\b/i.test(text)) {
    problems.push(`${ENVIRONMENT_GUIDE_FILE}: environment guide omits the ephemeral-container statement`);
  }
  const expectedTable = renderPermissionsTable();
  if (!text.includes(expectedTable)) {
    problems.push(
      `${ENVIRONMENT_GUIDE_FILE}: environment guide permissions table does not match renderPermissionsTable() in skills/software-factory/scripts/permissions.mjs`
    );
  }
  const expectedSettings = `\`\`\`json\n${renderClaudeCodeSettings()}\n\`\`\``;
  if (!text.includes(expectedSettings)) {
    problems.push(
      `${ENVIRONMENT_GUIDE_FILE}: environment guide Claude Code settings block does not match renderClaudeCodeSettings() in skills/software-factory/scripts/permissions.mjs`
    );
  }
}

function checkHandoffRules(problems, packDir) {
  const blocks = new Map();
  for (const skill of HANDOFF_RULES_SKILLS) {
    const label = `skills/software-factory/${skill}/SKILL.md`;
    const file = join(packDir, skill, "SKILL.md");
    if (!existsSync(file)) continue; // the skill's own check already reports the missing file
    const block = handoffRulesBlock(readFileSync(file, "utf8"));
    if (block === null) {
      problems.push(`${label}: missing the closing "## Handoff rules" block`);
    } else {
      blocks.set(label, block);
    }
  }
  if (blocks.size !== HANDOFF_RULES_SKILLS.length) return;
  const [[firstLabel, firstBlock], ...rest] = [...blocks.entries()];
  for (const [label, block] of rest) {
    if (firstBlock !== block) {
      problems.push(`${firstLabel}: "## Handoff rules" block differs from ${label}`);
    }
  }
}

const MECHANISM_MODULES = [
  "launch-stage.mjs",
  "chain-wrapper.mjs",
  "chain-context.mjs",
  "host-kepler.mjs",
  "host-place.mjs",
];
const SIZED_MODULES = [
  ...MECHANISM_MODULES,
  "host-registry.mjs",
  "host-shared.mjs",
  "kepler-ids.mjs",
  "open-status-place.mjs",
  "status-view.mjs",
  "pr-status.mjs",
  "preflight.mjs",
  "permissions.mjs",
];
const LOGIC_LINE_LIMIT = 500;

function mechanismSources(packDir) {
  const sources = [];
  for (const name of MECHANISM_MODULES) {
    const path = join(packDir, "scripts", name);
    if (!existsSync(path)) continue;
    sources.push({ name, text: readFileSync(path, "utf8") });
  }
  return sources;
}

function mechanismOwner(packDir, name) {
  for (const source of mechanismSources(packDir)) {
    if (functionBody(source.text, name) !== null) return source;
  }
  return null;
}

function logicLineCount(text) {
  let count = 0;
  let inBlock = false;
  for (const line of text.split("\n")) {
    const trimmed = line.trim();
    if (inBlock) {
      if (trimmed.includes("*/")) inBlock = false;
      continue;
    }
    if (trimmed.startsWith("/*")) {
      if (!trimmed.includes("*/")) inBlock = true;
      continue;
    }
    if (trimmed.startsWith("*") || trimmed.startsWith("//") || trimmed === "") continue;
    count += 1;
  }
  return count;
}

function checkModuleSize(problems, packDir) {
  const sized = new Set([...SIZED_MODULES, ...registryHostHelperFiles(packDir)]);
  for (const name of sized) {
    const path = join(packDir, "scripts", name);
    if (!existsSync(path)) continue;
    const count = logicLineCount(readFileSync(path, "utf8"));
    if (count > LOGIC_LINE_LIMIT) {
      problems.push(
        `skills/software-factory/scripts/${name}: ${count} lines of logic exceeds ADR-0002's ${LOGIC_LINE_LIMIT}`
      );
    }
  }
}

function checkLaunchMechanism(problems, packDir, repoRoot, agentCommandsText) {
  const helperPath = join(packDir, "scripts", "launch-stage.mjs");
  if (!existsSync(helperPath)) {
    problems.push(`${HELPER_FILE}: missing`);
    return;
  }
  const sources = mechanismSources(packDir);
  const combined = sources.map((source) => source.text).join("\n");
  if (!/from\s+"\.\/env-defaults\.mjs"/.test(combined)) {
    problems.push(`${HELPER_FILE}: does not import ${DEFAULTS_FILE}`);
  }
  if (!/from\s+"\.\/agent-commands\.mjs"/.test(combined)) {
    problems.push(`${HELPER_FILE}: does not import ${AGENT_COMMANDS_FILE}`);
  }
  if (combined.includes("STAGE_PINS")) {
    problems.push(`${HELPER_FILE}: still carries the STAGE_PINS literal table`);
  }

  const owner = mechanismOwner(packDir, "buildRetryWrapper");
  const ownerText = owner?.text ?? readFileSync(helperPath, "utf8");
  const wrapper = checkRetryWrapper(problems, ownerText);
  checkWakeReference(problems, repoRoot, ownerText, wrapper);
  checkPinnedCommand(problems, ownerText, agentCommandsText);

  if (agentCommandsText.includes("adapterId")) {
    problems.push(
      `${AGENT_COMMANDS_FILE}: still carries adapterId; adapter ids live in the multiplexer host module`
    );
  }
  const launch = sources.find((source) => source.name === "launch-stage.mjs");
  const hostImport = directHostImportPattern(packDir);
  if (launch && hostImport?.test(launch.text)) {
    problems.push(
      `${HELPER_FILE}: names a multiplexer host module directly instead of the registry`
    );
  }
  if (launch && functionBody(launch.text, "keplerAdapterId") !== null) {
    problems.push(`${HELPER_FILE}: still declares keplerAdapterId`);
  }
  const kepler = sources.find((source) => source.name === "host-kepler.mjs");
  if (kepler && /KEPLER_ADAPTERS/.test(kepler.text) && functionBody(kepler.text, "keplerAdapterId") === null) {
    problems.push("skills/software-factory/scripts/host-kepler.mjs: missing function keplerAdapterId");
  }
  checkModuleSize(problems, packDir);
}

/**
 * Read a top-level function's body from source text by brace matching. The
 * verifier reads text and never imports the module it verifies, so fixtures
 * can mutate it. Contract: the declaration is `function <name>(` followed by
 * a brace-matched body (balanced braces in its strings and comments).
 */
function functionBody(text, name) {
  const declaration = text.indexOf(`function ${name}(`);
  if (declaration === -1) return null;
  // The body opens at `) {` — the signature may destructure options first.
  const signatureEnd = text.indexOf(") {", declaration);
  const open = signatureEnd === -1 ? text.indexOf("{", declaration) : signatureEnd + 2;
  if (open === -1) return null;
  let depth = 0;
  for (let i = open; i < text.length; i += 1) {
    if (text[i] === "{") depth += 1;
    else if (text[i] === "}") {
      depth -= 1;
      if (depth === 0) return text.slice(open + 1, i);
    }
  }
  return null;
}

/**
 * (a) The launch construction wraps the pinned command: buildRetryWrapper
 * builds its inner command through buildStageCommand and runs a bounded retry
 * loop. Returns the wrapper's body for the wake-reference check, or null when
 * the wrapper is missing (so that check stays quiet).
 */
function checkRetryWrapper(problems, text) {
  const body = functionBody(text, "buildRetryWrapper");
  if (body === null) {
    problems.push(`${HELPER_FILE}: missing the buildRetryWrapper retry wrapper around the pinned command`);
    return null;
  }
  if (!body.includes("buildStageCommand") && !body.includes("buildSlotCommand")) {
    problems.push(`${HELPER_FILE}: retry wrapper does not wrap the buildStageCommand pinned command`);
  }
  if (!/\b(?:while|for)\b/.test(body) || !body.includes("RETRY_ATTEMPTS")) {
    problems.push(`${HELPER_FILE}: retry wrapper does not make a bounded retry loop`);
  }
  return body;
}

/**
 * Read the wake helper's filename from ADR-0006's recorded wake shape — the
 * same source-text approach as the defaults checks. Contract: the wake bullet
 * records the actuation as `node "<skill-dir>/scripts/<wake-helper>.mjs"`.
 */
function readWakeHelperName(repoRoot, problems) {
  const path = join(repoRoot, ADR_FILE);
  if (!existsSync(path)) {
    problems.push(`${ADR_FILE}: missing`);
    return null;
  }
  const match = /actuated by the wrapper\s+as\s+`node\s+"[^"]*\/([\w.-]+\.mjs)"/.exec(
    readFileSync(path, "utf8")
  );
  if (!match) {
    problems.push(`${ADR_FILE}: cannot read the wake helper name`);
    return null;
  }
  return match[1];
}

/**
 * Parse the wake-helper filename `wakeHelperPath` resolves: the
 * `new URL("...", import.meta.url)` literal in its function body. Returns the
 * literal's basename, or null when the resolver is missing or carries no
 * such literal — a resolver that cannot be parsed is treated as resolving a
 * different helper.
 */
function resolveWakeHelperName(text) {
  const body = functionBody(text, "wakeHelperPath");
  if (body === null) return null;
  const match = /new URL\(\s*"([^"]+)"\s*,\s*import\.meta\.url\s*\)/.exec(body);
  if (!match) return null;
  return match[1].split("/").pop();
}

/**
 * (b) The wrapper's give-up path — the buildRetryWrapper body where the FAILED
 * marker lives — references the wake helper ADR-0006 names: directly, or by
 * calling the file-local wakeHelperPath resolver, whose literal filename must
 * then equal the named helper. The whole-file presence of the name is not
 * enough: a resolver pointed elsewhere must fail even if the ADR name survives
 * in a comment.
 */
function checkWakeReference(problems, repoRoot, text, wrapper) {
  if (wrapper === null) return;
  const wakeName = readWakeHelperName(repoRoot, problems);
  if (wakeName === null) return;
  if (!wrapper.includes("FAILED")) {
    problems.push(`${HELPER_FILE}: retry wrapper's give-up path has no FAILED marker`);
  }
  const callsResolver = /\bwakeHelperPath\s*\(/.test(wrapper);
  if (!wrapper.includes(wakeName) && !callsResolver) {
    problems.push(`${HELPER_FILE}: give-up path does not reference the wake helper ${wakeName}`);
    return;
  }
  if (callsResolver && resolveWakeHelperName(text) !== wakeName) {
    problems.push(`${HELPER_FILE}: give-up path resolves a different wake helper than ${wakeName}`);
  }
}

/**
 * (c) The resolved command is built through the resolved agent's
 * AGENT_COMMANDS row, and the `pi` row keeps its explicit pins: the provider,
 * model and thinking flags are emitted from agent-commands.mjs's table, not
 * from the helper. The `grok-build` row launches the unified `grok` binary
 * with `-p` (ADR-0017), and no row carries a trust or approval flag
 * (ADR-0019). The wrapper's use of the builder is check (a)'s contract.
 */
function checkPinnedCommand(problems, text, agentCommandsText) {
  const body = functionBody(text, "buildStageCommand");
  if (body === null) {
    problems.push(`${HELPER_FILE}: missing the buildStageCommand pinned-command builder`);
    return;
  }
  const slotBody = functionBody(text, "buildSlotCommand");
  const buildsThroughRows =
    body.includes("buildAgentCommand") ||
    (body.includes("buildSlotCommand") && (slotBody ?? "").includes("buildAgentCommand"));
  if (!buildsThroughRows) {
    problems.push(`${HELPER_FILE}: pinned command does not build through the AGENT_COMMANDS rows`);
  }
  const piRow = agentCommandRow(agentCommandsText, "pi");
  if (piRow === null) {
    problems.push(`${AGENT_COMMANDS_FILE}: cannot read the AGENT_COMMANDS pi row`);
    return;
  }
  for (const flag of ["--provider", "--model", "--thinking"]) {
    if (!piRow.includes(flag)) {
      problems.push(`${AGENT_COMMANDS_FILE}: the pi row drops the explicit ${flag}`);
    }
  }
  const grokRow = agentCommandRow(agentCommandsText, "grok-build");
  if (grokRow === null) {
    problems.push(`${AGENT_COMMANDS_FILE}: cannot read the AGENT_COMMANDS grok-build row`);
    return;
  }
  if (!/binary\s*:\s*"grok"/.test(grokRow)) {
    problems.push(`${AGENT_COMMANDS_FILE}: the grok-build row does not launch the grok binary`);
  }
  if (!grokRow.includes('"-p"')) {
    problems.push(`${AGENT_COMMANDS_FILE}: the grok-build row drops the unified CLI's -p headless flag`);
  }
  const commands = agentCommandsBlock(agentCommandsText);
  const trustFlag =
    /\B(?:--trust|--allow-all\w*|--always-approve|--yolo|--approve|--auto|--dangerously-skip-permissions)\b/.exec(
      commands ?? ""
    );
  if (trustFlag) {
    problems.push(`${AGENT_COMMANDS_FILE}: an AGENT_COMMANDS row carries ${trustFlag[0]}`);
  }
}

/** The brace-matched AGENT_COMMANDS block, or null when it cannot be read. */
function agentCommandsBlock(text) {
  const declaration = text.indexOf("export const AGENT_COMMANDS");
  if (declaration === -1) return null;
  const open = text.indexOf("{", declaration);
  if (open === -1) return null;
  return bracedBlock(text, open);
}

/** The `AGENT_COMMANDS` row's source text for `agent`, or null when unreadable. */
function agentCommandRow(text, agent) {
  const declaration = text.indexOf("export const AGENT_COMMANDS");
  if (declaration === -1) return null;
  const pattern = new RegExp(`(?:^|[\\s,{])"?${agent.replaceAll("-", "\\-")}"?\\s*:\\s*\\{`, "m");
  const match = pattern.exec(text.slice(declaration));
  if (!match) return null;
  return bracedBlock(text, declaration + match.index + match[0].lastIndexOf("{"));
}

/**
 * Read ADR-0006's documented pin rows as source text — the same source-text
 * approach as the defaults and wake-name reads. A row records the stage's kebab
 * name, the model in backticks and the effort in a parenthetical: the
 * launch-stage rows carry the `--thinking` flag, the grill row says "effort
 * <value>", and a row may append a note after the recorded effort. A row is a
 * bullet: stage name, the model in backticks, then the effort parenthetical.
 * Returns the rows, or null when no row can be read.
 */
function parseAdrPins(text) {
  const pins = [];
  const rowPattern = /^\s*-\s+([a-z][a-z-]*)\s+(?:—|–|--)\s+`([^`]+)`\s+\(([^)]*)\)/gm;
  let row;
  while ((row = rowPattern.exec(text)) !== null) {
    const effort = /^(?:effort\s+|`?--thinking\s+)([a-z][\w.-]*)/.exec(row[3]);
    if (effort === null) continue;
    pins.push({ stage: row[1], model: row[2], effort: effort[1] });
  }
  return pins.length > 0 ? pins : null;
}

/**
 * Cross-check parsed pin rows against the DEFAULTS table the verifier already
 * reads from env-defaults.mjs. One loop serves both pin surfaces — ADR-0006's
 * documented rows and the pack README's chain-map rows — because both name a
 * stage, a model and an effort, and both must carry a row for every expected
 * stage. A row whose pin fields are null (the chain-map parser's unreadable
 * cells) is reported with the expected model and effort; the ADR parser never
 * yields null fields, so that branch is inert there.
 */
function checkPinRows(problems, { file, label, pins, defaults, stageEntries }) {
  // An unreadable DEFAULTS table is already reported by readDefaults.
  if (defaults === null) return;
  const pinsByStage = new Map(pins.map((pin) => [pin.stage, pin]));
  for (const { stage, key } of stageEntries) {
    const documented = defaults.stages[key];
    if (documented === undefined) {
      problems.push(
        `${file}: ${stage} ${label} pin row has no ${DEFAULTS_FILE} DEFAULTS.stages.${key} entry`
      );
      continue;
    }
    const pin = pinsByStage.get(stage);
    if (pin === undefined) {
      problems.push(
        `${file}: missing the ${label} ${stage} pin row for ${DEFAULTS_FILE} DEFAULTS.stages.${key}`
      );
      continue;
    }
    if (pin.model === null || pin.effort === null) {
      problems.push(
        `${file}: cannot read the ${label} ${stage} pin row for ${DEFAULTS_FILE} DEFAULTS.stages.${key} (expected model "${documented.model}" and effort "${documented.effort}")`
      );
      continue;
    }
    if (pin.model !== documented.model) {
      problems.push(
        `${file}: ${stage} ${label} model pin "${pin.model}" does not match ${DEFAULTS_FILE} DEFAULTS.stages.${key}.model "${documented.model}"`
      );
    }
    if (pin.effort !== documented.effort) {
      problems.push(
        `${file}: ${stage} ${label} effort pin "${pin.effort}" does not match ${DEFAULTS_FILE} DEFAULTS.stages.${key}.effort "${documented.effort}"`
      );
    }
  }
}

/**
 * Cross-check ADR-0006's documented pin rows against the DEFAULTS table the
 * verifier already reads from env-defaults.mjs. The 2026-10-16 amendment names
 * that table as the pin list's source, while the ADR's historical text is never
 * rewritten — so drift between the record and the file is caught here instead.
 * The expected rows come from the launch-stage map plus the grill row; every
 * one must parse, and extra or unknown rows are ignored. This is one of the two
 * checks that guard the implement-spec pin.
 */
function checkAdrPins(problems, repoRoot, defaults, stageEntries) {
  const path = join(repoRoot, ADR_FILE);
  // A missing ADR is reported by the wake-record check.
  if (!existsSync(path)) return;
  const pins = parseAdrPins(readFileSync(path, "utf8"));
  if (pins === null) {
    problems.push(`${ADR_FILE}: cannot read the documented pin table rows`);
    return;
  }
  checkPinRows(problems, {
    file: ADR_FILE,
    label: "documented",
    pins,
    defaults,
    stageEntries,
  });
}

// The chain-map table's columns, in order:
// Stage | Skill | Harness | Model pin (default) | Effort (default).
const CHAIN_MAP_SKILL_COLUMN = 1;
const CHAIN_MAP_MODEL_COLUMN = 3;
const CHAIN_MAP_EFFORT_COLUMN = 4;
const CHAIN_MAP_COLUMN_COUNT = CHAIN_MAP_EFFORT_COLUMN + 1;

/**
 * Read the pack README's chain-map pin rows as source text. The table's Skill
 * cell carries the stage's kebab name in backticks (`implement-spec` adds a
 * `(referenced)` suffix), its Model pin cell carries the model in backticks,
 * and its Effort cell carries the bare value. Header and separator rows are
 * skipped; a row with a readable stage but unreadable pin cells is kept with
 * null fields so the check can report it against that stage. Returns the rows,
 * or null when the README has no `## Chain map` section.
 */
function parseReadmeChainMapPins(text) {
  const lines = sectionLines(text, "Chain map");
  if (lines === null) return null;
  const pins = [];
  for (const line of lines) {
    if (!line.trimStart().startsWith("|")) continue;
    const cells = line
      .trim()
      .replace(/^\|/, "")
      .replace(/\|$/, "")
      .split("|")
      .map((cell) => cell.trim());
    if (cells.length < CHAIN_MAP_COLUMN_COUNT) continue;
    if (cells[0] === "Stage") continue;
    if (cells.every((cell) => /^:?-{3,}:?$/.test(cell))) continue;
    const stage = /^`([a-z][a-z-]*)`(?:\s*\(referenced\))?$/.exec(
      cells[CHAIN_MAP_SKILL_COLUMN]
    );
    if (stage === null) continue;
    pins.push({
      stage: stage[1],
      model: /^`([^`]+)`$/.exec(cells[CHAIN_MAP_MODEL_COLUMN])?.[1] ?? null,
      effort: /^([a-z][\w.-]*)$/.exec(cells[CHAIN_MAP_EFFORT_COLUMN])?.[1] ?? null,
    });
  }
  return pins;
}

/**
 * Cross-check the pack README's chain-map pin rows against the DEFAULTS table
 * the verifier already reads from env-defaults.mjs — the same guard the
 * frontmatter (item 1) and ADR-0006 rows (item 10) carry. The expected rows
 * come from the launch-stage map plus the grill row; every one must parse, and
 * a missing row, a malformed row or a drift is a pack-contract problem.
 */
function checkReadmeChainMapPins(problems, repoRoot, defaults, stageEntries) {
  const path = join(repoRoot, PACK_README_FILE);
  // A missing pack README is reported by the README existence check.
  if (!existsSync(path)) return;
  const pins = parseReadmeChainMapPins(readFileSync(path, "utf8"));
  if (pins === null) {
    problems.push(`${PACK_README_FILE}: cannot read the chain-map pin table rows`);
    return;
  }
  checkPinRows(problems, {
    file: PACK_README_FILE,
    label: "chain-map",
    pins,
    defaults,
    stageEntries,
  });
}

function sectionLines(text, heading) {
  const lines = text.split("\n");
  const start = lines.findIndex(
    (line) => /^#{1,6}\s/.test(line) && line.replace(/^#{1,6}\s+/, "").trim() === heading
  );
  if (start === -1) return null;
  const body = [];
  for (let i = start + 1; i < lines.length; i += 1) {
    if (/^#{1,6}\s/.test(lines[i])) break;
    body.push(lines[i]);
  }
  return body;
}

function checkTableRow(problems, repoRoot, { file, heading, prefix, what }) {
  const path = join(repoRoot, file);
  if (!existsSync(path)) {
    problems.push(`${file}: missing`);
    return;
  }
  const lines = sectionLines(readFileSync(path, "utf8"), heading);
  if (lines === null) {
    problems.push(`${file}: missing the "${heading}" section`);
    return;
  }
  if (!lines.some((line) => line.trimStart().startsWith(prefix))) {
    problems.push(`${file}: missing the ${what} row in "${heading}"`);
  }
}

function readRegisteredSkills(repoRoot, problems) {
  const path = join(repoRoot, ".claude-plugin", "plugin.json");
  if (!existsSync(path)) {
    problems.push(".claude-plugin/plugin.json: missing");
    return new Set();
  }
  try {
    const plugin = JSON.parse(readFileSync(path, "utf8"));
    return new Set((plugin.skills ?? []).map((value) => String(value).replace(/^\.\//, "")));
  } catch (error) {
    problems.push(`.claude-plugin/plugin.json: ${error.message}`);
    return new Set();
  }
}

// User-invoked skills the Skill tool refuses an agent. The step reads the
// installed file. The chain calls the step, never the user-invoked skill.
const AGENT_STEPS = [
  { name: "handoff-step", referencedSkill: "handoff" },
  { name: "to-tickets-step", referencedSkill: "to-tickets" },
  { name: "to-spec-step", referencedSkill: "to-spec" },
  { name: "grill-with-docs-step", referencedSkill: "grill-with-docs" },
];

const STEP_CALLERS = [
  {
    skill: "dev-flow",
    calls: ["to-tickets-step", "handoff-step"],
    reads: ["implement-spec/SKILL.md"],
  },
  {
    skill: "code-review-loop",
    calls: ["handoff-step"],
    reads: ["dev-flow/SKILL.md", "create-pr/SKILL.md", "grill-with-spec/SKILL.md"],
  },
  {
    skill: "grill-with-spec",
    calls: ["grill-with-docs-step", "to-spec-step", "handoff-step"],
    reads: ["dev-flow/SKILL.md"],
  },
  {
    skill: "create-pr",
    calls: ["handoff-step"],
    reads: ["babysit-pr/SKILL.md"],
  },
  {
    skill: "babysit-pr",
    calls: ["handoff-step"],
    reads: ["implement-spec/SKILL.md", "code-review-loop/SKILL.md", "dev-flow/SKILL.md"],
  },
];

const USER_INVOKED_SKILL_TOOL_CALLS = [
  "Call the Skill tool for `handoff`",
  "Call the Skill tool for `to-tickets`",
  "Call the Skill tool for `to-spec`",
  "Call the Skill tool for `grill-with-docs`",
  "Call the Skill tool for `implement-spec`",
  "Skill tool as `implement-spec`",
];

export function verifyAgentSteps(packDir) {
  const problems = [];
  const repoRoot = resolve(packDir, "../..");
  const registered = readRegisteredSkills(repoRoot, problems);
  const launchStages = readLaunchStages(packDir, problems).map((entry) => entry.stage);

  for (const step of AGENT_STEPS) {
    const label = `skills/software-factory/${step.name}/SKILL.md`;
    const file = join(packDir, step.name, "SKILL.md");
    if (!existsSync(file)) {
      problems.push(`${label}: missing`);
      continue;
    }
    const text = readFileSync(file, "utf8");
    const { data } = parseFrontmatter(text);
    if (data.name !== step.name) {
      problems.push(`${label}: name "${data.name ?? ""}" does not match folder "${step.name}"`);
    }
    if (typeof data.description !== "string" || data.description.trim() === "") {
      problems.push(`${label}: missing description`);
    }
    if (data["disable-model-invocation"] === true) {
      problems.push(`${label}: disable-model-invocation blocks the agent this step exists to admit`);
    }
    for (const path of [
      `~/.claude/skills/${step.referencedSkill}/SKILL.md`,
      `~/.agents/skills/${step.referencedSkill}/SKILL.md`,
    ]) {
      if (!text.includes(path)) problems.push(`${label}: does not read ${path}`);
    }
    const refusal = `Do not call the Skill tool for \`${step.referencedSkill}\``;
    if (!text.includes(refusal)) {
      problems.push(`${label}: missing the refusal of the user-invoked Skill tool call`);
    }
    if (!registered.has(`skills/software-factory/${step.name}`)) {
      problems.push(`${label}: not registered in the plugin manifest`);
    }
    if (!text.includes("npx skills add mattpocock/skills")) {
      problems.push(`${label}: missing the install command when the referenced skill is absent`);
    }
  }

  for (const caller of STEP_CALLERS) {
    const label = `skills/software-factory/${caller.skill}/SKILL.md`;
    const file = join(packDir, caller.skill, "SKILL.md");
    if (!existsSync(file)) {
      problems.push(`${label}: missing`);
      continue;
    }
    const text = readFileSync(file, "utf8");
    const snippets = launchPromptSnippets(text, launchStages);
    for (const step of caller.calls) {
      if (!text.includes(`Skill tool for \`${step}\``)) {
        problems.push(`${label}: does not call the Skill tool for ${step}`);
      }
    }
    for (const path of caller.reads) {
      if (!snippets.some((snippet) => snippet.includes(path))) {
        problems.push(`${label}: launch prompt does not read ${path}`);
      }
    }
    for (const phrase of USER_INVOKED_SKILL_TOOL_CALLS) {
      if (text.includes(phrase)) problems.push(`${label}: still contains "${phrase}"`);
    }
  }

  return problems;
}

function main() {
  const here = dirname(fileURLToPath(import.meta.url));
  const packDir = resolve(here, "../skills/software-factory");
  const problems = [...verifySoftwareFactoryPack(packDir), ...verifyAgentSteps(packDir)];
  for (const problem of problems) console.log(`[FAIL] ${problem}`);
  if (problems.length === 0) {
    console.log("[OK  ] software-factory pack contract holds");
    return;
  }
  console.log(`\n${problems.length} problem(s) in the software-factory pack.`);
  process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main();
}

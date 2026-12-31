import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { after, test } from "node:test";
import assert from "node:assert/strict";
import {
  LAUNCHED_STAGE_SKILLS,
  PACKAGED_HELPERS,
  runningConversationCheckUnits,
  verifyAgentSteps,
  verifySoftwareFactoryPack,
} from "./verify-software-factory.mjs";
import { DEFAULTS, LAUNCH_STAGES } from "../skills/software-factory/scripts/env-defaults.mjs";
import {
  renderClaudeCodeSettings,
  renderPermissionsTable,
} from "../skills/software-factory/scripts/permissions.mjs";

// The five chain skills and the env-defaults stage key each one documents. The
// fixture's pin values are read from the defaults module — no pin literals.
const CHAIN_SKILLS = [
  { name: "grill-with-spec", stage: "GRILL" },
  { name: "untangle-with-spec", stage: "GRILL" },
  { name: "dev-flow", stage: "DEV_FLOW" },
  { name: "code-review-loop", stage: "CODE_REVIEW_LOOP" },
  { name: "create-pr", stage: "CREATE_PR" },
  { name: "babysit-pr", stage: "BABYSIT_PR" },
];

/** The stage's default model/effort, read from the defaults module. */
function defaultPin(stage) {
  return { model: DEFAULTS.stages[stage].model, effort: DEFAULTS.stages[stage].effort };
}

/** The `pi` spawn shape with the stage's default pins — a fixture snippet. */
function piSpawn(stage, pointers) {
  const pin = defaultPin(stage);
  const provider = pin.model.split("/")[0];
  return `pi --print --provider ${provider} --model ${pin.model} --thinking ${pin.effort} '${pointers}'`;
}

const RETRY_ATTEMPTS = 5;

const helper = [
  'import { buildAgentCommand } from "./agent-commands.mjs";',
  'import { stageKey } from "./env-defaults.mjs";',
  "",
  `export const RETRY_ATTEMPTS = ${RETRY_ATTEMPTS};`,
  "",
  "export function buildStageCommand(stage, pointers) {",
  '  return [...buildAgentCommand(stage, pointers)].join(" ");',
  "}",
  "",
  "export function wakeHelperPath() {",
  '  return new URL("./open-wake-session.mjs", import.meta.url);',
  "}",
  "",
  "export function buildRetryWrapper(stage, spec, pointers) {",
  "  const command = buildStageCommand(stage, pointers);",
  "  const marker = `FAILED: chain #${spec} ${stage} gave up after ${RETRY_ATTEMPTS} attempts`;",
  "  return (",
  '    `while [ "$attempt" -le ${RETRY_ATTEMPTS} ]; do ` +',
  "    `${command}; chain_status=$?; [ $chain_status -eq 0 ] && break; ` +",
  "    `chain_attempt=$((chain_attempt+1)); done; ` +",
  "    `[ $chain_status -ne 0 ] && echo ${marker}; ` +",
  '    `node ${wakeHelperPath()} ${stage} ${spec} ${command} --agent "$chain_agent" --outcome "$chain_outcome"`',
  "  );",
  "}",
  "",
].join("\n");

const grillHelper = [
  'import { chooseHost } from "./host-registry.mjs";',
  "",
  "export async function openGrillSession({ spec, prompt, flags, deps = {} }) {",
  "  const host = await chooseHost(deps);",
  '  return host.openAgent({ kind: "grill", spec, prompt, flags, deps });',
  "}",
  "",
].join("\n");

const keplerHostHelper = [
  "export const KEPLER_ADAPTERS = { pi: \"pi\" };",
  "",
  "export function keplerAdapterId(agent, consequence) {",
  "  const adapterId = KEPLER_ADAPTERS[agent];",
  "  if (adapterId === undefined) throw new Error(`${agent} has no Kepler adapter — ${consequence}`);",
  "  return adapterId;",
  "}",
  "",
  "export function grillPin(env = process.env) {",
  '  const slot = resolveProviderSlots("GRILL", env)[0];',
  "  return {",
  '    model: resolveModel("GRILL", env),',
  '    effort: resolveEffort("GRILL", env),',
  '    adapterId: keplerAdapterId(slot.agent, "the grill cannot open a session on the " + slot.provider + " Provider"),',
  "  };",
  "}",
  "",
].join("\n");

const wakeHelper = [
  'import { AGENT_COMMANDS } from "./agent-commands.mjs";',
  "",
  "export function wakeLabel() {}",
  "",
  "export function parseOutcomeFlag(argv = []) {",
  '  return argv[argv.indexOf("--outcome") + 1];',
  "}",
  "",
].join("\n");

const GRILL_ROUTE = [
  "Decision-forcing findings open the grilling conversation instead of waiting:",
  "",
  "```bash",
  'node "<skill-dir>/scripts/open-grill-session.mjs" <spec> \'Run the grill-with-spec skill: read grill-with-spec/SKILL.md and follow the Re-entry section.\'',
  "```",
  "",
].join("\n");

const RUNNING_CONVERSATION_OPENING = [
  "- Opening the next stage: this conversation opens it as a new conversation in",
  "  whatever is hosting this one, and starts the Agent from the saved Provider",
  "  order there. That conversation has not seen this one. Say here whether the",
  "  start happened. If the new conversation cannot be opened, say so and stop;",
  "  do not try another Agent. If it opens and the Agent does not get as far as",
  "  starting, try the next filled slot in the saved order as a new conversation",
  "  again; when no filled slot is left, say so and stop. An order with no filled",
  "  slot already fails before a program starts; that failure is said here too.",
  "  Do not list the conversations in the folder, take the first of them, or stop",
  "  because a neighbor has nothing attached. A place a person opened with no",
  "  Agent is not a stage. Skillbook does not name that new conversation as a",
  "  session, a terminal, or a tab — dev-server owns those words.",
  "  [ADR-0022](../../../docs/adr/0022-the-running-conversation-starts-the-next-assistant.md)",
  "  records the decision.",
].join("\n");

const COMMIT_POLICY_BULLET = [
  "- When the stage commits, the commits land on the integration branch this",
  "  conversation is already on, and the stage does not stop to ask permission to",
  "  commit.",
  "  [ADR-0023](../../../docs/adr/0023-a-factory-stage-commits-without-asking.md)",
  "  records the decision.",
].join("\n");

const RUNNING_CONVERSATION_RULES = [
  RUNNING_CONVERSATION_OPENING,
  COMMIT_POLICY_BULLET,
].join("\n");

const HANDOFF_RULES = [
  "## Handoff rules",
  "",
  "The chain's rules apply at this stage and every later one:",
  "",
  RUNNING_CONVERSATION_RULES,
  "",
  "- Every stage shares one git worktree.",
  "",
].join("\n");

const DRIFTED_HANDOFF_RULES = HANDOFF_RULES.replace(
  "Every stage shares one git worktree.",
  "Every stage shares one worktree."
);

const ENDINGS_SECTION = [
  "## Endings",
  "",
  "A launched stage ends only by launching the next stage through the pack helper, by opening the decision-forcing pause on the person, or, for the last stage only, by declaring done through the stage-done command (`skills/software-factory/scripts/stage-done.mjs`). A question in the final message is not an ending. The stage never ends its turn while a sub-agent is running.",
].join("\n");

const DRIFTED_ENDINGS_SECTION = ENDINGS_SECTION.replace(
  "A question in the final message is not an ending.",
  "A question in the final message is not a handoff."
);

const DONE_SECTION = [
  "## Done",
  "",
  "This is the last stage of the chain. When the PR has merged or closed, declare it done:",
  "",
  "```bash",
  'node "<skill-dir>/scripts/stage-done.mjs"',
  "```",
].join("\n");

const WHERE_YOU_RUN_SECTION = [
  "## Where you run",
  "",
  "This stage runs in whatever environment the chain was started in, and the installed pack carries only this skill text and its scripts. Before the first launch, run the preflight from the shared worktree; it prints the detected environment and multiplexer host, why it was chosen, how a person reaches the stage there, the filled Provider slots and Agent binaries, the packs the chain calls, the chain files folder, the issue tracker check, and the permissions table plus the Claude Code settings block:",
  "",
  "```bash",
  'node "<skill-dir>/scripts/preflight.mjs" [spec]',
  "```",
  "",
  "The long form — one section per environment, the pack install commands, the minimum variables and the permissions table — is the environment guide in the skillbook repo at `skills/software-factory/docs/environments.md`.",
].join("\n");

const ENVIRONMENT_HEADINGS = [
  "hc on a dev-server",
  "Kepler",
  "tmux only",
  "No multiplexer (CI or a cloud container)",
];

function environmentSection(title) {
  return [
    `## ${title}`,
    "",
    "### Starting the chain",
    "",
    "Start from the shared worktree.",
    "",
    "### Seeing the stages",
    "",
    "Run `node status-view.mjs <spec>` or open the status place.",
    "",
    "### Answering a pause",
    "",
    "The pause prints in the launching conversation or opens a place.",
    "",
    "### What does not exist there",
    "",
    "Not every operation exists in every environment.",
    "",
  ].join("\n");
}

function environmentGuideText() {
  return [
    "# Environments",
    "",
    ...ENVIRONMENT_HEADINGS.map(environmentSection),
    "## Adding a multiplexer host",
    "",
    "Adding a multiplexer host is one module behind the host contract plus one registry entry, and the conformance test runs against every registered multiplexer host.",
    "",
    "## Packs and variables",
    "",
    "Install the three packs:",
    "",
    "```bash",
    "npx skills@latest add dyegolara/skillbook -g -a <agent> -s '*' -y",
    "npx skills@latest add mattpocock/skills -g -a <agent> -s '*' -y",
    "npx skills@latest add caldoai/skills -g -a <agent> -s '*' -y",
    "```",
    "",
    "Replace `<agent>` with the skills CLI agent id.",
    "",
    "Minimum variables: `DEV_ENV_PROVIDER`, `DEV_ENV_MODEL_<STAGE>`, plus `DEV_ENV_PROVIDER_FALLBACK_1` and `DEV_ENV_PROVIDER_FALLBACK_2`. There is no default Provider.",
    "",
    "## Preflight and multiplexer hosts",
    "",
    'Run `node "<skill-dir>/scripts/preflight.mjs" [spec]` before the first launch.',
    "",
    "`SKILLBOOK_HOST` forces a multiplexer host. Detection order: hc when its terminal variable names a live terminal; tmux when the process runs inside a tmux session; Kepler when its data directory is readable; tmux when only the binary is on PATH; none.",
    "",
    "Chain files live under `.scratch/software-factory/`. An ephemeral container loses the shared worktree as well unless the worktree or branch is pushed. tmux sessions are named `skillbook-chain-<spec>`; attach with `tmux attach -t skillbook-chain-<spec>`.",
    "",
    "## Permissions",
    "",
    "Generated from `skills/software-factory/scripts/permissions.mjs` with `renderPermissionsTable()` and `renderClaudeCodeSettings()`.",
    "",
    renderPermissionsTable(),
    "",
    "```json",
    renderClaudeCodeSettings(),
    "```",
    "",
  ].join("\n");
}

// ADR-0006's documented pin rows and the pack README's chain-map rows share
// one stage set: the defaults module's LAUNCH_STAGES map plus the grill stage
// (not a launch stage). Only the row spellings differ — ADR-0006 says
// "effort <value>" on the grill row and carries the `--thinking` flag on the
// launch-stage rows (ADR_PIN_NOTES), while the chain map has its own labels
// and cells (CHAIN_MAP_ROWS). The pin values come from the defaults module, so
// the matching tables pass and a seeded drift is one substitution away.
const PIN_STAGES = { "grill-with-spec": "GRILL", ...LAUNCH_STAGES };
const CHAIN_MAP_PIN_STAGES = {
  "grill-with-spec": "GRILL",
  "untangle-with-spec": "GRILL",
  ...LAUNCH_STAGES,
};

const ADR_PIN_NOTES = {
  "grill-with-spec": (effort) => `effort ${effort}`,
  "dev-flow": (effort) => `\`--thinking ${effort}\``,
  "implement-spec": (effort) => `\`--thinking ${effort}\``,
  "code-review-loop": (effort) => `\`--thinking ${effort}\` — the model's cap: \`max\` clamps to it`,
  "create-pr": (effort) => `\`--thinking ${effort}\`, provider cap`,
  "babysit-pr": (effort) => `\`--thinking ${effort}\``,
};

function adrPinRows() {
  return Object.entries(PIN_STAGES)
    .map(([stage, key]) => {
      const pin = DEFAULTS.stages[key];
      return `  - ${stage} — \`${pin.model}\` (${ADR_PIN_NOTES[stage](pin.effort)})`;
    })
    .join("\n");
}

const adr = [
  "# 0006 — Chain skills hand off across pinned agent/model sessions",
  "",
  "- Each stage's `SKILL.md` pins its model and default effort:",
  adrPinRows(),
  "",
  "- A stage that gives up actuates the wake: a new sibling helper,",
  "  `open-wake-session.mjs`, packaged beside `launch-stage.mjs`,",
  '  actuated by the wrapper as `node "<skill-dir>/scripts/open-wake-session.mjs" <stage> <spec> \'<resume command>\'`.',
  "",
].join("\n");

// The pack README's chain-map table: the Skill cell carries the kebab stage
// name in backticks (implement-spec adds the referenced suffix), the Model pin
// cell carries the model in backticks, and the Effort cell carries the bare
// value. The row set is the shared PIN_STAGES set, and every pin comes from the
// defaults module, so the matching table passes and a seeded drift is one
// substitution away.
const CHAIN_MAP_ROWS = {
  "grill-with-spec": {
    label: "Grill and spec",
    skill: "`grill-with-spec`",
    harness: "Provider's Agent (interactive place)",
  },
  "untangle-with-spec": {
    label: "Untangle and first Block",
    skill: "`untangle-with-spec`",
    harness: "Provider's Agent (interactive place)",
  },
  "dev-flow": {
    label: "Tickets",
    skill: "`dev-flow`",
    harness: "Provider's Agent (place opened by the multiplexer host)",
  },
  "implement-spec": {
    label: "Implement",
    skill: "`implement-spec` (referenced)",
    harness: "Provider's Agent (place opened by the multiplexer host)",
  },
  "code-review-loop": {
    label: "Review",
    skill: "`code-review-loop`",
    harness: "Provider's Agent (place opened by the multiplexer host)",
  },
  "create-pr": {
    label: "PR",
    skill: "`create-pr`",
    harness: "Provider's Agent (place opened by the multiplexer host)",
  },
  "babysit-pr": {
    label: "Babysit PR",
    skill: "`babysit-pr`",
    harness: "Provider's Agent (place opened by the multiplexer host)",
  },
};

function chainMapRows() {
  return Object.entries(CHAIN_MAP_PIN_STAGES)
    .map(([stage, key]) => {
      const pin = DEFAULTS.stages[key];
      const { label, skill, harness } = CHAIN_MAP_ROWS[stage];
      return `| ${label} | ${skill} | ${harness} | \`${pin.model}\` | ${pin.effort} |`;
    })
    .join("\n");
}

const ADR_0024_REVIEW_REUSE = readFileSync(
  new URL("../docs/adr/0024-reuse-one-reviewer-conversation-across-review-rounds.md", import.meta.url),
  "utf8"
);

const packReadme = [
  "# software-factory pack",
  "",
  "Later code-review-loop rounds reuse the existing reviewer coordinator",
  "([ADR-0024](../../docs/adr/0024-reuse-one-reviewer-conversation-across-review-rounds.md)).",
  "The helper delivers into the existing reviewer place on those rounds.",
  "Round 1 reviews the whole branch; later rounds check open findings and the",
  "delta since the last reviewed HEAD. Follow-up findings use the follow-up label;",
  "three consecutive rounds with no progress report the stall.",
  "",
  "## Chain map",
  "",
  "| Stage | Skill | Harness | Model pin (default) | Effort (default) |",
  "|---|---|---|---|---|",
  chainMapRows(),
  "",
].join("\n");

/** Seed a drift in one chain-map row, leaving the other stages untouched. */
function chainMapWith(stage, mutate) {
  const mutated = chainMapRows()
    .split("\n")
    .map((row) => (row.includes(`\`${stage}\``) ? mutate(row) : row))
    .join("\n");
  assert.notEqual(mutated, chainMapRows(), `the fixture must change the ${stage} row`);
  return packReadme.replace(chainMapRows(), mutated);
}

// The real definition and launch-table source text: the fixture pack carries
// them so the verifier reads the same tables it checks the real pack against.
// Their bytes are the test's source of truth for every expected default.
const DEFAULTS_SOURCE = readFileSync(
  new URL("../skills/software-factory/scripts/env-defaults.mjs", import.meta.url),
  "utf8"
);
const AGENT_COMMANDS_SOURCE = readFileSync(
  new URL("../skills/software-factory/scripts/agent-commands.mjs", import.meta.url),
  "utf8"
);
const REGISTRY_SOURCE = readFileSync(
  new URL("../skills/software-factory/scripts/host-registry.mjs", import.meta.url),
  "utf8"
);

function registryHostModulesFromText(text) {
  const files = new Set();
  for (const match of String(text).matchAll(/from\s+["']\.\/(host-[a-z0-9-]+\.mjs)["']/gi)) {
    files.add(match[1]);
  }
  return [...files];
}

const SKILL_LAUNCHES = {
  "grill-with-spec": ["dev-flow"],
  "untangle-with-spec": ["dev-flow"],
  "dev-flow": ["implement-spec"],
  "code-review-loop": ["dev-flow", "create-pr"],
  "create-pr": ["babysit-pr"],
  "babysit-pr": ["implement-spec", "code-review-loop", "dev-flow"],
};

const IMPLEMENT_SPEC_PONYTAIL_LAUNCH =
  " Read PONYTAIL_SKILL_PATH when it names a readable file, else /opt/ponytail/.claude/skills/ponytail/SKILL.md when that is a readable file, and follow that skill at level full for the whole stage; when neither is a readable file, continue without ponytail and say in the report that ponytail was not loaded; the stage must not fail for that reason. On a miss, add exactly one comment to the spec issue whose first line is Ponytail was not loaded in <stage> (Ponytail was not loaded in implement-spec), followed by the paths it tried; a repeated run of the same stage adds no second comment, and the stage report keeps the ponytail line. Pass the same instruction to every implementer sub-agent you start.";

const IMPLEMENT_SPEC_FOREGROUND_LAUNCH =
  " Run sub-agents in the foreground; the coordinator does not end its turn while a sub-agent is running.";

const IMPLEMENT_SPEC_ENDINGS_LAUNCH =
  " End the stage only by launching the next stage through the pack helper, by opening the decision-forcing pause on the person, or, for the last stage only, by declaring done through the stage-done command (skills/software-factory/scripts/stage-done.mjs). A question in the final message is not an ending. Never end the turn while a sub-agent is running.";

function createPrFinishProse() {
  return [
    "5. Finish the PR: use the branch's PR in whichever state it is.",
    "",
    "   - **Draft** — the open result is a draft. Apply the written body with",
    "     `gh pr edit <number> --body-file <path>`, then mark it ready:",
    "     `gh pr ready <number>`.",
    "   - **Ready** — the open result is ready. Apply the written body to that PR",
    "     with `gh pr edit <number> --body-file <path>`, and never create a second",
    "     one.",
    "   - **No PR** — the open-only lookup returned an empty result. Create a ready",
    "     one against `main`:",
    "     `gh pr create --base main --head <branch> --title <title> --body-file <path>`.",
    "     Never open a draft.",
    "",
    "   Closed and merged PRs are not reused; when no open PR exists, create a new",
    "   ready PR for the branch.",
    "",
  ].join("\n");
}

function shortcutProse(name) {
  if (name === "create-pr") {
    return [
      "List shortcut comments with list-shortcuts.mjs and git diff <merge-base>...HEAD.",
      "Include a Deliberate shortcuts section in the PR body with file, line, and comment text for every added shortcut: line.",
      "",
      "```bash",
      'node "<skill-dir>/scripts/list-shortcuts.mjs" <merge-base>',
      "```",
      "",
    ].join("\n");
  }
  if (name === "code-review-loop") {
    return [
      "Ponytail shortcut: comments are accepted debt, not findings.",
      "Treat a shortcut as a normal finding only when it weakens trust-boundary validation, data-loss handling, security, or accessibility.",
      "",
    ].join("\n");
  }
  return "";
}

function reviewReuseProse(name) {
  if (name !== "code-review-loop") return "";
  return [
    "**Persistent reviewer**",
    "([ADR-0024](../../../docs/adr/0024-reuse-one-reviewer-conversation-across-review-rounds.md)):",
    "This conversation is the coordinator only",
    "start fresh every round.",
    "ledger",
    "open, fixed, and dropped",
    "reviewer conversation is gone",
    "review-*.md",
    "no-multiplexer host",
    "last reviewed HEAD",
    "labelled `follow-up`",
    "Round 1",
    "",
  ].join(" ");
}

function reviewConvergenceProse(name) {
  if (name !== "code-review-loop") return "";
  return [
    "**Review rounds converge**",
    "whole branch",
    "last reviewed HEAD",
    "delta since the last reviewed HEAD",
    "follow-up",
    "correctness, security, or data-loss",
    "three consecutive rounds",
    "",
  ].join(" ");
}

function ponytailProse(name) {
  if (name === "dev-flow") {
    return [
      "**Ponytail**: Read `PONYTAIL_SKILL_PATH` when it names a readable file, else",
      "`/opt/ponytail/.claude/skills/ponytail/SKILL.md` when that is a readable file,",
      "and follow that skill at level `full` for the whole stage. When neither is a",
      "readable file, continue without ponytail and say in the report that ponytail",
      "was not loaded; the stage must not fail for that reason. On a miss, add",
      "exactly one comment to the spec issue whose first line is",
      "`Ponytail was not loaded in <stage>` (for this stage,",
      "`Ponytail was not loaded in dev-flow`), followed by the paths it tried; a",
      "repeated run of the same stage adds no second comment, and the stage report",
      "keeps the ponytail line.",
      "",
    ].join(" ");
  }
  if (name === "grill-with-spec" || name === "untangle-with-spec") {
    return "**Ponytail**: Ponytail is not used in this stage.\n\n";
  }
  if (name === "code-review-loop") {
    return `${reviewReuseProse(name)}${reviewConvergenceProse(name)}**Ponytail**: Ponytail is not used in this stage or in its Standards and Spec axis sub-agents.\n\n`;
  }
  if (name === "create-pr") {
    return "**Ponytail**: This stage does not load ponytail. Read the spec issue comments for ponytail miss comments whose fixed first line is `Ponytail was not loaded in <stage>`; when one or more misses exist, name those stages in the body. With no miss comment, the body says nothing about ponytail.\n\n";
  }
  if (name === "babysit-pr") {
    return "**Ponytail**: This stage does not load ponytail.\n\n";
  }
  return "";
}

// The Fresh start's decided launch shape: one three-positional command with no
// id flags. The old flags remain accepted by the helpers on the command line.
const LEGACY_ID_FLAGS = "--repo-id <repoId> --worktree-id <worktreeId> --task-id <taskId>";

const readme = [
  "# Skillbook",
  "",
  "## What's inside",
  "",
  "| Skill | Source | Category | What it does |",
  "|---|---|---|---|",
  "| `software-factory` pack | **in-repo** (`./skills/software-factory`) | software-factory | Six chain skills. |",
  "| Matt Pocock pack | [mattpocock/skills](https://github.com/mattpocock/skills) (skills.sh) | software-factory | Spec-driven pack. |",
  "| `untangle-codebase` | [caldoai/skills](https://github.com/caldoai/skills) (skills.sh) | software-factory | Analysis skill for untangle-with-spec. |",
  "",
  "## Installation",
  "",
].join("\n");

const agents = [
  "# Dojo Mojo Skillbook",
  "",
  "### Own skills",
  "",
  "| Skill | Category | What it does |",
  "|---|---|---|",
  "| `software-factory` pack | software-factory | Six chain skills. |",
  "",
  "### Referenced skills (published channels)",
  "",
  "| Skill | Source | Category | What it does |",
  "|---|---|---|---|",
  "| Matt Pocock pack | `mattpocock/skills` (skills.sh) | software-factory | Spec-driven pack. |",
  "| `untangle-codebase` | `caldoai/skills` (skills.sh) | software-factory | Analysis skill for untangle-with-spec. |",
  "",
].join("\n");

const claude = agents;

const publishing = [
  "const refs = [",
  '  ["skills.sh page", "https://skills.sh/mattpocock/skills"],',
  '  ["GitHub repo", "https://github.com/mattpocock/skills"],',
  '  ["skills.sh page", "https://skills.sh/caldoai/skills"],',
  '  ["GitHub repo", "https://github.com/caldoai/skills"],',
  "];",
  "",
].join("\n");

const roots = [];

function write(root, rel, content) {
  const full = join(root, rel);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, content);
}

function skillFrontmatter(name, overrides = {}) {
  const skill = CHAIN_SKILLS.find((entry) => entry.name === name);
  const pin = defaultPin(skill.stage);
  const fields = {
    name,
    description: `Chain skill ${name}.`,
    model: pin.model,
    effort: pin.effort,
    ...overrides,
  };
  return [
    "---",
    `name: ${fields.name}`,
    `description: "${fields.description}"`,
    "disable-model-invocation: true",
    "license: MIT",
    "metadata:",
    `  model: ${fields.model}`,
    `  effort: ${fields.effort}`,
    "---",
    "",
    `# ${name}`,
    "",
  ].join("\n");
}

function contentWithEndings(name, content, { omitEndings = false, endings } = {}) {
  if (!LAUNCHED_STAGE_SKILLS.includes(name) || omitEndings) return content;
  const section = endings ?? ENDINGS_SECTION;
  const handoffMatch = /^## Handoff rules[ \t]*$/m.exec(content);
  if (handoffMatch) {
    const before = content.slice(0, handoffMatch.index).replace(/\n+$/, "");
    const after = content.slice(handoffMatch.index);
    return `${before}\n\n${section}\n\n${after}`;
  }
  return `${content.replace(/\n+$/, "")}\n\n${section}\n`;
}

function skillContent(name, overrides = {}) {
  const {
    body,
    omitHandoffRules,
    omitWhereYouRun,
    whereYouRun,
    omitEndings,
    endings,
    ...frontmatterOverrides
  } = overrides;
  const content = body ?? defaultSkillBody(name);
  const carriesHandoff = LAUNCHED_STAGE_SKILLS.includes(name) && !omitHandoffRules;
  const handoff = carriesHandoff ? `\n${HANDOFF_RULES}` : "";
  const whereYouRunSection = omitWhereYouRun ? "" : `${whereYouRun ?? WHERE_YOU_RUN_SECTION}\n\n`;
  return `${skillFrontmatter(name, frontmatterOverrides)}\n${whereYouRunSection}${whereYouRunSection ? "## Stage\n\n" : ""}${contentWithEndings(name, content, { omitEndings, endings })}${handoff}`;
}

function defaultSkillBody(name, { includeGrillRoute = true } = {}) {
  const ponytail = ponytailProse(name);
  const reviewReuse = reviewReuseProse(name);
  const shortcuts = shortcutProse(name);
  const finish = name === "create-pr" ? createPrFinishProse() : "";
  const done = name === "babysit-pr" ? `\n${DONE_SECTION}\n` : "";
  const stages = SKILL_LAUNCHES[name];
  const launches =
    stages.length === 0
      ? "The terminal stage launches nothing.\n"
      : stages
          .map((stage) => {
            const ponytailLaunch =
              stage === "implement-spec" ? IMPLEMENT_SPEC_PONYTAIL_LAUNCH : "";
            const foregroundLaunch =
              stage === "implement-spec" ? IMPLEMENT_SPEC_FOREGROUND_LAUNCH : "";
            const endingsLaunch =
              stage === "implement-spec" ? IMPLEMENT_SPEC_ENDINGS_LAUNCH : "";
            return [
              `Launch ${stage}:`,
              "",
              "```bash",
              `node "<skill-dir>/scripts/launch-stage.mjs" ${stage} <spec> 'Run the ${stage} skill: read ${stage}/SKILL.md and follow it.${ponytailLaunch}${foregroundLaunch}${endingsLaunch}'`,
              "```",
              "",
            ].join("\n");
          })
          .join("\n");
  if (name === "untangle-with-spec") {
    const untangleProse = [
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
      "put its link in that Block's checkbox line",
      "put its link in that Block's checkbox line",
      "path:line",
      "snapshot",
    ].join(" ");
    return `${ponytail}${untangleProse}\n\n${shortcuts}${finish}${launches}\n## Handoff rules\n\nThe chain's rules apply:\n\n${RUNNING_CONVERSATION_RULES}\n`;
  }
  if (name === "grill-with-spec") {
    return `${ponytail}${shortcuts}${finish}${launches}\n## Handoff rules\n\nThe chain's rules apply:\n\n${RUNNING_CONVERSATION_RULES}\n`;
  }
  if (!["code-review-loop", "babysit-pr"].includes(name) || !includeGrillRoute) {
    return `${ponytail}${shortcuts}${finish}${launches}${done}`;
  }
  const stepCall =
    name === "babysit-pr"
      ? "Call the Skill tool for `handoff-step` before launching a stage.\n"
      : "";
  return `${ponytail}${reviewReuse}${shortcuts}${finish}${launches}\n${GRILL_ROUTE}${stepCall ? `${stepCall}\n` : ""}${done}`;
}

function makeRepo({
  skillOverrides = {},
  omitSkill = null,
  pluginSkills,
  skipPackReadme = false,
  readmeText = readme,
  agentsText = agents,
  claudeText = claude,
  publishingText = publishing,
  skillsInstall = "npx skills@latest add mattpocock/skills && npx skills@latest add caldoai/skills --skill untangle-codebase",
  omitHelper = false,
  helperText = helper,
  omitDefaults = false,
  defaultsText = DEFAULTS_SOURCE,
  omitAgentCommands = false,
  agentCommandsText = AGENT_COMMANDS_SOURCE,
  registryText = REGISTRY_SOURCE,
  hostModules = {},
  hostKeplerText = keplerHostHelper,
  omitGrillHelper = false,
  grillHelperText = grillHelper,
  omitWakeHelper = false,
  wakeHelperText = wakeHelper,
  omitGrillRoute = false,
  omitAdr = false,
  adrText = adr,
  packReadmeText = packReadme,
  omitHandoffRules = null,
  omitEndings = null,
  omitGuide = false,
  guideText = environmentGuideText(),
  glossaryText = "# Glossary\n\nA multiplexer host is one module behind the host contract.\n",
} = {}) {
  const root = mkdtempSync(join(tmpdir(), "software-factory-verify-"));
  roots.push(root);
  for (const { name } of CHAIN_SKILLS) {
    if (name === omitSkill) continue;
    const overrides =
      name === "code-review-loop" && omitGrillRoute
        ? { ...skillOverrides[name], body: "The route prints a pause and waits.\n" }
        : skillOverrides[name];
    write(
      root,
      `skills/software-factory/${name}/SKILL.md`,
      skillContent(name, {
        ...overrides,
        omitHandoffRules: omitHandoffRules === name || overrides?.omitHandoffRules === true,
        omitEndings: omitEndings === name || overrides?.omitEndings === true,
      })
    );
    if (["code-review-loop", "babysit-pr"].includes(name) && !omitGrillHelper) {
      write(root, `skills/software-factory/${name}/scripts/open-grill-session.mjs`, grillHelperText);
    }
    writePackagedHelpers(root, `skills/software-factory/${name}/scripts`, {
      prStatus: name === "babysit-pr",
      listShortcuts: name === "create-pr",
    });
  }
  writePackagedHelpers(root, "skills/software-factory/scripts", { prStatus: true });
  if (!omitGrillHelper) {
    write(root, "skills/software-factory/scripts/open-grill-session.mjs", grillHelperText);
  }
  if (!omitWakeHelper) write(root, "skills/software-factory/scripts/open-wake-session.mjs", wakeHelperText);
  if (!omitDefaults) write(root, "skills/software-factory/scripts/env-defaults.mjs", defaultsText);
  if (!omitAgentCommands) {
    write(root, "skills/software-factory/scripts/agent-commands.mjs", agentCommandsText);
  }
  if (!omitAdr) {
    write(root, "docs/adr/0006-chain-skills-cross-model-handoffs.md", adrText);
    write(root, "docs/adr/0024-reuse-one-reviewer-conversation-across-review-rounds.md", ADR_0024_REVIEW_REUSE);
  }
  if (!skipPackReadme) write(root, "skills/software-factory/README.md", packReadmeText);
  if (!omitGuide) write(root, "skills/software-factory/docs/environments.md", guideText);
  write(root, "GLOSSARY.md", glossaryText);
  write(
    root,
    ".claude-plugin/plugin.json",
    JSON.stringify({
      skills:
        pluginSkills ??
        CHAIN_SKILLS.map(({ name }) => `./skills/software-factory/${name}`),
    })
  );
  write(root, "README.md", readmeText);
  write(root, "AGENTS.md", agentsText);
  write(root, "CLAUDE.md", claudeText);
  write(root, "scripts/verify-publishing.mjs", publishingText);
  write(root, "package.json", JSON.stringify({ scripts: { "skills:install": skillsInstall } }));
  return join(root, "skills", "software-factory");

  function writePackagedHelpers(repoRoot, dir, { prStatus = false, listShortcuts = false } = {}) {
    const bytes = {
      ...hostModules,
      "launch-stage.mjs": omitHelper ? null : helperText,
      "open-wake-session.mjs": omitWakeHelper ? null : wakeHelperText,
      "host-registry.mjs": registryText,
      "host-kepler.mjs": hostKeplerText,
      "env-defaults.mjs": omitDefaults ? null : defaultsText,
      "agent-commands.mjs": omitAgentCommands ? null : agentCommandsText,
    };
    for (const name of new Set([
      ...PACKAGED_HELPERS,
      ...registryHostModulesFromText(registryText),
      ...Object.keys(hostModules),
    ])) {
      if (Object.hasOwn(bytes, name)) {
        if (bytes[name] === null) continue;
        write(repoRoot, `${dir}/${name}`, bytes[name]);
      } else {
        write(repoRoot, `${dir}/${name}`, "export {};\n");
      }
    }
    if (prStatus) write(repoRoot, `${dir}/pr-status.mjs`, "export {};\n");
    if (listShortcuts) {
      write(repoRoot, `${dir}/list-shortcuts.mjs`, "export {};\n");
      write(repoRoot, `${dir}/shortcut-debt.mjs`, "export {};\n");
    }
  }
}

function verify(packDir) {
  return verifySoftwareFactoryPack(packDir);
}

function withoutRow(text, prefix) {
  return text
    .split("\n")
    .filter((line) => !line.trimStart().startsWith(prefix))
    .join("\n");
}

after(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

test("a conforming fixture pack has no problems", () => {
  assert.deepEqual(verify(makeRepo()), []);
});

test("agent step skills are model-invokable and the chain calls them", () => {
  const packDir = resolve(dirname(fileURLToPath(import.meta.url)), "../skills/software-factory");
  assert.deepEqual(verifyAgentSteps(packDir), []);
});

// The identity check compares the two block-carrying skills to each other,
// not to a fixed text — so the pinning pair carries a custom block.
const CUSTOM_HANDOFF_RULES = HANDOFF_RULES.replace(
  "Every stage shares one git worktree.",
  "Every stage shares one git worktree, no exceptions."
);
const DRIFTED_CUSTOM_HANDOFF_RULES = CUSTOM_HANDOFF_RULES.replace("no exceptions", "no exception");

function bodyWithHandoff(name, rules) {
  return `${defaultSkillBody(name)}\n${rules}`;
}

test("accepts an identical non-canonical Handoff rules pair", () => {
  const pack = makeRepo({
    skillOverrides: {
      "dev-flow": { body: bodyWithHandoff("dev-flow", CUSTOM_HANDOFF_RULES), omitHandoffRules: true },
      "code-review-loop": {
        body: bodyWithHandoff("code-review-loop", CUSTOM_HANDOFF_RULES),
        omitHandoffRules: true,
      },
      "babysit-pr": {
        body: bodyWithHandoff("babysit-pr", CUSTOM_HANDOFF_RULES),
        omitHandoffRules: true,
      },
      "create-pr": {
        body: bodyWithHandoff("create-pr", CUSTOM_HANDOFF_RULES),
        omitHandoffRules: true,
      },
    },
  });
  for (const name of ["dev-flow", "code-review-loop", "babysit-pr", "create-pr"]) {
    assert.ok(
      readFileSync(join(pack, name, "SKILL.md"), "utf8").endsWith(CUSTOM_HANDOFF_RULES),
      `${name} closes with the custom block`
    );
  }
  assert.deepEqual(verify(pack), []);
});

test("rejects a one-byte drift between the custom Handoff rules blocks", () => {
  const problems = verify(
    makeRepo({
      skillOverrides: {
        "dev-flow": { body: bodyWithHandoff("dev-flow", CUSTOM_HANDOFF_RULES), omitHandoffRules: true },
        "code-review-loop": {
          body: bodyWithHandoff("code-review-loop", DRIFTED_CUSTOM_HANDOFF_RULES),
          omitHandoffRules: true,
        },
        "babysit-pr": {
          body: bodyWithHandoff("babysit-pr", CUSTOM_HANDOFF_RULES),
          omitHandoffRules: true,
        },
        "create-pr": {
          body: bodyWithHandoff("create-pr", CUSTOM_HANDOFF_RULES),
          omitHandoffRules: true,
        },
      },
    })
  );
  assert.ok(
    problems.some((problem) =>
      problem.includes(
        'skills/software-factory/dev-flow/SKILL.md: "## Handoff rules" block differs from skills/software-factory/code-review-loop/SKILL.md'
      )
    )
  );
});

test("rejects a Handoff rules block that drifts from its shared copy", () => {
  const problems = verify(
    makeRepo({
      omitHandoffRules: "code-review-loop",
      skillOverrides: {
        "code-review-loop": {
          body: `${defaultSkillBody("code-review-loop")}\n${DRIFTED_HANDOFF_RULES}`,
        },
      },
    })
  );
  assert.ok(
    problems.some((problem) =>
      problem.includes(
        'skills/software-factory/dev-flow/SKILL.md: "## Handoff rules" block differs from skills/software-factory/code-review-loop/SKILL.md'
      )
    )
  );
});

test("rejects a block-carrying skill missing its closing Handoff rules block", () => {
  const problems = verify(makeRepo({ omitHandoffRules: "code-review-loop" }));
  assert.ok(
    problems.some((problem) =>
      problem.includes(
        'skills/software-factory/code-review-loop/SKILL.md: missing the closing "## Handoff rules" block'
      )
    )
  );
});

test("rejects a launched stage skill missing the Endings section", () => {
  for (const name of LAUNCHED_STAGE_SKILLS) {
    const problems = verify(makeRepo({ omitEndings: name }));
    assert.ok(
      problems.some((problem) =>
        problem.includes(`skills/software-factory/${name}/SKILL.md: missing the "## Endings" section`)
      ),
      `${name}: ${problems.join("\n")}`
    );
  }
});

test("rejects an Endings section that drifts between launched stages", () => {
  const problems = verify(
    makeRepo({ skillOverrides: { "dev-flow": { endings: DRIFTED_ENDINGS_SECTION } } })
  );
  assert.ok(
    problems.some((problem) =>
      problem.includes(
        'skills/software-factory/dev-flow/SKILL.md: "## Endings" section differs from skills/software-factory/code-review-loop/SKILL.md'
      )
    ),
    problems.join("\n")
  );
});

test("rejects an Endings section that omits the question rule", () => {
  const endings = ENDINGS_SECTION.replace(
    " A question in the final message is not an ending.",
    ""
  );
  const problems = verify(makeRepo({ skillOverrides: { "dev-flow": { endings } } }));
  assert.ok(
    problems.some((problem) =>
      problem.includes(
        'skills/software-factory/dev-flow/SKILL.md: "## Endings" section omits "A question in the final message is not an ending"'
      )
    ),
    problems.join("\n")
  );
});

test("rejects implement-spec launch prompts that omit the foreground sub-agent rules", () => {
  for (const name of ["dev-flow", "babysit-pr"]) {
    const body = defaultSkillBody(name).replace(IMPLEMENT_SPEC_FOREGROUND_LAUNCH, "");
    assert.notEqual(body, defaultSkillBody(name), "the fixture must remove the foreground rules");
    const problems = verify(makeRepo({ skillOverrides: { [name]: { body } } }));
    assert.ok(
      problems.some((problem) =>
        problem.includes(
          `skills/software-factory/${name}/SKILL.md: implement-spec launch prompt omits foreground phrase`
        )
      ),
      `${name}: ${problems.join("\n")}`
    );
  }
});

test("rejects implement-spec launch prompts that omit the endings rules", () => {
  for (const name of ["dev-flow", "babysit-pr"]) {
    const body = defaultSkillBody(name).replace(IMPLEMENT_SPEC_ENDINGS_LAUNCH, "");
    assert.notEqual(body, defaultSkillBody(name), "the fixture must remove the endings rules");
    const problems = verify(makeRepo({ skillOverrides: { [name]: { body } } }));
    assert.ok(
      problems.some((problem) =>
        problem.includes(
          `skills/software-factory/${name}/SKILL.md: implement-spec launch prompt omits endings phrase`
        )
      ),
      `${name}: ${problems.join("\n")}`
    );
  }
});

test("rejects a babysit-pr that does not call the stage-done command", () => {
  const body = defaultSkillBody("babysit-pr").replace(DONE_SECTION, "");
  assert.notEqual(body, defaultSkillBody("babysit-pr"), "the fixture must remove the Done section");
  const problems = verify(makeRepo({ skillOverrides: { "babysit-pr": { body } } }));
  assert.ok(
    problems.some((problem) =>
      problem.includes(
        "skills/software-factory/babysit-pr/SKILL.md: last stage does not call the stage-done command"
      )
    ),
    problems.join("\n")
  );
});

test("accepts the real pack's endings section, implement-spec rules and stage-done call", () => {
  const packDir = resolve(dirname(fileURLToPath(import.meta.url)), "../skills/software-factory");
  const problems = verify(packDir).filter((problem) =>
    /Endings|endings|stage-done/.test(problem)
  );
  assert.deepEqual(problems, []);
});

test("the interactive entry stages carry no Endings section", () => {
  const packDir = resolve(dirname(fileURLToPath(import.meta.url)), "../skills/software-factory");
  for (const name of ["grill-with-spec", "untangle-with-spec"]) {
    const text = readFileSync(join(packDir, name, "SKILL.md"), "utf8");
    assert.doesNotMatch(text, /^## Endings[ \t]*$/m, `${name} has no Endings section`);
  }
});

test("rejects a registered skill missing its local launch helper", () => {
  const pack = makeRepo();
  rmSync(join(pack, "dev-flow/scripts/launch-stage.mjs"));
  assert.ok(verify(pack).some((problem) => problem.includes("dev-flow/scripts/launch-stage.mjs: missing packaged helper")));
});

test("rejects a packaged helper that drifts from its shared source", () => {
  const pack = makeRepo();
  writeFileSync(join(pack, "code-review-loop/scripts/launch-stage.mjs"), "export const STAGE_PINS = {};\n");
  assert.ok(verify(pack).some((problem) => problem.includes("code-review-loop/scripts/launch-stage.mjs: differs")));
});

test("rejects a packaged /ws place-text reader that drifts from its shared source", () => {
  const pack = makeRepo();
  writeFileSync(join(pack, "babysit-pr/scripts/kepler-ws-place-text.mjs"), "export function readPlaceText() { /* drifted */ }\n");
  assert.deepEqual(verify(pack), [
    "skills/software-factory/babysit-pr/scripts/kepler-ws-place-text.mjs: differs from the shared helper source",
  ]);
});

test("rejects a skill packaging the Kepler multiplexer host module without its /ws place-text reader", () => {
  const pack = makeRepo();
  rmSync(join(pack, "dev-flow/scripts/kepler-ws-place-text.mjs"), { force: true });
  assert.ok(
    verify(pack).includes("skills/software-factory/dev-flow/scripts/kepler-ws-place-text.mjs: missing packaged helper")
  );
});

test("rejects an invocation of a helper outside the installed skill folder", () => {
  const pack = makeRepo({
    skillOverrides: {
      "dev-flow": { body: "```bash\nnode skills/software-factory/scripts/launch-stage.mjs implement-spec <spec> 'pointers'\n```\n" },
    },
  });
  assert.ok(verify(pack).some((problem) => problem.includes("helper invocation escapes")));
});

test("rejects a missing chain skill", () => {
  const problems = verify(makeRepo({ omitSkill: "dev-flow" }));
  assert.ok(
    problems.some((problem) =>
      problem.includes("skills/software-factory/dev-flow/SKILL.md: missing")
    )
  );
});

test("rejects a name that does not match its folder", () => {
  const problems = verify(
    makeRepo({ skillOverrides: { "dev-flow": { name: "tickets-flow" } } })
  );
  assert.ok(problems.some((problem) => problem.includes("does not match folder")));
});

test("rejects a missing description", () => {
  const problems = verify(
    makeRepo({ skillOverrides: { "create-pr": { description: "" } } })
  );
  assert.ok(problems.some((problem) => problem.includes("missing description")));
});

test("rejects a description longer than 1024 characters", () => {
  const problems = verify(
    makeRepo({ skillOverrides: { "grill-with-spec": { description: "x".repeat(1025) } } })
  );
  assert.ok(problems.some((problem) => problem.includes("longer than 1024 characters")));
});

test("rejects a frontmatter model pin that diverges from env-defaults", () => {
  const wrong = "opencode-go/gpt-9";
  const expected = defaultPin("GRILL").model;
  const problems = verify(makeRepo({ skillOverrides: { "grill-with-spec": { model: wrong } } }));
  assert.ok(
    problems.some((problem) =>
      problem.includes(
        `skills/software-factory/grill-with-spec/SKILL.md: model pin "${wrong}" does not match skills/software-factory/scripts/env-defaults.mjs DEFAULTS.stages.GRILL.model "${expected}"`
      )
    )
  );
});

test("rejects a frontmatter effort pin that diverges from env-defaults", () => {
  const wrong = "low";
  const expected = defaultPin("CREATE_PR").effort;
  const problems = verify(makeRepo({ skillOverrides: { "create-pr": { effort: wrong } } }));
  assert.ok(
    problems.some((problem) =>
      problem.includes(
        `skills/software-factory/create-pr/SKILL.md: effort pin "${wrong}" does not match skills/software-factory/scripts/env-defaults.mjs DEFAULTS.stages.CREATE_PR.effort "${expected}"`
      )
    )
  );
});

test("rejects an ADR-0006 pin row that diverges from env-defaults", () => {
  const expected = DEFAULTS.stages.IMPLEMENT_SPEC.model;
  const wrong = "opencode-go/gpt-9";
  const problems = verify(makeRepo({ adrText: adr.replace(`\`${expected}\``, `\`${wrong}\``) }));
  assert.ok(
    problems.some((problem) =>
      problem.includes(
        `docs/adr/0006-chain-skills-cross-model-handoffs.md: implement-spec documented model pin "${wrong}" does not match skills/software-factory/scripts/env-defaults.mjs DEFAULTS.stages.IMPLEMENT_SPEC.model "${expected}"`
      )
    )
  );
});

test("rejects an ADR-0006 effort record that diverges from env-defaults", () => {
  const expected = DEFAULTS.stages.GRILL.effort;
  const wrong = "high";
  const problems = verify(
    makeRepo({ adrText: adr.replace(`(effort ${expected})`, `(effort ${wrong})`) })
  );
  assert.ok(
    problems.some((problem) =>
      problem.includes(
        `docs/adr/0006-chain-skills-cross-model-handoffs.md: grill-with-spec documented effort pin "${wrong}" does not match skills/software-factory/scripts/env-defaults.mjs DEFAULTS.stages.GRILL.effort "${expected}"`
      )
    )
  );
});

test("rejects an ADR-0006 that drops the implement-spec pin row", () => {
  const rows = adrPinRows().split("\n");
  const withoutImplementSpec = rows
    .filter((row) => !row.includes(" - implement-spec "))
    .join("\n");
  assert.notEqual(withoutImplementSpec, adrPinRows(), "the fixture must remove the implement-spec row");
  const problems = verify(makeRepo({ adrText: adr.replace(adrPinRows(), withoutImplementSpec) }));
  assert.ok(
    problems.some((problem) =>
      problem.includes(
        "docs/adr/0006-chain-skills-cross-model-handoffs.md: missing the documented implement-spec pin row for skills/software-factory/scripts/env-defaults.mjs DEFAULTS.stages.IMPLEMENT_SPEC"
      )
    )
  );
});

test("rejects an ADR-0006 whose implement-spec pin row cannot be parsed", () => {
  const malformed = adrPinRows()
    .split("\n")
    .map((row) =>
      row.includes(" - implement-spec ")
        ? "  - implement-spec — no backticked model or effort here"
        : row
    )
    .join("\n");
  assert.notEqual(malformed, adrPinRows(), "the fixture must malform the implement-spec row");
  const problems = verify(makeRepo({ adrText: adr.replace(adrPinRows(), malformed) }));
  assert.ok(
    problems.some((problem) =>
      problem.includes(
        "docs/adr/0006-chain-skills-cross-model-handoffs.md: missing the documented implement-spec pin row for skills/software-factory/scripts/env-defaults.mjs DEFAULTS.stages.IMPLEMENT_SPEC"
      )
    )
  );
});

test("ignores an ADR-0006 pin row outside the expected stage set", () => {
  const extraRow = "  - review-spec — `opencode-go/gpt-9` (`--thinking max`)";
  const adrText = adr.replace(adrPinRows(), `${adrPinRows()}\n${extraRow}`);
  assert.match(adrText, /review-spec/, "the fixture must add an unexpected row");
  assert.deepEqual(verify(makeRepo({ adrText })), []);
});

test("rejects a README chain-map model pin that diverges from env-defaults", () => {
  const expected = DEFAULTS.stages.IMPLEMENT_SPEC.model;
  const wrong = "opencode-go/gpt-9";
  const problems = verify(
    makeRepo({
      packReadmeText: chainMapWith("implement-spec", (row) =>
        row.replace(`\`${expected}\``, `\`${wrong}\``)
      ),
    })
  );
  assert.ok(
    problems.some((problem) =>
      problem.includes(
        `skills/software-factory/README.md: implement-spec chain-map model pin "${wrong}" does not match skills/software-factory/scripts/env-defaults.mjs DEFAULTS.stages.IMPLEMENT_SPEC.model "${expected}"`
      )
    )
  );
});

test("rejects a README chain-map effort pin that diverges from env-defaults", () => {
  const expected = DEFAULTS.stages.CODE_REVIEW_LOOP.effort;
  const wrong = "low";
  const problems = verify(
    makeRepo({
      packReadmeText: chainMapWith("code-review-loop", (row) =>
        row.replace(`| ${expected} |`, `| ${wrong} |`)
      ),
    })
  );
  assert.ok(
    problems.some((problem) =>
      problem.includes(
        `skills/software-factory/README.md: code-review-loop chain-map effort pin "${wrong}" does not match skills/software-factory/scripts/env-defaults.mjs DEFAULTS.stages.CODE_REVIEW_LOOP.effort "${expected}"`
      )
    )
  );
});

test("rejects a README chain-map that drops a stage row", () => {
  const rows = chainMapRows().split("\n");
  const withoutImplementSpec = rows.filter((row) => !row.includes("`implement-spec`")).join("\n");
  assert.notEqual(withoutImplementSpec, chainMapRows(), "the fixture must remove the implement-spec row");
  const problems = verify(
    makeRepo({ packReadmeText: packReadme.replace(chainMapRows(), withoutImplementSpec) })
  );
  assert.ok(
    problems.some((problem) =>
      problem.includes(
        "skills/software-factory/README.md: missing the chain-map implement-spec pin row for skills/software-factory/scripts/env-defaults.mjs DEFAULTS.stages.IMPLEMENT_SPEC"
      )
    )
  );
});

test("rejects a README chain-map pin row that cannot be parsed", () => {
  const expected = DEFAULTS.stages.IMPLEMENT_SPEC;
  const problems = verify(
    makeRepo({
      packReadmeText: chainMapWith("implement-spec", (row) =>
        row.replace(`\`${expected.model}\``, "no model")
      ),
    })
  );
  assert.ok(
    problems.some((problem) =>
      problem.includes(
        `skills/software-factory/README.md: cannot read the chain-map implement-spec pin row for skills/software-factory/scripts/env-defaults.mjs DEFAULTS.stages.IMPLEMENT_SPEC (expected model "${expected.model}" and effort "${expected.effort}")`
      )
    )
  );
});

test("rejects a chain skill missing from the plugin manifest", () => {
  const problems = verify(
    makeRepo({ pluginSkills: ["./skills/software-factory/grill-with-spec"] })
  );
  assert.ok(
    problems.some((problem) =>
      problem.includes("skills/software-factory/dev-flow/SKILL.md: not registered in the plugin manifest")
    )
  );
});

test("rejects a missing pack README", () => {
  const problems = verify(makeRepo({ skipPackReadme: true }));
  assert.ok(problems.some((problem) => problem.includes("skills/software-factory/README.md: missing")));
});

test("rejects a missing software-factory row in README What's inside", () => {
  const problems = verify(
    makeRepo({ readmeText: withoutRow(readme, "| `software-factory` pack ") })
  );
  assert.ok(
    problems.some((problem) =>
      problem.includes('README.md: missing the software-factory pack row in "What\'s inside"')
    )
  );
});

test("rejects a missing software-factory row in AGENTS Own skills", () => {
  const problems = verify(
    makeRepo({ agentsText: withoutRow(agents, "| `software-factory` pack ") })
  );
  assert.ok(
    problems.some((problem) =>
      problem.includes('AGENTS.md: missing the software-factory pack row in "Own skills"')
    )
  );
});

test("rejects a missing Matt Pocock row in README What's inside", () => {
  const problems = verify(makeRepo({ readmeText: withoutRow(readme, "| Matt Pocock pack ") }));
  assert.ok(
    problems.some((problem) =>
      problem.includes('README.md: missing the Matt Pocock pack row in "What\'s inside"')
    )
  );
});

test("rejects a missing Matt Pocock row in AGENTS referenced skills", () => {
  const problems = verify(makeRepo({ agentsText: withoutRow(agents, "| Matt Pocock pack ") }));
  assert.ok(
    problems.some((problem) =>
      problem.includes('AGENTS.md: missing the Matt Pocock pack row in "Referenced skills (published channels)"')
    )
  );
});

test("rejects a missing skills.sh channel check", () => {
  const problems = verify(
    makeRepo({ publishingText: publishing.replace("https://skills.sh/mattpocock/skills", "") })
  );
  assert.ok(
    problems.some((problem) =>
      problem.includes("scripts/verify-publishing.mjs: missing published-channel check https://skills.sh/mattpocock/skills")
    )
  );
});

test("rejects a missing GitHub channel check", () => {
  const problems = verify(
    makeRepo({ publishingText: publishing.replace("https://github.com/mattpocock/skills", "") })
  );
  assert.ok(
    problems.some((problem) =>
      problem.includes("scripts/verify-publishing.mjs: missing published-channel check https://github.com/mattpocock/skills")
    )
  );
});

test("rejects a skills:install that drops the Matt Pocock pack", () => {
  const problems = verify(
    makeRepo({ skillsInstall: "npx skills@latest add dyegolara/skillbook" })
  );
  assert.ok(
    problems.some((problem) =>
      problem.includes("package.json: skills:install does not install mattpocock/skills")
    )
  );
});

test("rejects a missing launch helper", () => {
  const problems = verify(makeRepo({ omitHelper: true }));
  assert.ok(
    problems.some((problem) =>
      problem.includes("skills/software-factory/scripts/launch-stage.mjs: missing")
    )
  );
});

test("rejects a missing grill-session helper", () => {
  const problems = verify(makeRepo({ omitGrillHelper: true }));
  assert.ok(
    problems.some((problem) =>
      problem.includes("skills/software-factory/scripts/open-grill-session.mjs: missing")
    )
  );
});

test("rejects a missing shared wake helper", () => {
  const problems = verify(makeRepo({ omitWakeHelper: true }));
  assert.ok(
    problems.some((problem) =>
      problem.includes("skills/software-factory/scripts/open-wake-session.mjs: missing")
    )
  );
});

test("rejects a launching skill missing its packaged wake helper", () => {
  const pack = makeRepo();
  rmSync(join(pack, "dev-flow/scripts/open-wake-session.mjs"));
  assert.ok(
    verify(pack).some((problem) =>
      problem.includes("dev-flow/scripts/open-wake-session.mjs: missing packaged helper")
    )
  );
});

test("rejects a packaged wake helper that drifts from its shared source", () => {
  const pack = makeRepo();
  writeFileSync(join(pack, "code-review-loop/scripts/open-wake-session.mjs"), "export function wakeLabel() { /* drifted */ }\n");
  assert.ok(
    verify(pack).some((problem) =>
      problem.includes("code-review-loop/scripts/open-wake-session.mjs: differs")
    )
  );
});

test("rejects a missing shared env-defaults module", () => {
  const problems = verify(makeRepo({ omitDefaults: true }));
  assert.ok(problems.some((problem) => problem.includes("skills/software-factory/scripts/env-defaults.mjs: missing")));
});

test("rejects a launching skill missing its packaged env-defaults module", () => {
  const pack = makeRepo();
  rmSync(join(pack, "dev-flow/scripts/env-defaults.mjs"));
  assert.ok(
    verify(pack).some((problem) =>
      problem.includes("dev-flow/scripts/env-defaults.mjs: missing packaged helper")
    )
  );
});

test("rejects a packaged env-defaults module that drifts from its shared source", () => {
  const pack = makeRepo();
  writeFileSync(join(pack, "code-review-loop/scripts/env-defaults.mjs"), "export const DEFAULTS = { provider: \"x\", stages: {} };\n");
  assert.ok(
    verify(pack).some((problem) =>
      problem.includes("code-review-loop/scripts/env-defaults.mjs: differs")
    )
  );
});

test("rejects a missing shared agent-commands module", () => {
  const problems = verify(makeRepo({ omitAgentCommands: true }));
  assert.ok(problems.some((problem) => problem.includes("skills/software-factory/scripts/agent-commands.mjs: missing")));
});

test("rejects a launching skill missing its packaged agent-commands module", () => {
  const pack = makeRepo();
  rmSync(join(pack, "dev-flow/scripts/agent-commands.mjs"));
  assert.ok(
    verify(pack).some((problem) =>
      problem.includes("dev-flow/scripts/agent-commands.mjs: missing packaged helper")
    )
  );
});

test("rejects a packaged agent-commands module that drifts from its shared source", () => {
  const pack = makeRepo();
  writeFileSync(join(pack, "code-review-loop/scripts/agent-commands.mjs"), "export const AGENTS = [];\n");
  assert.ok(
    verify(pack).some((problem) =>
      problem.includes("code-review-loop/scripts/agent-commands.mjs: differs")
    )
  );
});

test("rejects an env-defaults module whose DEFAULTS table cannot be read", () => {
  const problems = verify(makeRepo({ defaultsText: "export const DEFAULTS = {};\n" }));
  assert.ok(
    problems.some((problem) =>
      problem.includes("skills/software-factory/scripts/env-defaults.mjs: cannot read the DEFAULTS table")
    )
  );
});

test("rejects an env-defaults module whose LAUNCH_STAGES map cannot be read", () => {
  const defaultsText = DEFAULTS_SOURCE.replace(
    /export const LAUNCH_STAGES = Object\.freeze\(\{[\s\S]*?\n\}\);\n/,
    ""
  );
  assert.notEqual(defaultsText, DEFAULTS_SOURCE, "the fixture must remove the LAUNCH_STAGES map");
  assert.deepEqual(verify(makeRepo({ defaultsText })), [
    "skills/software-factory/scripts/env-defaults.mjs: cannot read the LAUNCH_STAGES map",
  ]);
});

test("rejects an agent-commands module whose pi AGENT_COMMANDS row cannot be read", () => {
  const problems = verify(makeRepo({ agentCommandsText: AGENT_COMMANDS_SOURCE.replace("pi: {", "processor: {") }));
  assert.ok(
    problems.some((problem) =>
      problem.includes("skills/software-factory/scripts/agent-commands.mjs: cannot read the AGENT_COMMANDS pi row")
    )
  );
});

test("rejects a code-review-loop whose decision-forcing route does not reference the grill-session helper", () => {
  const problems = verify(makeRepo({ omitGrillRoute: true }));
  assert.ok(
    problems.some((problem) =>
      problem.includes(
        "skills/software-factory/code-review-loop/SKILL.md: decision-forcing route does not reference skills/software-factory/scripts/open-grill-session.mjs"
      )
    )
  );
});

test("rejects a decision-forcing route that mentions the grill-session helper only in prose", () => {
  const problems = verify(
    makeRepo({
      skillOverrides: {
        "code-review-loop": {
          body: `${ponytailProse("code-review-loop")}${shortcutProse("code-review-loop")}Decision-forcing findings route to skills/software-factory/scripts/open-grill-session.mjs.\n`,
        },
      },
    })
  );
  assert.deepEqual(problems, [
    "skills/software-factory/code-review-loop/SKILL.md: decision-forcing route does not reference skills/software-factory/scripts/open-grill-session.mjs",
  ]);
});

test("reads the pin defaults from env-defaults.mjs, not hardcoded copies", () => {
  const expected = defaultPin("GRILL").model;
  const wrong = "opencode-go/gpt-9";
  const mutated = DEFAULTS_SOURCE.replace(`model: "${expected}"`, `model: "${wrong}"`);
  const problems = verify(makeRepo({ defaultsText: mutated }));
  assert.ok(
    problems.some((problem) =>
      problem.includes(
        `skills/software-factory/grill-with-spec/SKILL.md: model pin "${expected}" does not match skills/software-factory/scripts/env-defaults.mjs DEFAULTS.stages.GRILL.model "${wrong}"`
      )
    )
  );
});

test("rejects a grill helper that still carries the GRILL_PIN literal table", () => {
  const problems = verify(makeRepo({ grillHelperText: `${grillHelper}\nexport const GRILL_PIN = {};\n` }));
  assert.ok(
    problems.some((problem) =>
      problem.includes(
        "skills/software-factory/scripts/open-grill-session.mjs: still carries the GRILL_PIN literal table"
      )
    )
  );
});

test("rejects a grill helper that does not import the multiplexer host registry", () => {
  const importLine = 'import { chooseHost } from "./host-registry.mjs";\n';
  const problems = verify(makeRepo({ grillHelperText: grillHelper.replace(importLine, "") }));
  assert.ok(
    problems.some((problem) =>
      problem.includes("skills/software-factory/scripts/open-grill-session.mjs: does not import the multiplexer host registry")
    )
  );
});

test("rejects a grill helper that does not delegate to the host contract", () => {
  const problems = verify(
    makeRepo({ grillHelperText: grillHelper.replace("host.openAgent", "host.open") })
  );
  assert.ok(
    problems.some((problem) =>
      problem.includes(
        "skills/software-factory/scripts/open-grill-session.mjs: does not delegate the grill to the host contract"
      )
    )
  );
});

test("rejects a grill helper that names a multiplexer host module directly", () => {
  const direct = `import { deliver } from "./host-hc.mjs";\n${grillHelper}`;
  const problems = verify(makeRepo({ grillHelperText: direct }));
  assert.ok(
    problems.some((problem) =>
      problem.includes(
        "skills/software-factory/scripts/open-grill-session.mjs: names a multiplexer host module directly instead of the registry"
      )
    )
  );
});

test("rejects a wake helper that does not import agent-commands", () => {
  const importLine = 'import { AGENT_COMMANDS } from "./agent-commands.mjs";\n';
  const problems = verify(makeRepo({ wakeHelperText: wakeHelper.replace(importLine, "") }));
  assert.ok(
    problems.some((problem) =>
      problem.includes(
        "skills/software-factory/scripts/open-wake-session.mjs: does not import skills/software-factory/scripts/agent-commands.mjs"
      )
    )
  );
});

test("rejects a wake invocation that does not hand the slot's Agent", () => {
  const problems = verify(
    makeRepo({ helperText: helper.replace(' --agent "$chain_agent"', "") })
  );
  assert.deepEqual(problems, [
    "skills/software-factory/scripts/launch-stage.mjs: give-up path does not hand the wake the slot's Agent (--agent)",
  ]);
});

test("rejects a wake invocation that does not hand the give-up route", () => {
  const problems = verify(
    makeRepo({ helperText: helper.replace(' --outcome "$chain_outcome"', "") })
  );
  assert.deepEqual(problems, [
    "skills/software-factory/scripts/launch-stage.mjs: give-up path does not hand the wake the give-up route (--outcome)",
  ]);
});

test("rejects a wake helper that does not parse the give-up outcome", () => {
  const withoutParser = wakeHelper.replace(
    'export function parseOutcomeFlag(argv = []) {\n  return argv[argv.indexOf("--outcome") + 1];\n}\n',
    ""
  );
  const problems = verify(makeRepo({ wakeHelperText: withoutParser }));
  assert.deepEqual(problems, [
    "skills/software-factory/scripts/open-wake-session.mjs: does not parse --outcome",
  ]);
});

test("rejects a multiplexer host module whose grillPin resolver cannot be read", () => {
  const problems = verify(
    makeRepo({
      hostKeplerText: keplerHostHelper.replace(/export function grillPin[\s\S]*$/, "export function nothing() {}\n"),
    })
  );
  assert.ok(
    problems.some((problem) =>
      problem.includes("skills/software-factory/scripts/host-kepler.mjs: missing the grillPin resolver")
    )
  );
});

test("rejects a multiplexer host grillPin resolver that does not hand the adapter check the slot's Agent", () => {
  const problems = verify(
    makeRepo({
      hostKeplerText: keplerHostHelper.replace("keplerAdapterId(slot.agent,", 'keplerAdapterId("pi",'),
    })
  );
  assert.ok(
    problems.some((problem) =>
      problem.includes(
        "skills/software-factory/scripts/host-kepler.mjs: grillPin does not hand the adapter check the slot's Agent"
      )
    )
  );
});

test("rejects a multiplexer host grillPin resolver that carries a literal adapter table", () => {
  const literal = 'keplerAdapterId(slot.agent, "the grill cannot open a session on the " + slot.provider + " Provider")';
  const problems = verify(
    makeRepo({
      hostKeplerText: keplerHostHelper.replace(literal, '"opencode"'),
    })
  );
  assert.ok(
    problems.some((problem) =>
      problem.includes("skills/software-factory/scripts/host-kepler.mjs: grillPin carries a literal adapter table")
    )
  );
});

test("rejects a launch snippet that does not reference the helper", () => {
  const problems = verify(
    makeRepo({
      skillOverrides: {
        "dev-flow": {
          body: [
            "Launch the next stage:",
            "",
            "```bash",
            piSpawn("DEV_FLOW", "Run implement-spec."),
            "```",
            "",
          ].join("\n"),
        },
      },
    })
  );
  assert.ok(
    problems.some((problem) =>
      problem.includes(
        "skills/software-factory/dev-flow/SKILL.md: launch snippet does not reference skills/software-factory/scripts/launch-stage.mjs"
      )
    )
  );
});

test("reads the launch stage set from env-defaults.mjs, not a hardcoded copy", () => {
  const defaultsText = DEFAULTS_SOURCE.replace(
    '"create-pr": "CREATE_PR",',
    '"create-pr": "CREATE_PR",\n  "review-spec": "REVIEW_SPEC",'
  );
  assert.match(defaultsText, /"review-spec": "REVIEW_SPEC"/, "the fixture must add a stage to LAUNCH_STAGES");
  const problems = verify(
    makeRepo({
      defaultsText,
      skillOverrides: {
        "dev-flow": {
          body: [
            "Launch the review stage:",
            "",
            "```bash",
            "node scripts/run-stage.mjs review-spec <spec> 'Run the review-spec stage.'",
            "```",
            "",
          ].join("\n"),
        },
      },
    })
  );
  assert.ok(
    problems.some((problem) =>
      problem.includes(
        "skills/software-factory/dev-flow/SKILL.md: launch snippet does not reference skills/software-factory/scripts/launch-stage.mjs"
      )
    )
  );
});

test("rejects a launch snippet that omits the explicit spec positional", () => {
  const problems = verify(
    makeRepo({
      skillOverrides: {
        "dev-flow": {
          body: [
            "Launch the next stage:",
            "",
            "```bash",
            "node skills/software-factory/scripts/launch-stage.mjs implement-spec 'Run the implement-spec skill.'",
            "```",
            "",
          ].join("\n"),
        },
      },
    })
  );
  assert.ok(
    problems.some((problem) =>
      problem.includes(
        "skills/software-factory/dev-flow/SKILL.md: launch snippet invokes skills/software-factory/scripts/launch-stage.mjs with 2 positional(s)"
      )
    )
  );
});

test("rejects an inline launch rule that omits the explicit spec positional", () => {
  const problems = verify(
    makeRepo({
      skillOverrides: {
        "dev-flow": {
          body: "Launch through `node skills/software-factory/scripts/launch-stage.mjs <stage> '<pointers>'`.\n",
        },
      },
    })
  );
  assert.ok(
    problems.some((problem) =>
      problem.includes(
        "skills/software-factory/dev-flow/SKILL.md: launch snippet invokes skills/software-factory/scripts/launch-stage.mjs with 2 positional(s)"
      )
    )
  );
});

test("accepts the three-position launch form", () => {
  const problems = verify(
    makeRepo({
      skillOverrides: {
        "dev-flow": {
          body: [
            ponytailProse("dev-flow"),
            "Launch the next stage:",
            "",
            "```bash",
            `node "<skill-dir>/scripts/launch-stage.mjs" implement-spec <spec> 'Run the implement-spec skill.${IMPLEMENT_SPEC_PONYTAIL_LAUNCH}${IMPLEMENT_SPEC_FOREGROUND_LAUNCH}${IMPLEMENT_SPEC_ENDINGS_LAUNCH}'`,
            "```",
            "",
          ].join("\n"),
        },
      },
    })
  );
  assert.deepEqual(problems, []);
});

test("accepts the three-position form followed by id flags", () => {
  const problems = verify(
    makeRepo({
      skillOverrides: {
        "dev-flow": {
          body: [
            ponytailProse("dev-flow"),
            "Launch the next stage:",
            "",
            "```bash",
            'node "<skill-dir>/scripts/launch-stage.mjs" dev-flow <spec> \'Run the dev-flow skill.\' --repo-id r --worktree-id w --task-id t',
            "```",
            "",
            "Launch implement-spec:",
            "",
            "```bash",
            `node "<skill-dir>/scripts/launch-stage.mjs" implement-spec <spec> 'Run the implement-spec skill.${IMPLEMENT_SPEC_PONYTAIL_LAUNCH}${IMPLEMENT_SPEC_FOREGROUND_LAUNCH}${IMPLEMENT_SPEC_ENDINGS_LAUNCH}'`,
            "```",
            "",
          ].join("\n"),
        },
      },
    })
  );
  assert.deepEqual(problems, []);
});

test("accepts the Fresh start launch shape without id flags", () => {
  const decided = [
    "Launch dev-flow:",
    "",
    "```bash",
    `node "<skill-dir>/scripts/launch-stage.mjs" dev-flow <spec> 'Run the dev-flow skill.'`,
    "```",
    "",
  ].join("\n");
  const body = `${ponytailProse("grill-with-spec")}${decided}\n## Handoff rules\n\nThe chain's rules apply:\n\n${RUNNING_CONVERSATION_RULES}\n`;
  assert.deepEqual(verify(makeRepo({ skillOverrides: { "grill-with-spec": { body } } })), []);
});

test("accepts legacy id flags on a launch command without requiring them", () => {
  const decided = [
    "```bash",
    `node "<skill-dir>/scripts/launch-stage.mjs" dev-flow <spec> 'Run the dev-flow skill.' ${LEGACY_ID_FLAGS}`,
    "```",
    "",
  ].join("\n");
  const body = `${ponytailProse("grill-with-spec")}${decided}\n## Handoff rules\n\nThe chain's rules apply:\n\n${RUNNING_CONVERSATION_RULES}\n`;
  assert.deepEqual(verify(makeRepo({ skillOverrides: { "grill-with-spec": { body } } })), []);
});

test("accepts a mid-chain launch in grill-with-spec without the id flags", () => {
  const body = [
    defaultSkillBody("grill-with-spec"),
    "Re-entry resumes without the bootstrap flags:",
    "",
    "```bash",
    `node "<skill-dir>/scripts/launch-stage.mjs" implement-spec <spec> 'Run the implement-spec skill.${IMPLEMENT_SPEC_PONYTAIL_LAUNCH}${IMPLEMENT_SPEC_FOREGROUND_LAUNCH}${IMPLEMENT_SPEC_ENDINGS_LAUNCH}'`,
    "```",
    "",
  ].join("\n");
  assert.deepEqual(verify(makeRepo({ skillOverrides: { "grill-with-spec": { body } } })), []);
});

test("accepts a dev-flow launch in a mid-chain skill without the id flags", () => {
  const body = [
    ponytailProse("code-review-loop"),
    shortcutProse("code-review-loop"),
    "Launch dev-flow:",
    "",
    "```bash",
    `node "<skill-dir>/scripts/launch-stage.mjs" dev-flow <spec> 'Run the dev-flow skill.'`,
    "```",
    "",
    GRILL_ROUTE,
  ].join("\n");
  assert.deepEqual(verify(makeRepo({ skillOverrides: { "code-review-loop": { body } } })), []);
});

test("rejects a stale launch line even when a following line has more words", () => {
  const problems = verify(
    makeRepo({
      skillOverrides: {
        "dev-flow": {
          body: [
            "Launch the next stage:",
            "",
            "```bash",
            "node skills/software-factory/scripts/launch-stage.mjs implement-spec 'Run the implement-spec skill.'",
            "# launch it now",
            "```",
            "",
          ].join("\n"),
        },
      },
    })
  );
  assert.ok(
    problems.some((problem) => problem.includes("with 2 positional(s)"))
  );
});

test("rejects a launch snippet with more positionals than the contract", () => {
  const problems = verify(
    makeRepo({
      skillOverrides: {
        "dev-flow": {
          body: [
            "Launch the next stage:",
            "",
            "```bash",
            "node skills/software-factory/scripts/launch-stage.mjs implement-spec <spec> 'Run the implement-spec skill.' stray",
            "```",
            "",
          ].join("\n"),
        },
      },
    })
  );
  assert.ok(
    problems.some((problem) => problem.includes("with 4 positional(s)"))
  );
});

test("ignores a prose mention of the helper", () => {
  const problems = verify(
    makeRepo({
      skillOverrides: {
        "dev-flow": {
          body: [
            ponytailProse("dev-flow"),
            "The launch-stage.mjs helper takes the stage, the spec and the pointers.",
            "",
            "```bash",
            `node "<skill-dir>/scripts/launch-stage.mjs" implement-spec <spec> 'Run the implement-spec skill.${IMPLEMENT_SPEC_PONYTAIL_LAUNCH}${IMPLEMENT_SPEC_FOREGROUND_LAUNCH}${IMPLEMENT_SPEC_ENDINGS_LAUNCH}'`,
            "```",
            "",
          ].join("\n"),
        },
      },
    })
  );
  assert.deepEqual(problems, []);
});

test("rejects a spawn snippet without an explicit --model", () => {
  const problems = verify(
    makeRepo({
      skillOverrides: {
        "dev-flow": {
          body: [
            "Launch the next stage:",
            "",
            "```bash",
            piSpawn("DEV_FLOW", "Run implement-spec.").replace(` --model ${defaultPin("DEV_FLOW").model}`, ""),
            "```",
            "",
          ].join("\n"),
        },
      },
    })
  );
  assert.ok(
    problems.some((problem) =>
      problem.includes("skills/software-factory/dev-flow/SKILL.md: spawn snippet lacks an explicit --model")
    )
  );
});

test("accepts a pinned sub-agent spawn that is not a stage launch", () => {
  const problems = verify(
    makeRepo({
      skillOverrides: {
        "dev-flow": {
          body: [
            ponytailProse("dev-flow"),
            "Run the test author as a sub-agent:",
            "",
            "```bash",
            piSpawn("DEV_FLOW", "Run the tdd skill."),
            "```",
            "",
            "Launch implement-spec through the pack helper:",
            "",
            "```bash",
            `node "<skill-dir>/scripts/launch-stage.mjs" implement-spec <spec> 'Run the implement-spec skill.${IMPLEMENT_SPEC_PONYTAIL_LAUNCH}${IMPLEMENT_SPEC_FOREGROUND_LAUNCH}${IMPLEMENT_SPEC_ENDINGS_LAUNCH}'`,
            "```",
            "",
          ].join("\n"),
        },
      },
    })
  );
  assert.deepEqual(problems, []);
});

test("rejects a launch helper that does not import env-defaults", () => {
  const importLine = 'import { stageKey } from "./env-defaults.mjs";\n';
  const problems = verify(makeRepo({ helperText: helper.replace(importLine, "") }));
  assert.ok(
    problems.some((problem) =>
      problem.includes(
        "skills/software-factory/scripts/launch-stage.mjs: does not import skills/software-factory/scripts/env-defaults.mjs"
      )
    )
  );
});

test("rejects a launch helper that does not import agent-commands", () => {
  const importLine = 'import { buildAgentCommand } from "./agent-commands.mjs";\n';
  const problems = verify(makeRepo({ helperText: helper.replace(importLine, "") }));
  assert.ok(
    problems.some((problem) =>
      problem.includes(
        "skills/software-factory/scripts/launch-stage.mjs: does not import skills/software-factory/scripts/agent-commands.mjs"
      )
    )
  );
});

test("rejects a launch helper that still carries the STAGE_PINS literal table", () => {
  const problems = verify(makeRepo({ helperText: `${helper}\nexport const STAGE_PINS = {};\n` }));
  assert.ok(
    problems.some((problem) =>
      problem.includes("skills/software-factory/scripts/launch-stage.mjs: still carries the STAGE_PINS literal table")
    )
  );
});

test("rejects a launch helper whose command builder does not use the AGENT_COMMANDS rows", () => {
  const problems = verify(makeRepo({ helperText: helper.replaceAll("buildAgentCommand", "rawCommand") }));
  assert.ok(
    problems.some((problem) =>
      problem.includes("skills/software-factory/scripts/launch-stage.mjs: pinned command does not build through the AGENT_COMMANDS rows")
    )
  );
});
test("rejects a missing ADR-0006 wake record", () => {
  const problems = verify(makeRepo({ omitAdr: true }));
  assert.ok(
    problems.some((problem) =>
      problem.includes("docs/adr/0006-chain-skills-cross-model-handoffs.md: missing")
    )
  );
});

test("rejects a launch helper whose injected command is not the retry wrapper", () => {
  const problems = verify(
    makeRepo({ helperText: helper.slice(0, helper.indexOf("export function buildRetryWrapper")) })
  );
  assert.deepEqual(problems, [
    "skills/software-factory/scripts/launch-stage.mjs: missing the buildRetryWrapper retry wrapper around the pinned command",
  ]);
});

test("rejects a retry wrapper whose give-up path drops the wake reference", () => {
  const problems = verify(
    makeRepo({
      helperText: helper.replace(
        '    `node ${wakeHelperPath()} ${stage} ${spec} ${command} --agent "$chain_agent" --outcome "$chain_outcome"`',
        "    `echo done`"
      ),
    })
  );
  assert.deepEqual(problems, [
    "skills/software-factory/scripts/launch-stage.mjs: give-up path does not reference the wake helper open-wake-session.mjs",
  ]);
});

test("rejects a grok-build AGENT_COMMANDS row that does not launch the grok binary", () => {
  const problems = verify(makeRepo({ agentCommandsText: AGENT_COMMANDS_SOURCE.replace('binary: "grok"', 'binary: "agent"') }));
  assert.ok(
    problems.some((problem) => problem.includes("grok-build row does not launch the grok binary")),
    problems.join("\n")
  );
});

test("rejects an AGENT_COMMANDS row that carries a trust or approval flag", () => {
  const problems = verify(makeRepo({ agentCommandsText: AGENT_COMMANDS_SOURCE.replace('"grok-build": {', '"grok-build": {\n    trust: "--trust",') }));
  assert.ok(
    problems.some((problem) => problem.includes("carries --trust")),
    problems.join("\n")
  );
});

test("rejects a pi AGENT_COMMANDS row that drops an explicit pin flag", () => {
  const modelLine = '      ...flag("--model", model),\n';
  const piStart = AGENT_COMMANDS_SOURCE.indexOf("  pi: {");
  const piEnd = AGENT_COMMANDS_SOURCE.indexOf("\n  opencode:", piStart);
  const piBlock = AGENT_COMMANDS_SOURCE.slice(piStart, piEnd).replaceAll(modelLine, "");
  const mutated = AGENT_COMMANDS_SOURCE.slice(0, piStart) + piBlock + AGENT_COMMANDS_SOURCE.slice(piEnd);
  const problems = verify(makeRepo({ agentCommandsText: mutated }));
  assert.deepEqual(problems, [
    "skills/software-factory/scripts/agent-commands.mjs: the pi row drops the explicit --model",
  ]);
});

test("reads the wake helper name from ADR-0006, not a hardcoded copy", () => {
  const problems = verify(
    makeRepo({ adrText: adr.replaceAll("open-wake-session.mjs", "open-sleep-session.mjs") })
  );
  assert.deepEqual(problems, [
    "skills/software-factory/scripts/launch-stage.mjs: give-up path resolves a different wake helper than open-sleep-session.mjs",
  ]);
});

test("rejects a resolver pointed at another helper while the ADR name survives in a comment", () => {
  const problems = verify(
    makeRepo({
      helperText: helper
        .replace('new URL("./open-wake-session.mjs", import.meta.url)', 'new URL("./open-snooze-session.mjs", import.meta.url)')
        .replace("export const RETRY_ATTEMPTS =", "// The wake helper is open-wake-session.mjs.\nexport const RETRY_ATTEMPTS ="),
    })
  );
  assert.deepEqual(problems, [
    "skills/software-factory/scripts/launch-stage.mjs: give-up path resolves a different wake helper than open-wake-session.mjs",
  ]);
});

test("runningConversationCheckUnits splits prose and keeps fenced blocks whole", () => {
  const text = [
    "First sentence. Second sentence!",
    "```",
    "path/to/foo.bar is not a sentence break.",
    "```",
    "Third question?",
  ].join("\n");
  assert.deepEqual(runningConversationCheckUnits(text), [
    "First sentence.",
    "Second sentence!",
    "path/to/foo.bar is not a sentence break.",
    "Third question?",
  ]);
});

test("accepts the real pack's running-conversation flow in stage instructions", () => {
  const packDir = resolve(dirname(fileURLToPath(import.meta.url)), "../skills/software-factory");
  const problems = verify(packDir).filter((problem) => problem.includes("running-conversation"));
  assert.deepEqual(problems, []);
});

test("names the next conversation a conversation in the stage instructions", () => {
  const packDir = resolve(dirname(fileURLToPath(import.meta.url)), "../skills/software-factory");
  const read = (name) => readFileSync(join(packDir, name, "SKILL.md"), "utf8");
  const devFlow = read("dev-flow");
  const description = /^description:\s*"([^"]*)"/m.exec(devFlow)?.[1] ?? "";
  assert.match(description, /hand off to a fresh implement-spec (conversation|place)\b/);
  assert.doesNotMatch(description, /implement-spec session\b/);
  assert.match(devFlow, /The implement-spec\s+(conversation|place)\s+owns the rest/);
  assert.doesNotMatch(devFlow, /The implement-spec session\b/);

  const reviewLoop = read("code-review-loop");
  assert.match(reviewLoop, /end of the implement-spec\s+(conversation|place)\b/);
  assert.doesNotMatch(reviewLoop, /implement-spec session\b/);
  assert.match(reviewLoop, /opens the grilling\s+(conversation|place)\b/);
  assert.doesNotMatch(reviewLoop, /opens the grilling\s+(conversation|place)\s+on the task/);
  assert.doesNotMatch(reviewLoop, /lands `unread` on the maintainer's/);
  assert.doesNotMatch(reviewLoop, /cannot reach the API/);
  assert.doesNotMatch(read("grill-with-spec"), /anchors on the live/);

  const createPr = read("create-pr");
  assert.match(createPr, /The babysit-pr\s+(conversation|place)\s+owns the PR/);
  assert.doesNotMatch(createPr, /The babysit-pr session\b/);

  // The wake mechanic and the stages' own-run sentences keep the session word.
  assert.match(devFlow, /runs headless as a\s+session on the Agent of the\s+Provider slot/);
  assert.match(reviewLoop, /runs headless as a\s+session on the Agent of the\s+Provider slot/);
  assert.match(createPr, /runs headless as a\s+session on the Agent of the\s+Provider slot/);

  const glossary = readFileSync(join(packDir, "../../GLOSSARY.md"), "utf8");
  const wakeEntry = /\*\*Wake\*\*:([\s\S]*?)(?=\n\*\*)/.exec(glossary)?.[1] ?? "";
  assert.ok(wakeEntry.length > 0, "the glossary has a Wake entry");
  assert.doesNotMatch(wakeEntry, /unread|on the task/i);
});

test("dev-flow's implement-spec launch prompt points at the spec's fix tickets", () => {
  const packDir = resolve(dirname(fileURLToPath(import.meta.url)), "../skills/software-factory");
  const devFlow = readFileSync(join(packDir, "dev-flow", "SKILL.md"), "utf8");
  const prompt = /launch-stage\.mjs" implement-spec <spec> '([^']*)'/.exec(devFlow)?.[1];
  assert.ok(prompt, "dev-flow has an implement-spec launch prompt");
  assert.match(prompt, /fix tickets published as sub-issues of the spec issue/);
  assert.match(prompt, /handoff doc/);
  assert.match(prompt, /PONYTAIL_SKILL_PATH/);
  assert.match(prompt, /every implementer sub-agent/);
});

test("accepts the real pack's ponytail prose in stage instructions", () => {
  const packDir = resolve(dirname(fileURLToPath(import.meta.url)), "../skills/software-factory");
  const problems = verify(packDir).filter((problem) => problem.includes("ponytail"));
  assert.deepEqual(problems, []);
});

test("rejects implement-spec launch prompts that use the short ponytail miss wording", () => {
  const shortLaunch =
    " Read PONYTAIL_SKILL_PATH and follow that skill at level full for the whole stage; when the path is missing, continue and say ponytail was not loaded. Pass the same instruction to every implementer sub-agent you start.";
  const problems = verify(
    makeRepo({
      skillOverrides: {
        "dev-flow": {
          body: defaultSkillBody("dev-flow").replace(IMPLEMENT_SPEC_PONYTAIL_LAUNCH, shortLaunch),
        },
      },
    })
  );
  assert.ok(
    problems.some((problem) =>
      problem.includes("dev-flow/SKILL.md: implement-spec launch prompt omits ponytail phrase")
    )
  );
});

test("rejects implement-spec launch prompts that omit the fixed ponytail path", () => {
  const withoutFixedPath = IMPLEMENT_SPEC_PONYTAIL_LAUNCH.replace(
    "else /opt/ponytail/.claude/skills/ponytail/SKILL.md when that is a readable file, ",
    ""
  );
  assert.notEqual(withoutFixedPath, IMPLEMENT_SPEC_PONYTAIL_LAUNCH);
  for (const skill of ["dev-flow", "babysit-pr"]) {
    const problems = verify(
      makeRepo({
        skillOverrides: {
          [skill]: {
            body: defaultSkillBody(skill).replace(
              IMPLEMENT_SPEC_PONYTAIL_LAUNCH,
              withoutFixedPath
            ),
          },
        },
      })
    );
    assert.ok(
      problems.some(
        (problem) =>
          problem ===
          `skills/software-factory/${skill}/SKILL.md: implement-spec launch prompt omits ponytail phrase "/opt/ponytail/.claude/skills/ponytail/SKILL.md"`
      ),
      problems.join("\n")
    );
  }
});

test("rejects implement-spec launch prompts that omit the ponytail miss comment", () => {
  const withoutMissComment = IMPLEMENT_SPEC_PONYTAIL_LAUNCH.replace(
    / On a miss,[\s\S]*?keeps the ponytail line\./,
    ""
  );
  assert.notEqual(withoutMissComment, IMPLEMENT_SPEC_PONYTAIL_LAUNCH);
  for (const skill of ["dev-flow", "babysit-pr"]) {
    const problems = verify(
      makeRepo({
        skillOverrides: {
          [skill]: {
            body: defaultSkillBody(skill).replace(
              IMPLEMENT_SPEC_PONYTAIL_LAUNCH,
              withoutMissComment
            ),
          },
        },
      })
    );
    assert.ok(
      problems.some(
        (problem) =>
          problem ===
          `skills/software-factory/${skill}/SKILL.md: implement-spec launch prompt omits ponytail phrase "Ponytail was not loaded in <stage>"`
      ),
      problems.join("\n")
    );
  }
});

test("rejects untangle-with-spec that drops how to find and handle an open Untangle map", () => {
  const body = defaultSkillBody("untangle-with-spec").replace(
    "title starts with `Untangle map`",
    ""
  );
  const problems = verify(
    makeRepo({ skillOverrides: { "untangle-with-spec": { body } } })
  );
  assert.ok(
    problems.some((problem) =>
      problem.includes(
        'skills/software-factory/untangle-with-spec/SKILL.md: untangle-with-spec prose omits "title starts with `Untangle map`"'
      )
    )
  );
});

test("rejects untangle-with-spec that drops the Block spec link from the map checkbox line", () => {
  const body = defaultSkillBody("untangle-with-spec").replaceAll(
    "put its link in that Block's checkbox line",
    ""
  );
  const problems = verify(
    makeRepo({ skillOverrides: { "untangle-with-spec": { body } } })
  );
  assert.ok(
    problems.some((problem) =>
      problem.includes(
        `skills/software-factory/untangle-with-spec/SKILL.md: untangle-with-spec prose omits "put its link in that Block's checkbox line"`
      )
    )
  );
});

test("rejects untangle-with-spec that links the Block spec only on Fresh start", () => {
  const body = defaultSkillBody("untangle-with-spec").replace(
    "put its link in that Block's checkbox line",
    ""
  );
  const problems = verify(
    makeRepo({ skillOverrides: { "untangle-with-spec": { body } } })
  );
  assert.ok(
    problems.some((problem) =>
      problem.includes(
        "skills/software-factory/untangle-with-spec/SKILL.md: untangle-with-spec prose omits \"put its link in that Block's checkbox line\" on Fresh start or Continue"
      )
    )
  );
});

test("rejects a status place command that assigns SPEC before passing $SPEC", () => {
  const oldLine = 'SPEC=<spec> node "<skill-dir>/scripts/open-status-place.mjs" "$SPEC"';
  const problems = verify(
    makeRepo({
      skillOverrides: {
        "grill-with-spec": {
          body: `${defaultSkillBody("grill-with-spec")}\n\`\`\`bash\n${oldLine}\n\`\`\`\n`,
        },
      },
    })
  );
  assert.ok(
    problems.some((problem) =>
      problem.includes(
        'skills/software-factory/grill-with-spec/SKILL.md: status place command uses the SPEC=<spec> node ... "$SPEC" form'
      )
    )
  );
});

test("accepts the real pack's shortcut-debt prose in stage instructions", () => {
  const packDir = resolve(dirname(fileURLToPath(import.meta.url)), "../skills/software-factory");
  const problems = verify(packDir).filter((problem) => problem.includes("shortcut"));
  assert.deepEqual(problems, []);
});

test("accepts the real pack's reviewer-reuse prose (ADR-0024)", () => {
  const packDir = resolve(dirname(fileURLToPath(import.meta.url)), "../skills/software-factory");
  const problems = verify(packDir).filter(
    (problem) =>
      problem.includes("reviewer reuse") ||
      problem.includes("0024-reuse-one-reviewer-conversation-across-review-rounds.md")
  );
  assert.deepEqual(problems, []);
});

test("accepts the real pack's review-convergence prose (ADR-0024, spec #367)", () => {
  const packDir = resolve(dirname(fileURLToPath(import.meta.url)), "../skills/software-factory");
  const problems = verify(packDir).filter((problem) => problem.includes("review convergence"));
  assert.deepEqual(problems, []);
});

test("rejects code-review-loop that omits the delta and ledger convergence rule", () => {
  const problems = verify(
    makeRepo({
      skillOverrides: {
        "code-review-loop": {
          body: defaultSkillBody("code-review-loop").replace(
            /whole branch[\s\S]*?three consecutive rounds/,
            "ledger only"
          ),
        },
      },
    })
  );
  assert.ok(
    problems.some((problem) =>
      problem.includes("code-review-loop/SKILL.md: review convergence prose omits")
    )
  );
});

test("rejects dev-flow that omits ponytail stage prose", () => {
  const problems = verify(
    makeRepo({
      skillOverrides: {
        "dev-flow": {
          body: defaultSkillBody("dev-flow").replace(
            /^\*\*Ponytail\*\*:[\s\S]*?must not fail for that reason\.\s*/,
            ""
          ),
        },
      },
    })
  );
  assert.ok(
    problems.some((problem) =>
      problem.includes("dev-flow/SKILL.md: ponytail prose omits")
    )
  );
});

test("rejects dev-flow stage prose that omits the fixed ponytail path", () => {
  const body = defaultSkillBody("dev-flow").replace(
    "/opt/ponytail/.claude/skills/ponytail/SKILL.md",
    "/another/path/SKILL.md"
  );
  const problems = verify(makeRepo({ skillOverrides: { "dev-flow": { body } } }));
  assert.ok(
    problems.some(
      (problem) =>
        problem ===
        'skills/software-factory/dev-flow/SKILL.md: ponytail prose omits "/opt/ponytail/.claude/skills/ponytail/SKILL.md"'
    ),
    problems.join("\n")
  );
});

test("rejects dev-flow stage prose that omits the ponytail miss comment", () => {
  const body = defaultSkillBody("dev-flow").replace(
    /^\*\*Ponytail\*\*:[\s\S]*?keeps the ponytail line\./,
    "**Ponytail**: Read `PONYTAIL_SKILL_PATH` when it names a readable file, else `/opt/ponytail/.claude/skills/ponytail/SKILL.md` when that is a readable file, and follow that skill at level `full` for the whole stage. When neither is a readable file, continue without ponytail and say in the report that ponytail was not loaded; the stage must not fail for that reason."
  );
  const problems = verify(makeRepo({ skillOverrides: { "dev-flow": { body } } }));
  assert.ok(
    problems.some(
      (problem) =>
        problem ===
        'skills/software-factory/dev-flow/SKILL.md: ponytail prose omits "Ponytail was not loaded in <stage>"'
    ),
    problems.join("\n")
  );
});

test("rejects create-pr that does not report ponytail misses", () => {
  const missReport =
    " Read the spec issue comments for ponytail miss comments whose fixed first line is `Ponytail was not loaded in <stage>`; when one or more misses exist, name those stages in the body. With no miss comment, the body says nothing about ponytail.";
  const body = defaultSkillBody("create-pr").replace(missReport, "");
  assert.notEqual(body, defaultSkillBody("create-pr"));
  const problems = verify(makeRepo({ skillOverrides: { "create-pr": { body } } }));
  assert.ok(
    problems.some(
      (problem) =>
        problem ===
        'skills/software-factory/create-pr/SKILL.md: ponytail prose omits "Ponytail was not loaded in <stage>"'
    ),
    problems.join("\n")
  );
});

test("rejects create-pr that references the fixed ponytail path", () => {
  const body = defaultSkillBody("create-pr").replace(
    "This stage does not load ponytail.",
    "This stage does not load ponytail. Read /opt/ponytail/.claude/skills/ponytail/SKILL.md and follow ponytail."
  );
  assert.notEqual(body, defaultSkillBody("create-pr"));
  const problems = verify(makeRepo({ skillOverrides: { "create-pr": { body } } }));
  assert.ok(
    problems.some(
      (problem) =>
        problem ===
        "skills/software-factory/create-pr/SKILL.md: must not load ponytail (references /opt/ponytail/.claude/skills/ponytail/SKILL.md)"
    ),
    problems.join("\n")
  );
});

test("rejects create-pr that references PONYTAIL_SKILL_PATH", () => {
  const body = defaultSkillBody("create-pr").replace(
    "This stage does not load ponytail.",
    "This stage does not load ponytail. Read PONYTAIL_SKILL_PATH when it names a file."
  );
  assert.notEqual(body, defaultSkillBody("create-pr"));
  const problems = verify(makeRepo({ skillOverrides: { "create-pr": { body } } }));
  assert.ok(
    problems.some(
      (problem) =>
        problem ===
        "skills/software-factory/create-pr/SKILL.md: must not load ponytail (references PONYTAIL_SKILL_PATH)"
    ),
    problems.join("\n")
  );
});

test("rejects untangle-with-spec that references the fixed ponytail path", () => {
  const problems = verify(
    makeRepo({
      skillOverrides: {
        "untangle-with-spec": {
          body: defaultSkillBody("untangle-with-spec").replace(
            "**Ponytail**: Ponytail is not used in this stage.",
            "**Ponytail**: Read /opt/ponytail/.claude/skills/ponytail/SKILL.md and follow ponytail."
          ),
        },
      },
    })
  );
  assert.ok(
    problems.some(
      (problem) =>
        problem ===
        "skills/software-factory/untangle-with-spec/SKILL.md: must not load ponytail (references /opt/ponytail/.claude/skills/ponytail/SKILL.md)"
    ),
    problems.join("\n")
  );
});

test("rejects grill-with-spec that references PONYTAIL_SKILL_PATH", () => {
  const problems = verify(
    makeRepo({
      skillOverrides: {
        "grill-with-spec": {
          body: defaultSkillBody("grill-with-spec").replace(
            "**Ponytail**: Ponytail is not used in this stage.",
            "Read PONYTAIL_SKILL_PATH and follow ponytail."
          ),
        },
      },
    })
  );
  assert.ok(
    problems.some((problem) =>
      problem.includes(
        "grill-with-spec/SKILL.md: must not load ponytail (references PONYTAIL_SKILL_PATH)"
      )
    )
  );
});

test("rejects env-defaults that configures ponytail", () => {
  const problems = verify(
    makeRepo({
      defaultsText: `${DEFAULTS_SOURCE}\nexport const PONYTAIL_LEVEL = "full";\n`,
    })
  );
  assert.ok(
    problems.some((problem) =>
      problem.includes("env-defaults.mjs: must not configure ponytail")
    )
  );
});

test("attributes handoff commit sentences to ADR-0023 and the opening flow to ADR-0022", () => {
  const packDir = resolve(dirname(fileURLToPath(import.meta.url)), "../skills/software-factory");
  for (const name of ["grill-with-spec", "dev-flow", "code-review-loop", "create-pr", "babysit-pr"]) {
    const text = readFileSync(join(packDir, name, "SKILL.md"), "utf8");
    const block = text.slice(text.indexOf("## Handoff rules"));
    const bullets = block.split(/\n(?=- )/);
    const opening = bullets.find((bullet) => bullet.includes("- Opening the next stage:"));
    const commits = bullets.find((bullet) => bullet.includes("When the stage commits"));
    assert.ok(opening, `${name} states the opening flow`);
    assert.ok(commits, `${name} states the commit policy`);
    assert.notEqual(commits, opening, `${name} separates the commit policy from the opening flow`);
    assert.match(
      opening,
      /0022-the-running-conversation-starts-the-next-assistant\.md/,
      `${name} cites ADR-0022 on the opening flow`
    );
    assert.doesNotMatch(
      opening,
      /0023-a-factory-stage-commits-without-asking\.md/,
      `${name} does not cite ADR-0023 on the opening flow`
    );
    assert.match(
      commits,
      /0023-a-factory-stage-commits-without-asking\.md/,
      `${name} cites ADR-0023 on the commit policy`
    );
    assert.doesNotMatch(
      commits,
      /0022-the-running-conversation-starts-the-next-assistant\.md/,
      `${name} does not cite ADR-0022 on the commit policy`
    );
  }
});

test("every stage's opening-next-stage prose says the empty-order stop", () => {
  const packDir = resolve(dirname(fileURLToPath(import.meta.url)), "../skills/software-factory");
  for (const name of ["grill-with-spec", "dev-flow", "code-review-loop", "create-pr", "babysit-pr"]) {
    const text = readFileSync(join(packDir, name, "SKILL.md"), "utf8");
    const opening = /- Opening the next stage:[\s\S]*?(?=\n- [^\s]|\n## |\s*$)/.exec(text)?.[0] ?? "";
    const normalized = opening.replace(/\s+/g, " ");
    assert.match(
      normalized,
      /An order with no filled slot already fails before a program starts; that failure is said here too\./,
      `${name} says the empty-order stop in its opening-next-stage prose`
    );
  }
});

test("rejects a worktree agent-session listing for standalone id resolution", () => {
  const problems = verify(
    makeRepo({
      skillOverrides: {
        "dev-flow": {
          body: [
            defaultSkillBody("dev-flow"),
            "Standalone metadata (`GET /agent/sessions`, filtered by the worktree) is the source.",
          ].join("\n"),
        },
      },
    })
  );
  assert.ok(
    problems.some((problem) =>
      problem.includes("dev-flow/SKILL.md: running-conversation flow lists Kepler agent sessions filtered by the worktree")
    )
  );
});

test("rejects a fresh-spelling worktree conversation listing", () => {
  for (const sentence of [
    "Enumerate the conversations in this worktree through the multiplexer host CLI before launching the next stage.",
    "In this worktree, list the conversations before launching the next stage.",
    "The worktree conversations are listed by the multiplexer host before the next stage starts.",
  ]) {
    const problems = verify(
      makeRepo({
        skillOverrides: {
          "dev-flow": {
            body: [defaultSkillBody("dev-flow"), sentence].join("\n"),
          },
        },
      })
    );
    assert.ok(
      problems.some((problem) =>
        problem.includes("dev-flow/SKILL.md: running-conversation flow lists Kepler agent sessions filtered by the worktree")
      ),
      `${sentence}\n${problems.join("\n")}`
    );
  }
});

test("rejects the old jq shape that takes the first worktree session", () => {
  const problems = verify(
    makeRepo({
      skillOverrides: {
        "dev-flow": {
          body: [
            defaultSkillBody("dev-flow"),
            "```bash",
            "ids=$(curl -s \"$API/agent/sessions\" | jq -r --arg wt \"$WORKTREE\" '.[] | select(.worktreePath == $wt) | .id' | head -n1)",
            "```",
          ].join("\n"),
        },
      },
    })
  );
  assert.ok(
    problems.some((problem) =>
      problem.includes("dev-flow/SKILL.md: running-conversation flow takes the first agent session on the worktree")
    ),
    problems.join("\n")
  );
});

test("rejects taking the first listed conversation in a fresh spelling", () => {
  for (const sentence of [
    "Take the first listed conversation on the worktree as the next stage.",
    "Of the conversations in the folder, pick the earliest one as the next stage.",
    "Choose the earliest session returned by the multiplexer host.",
    "Use the first agent session on the worktree to continue.",
    "Take the first one of the listed conversations.",
    "Select the oldest conversation in the folder.",
  ]) {
    const problems = verify(
      makeRepo({
        skillOverrides: {
          "dev-flow": {
            body: [defaultSkillBody("dev-flow"), sentence].join("\n"),
          },
        },
      })
    );
    assert.ok(
      problems.some((problem) =>
        problem.includes("dev-flow/SKILL.md: running-conversation flow takes the first agent session on the worktree")
      ),
      `${sentence}\n${problems.join("\n")}`
    );
  }
});

test("rejects head -n1 tied to a conversation or worktree listing", () => {
  for (const sentence of [
    "List the conversations in the folder and pipe the result through `head -n1`.",
    "The worktree session list is cut to one row with `head -n1`.",
    "Use `head -n1` on the agent sessions returned for this worktree.",
  ]) {
    const problems = verify(
      makeRepo({
        skillOverrides: {
          "dev-flow": {
            body: [defaultSkillBody("dev-flow"), sentence].join("\n"),
          },
        },
      })
    );
    assert.ok(
      problems.some((problem) =>
        problem.includes("dev-flow/SKILL.md: running-conversation flow takes the first agent session on the worktree")
      ),
      `${sentence}\n${problems.join("\n")}`
    );
  }
});

test("rejects stopping because a neighbor has nothing attached", () => {
  for (const sentence of [
    "If a neighbor has nothing attached, stop instead of starting the next stage.",
    "If a neighboring conversation has no new piece of work attached, say so and stop.",
    "Stop when no neighbor has a piece of work attached.",
    "If another conversation has no piece of work attached, stop.",
    "When one of the other sessions has nothing attached, say so and stop instead of starting the next stage.",
    "Stop when a conversation in the folder has no work attached.",
    "If another place has no task attached, stop.",
    "When no session has a piece of work attached, stop.",
    "If one of them has nothing attached, stop.",
  ]) {
    const problems = verify(
      makeRepo({
        skillOverrides: {
          "dev-flow": {
            body: [defaultSkillBody("dev-flow"), sentence].join("\n"),
          },
        },
      })
    );
    assert.ok(
      problems.some((problem) =>
        problem.includes("dev-flow/SKILL.md: running-conversation flow stops because a neighbor has nothing attached")
      ),
      `${sentence}\n${problems.join("\n")}`
    );
  }
});

test("accepts prescriptive negation of the neighbor stop in every spelling", () => {
  for (const prescriptive of [
    "Do not stop because another conversation has no piece of work attached.",
    "Do not list the conversations in the folder, take the first of them, or stop because another conversation has nothing attached.",
  ]) {
    const problems = verify(
      makeRepo({
        skillOverrides: {
          "dev-flow": {
            body: [defaultSkillBody("dev-flow"), prescriptive].join("\n"),
          },
        },
      })
    );
    assert.deepEqual(problems, [], `${prescriptive}\n${problems.join("\n")}`);
  }
});

test("rejects a forbidden clause after an unrelated negation in the same sentence", () => {
  for (const sentence of [
    "The stage does not guess; it lists the conversations in the folder and takes the first of them.",
    "The stage does not guess, and it lists the conversations in the folder and takes the first of them.",
    "The stage does not guess but lists the conversations in the folder and takes the first of them.",
    "The stage does not guess, it lists the conversations in the folder and takes the first of them.",
  ]) {
    const problems = verify(
      makeRepo({
        skillOverrides: {
          "dev-flow": {
            body: [defaultSkillBody("dev-flow"), sentence].join("\n"),
          },
        },
      })
    );
    assert.ok(
      problems.some((problem) =>
        problem.includes("dev-flow/SKILL.md: running-conversation flow lists Kepler agent sessions filtered by the worktree")
      ),
      `${sentence}\n${problems.join("\n")}`
    );
    assert.ok(
      problems.some((problem) =>
        problem.includes("dev-flow/SKILL.md: running-conversation flow takes the first agent session on the worktree")
      ),
      `${sentence}\n${problems.join("\n")}`
    );
  }
});

test("rejects listing in a later clause after must not in an earlier clause", () => {
  const sentence =
    "The stage must not list conversations, but it lists the conversations in the folder anyway.";
  const problems = verify(
    makeRepo({
      skillOverrides: {
        "dev-flow": {
          body: [defaultSkillBody("dev-flow"), sentence].join("\n"),
        },
      },
    })
  );
  assert.ok(
    problems.some((problem) =>
      problem.includes(
        "dev-flow/SKILL.md: running-conversation flow lists Kepler agent sessions filtered by the worktree"
      )
    ),
    problems.join("\n")
  );
});

test("rejects listing when taking the first is forbidden in another conjunct", () => {
  const sentence =
    "It lists the conversations on the worktree and taking the first is forbidden.";
  const problems = verify(
    makeRepo({
      skillOverrides: {
        "dev-flow": {
          body: [defaultSkillBody("dev-flow"), sentence].join("\n"),
        },
      },
    })
  );
  assert.ok(
    problems.some((problem) =>
      problem.includes(
        "dev-flow/SKILL.md: running-conversation flow lists Kepler agent sessions filtered by the worktree"
      )
    ),
    problems.join("\n")
  );
});

test("accepts unrelated prose that mentions first or head -n1 without selecting a conversation", () => {
  for (const sentence of [
    "Read the first finding with `head -n1`.",
    "Read the first finding with `head -n1` and report it.",
    "The first stage opens a new conversation.",
    "The first stage opens a new conversation in whatever is hosting this one.",
    "Use the first approach to read the file.",
  ]) {
    const problems = verify(
      makeRepo({
        skillOverrides: {
          "dev-flow": {
            body: [defaultSkillBody("dev-flow"), sentence].join("\n"),
          },
        },
      })
    );
    assert.deepEqual(problems, [], `${sentence}\n${problems.join("\n")}`);
  }
});

test("rejects stopping instead of guessing after a worktree session lookup", () => {
  const problems = verify(
    makeRepo({
      skillOverrides: {
        "dev-flow": {
          body: [
            defaultSkillBody("dev-flow"),
            "A run that resolves no worktree session ids stops instead of guessing.",
          ].join("\n"),
        },
      },
    })
  );
  assert.ok(
    problems.some((problem) =>
      problem.includes("dev-flow/SKILL.md: running-conversation flow stops instead of guessing after a worktree session listing")
    ),
    problems.join("\n")
  );
});

test("accepts prescriptive negation of the forbidden running-conversation behaviors", () => {
  const prescriptive =
    "Do not enumerate the conversations on the worktree, pick the first session, or stop because a neighbor has no new piece of work attached.";
  const problems = verify(
    makeRepo({
      skillOverrides: {
        "dev-flow": {
          body: [defaultSkillBody("dev-flow"), prescriptive].join("\n"),
        },
      },
    })
  );
  assert.deepEqual(problems, []);
});

test("rejects a stage that omits committing on the branch it is already on", () => {
  const drifted = HANDOFF_RULES.replace(
    "  conversation is already on, and the stage does not stop to ask permission to\n  commit.",
    "  conversation is already on, and the stage waits until the person says so."
  );
  const problems = verify(
    makeRepo({
      skillOverrides: {
        "dev-flow": {
          body: drifted,
          omitHandoffRules: true,
        },
      },
    })
  );
  assert.ok(
    problems.some((problem) =>
      problem.includes("dev-flow/SKILL.md: running-conversation flow omits \"does not stop to ask permission to commit\"")
    ),
    problems.join("\n")
  );
});

test("rejects naming the new place as a session in the opening flow", () => {
  const drifted = RUNNING_CONVERSATION_OPENING.replace(
    "new conversation in",
    "new session in"
  );
  const problems = verify(
    makeRepo({
      skillOverrides: {
        "dev-flow": {
          body: `## Handoff rules\n\n${drifted}\n`,
          omitHandoffRules: true,
        },
      },
    })
  );
  assert.ok(
    problems.some((problem) =>
      problem.includes(
        "dev-flow/SKILL.md: running-conversation flow names the new place as a session, a terminal, or a tab"
      )
    )
  );
});

test("rejects fresh spellings that name the new conversation as a session, terminal, or tab", () => {
  for (const sentence of [
    "Start the next conversation in a terminal.",
    "The new place is a terminal.",
    "Name the new place a session.",
    "The new conversation is a tab.",
  ]) {
    const problems = verify(
      makeRepo({
        skillOverrides: {
          "dev-flow": {
            body: [defaultSkillBody("dev-flow"), sentence].join("\n"),
          },
        },
      })
    );
    assert.ok(
      problems.some((problem) =>
        problem.includes(
          "dev-flow/SKILL.md: running-conversation flow names the new place as a session, a terminal, or a tab"
        )
      ),
      `${sentence}\n${problems.join("\n")}`
    );
  }
});

test("rejects listing conversations without naming a worktree location", () => {
  const sentence = "List every conversation before the next stage starts.";
  const problems = verify(
    makeRepo({
      skillOverrides: {
        "dev-flow": {
          body: [defaultSkillBody("dev-flow"), sentence].join("\n"),
        },
      },
    })
  );
  assert.ok(
    problems.some((problem) =>
      problem.includes(
        "dev-flow/SKILL.md: running-conversation flow lists Kepler agent sessions filtered by the worktree"
      )
    ),
    problems.join("\n")
  );
});

test("rejects neighbor stops that use attachment or empty in fresh spellings", () => {
  for (const sentence of [
    "When a conversation has no attachment, stop.",
    "Stop when another conversation is empty.",
  ]) {
    const problems = verify(
      makeRepo({
        skillOverrides: {
          "dev-flow": {
            body: [defaultSkillBody("dev-flow"), sentence].join("\n"),
          },
        },
      })
    );
    assert.ok(
      problems.some((problem) =>
        problem.includes(
          "dev-flow/SKILL.md: running-conversation flow stops because a neighbor has nothing attached"
        )
      ),
      `${sentence}\n${problems.join("\n")}`
    );
  }
});

test("rejects naming the next stage as a session, terminal, or tab outside the opening flow", () => {
  for (const sentence of [
    "The implement-spec session owns the rest.",
    "Hand off to a fresh implement-spec session.",
    "The babysit-pr session owns the PR from there.",
    "Started at the end of the implement-spec session.",
    "Route to grill-with-spec, which opens the grilling session on the task.",
    "Open the next stage as a new session.",
    "The implementer names the new conversation as a terminal.",
  ]) {
    const problems = verify(
      makeRepo({
        skillOverrides: {
          "dev-flow": {
            body: [defaultSkillBody("dev-flow"), sentence].join("\n"),
          },
        },
      })
    );
    assert.ok(
      problems.some((problem) =>
        problem.includes("dev-flow/SKILL.md: running-conversation flow names the new place as a session, a terminal, or a tab")
      ),
      `${sentence}\n${problems.join("\n")}`
    );
  }
});

test("accepts wake and own-run prose that uses session and terminal words", () => {
  const body = [
    defaultSkillBody("dev-flow"),
    "The helper creates, on the task, a session on that Provider slot's Agent, labels it `chain #<spec>: grill-with-spec`, pins its model and effort, and sends the re-entry prompt — so a fresh grilling session lands `unread` on the maintainer's task.",
    "The re-entry prompt tells that session to read grill-with-spec/SKILL.md and follow the Re-entry section.",
    "It runs headless as a session on the Agent of the Provider slot it launches with — the first filled slot — launched by the pack helper into a visible place the multiplexer host opens from the shared worktree; if an early failure steps to a later filled slot, it runs as that slot's Agent.",
    "Run this stage interactively in a place the multiplexer host opens — rich input and output are the point.",
    "Sub-agents run headless inside their stage's terminal, on the Agent of the slot their stage launched with and carrying that slot's pin — one terminal per stage, none per sub-agent.",
  ].join("\n");
  assert.deepEqual(
    verify(makeRepo({ skillOverrides: { "dev-flow": { body } } })),
    []
  );
});


test("rejects a missing babysit-pr chain skill", () => {
  const problems = verify(makeRepo({ omitSkill: "babysit-pr" }));
  assert.ok(
    problems.some((problem) =>
      problem.includes("skills/software-factory/babysit-pr/SKILL.md: missing")
    )
  );
});

test("rejects a babysit-pr frontmatter pin that diverges from env-defaults", () => {
  const wrong = "opencode-go/gpt-9";
  const expected = defaultPin("BABYSIT_PR").model;
  const problems = verify(makeRepo({ skillOverrides: { "babysit-pr": { model: wrong } } }));
  assert.ok(
    problems.some((problem) =>
      problem.includes(
        `skills/software-factory/babysit-pr/SKILL.md: model pin "${wrong}" does not match skills/software-factory/scripts/env-defaults.mjs DEFAULTS.stages.BABYSIT_PR.model "${expected}"`
      )
    )
  );
});

test("rejects an ADR-0006 that drops the babysit-pr pin row", () => {
  const rows = adrPinRows().split("\n");
  const withoutBabysit = rows.filter((row) => !row.includes(" - babysit-pr ")).join("\n");
  assert.notEqual(withoutBabysit, adrPinRows(), "the fixture must remove the babysit-pr row");
  const problems = verify(makeRepo({ adrText: adr.replace(adrPinRows(), withoutBabysit) }));
  assert.ok(
    problems.some((problem) =>
      problem.includes(
        "docs/adr/0006-chain-skills-cross-model-handoffs.md: missing the documented babysit-pr pin row for skills/software-factory/scripts/env-defaults.mjs DEFAULTS.stages.BABYSIT_PR"
      )
    )
  );
});

test("packages pr-status.mjs only with babysit-pr", () => {
  const pack = makeRepo();
  assert.equal(existsSync(join(pack, "babysit-pr/scripts/pr-status.mjs")), true);
  for (const name of ["grill-with-spec", "dev-flow", "code-review-loop", "create-pr"]) {
    assert.equal(existsSync(join(pack, name, "scripts/pr-status.mjs")), false);
  }
  assert.deepEqual(verify(pack), []);
});

test("rejects a babysit-pr missing its packaged pr-status helper", () => {
  const pack = makeRepo();
  rmSync(join(pack, "babysit-pr/scripts/pr-status.mjs"));
  assert.ok(
    verify(pack).some((problem) =>
      problem.includes("babysit-pr/scripts/pr-status.mjs: missing packaged helper")
    )
  );
});

test("rejects a babysit-pr packaged pr-status helper that drifts", () => {
  const pack = makeRepo();
  writeFileSync(join(pack, "babysit-pr/scripts/pr-status.mjs"), "export const helper = true;\n");
  assert.ok(
    verify(pack).some((problem) =>
      problem.includes("babysit-pr/scripts/pr-status.mjs: differs from the shared helper source")
    )
  );
});

test("rejects a babysit-pr whose decision-forcing route does not reference the grill-session helper", () => {
  const problems = verify(
    makeRepo({
      skillOverrides: {
        "babysit-pr": {
          body: "The decision-forcing route prints a pause and waits.\n",
        },
      },
    })
  );
  assert.ok(
    problems.some((problem) =>
      problem.includes(
        "skills/software-factory/babysit-pr/SKILL.md: decision-forcing route does not reference skills/software-factory/scripts/open-grill-session.mjs"
      )
    )
  );
});

test("rejects a babysit-pr missing its closing Handoff rules block", () => {
  const problems = verify(makeRepo({ omitHandoffRules: "babysit-pr" }));
  assert.ok(
    problems.some((problem) =>
      problem.includes(
        'skills/software-factory/babysit-pr/SKILL.md: missing the closing "## Handoff rules" block'
      )
    )
  );
});


test("rejects create-pr still carrying a terminal-stage phrase", () => {
  const problems = verify(
    makeRepo({
      skillOverrides: {
        "create-pr": {
          body: `${defaultSkillBody("create-pr")}\nThe chain ends here.\n`,
        },
      },
    })
  );
  assert.ok(
    problems.some((problem) =>
      problem.includes(
        'skills/software-factory/create-pr/SKILL.md: still carries the terminal-stage phrase "The chain ends here"'
      )
    )
  );
});

test("rejects create-pr whose Handoff does not launch babysit-pr through the helper", () => {
  const problems = verify(
    makeRepo({
      skillOverrides: {
        "create-pr": { body: "Ship the PR and stop.\n" },
      },
    })
  );
  assert.ok(
    problems.some((problem) =>
      problem.includes(
        "skills/software-factory/create-pr/SKILL.md: Handoff does not launch babysit-pr through skills/software-factory/scripts/launch-stage.mjs"
      )
    )
  );
});

test("rejects create-pr missing its packaged launch helper", () => {
  const pack = makeRepo();
  rmSync(join(pack, "create-pr/scripts/launch-stage.mjs"));
  assert.ok(
    verify(pack).some((problem) =>
      problem.includes("create-pr/scripts/launch-stage.mjs: missing packaged helper")
    )
  );
});

test("rejects create-pr missing its packaged shortcut-debt helper", () => {
  const pack = makeRepo();
  rmSync(join(pack, "create-pr/scripts/shortcut-debt.mjs"));
  assert.ok(
    verify(pack).some((problem) =>
      problem.includes("create-pr/scripts/shortcut-debt.mjs: missing packaged helper")
    )
  );
});

function createPrSkillBodyFromFile(text) {
  return text.replace(/^---[\s\S]*?---\n\n# create-pr\n\n/, "");
}

test("accepts the real pack's create-pr finish paths apply the body file", () => {
  const packDir = resolve(dirname(fileURLToPath(import.meta.url)), "../skills/software-factory");
  const problems = verify(packDir).filter(
    (problem) =>
      problem.includes("skills/software-factory/create-pr/SKILL.md:") &&
      (problem.includes("finish path") ||
        problem.includes("If step 4 wrote a body") ||
        problem.includes("description finish path"))
  );
  assert.deepEqual(problems, []);
});

test("rejects create-pr draft finish path that omits body-file edit", () => {
  const packDir = resolve(dirname(fileURLToPath(import.meta.url)), "../skills/software-factory");
  let text = readFileSync(join(packDir, "create-pr", "SKILL.md"), "utf8");
  text = text.replace(
    /- \*\*Draft\*\* —[\s\S]*?(?=\n   - \*\*Ready\*\*)/,
    "- **Draft** — the open result is a draft. Mark it ready:\n     `gh pr ready <number>`.\n"
  );
  const problems = verify(
    makeRepo({
      skillOverrides: {
        "create-pr": {
          description: /^description: "([^"]*)"/m.exec(text)?.[1] ?? "",
          body: createPrSkillBodyFromFile(text),
        },
      },
    })
  );
  assert.ok(
    problems.some((problem) =>
      problem.includes(
        "skills/software-factory/create-pr/SKILL.md: draft finish path omits gh pr edit <number> --body-file <path>"
      )
    )
  );
});

test("rejects create-pr ready finish path that may skip applying the body", () => {
  const packDir = resolve(dirname(fileURLToPath(import.meta.url)), "../skills/software-factory");
  let text = readFileSync(join(packDir, "create-pr", "SKILL.md"), "utf8");
  text = text.replace(
    /- \*\*Ready\*\* —[\s\S]*?(?=\n   - \*\*No PR\*\*)/,
    "- **Ready** — the open result is ready. If step 4 wrote a body, apply it to\n     that PR with `gh pr edit <number> --body-file <path>`, and never create a\n     second one.\n"
  );
  const problems = verify(
    makeRepo({
      skillOverrides: {
        "create-pr": {
          description: /^description: "([^"]*)"/m.exec(text)?.[1] ?? "",
          body: createPrSkillBodyFromFile(text),
        },
      },
    })
  );
  assert.ok(
    problems.some((problem) =>
      problem.includes(
        'skills/software-factory/create-pr/SKILL.md: ready finish path may skip applying the written body ("If step 4 wrote a body")'
      )
    )
  );
});

test("rejects create-pr missing the handoff-step call", () => {
  const problems = verifyAgentSteps(
    makeRepo({
      skillOverrides: {
        "create-pr": {
          body: [
            "```bash",
            `node "<skill-dir>/scripts/launch-stage.mjs" babysit-pr <spec> 'Run the babysit-pr skill: read babysit-pr/SKILL.md and follow it.'`,
            "```",
            "",
          ].join("\n"),
        },
      },
    })
  );
  assert.ok(
    problems.some((problem) =>
      problem.includes("skills/software-factory/create-pr/SKILL.md: does not call the Skill tool for handoff-step")
    )
  );
});

test("rejects create-pr whose launch prompt does not read babysit-pr's SKILL.md", () => {
  const problems = verifyAgentSteps(
    makeRepo({
      skillOverrides: {
        "create-pr": {
          body: [
            "Call the Skill tool for `handoff-step`.",
            "",
            "```bash",
            'node "<skill-dir>/scripts/launch-stage.mjs" babysit-pr <spec> \'Run it.\'',
            "```",
            "",
          ].join("\n"),
        },
      },
    })
  );
  assert.ok(
    problems.some((problem) =>
      problem.includes("skills/software-factory/create-pr/SKILL.md: launch prompt does not read babysit-pr/SKILL.md")
    )
  );
});

test("rejects a babysit-pr missing the handoff-step call", () => {
  const body = defaultSkillBody("babysit-pr").replace(
    "Call the Skill tool for `handoff-step` before launching a stage.\n",
    ""
  );
  const problems = verifyAgentSteps(makeRepo({ skillOverrides: { "babysit-pr": { body } } }));
  assert.ok(
    problems.some((problem) =>
      problem.includes("skills/software-factory/babysit-pr/SKILL.md: does not call the Skill tool for handoff-step")
    )
  );
});

test("rejects a babysit-pr whose launch prompt drops a stage SKILL.md read even when prose survives", () => {
  const reads = ["implement-spec/SKILL.md", "code-review-loop/SKILL.md", "dev-flow/SKILL.md"];
  const stages = ["implement-spec", "code-review-loop", "dev-flow"];
  for (const missing of reads) {
    const fences = stages.map((stage) => {
      const read = `${stage}/SKILL.md`;
      const prompt =
        read === missing
          ? `Run the ${stage} skill.`
          : `Run the ${stage} skill: read ${read} and follow it.`;
      return [
        "```bash",
        `node "<skill-dir>/scripts/launch-stage.mjs" ${stage} <spec> '${prompt}'`,
        "```",
        "",
      ].join("\n");
    });
    const body = [
      "Call the Skill tool for `handoff-step`.",
      `Prose still mentions ${reads.join(", ")}.`,
      "",
      ...fences,
    ].join("\n");
    const problems = verifyAgentSteps(makeRepo({ skillOverrides: { "babysit-pr": { body } } }));
    const readProblems = problems.filter((problem) => problem.includes("launch prompt does not read"));
    assert.deepEqual(
      readProblems,
      [`skills/software-factory/babysit-pr/SKILL.md: launch prompt does not read ${missing}`],
      `${missing} was not reported alone`
    );
  }
});

test("rejects a multiplexer name in a helper outside its multiplexer host module", () => {
  const problems = verify(
    makeRepo({ helperText: `${helper}\nexport const hostName = "tmux";\n` })
  );
  assert.ok(
    problems.some(
      (problem) =>
        problem.includes("skills/software-factory/scripts/launch-stage.mjs: names a multiplexer host") &&
        problem.includes("tmux")
    ),
    problems.join("\n")
  );
});

test("rejects a multiplexer name in a stage skill", () => {
  const problems = verify(
    makeRepo({
      skillOverrides: {
        "dev-flow": {
          body: [defaultSkillBody("dev-flow"), "The stage can also run under Kepler."].join("\n"),
        },
      },
    })
  );
  assert.ok(
    problems.some(
      (problem) =>
        problem.includes("skills/software-factory/dev-flow/SKILL.md: names a multiplexer host") &&
        problem.includes("Kepler")
    ),
    problems.join("\n")
  );
});

test("rejects the no-multiplexer host module filename in a stage skill", () => {
  const problems = verify(
    makeRepo({
      skillOverrides: {
        "dev-flow": {
          body: [
            defaultSkillBody("dev-flow"),
            "The `host-none.mjs` module still starts a new conversation each launch.",
          ].join("\n"),
        },
      },
    })
  );
  assert.ok(
    problems.some(
      (problem) =>
        problem.includes(
          'skills/software-factory/dev-flow/SKILL.md: names the no-multiplexer host module ("host-none.mjs")'
        )
    ),
    problems.join("\n")
  );
});

test("rejects the no-multiplexer host module filename in a helper outside its module and registry", () => {
  const problems = verify(
    makeRepo({ helperText: `${helper}\nexport const noneModule = "host-none.mjs";\n` })
  );
  assert.ok(
    problems.some(
      (problem) =>
        problem.includes(
          'skills/software-factory/scripts/launch-stage.mjs: names the no-multiplexer host module ("host-none.mjs")'
        )
    ),
    problems.join("\n")
  );
});

test("allows the no-multiplexer host module filename in its module, the registry, the guide and the tests", () => {
  const pack = makeRepo({
    guideText: `${environmentGuideText()}\nThe \`host-none.mjs\` module is the no-multiplexer host.\n`,
    hostModules: {
      "host-none.mjs": "// host-none.mjs — the no-multiplexer host\nexport const host = {};\n",
    },
  });
  writeFileSync(join(pack, "scripts", "host-none.test.mjs"), '// host-none.mjs\n');
  assert.deepEqual(verify(pack), []);
});

test("allows the bare word none in a stage skill without treating it as a multiplexer host name", () => {
  const problems = verify(
    makeRepo({
      skillOverrides: {
        "dev-flow": {
          body: [
            defaultSkillBody("dev-flow"),
            "One terminal per stage, none per sub-agent.",
          ].join("\n"),
        },
      },
    })
  );
  assert.deepEqual(problems, []);
});

test("scans a multiplexer host name added by one registry import without editing a verifier list", () => {
  const registryText = `${REGISTRY_SOURCE}\nimport { host as extraHost } from "./host-extra.mjs";\n`;
  const problems = verify(
    makeRepo({
      registryText,
      helperText: `${helper}\nexport const hostName = "extra";\n`,
    })
  );
  assert.ok(
    problems.some(
      (problem) =>
        problem.includes("skills/software-factory/scripts/launch-stage.mjs: names a multiplexer host") &&
        problem.includes("extra")
    ),
    problems.join("\n")
  );
});

test("detects a registry-added multiplexer host imported with a default and named bindings", () => {
  const registryText = `${REGISTRY_SOURCE}\nimport extraDefault, { host as extraHost } from "./host-extra.mjs";\n`;
  const problems = verify(
    makeRepo({
      registryText,
      helperText: `${helper}\nexport const hostName = "extra";\n`,
    })
  );
  assert.ok(
    problems.some(
      (problem) =>
        problem.includes("skills/software-factory/scripts/launch-stage.mjs: names a multiplexer host") &&
        problem.includes("extra")
    ),
    problems.join("\n")
  );
});

test("derives a multiplexer host name from its registry import filename, not multiplexer host module source", () => {
  const registryText = `${REGISTRY_SOURCE}\nimport { host as extraHost } from "./host-extra.mjs";\n`;
  for (const { decoy, decoyName } of [
    { decoy: '// name: "commentExtra"', decoyName: "commentExtra" },
    { decoy: 'export const other = { name: "objectExtra" };', decoyName: "objectExtra" },
  ]) {
    const hostModules = {
      "host-extra.mjs": `${decoy}\nimport { id } from "./extra-ids.mjs";\nexport const host = { name: "extra", id };\n`,
      "extra-ids.mjs": "export const id = 1;\n",
    };
    const problems = verify(
      makeRepo({
        registryText,
        hostModules,
        helperText: `${helper}\nexport const decoy = "${decoyName}";\n`,
      })
    );
    assert.deepEqual(problems, [], decoyName);
  }
});

test("checks a registry-added multiplexer host module is packaged in every stage skill", () => {
  const registryText = `${REGISTRY_SOURCE}\nimport { host as extraHost } from "./host-extra.mjs";\n`;
  const pack = makeRepo({ registryText });
  rmSync(join(pack, "dev-flow/scripts/host-extra.mjs"), { force: true });
  assert.ok(
    verify(pack).includes("skills/software-factory/dev-flow/scripts/host-extra.mjs: missing packaged helper")
  );
});

test("size-checks a multiplexer host module added by one registry import without editing a verifier list", () => {
  const registryText = `${REGISTRY_SOURCE}\nimport { host as extraHost } from "./host-extra.mjs";\n`;
  const pack = makeRepo({ registryText });
  writeFileSync(join(pack, "scripts", "host-extra.mjs"), "export const extra = 1;\n".repeat(501));
  assert.ok(
    verify(pack).includes(
      "skills/software-factory/scripts/host-extra.mjs: 501 lines of logic exceeds ADR-0002's 500"
    )
  );
});

test("packages and size-checks a registry-added multiplexer host's support module", () => {
  const registryText = `${REGISTRY_SOURCE}\nimport { host as extraHost } from "./host-extra.mjs";\n`;
  const hostModules = {
    "host-extra.mjs": 'import { id } from "./extra-ids.mjs";\nexport const host = { name: "extra", id };\n',
    "extra-ids.mjs": "export const id = 1;\n",
  };
  const pack = makeRepo({ registryText, hostModules });
  assert.deepEqual(verify(pack), []);
  rmSync(join(pack, "dev-flow/scripts/extra-ids.mjs"), { force: true });
  assert.ok(
    verify(pack).includes("skills/software-factory/dev-flow/scripts/extra-ids.mjs: missing packaged helper")
  );
  const sizePack = makeRepo({ registryText, hostModules });
  writeFileSync(join(sizePack, "scripts", "extra-ids.mjs"), "export const id = 1;\n".repeat(501));
  assert.ok(
    verify(sizePack).includes(
      "skills/software-factory/scripts/extra-ids.mjs: 501 lines of logic exceeds ADR-0002's 500"
    )
  );
});

test("rejects a multiplexer name in the pack README or GLOSSARY", () => {
  const readmeProblems = verify(
    makeRepo({ packReadmeText: `${packReadme}\nThe helper uses hc.\n` })
  );
  assert.ok(
    readmeProblems.some((problem) =>
      problem.includes("skills/software-factory/README.md: names a multiplexer host")
    ),
    readmeProblems.join("\n")
  );
  const glossaryProblems = verify(
    makeRepo({ glossaryText: "# Glossary\n\nThe wake opens on Kepler.\n" })
  );
  assert.ok(
    glossaryProblems.some((problem) =>
      problem.includes("GLOSSARY.md: names a multiplexer host")
    ),
    glossaryProblems.join("\n")
  );
});

test("rejects a stage skill missing the Where you run section", () => {
  const problems = verify(
    makeRepo({ skillOverrides: { "dev-flow": { omitWhereYouRun: true } } })
  );
  assert.ok(
    problems.some((problem) =>
      problem.includes('skills/software-factory/dev-flow/SKILL.md: missing the "## Where you run" section')
    ),
    problems.join("\n")
  );
});

test("rejects a Where you run section that drifts between stages", () => {
  const problems = verify(
    makeRepo({
      skillOverrides: {
        "dev-flow": { whereYouRun: `${WHERE_YOU_RUN_SECTION}\n\nExtra stage sentence.` },
      },
    })
  );
  assert.ok(
    problems.some((problem) => problem.includes('"## Where you run" section differs from')),
    problems.join("\n")
  );
});

test("rejects a Where you run section that does not point to the preflight", () => {
  const problems = verify(
    makeRepo({
      skillOverrides: {
        "dev-flow": {
          whereYouRun: WHERE_YOU_RUN_SECTION.replace("preflight.mjs", "check.mjs"),
        },
      },
    })
  );
  assert.ok(
    problems.some((problem) =>
      problem.includes('"## Where you run" section omits "preflight.mjs"')
    ),
    problems.join("\n")
  );
});

test("rejects a missing environment guide", () => {
  const problems = verify(makeRepo({ omitGuide: true }));
  assert.ok(
    problems.some((problem) =>
      problem.includes("skills/software-factory/docs/environments.md: missing")
    ),
    problems.join("\n")
  );
});

test("rejects an environment guide that omits an environment section or its parts", () => {
  const problems = verify(
    makeRepo({ guideText: environmentGuideText().replace("## Kepler\n", "## Other\n") })
  );
  assert.ok(
    problems.some((problem) =>
      problem.includes(
        'skills/software-factory/docs/environments.md: environment guide omits the "Kepler" section'
      )
    ),
    problems.join("\n")
  );
  const partProblems = verify(
    makeRepo({
      guideText: environmentGuideText().replace(
        "## tmux only\n\n### Starting the chain\n",
        "## tmux only\n\n"
      ),
    })
  );
  assert.ok(
    partProblems.some((problem) =>
      problem.includes(
        'skills/software-factory/docs/environments.md: "tmux only" section omits "### Starting the chain"'
      )
    ),
    partProblems.join("\n")
  );
});

test("rejects an environment guide that omits the packs, variables or ephemeral-container statement", () => {
  const base = environmentGuideText();
  const missingInstall = verify(
    makeRepo({
      guideText: base.replace(
        "npx skills@latest add caldoai/skills -g -a <agent> -s '*' -y\n",
        ""
      ),
    })
  );
  assert.ok(
    missingInstall.some((problem) =>
      problem.includes("environment guide omits the install command")
    ),
    missingInstall.join("\n")
  );
  const missingVars = verify(
    makeRepo({ guideText: base.replaceAll("DEV_ENV_MODEL_<STAGE>", "STAGE_MODEL") })
  );
  assert.ok(
    missingVars.some((problem) =>
      problem.includes('environment guide omits "DEV_ENV_MODEL_<STAGE>"')
    ),
    missingVars.join("\n")
  );
  const missingContainer = verify(
    makeRepo({ guideText: base.replace("ephemeral container", "short-lived box") })
  );
  assert.ok(
    missingContainer.some((problem) =>
      problem.includes("environment guide omits the ephemeral-container statement")
    ),
    missingContainer.join("\n")
  );
});

test("rejects an environment guide whose permissions table or Claude Code settings drift from permissions.mjs", () => {
  const base = environmentGuideText();
  const tableDrift = verify(
    makeRepo({
      guideText: base.replace(renderPermissionsTable(), renderPermissionsTable().replace("GRILL", "GRILL-CHANGED")),
    })
  );
  assert.ok(
    tableDrift.some((problem) =>
      problem.includes("environment guide permissions table does not match renderPermissionsTable()")
    ),
    tableDrift.join("\n")
  );
  const settingsDrift = verify(
    makeRepo({
      guideText: base.replace(
        renderClaudeCodeSettings(),
        renderClaudeCodeSettings().replace('"Bash(gh pr merge:*)"', '"Bash(gh pr merge:*)" , "Bash(rm:*)"')
      ),
    })
  );
  assert.ok(
    settingsDrift.some((problem) =>
      problem.includes(
        "environment guide Claude Code settings block does not match renderClaudeCodeSettings()"
      )
    ),
    settingsDrift.join("\n")
  );
});

test("the CLI reports the real pack as OK", () => {
  const script = fileURLToPath(new URL("./verify-software-factory.mjs", import.meta.url));
  const result = spawnSync(process.execPath, [script], { encoding: "utf8" });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.ok(result.stdout.includes("[OK  ] software-factory pack contract holds"));
});

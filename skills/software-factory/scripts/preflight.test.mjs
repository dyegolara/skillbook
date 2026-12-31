import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { AGENT_COMMANDS } from "./agent-commands.mjs";
import { DEFAULTS } from "./env-defaults.mjs";
import { host as noneHost } from "./host-none.mjs";
import { launchStage } from "./launch-stage.mjs";
import { CHAIN_PACKS, SKILLS_INSTALL_FLAGS, STAGE_LABELS } from "./preflight.mjs";
import {
  CLAUDE_CODE_DENY,
  STAGE_PERMISSIONS,
  claudeCodeSettings,
  renderClaudeCodeSettings,
  renderPermissionsTable,
} from "./permissions.mjs";
import { isolateEnv, ownTempRoot } from "../harness/isolated_env.mjs";

ownTempRoot();

const SCRIPTS_DIR = dirname(fileURLToPath(import.meta.url));
const PREFLIGHT = join(SCRIPTS_DIR, "preflight.mjs");
const STAGE_SKILLS = [
  "grill-with-spec",
  "untangle-with-spec",
  "dev-flow",
  "code-review-loop",
  "create-pr",
  "babysit-pr",
];

function writeExecutable(path, body) {
  writeFileSync(path, body);
  chmodSync(path, 0o755);
}

function writeSkill(home, location, name) {
  const dir = join(home, `.${location}`, "skills", name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "SKILL.md"), `# ${name}\n`);
}

function writeFakeAgent(bin, binary, logPath) {
  writeExecutable(
    join(bin, binary),
    `#!/bin/sh\nprintf '%s %s\\n' "$0" "$*" >> '${logPath}'\nexit 0\n`
  );
}

function writeFakeGh(bin, logPath, mode = "ok") {
  const log = `printf '%s|%s\\n' "$PWD" "$*" >> '${logPath}'\n`;
  if (mode === "fail") {
    writeExecutable(
      join(bin, "gh"),
      `#!/bin/sh\n${log}printf '%s\\n' 'not logged in' >&2\nexit 1\n`
    );
    return;
  }
  if (mode === "unusable") {
    writeExecutable(join(bin, "gh"), `#!/bin/sh\n${log}printf '%s\\n' 'not json'\nexit 0\n`);
    return;
  }
  writeExecutable(
    join(bin, "gh"),
    `#!/bin/sh\n${log}if [ "$*" != "issue list --state open --limit 1 --json number,state,title,parent" ]; then\n  printf '%s\\n' "unexpected arguments: $*" >&2\n  exit 2\nfi\nprintf '%s\\n' '[]'\nexit 0\n`
  );
}

function writeFakeTmux(bin, logPath) {
  writeExecutable(
    join(bin, "tmux"),
    `#!/bin/sh\nprintf '%s\\n' "$*" >> '${logPath}'\nif [ "$1" = "-V" ]; then\n  printf '%s\\n' 'tmux 3.3a'\n  exit 0\nfi\nexit 0\n`
  );
}

function makeFixture(t, { gh = "ok", omitBinary = null } = {}) {
  const root = mkdtempSync(join(tmpdir(), "preflight-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const home = join(root, "home");
  const worktree = join(root, "worktree");
  const bin = join(root, "bin");
  for (const dir of [home, worktree, bin]) mkdirSync(dir, { recursive: true });
  const agentLog = join(root, "agent.log");
  const ghLog = join(root, "gh.log");
  const tmuxLog = join(root, "tmux.log");

  for (const pack of CHAIN_PACKS) {
    const location = pack.id === "mattpocock" ? "agents" : "claude";
    for (const skill of pack.skills) writeSkill(home, location, skill);
  }
  for (const row of Object.values(AGENT_COMMANDS)) {
    if (row.binary !== omitBinary) writeFakeAgent(bin, row.binary, agentLog);
  }
  if (gh !== "missing") writeFakeGh(bin, ghLog, gh);

  const env = {
    ...isolateEnv({ PATH: bin }, home),
    DEV_ENV_PROVIDER: "opencode-go",
    DEV_ENV_MODEL_DEV_FLOW: "opencode-go/glm-5.3",
    DEV_ENV_EFFORT_DEV_FLOW: "max",
    SKILLBOOK_HOST: "none",
  };
  return {
    root,
    home,
    worktree,
    bin,
    env,
    agentLog,
    ghLog,
    tmuxLog,
    preflight: PREFLIGHT,
  };
}

function runPreflightCli(fx, { args = [], env = {}, cwd, preflight = fx.preflight } = {}) {
  const childEnv = { ...fx.env, ...env };
  for (const [key, value] of Object.entries(childEnv)) {
    if (value === undefined) delete childEnv[key];
  }
  return spawnSync(process.execPath, [preflight, ...args], {
    cwd: cwd ?? fx.worktree,
    env: childEnv,
    encoding: "utf8",
  });
}

function parseMissing(stdout) {
  const lines = stdout.split("\n");
  const index = lines.findIndex((line) => line.startsWith("-- missing:"));
  if (index === -1) return null;
  if (lines[index] === "-- missing: none") return [];
  return lines
    .slice(index + 1)
    .filter((line) => line.startsWith("- "))
    .map((line) => line.slice(2));
}

function assertNoAgentExecuted(fx) {
  assert.equal(existsSync(fx.agentLog), false, "no Agent binary was executed");
}

test("a prepared environment passes preflight and prints every section", () => {
  const fx = makeFixture(test);
  const ran = runPreflightCli(fx, { args: ["450"] });
  assert.equal(ran.status, 0, ran.stdout + ran.stderr);
  assert.deepEqual(parseMissing(ran.stdout), []);
  const out = ran.stdout;
  assert.match(out, /^== software-factory preflight ==/);
  assert.match(
    out,
    /-- multiplexer host:\nmultiplexer host: none\nreason: forced by SKILLBOOK_HOST=none/
  );
  assert.match(out, /reach: No multiplexer hosts this conversation.*\.scratch\/software-factory\/stage-logs/);
  assert.match(out, /resume command/);
  assert.match(out, /operate: Run launch, status, grill and wake helpers/);
  for (const stage of Object.keys(DEFAULTS.stages)) {
    assert.ok(out.includes(`${stage} (`), `stage ${stage} is listed`);
  }
  assert.match(out, /provider=opencode-go agent=opencode binary=.*opencode/);
  assert.match(out, /model: DEV_ENV_MODEL_DEV_FLOW=opencode-go\/glm-5\.3/);
  assert.match(out, /effort: DEV_ENV_EFFORT_DEV_FLOW=max/);
  for (const pack of CHAIN_PACKS) {
    assert.ok(out.includes(pack.source), `pack ${pack.source} is printed`);
    assert.ok(out.includes(pack.installCommand), "the install command is printed");
    assert.ok(pack.installCommand.includes(SKILLS_INSTALL_FLAGS));
  }
  assert.match(out, /-- chain files:\nfolder: .*\.scratch\/software-factory\nwritable: yes/);
  assert.match(
    out,
    /gh: working — gh issue list --state open --limit 1 --json number,state,title,parent returned 0 issue\(s\)/
  );
  assert.ok(out.includes(renderPermissionsTable()));
  assert.ok(out.includes(renderClaudeCodeSettings()));
  assert.match(out, /Claude Code only/);
  assert.equal(existsSync(join(fx.worktree, ".scratch")), false, "the writable probe cleans up");
  assertNoAgentExecuted(fx);
  assert.equal(
    readFileSync(fx.ghLog, "utf8").trim(),
    `${realpathSync(fx.worktree)}|issue list --state open --limit 1 --json number,state,title,parent`,
    "gh runs the read-only issue list command from the worktree"
  );
});

test("missing Provider order is reported first and launch still hard-errors naming the variable", async () => {
  const fx = makeFixture(test);
  const ran = runPreflightCli(fx, { env: { DEV_ENV_PROVIDER: undefined } });
  assert.equal(ran.status, 1);
  const missing = parseMissing(ran.stdout);
  assert.ok(missing.length >= Object.keys(DEFAULTS.stages).length);
  assert.match(missing[0], /no provider slot is filled for GRILL/);
  assert.match(missing[0], /DEV_ENV_PROVIDER/);
  for (const stage of Object.keys(DEFAULTS.stages)) {
    assert.ok(
      missing.some((entry) => entry.includes(stage) && entry.includes("DEV_ENV_PROVIDER")),
      `missing entry names ${stage} and DEV_ENV_PROVIDER`
    );
  }
  assertNoAgentExecuted(fx);

  await assert.rejects(
    () =>
      launchStage({
        stage: "dev-flow",
        spec: "450",
        pointers: "pointers",
        flags: [],
        deps: { env: {}, host: noneHost, worktreePath: fx.worktree },
      }),
    (error) => {
      assert.match(error.message, /DEV_ENV_PROVIDER/);
      assert.match(error.message, /DEV_ENV_PROVIDER_FALLBACK_1/);
      return true;
    }
  );
});

test("invalid providers and unsafe effort values are reported as missing, not crashes", () => {
  const invalid = makeFixture(test);
  const badProvider = runPreflightCli(invalid, { env: { DEV_ENV_PROVIDER: "wat" } });
  assert.equal(badProvider.status, 1);
  assert.ok(badProvider.stdout.includes("DEV_ENV_PROVIDER"));
  assert.ok(badProvider.stdout.includes('"wat"'));
  assert.ok(badProvider.stdout.includes("is not allowed"));
  assert.ok(parseMissing(badProvider.stdout).some((entry) => entry.includes("DEV_ENV_PROVIDER")));
  assertNoAgentExecuted(invalid);

  const unsafe = makeFixture(test);
  const badEffort = runPreflightCli(unsafe, {
    env: { DEV_ENV_EFFORT_DEV_FLOW: "max; rm -rf /" },
  });
  assert.equal(badEffort.status, 1);
  const missing = parseMissing(badEffort.stdout);
  assert.ok(
    missing.some(
      (entry) => entry.includes("DEV_ENV_EFFORT_DEV_FLOW") && entry.includes("shell-safe")
    )
  );
  assert.match(badEffort.stdout, /GRILL \(grill-with-spec/);
  assert.match(badEffort.stdout, /provider=opencode-go/);
  assertNoAgentExecuted(unsafe);
});

test("a missing Agent binary is reported and Agent binaries are never executed", () => {
  const fx = makeFixture(test, { omitBinary: "opencode" });
  const ran = runPreflightCli(fx, { args: ["450"] });
  assert.equal(ran.status, 1);
  assert.match(ran.stdout, /binary=opencode \(MISSING on PATH\)/);
  const missing = parseMissing(ran.stdout);
  assert.ok(missing.some((entry) => entry.includes("opencode") && entry.includes("PATH")));
  assertNoAgentExecuted(fx);
});

test("a missing pack or skill is reported while installed packs pass", () => {
  const fx = makeFixture(test);
  rmSync(join(fx.home, ".agents", "skills", "domain-modeling"), { recursive: true, force: true });
  const ran = runPreflightCli(fx);
  assert.equal(ran.status, 1);
  const missing = parseMissing(ran.stdout);
  assert.ok(missing.some((entry) => entry.includes("mattpocock/skills") && entry.includes("domain-modeling")));
  assert.ok(ran.stdout.includes("mattpocock/skills"));
  assertNoAgentExecuted(fx);
});

test("an unwritable or uncreatable chain files folder is reported missing", () => {
  const fx = makeFixture(test);
  writeFileSync(join(fx.worktree, ".scratch"), "not a directory");
  const ran = runPreflightCli(fx);
  assert.equal(ran.status, 1);
  assert.match(ran.stdout, /writable: no/);
  const missing = parseMissing(ran.stdout);
  assert.ok(missing.some((entry) => entry.includes("chain files") && entry.includes(".scratch/software-factory")));
  assertNoAgentExecuted(fx);
});

test("missing, unauthenticated or failing gh is reported; working gh is reported working", () => {
  const missingGh = makeFixture(test, { gh: "missing" });
  const noGh = runPreflightCli(missingGh);
  assert.equal(noGh.status, 1);
  assert.match(noGh.stdout, /gh: MISSING/);
  assert.ok(parseMissing(noGh.stdout).some((entry) => entry.includes("gh") && entry.includes("PATH")));
  assertNoAgentExecuted(missingGh);

  const failingGh = makeFixture(test, { gh: "fail" });
  const badGh = runPreflightCli(failingGh);
  assert.equal(badGh.status, 1);
  assert.match(badGh.stdout, /gh: MISSING/);
  assert.ok(
    parseMissing(badGh.stdout).some(
      (entry) =>
        entry.includes("gh") &&
        entry.includes("gh issue list --state open --limit 1 --json number,state,title,parent exited 1") &&
        entry.includes("not logged in")
    )
  );
  assertNoAgentExecuted(failingGh);

  const unusableGh = makeFixture(test, { gh: "unusable" });
  const badOutput = runPreflightCli(unusableGh);
  assert.equal(badOutput.status, 1);
  assert.match(badOutput.stdout, /gh: MISSING/);
  assert.ok(
    parseMissing(badOutput.stdout).some(
      (entry) =>
        entry.includes("gh") &&
        entry.includes("returned unusable output") &&
        entry.includes("not json")
    )
  );
  assertNoAgentExecuted(unusableGh);
});

test("multiplexer host forced and auto-detected reasons are printed; unknown and unusable forced multiplexer hosts fail", () => {
  const forcedTmux = makeFixture(test);
  writeFakeTmux(forcedTmux.bin, forcedTmux.tmuxLog);
  const tmuxOut = runPreflightCli(forcedTmux, {
    args: ["450"],
    env: { SKILLBOOK_HOST: "tmux" },
  });
  assert.equal(tmuxOut.status, 0, tmuxOut.stdout + tmuxOut.stderr);
  assert.match(tmuxOut.stdout, /multiplexer host: tmux\nreason: forced by SKILLBOOK_HOST=tmux/);
  assert.ok(tmuxOut.stdout.includes("tmux attach -t skillbook-chain-450"));
  assertNoAgentExecuted(forcedTmux);

  const autoSession = makeFixture(test);
  writeFakeTmux(autoSession.bin, autoSession.tmuxLog);
  const sessionOut = runPreflightCli(autoSession, {
    args: ["450"],
    env: { SKILLBOOK_HOST: undefined, TMUX: "/tmp/tmux-1000/default,1,0" },
  });
  assert.equal(sessionOut.status, 0, sessionOut.stdout + sessionOut.stderr);
  assert.match(
    sessionOut.stdout,
    /multiplexer host: tmux\nreason: the process runs inside a tmux session/
  );
  assert.match(sessionOut.stdout, /current tmux session/);
  assertNoAgentExecuted(autoSession);

  const autoBinary = makeFixture(test);
  writeFakeTmux(autoBinary.bin, autoBinary.tmuxLog);
  const binaryOut = runPreflightCli(autoBinary, { env: { SKILLBOOK_HOST: undefined } });
  assert.equal(binaryOut.status, 0, binaryOut.stdout + binaryOut.stderr);
  assert.match(binaryOut.stdout, /multiplexer host: tmux\nreason: the tmux binary is on PATH/);
  assert.ok(binaryOut.stdout.includes("tmux attach -t skillbook-chain-<spec>"));
  assertNoAgentExecuted(autoBinary);

  const autoNone = makeFixture(test);
  const noneOut = runPreflightCli(autoNone, { env: { SKILLBOOK_HOST: undefined } });
  assert.equal(noneOut.status, 0, noneOut.stdout + noneOut.stderr);
  assert.match(noneOut.stdout, /multiplexer host: none\nreason: no multiplexer host matched/);
  assertNoAgentExecuted(autoNone);

  const unknown = makeFixture(test);
  const unknownOut = runPreflightCli(unknown, { env: { SKILLBOOK_HOST: "wat" } });
  assert.equal(unknownOut.status, 1);
  assert.match(unknownOut.stdout, /unknown SKILLBOOK_HOST "wat"/);
  assert.ok(parseMissing(unknownOut.stdout).some((entry) => entry.includes('unknown SKILLBOOK_HOST "wat"')));
  assertNoAgentExecuted(unknown);

  const unusable = makeFixture(test);
  const unusableOut = runPreflightCli(unusable, { env: { SKILLBOOK_HOST: "kepler" } });
  assert.equal(unusableOut.status, 1);
  assert.match(unusableOut.stdout, /SKILLBOOK_HOST=kepler is not usable/);
  assert.ok(parseMissing(unusableOut.stdout).some((entry) => entry.includes("SKILLBOOK_HOST=kepler is not usable")));
  assertNoAgentExecuted(unusable);
});

test("per-stage Provider orders fill only that stage and mark the others", () => {
  const fx = makeFixture(test);
  const ran = runPreflightCli(fx, {
    env: {
      DEV_ENV_PROVIDER: undefined,
      DEV_ENV_PROVIDER_GRILL: "anthropic",
      DEV_ENV_MODEL_GRILL: "anthropic/claude-opus-5",
      DEV_ENV_EFFORT_GRILL: "high",
    },
  });
  assert.equal(ran.status, 1);
  assert.match(ran.stdout, /provider=anthropic agent=claude-code binary=.*claude/);
  assert.match(ran.stdout, /model: DEV_ENV_MODEL_GRILL=anthropic\/claude-opus-5/);
  const missing = parseMissing(ran.stdout);
  assert.ok(missing.some((entry) => entry.includes("GRILL") && entry.includes("DEV_ENV_PROVIDER")) === false);
  assert.ok(missing.some((entry) => entry.includes("DEV_FLOW") && entry.includes("DEV_ENV_PROVIDER")));
  assertNoAgentExecuted(fx);
});

test("permissions table and Claude Code settings are generated from the one source module", () => {
  assert.deepEqual(Object.keys(STAGE_PERMISSIONS), Object.keys(DEFAULTS.stages));
  assert.deepEqual(STAGE_LABELS, Object.fromEntries(Object.entries(STAGE_PERMISSIONS).map(([stage, row]) => [stage, row.label])));
  const table = renderPermissionsTable();
  assert.match(table, /\| Stage \| Reads outside the repo \| Commands \| Writes \|/);
  const allow = new Set();
  for (const [stage, row] of Object.entries(STAGE_PERMISSIONS)) {
    assert.ok(row.label.includes(stage), `${stage} has a label`);
    for (const column of ["reads", "commands", "writes"]) {
      assert.ok(row[column].length > 0, `${stage}.${column} is populated`);
      for (const item of row[column]) {
        assert.ok(item.text.length > 0);
        assert.ok(table.includes(item.text), `${stage}.${column} text appears in the table`);
        for (const rule of item.allow) allow.add(rule);
      }
    }
  }
  const settings = claudeCodeSettings();
  assert.deepEqual([...settings.permissions.allow].sort(), [...allow].sort());
  assert.deepEqual(settings.permissions.deny, [...CLAUDE_CODE_DENY]);
  assert.ok(settings.permissions.allow.includes("Read(~/.claude/skills/**)"));
  assert.ok(settings.permissions.allow.includes("Bash(node:*)"));
  assert.ok(settings.permissions.allow.includes("Bash(gh issue:*)"));
  assert.ok(settings.permissions.allow.includes("Bash(git:*)"));
  assert.ok(settings.permissions.allow.includes("Edit(**)"));
  assert.ok(settings.permissions.allow.includes("Write(**)"));
  assert.equal(renderClaudeCodeSettings(), JSON.stringify(settings, null, 2));

  const fx = makeFixture(test);
  const ran = runPreflightCli(fx);
  assert.equal(ran.status, 0, ran.stdout);
  assert.ok(ran.stdout.includes(table));
  assert.ok(ran.stdout.includes(renderClaudeCodeSettings()));
  assertNoAgentExecuted(fx);
});

test("babysit-pr's commands row includes the stage-done helper", () => {
  const nodeHelpers = STAGE_PERMISSIONS.BABYSIT_PR.commands.find((entry) =>
    entry.text.startsWith("node <skill-dir>/scripts/")
  );
  assert.ok(nodeHelpers, "BABYSIT_PR has a node helpers command");
  assert.ok(nodeHelpers.text.split(", ").includes("stage-done.mjs"));
});

test("preflight ships byte-identically in every stage pack and runs from each", () => {
  const fx = makeFixture(test);
  const sharedPreflight = readFileSync(PREFLIGHT, "utf8");
  const sharedPermissions = readFileSync(join(SCRIPTS_DIR, "permissions.mjs"), "utf8");
  const sharedOutput = runPreflightCli(fx, { args: ["450"] });
  assert.equal(sharedOutput.status, 0, sharedOutput.stdout + sharedOutput.stderr);
  for (const skill of STAGE_SKILLS) {
    const stageScripts = join(SCRIPTS_DIR, "..", skill, "scripts");
    const stagePreflight = join(stageScripts, "preflight.mjs");
    const stagePermissions = join(stageScripts, "permissions.mjs");
    assert.equal(readFileSync(stagePreflight, "utf8"), sharedPreflight, `${skill} preflight copy matches`);
    assert.equal(readFileSync(stagePermissions, "utf8"), sharedPermissions, `${skill} permissions copy matches`);
    const ran = runPreflightCli(fx, { args: ["450"], preflight: stagePreflight });
    assert.equal(ran.status, 0, `${skill}: ${ran.stdout}${ran.stderr}`);
    assert.equal(ran.stdout, sharedOutput.stdout, `${skill} prints the same preflight`);
  }
  assertNoAgentExecuted(fx);
});

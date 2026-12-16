import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { PROVIDERS } from "../skills/software-factory/scripts/env-defaults.mjs";
import {
  AGENT_COMMANDS_PATH,
  CONTRACT_FILE,
  SOURCE_FILES,
  SOURCE_PATH,
  buildContract,
  checkContract,
  diffContracts,
  generateContract,
  resolveSourceRepo,
  serializeContract,
} from "./emit-dev-env-contract.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const CONTRACT_PATH = join(ROOT, CONTRACT_FILE);
const CLI = join(ROOT, "scripts", "emit-dev-env-contract.mjs");
const TEMP_ROOTS = [];
const identity = ["-c", "user.name=Contract Test", "-c", "user.email=contract@test.invalid"];
/** The `repository` record every fixture `package.json` carries; `source.repo` reads it. */
const REPOSITORY_FIXTURE = { type: "git", url: "https://github.com/dyegolara/skillbook.git" };

after(() => {
  for (const root of TEMP_ROOTS) rmSync(root, { recursive: true, force: true });
});

/** The committed artifact, parsed — the pinned contract a consumer reads. */
function readCommitted() {
  return JSON.parse(readFileSync(CONTRACT_PATH, "utf8"));
}

/** The definition files the artifact records, with today's digests. */
function definitionFiles() {
  return SOURCE_FILES.map((path) => ({
    path,
    sha256: sourceDigest(readFileSync(join(ROOT, path), "utf8")),
  }));
}

/** The generator's output at a commit, from one source record read off the checkout. */
function regenerate(commit) {
  return buildContract({
    repo: resolveSourceRepo(ROOT),
    path: SOURCE_PATH,
    commit,
    sha256: sourceDigest(readFileSync(join(ROOT, SOURCE_PATH), "utf8")),
    files: definitionFiles(),
  });
}

/** The hex SHA-256 of a source file's bytes. */
function sourceDigest(source) {
  return createHash("sha256").update(source).digest("hex");
}

/** Copy both definition files into a fixture root. */
function writeDefinitionFiles(root) {
  for (const path of SOURCE_FILES) writeInto(root, path, readFileSync(join(ROOT, path), "utf8"));
}

/** Copy today's agent-commands file, the second source, into a fixture root. */
function writeAgentCommands(root) {
  writeInto(root, AGENT_COMMANDS_PATH, readFileSync(join(ROOT, AGENT_COMMANDS_PATH), "utf8"));
}

/** The CLI's environment without the chain pins a parent session exports. */
function cleanEnv() {
  return Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("DEV_ENV_")));
}

/** A temporary checkout root, removed when the suite ends. */
function tempRoot() {
  const root = mkdtempSync(join(tmpdir(), "dev-env-contract-"));
  TEMP_ROOTS.push(root);
  return root;
}

/** An empty git repo with the given package.json, by default one naming this repo. The origin remote is not the source of `source.repo`. */
function gitRoot(packageJson = `${JSON.stringify({ repository: REPOSITORY_FIXTURE })}\n`) {
  const root = tempRoot();
  const initialized = spawnSync("git", ["init", "-b", "main"], { cwd: root, encoding: "utf8" });
  assert.equal(initialized.status, 0, initialized.stderr);
  writeInto(root, "package.json", packageJson);
  return root;
}

/** Build the fixture root's package.json and write and commit the source fixture; the repository failure pair varies only the package.json line. */
function sourceFixtureRoot(packageJson) {
  const root = gitRoot(packageJson);
  writeInto(root, SOURCE_PATH, "export const REPO = 1;\n");
  writeInto(root, AGENT_COMMANDS_PATH, "export const AGENTS = [];\n");
  commitPath(root, SOURCE_PATH, "source");
  commitPath(root, AGENT_COMMANDS_PATH, "agent commands");
  return root;
}

/** Write a file under a root, creating its parent directories. */
function writeInto(root, relativePath, contents) {
  mkdirSync(join(root, dirname(relativePath)), { recursive: true });
  writeFileSync(join(root, relativePath), contents);
}

/** Add one path, commit it, and return the new HEAD sha. */
function commitPath(root, relativePath, message) {
  const added = spawnSync("git", ["add", relativePath], { cwd: root, encoding: "utf8" });
  assert.equal(added.status, 0, added.stderr);
  const committed = spawnSync("git", [...identity, "commit", "-m", message], {
    cwd: root,
    encoding: "utf8",
  });
  assert.equal(committed.status, 0, committed.stderr);
  const head = spawnSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" });
  assert.equal(head.status, 0, head.stderr);
  return head.stdout.trim();
}

test("the committed artifact records the source-touching commit on this history", () => {
  const { source } = readCommitted();
  assert.equal(source.repo, "dyegolara/skillbook");
  assert.equal(source.sha256, sourceDigest(readFileSync(join(ROOT, SOURCE_PATH), "utf8")));

  assert.deepEqual(checkContract({ root: ROOT }), { ok: true, problems: [] });

  const before = readFileSync(CONTRACT_PATH, "utf8");
  const emitted = spawnSync(process.execPath, [CLI], {
    cwd: ROOT,
    encoding: "utf8",
    env: cleanEnv(),
  });
  assert.equal(emitted.status, 0, emitted.stdout + emitted.stderr);
  assert.equal(readFileSync(CONTRACT_PATH, "utf8"), before);
});

test("the committed artifact is the generator's output for its recorded source commit", () => {
  const committed = readCommitted();
  const regenerated = regenerate(committed.source.commit);
  assert.deepEqual(committed, regenerated);
  assert.equal(readFileSync(CONTRACT_PATH, "utf8"), serializeContract(regenerated));
});

test("the committed artifact publishes the one-Agent contract: version 2, the Provider map, slots and adapters", () => {
  const contract = readCommitted();
  assert.equal(contract.contractVersion, 2);
  assert.deepEqual(contract.providerAgents, {
    openrouter: "pi",
    "opencode-go": "opencode",
    openai: "codex",
    xai: "grok-build",
    anthropic: "claude-code",
    copilot: "copilot",
    "nousresearch/portal": "hermes",
  });
  assert.deepEqual(contract.providerSlots, [
    {
      key: "provider",
      providerVar: "DEV_ENV_PROVIDER",
      modelVar: "DEV_ENV_MODEL_<STAGE>",
      effortVar: "DEV_ENV_EFFORT_<STAGE>",
    },
    {
      key: "fallback_1",
      providerVar: "DEV_ENV_PROVIDER_FALLBACK_1",
      modelVar: "DEV_ENV_MODEL_FALLBACK_1_<STAGE>",
      effortVar: "DEV_ENV_EFFORT_FALLBACK_1_<STAGE>",
    },
    {
      key: "fallback_2",
      providerVar: "DEV_ENV_PROVIDER_FALLBACK_2",
      modelVar: "DEV_ENV_MODEL_FALLBACK_2_<STAGE>",
      effortVar: "DEV_ENV_EFFORT_FALLBACK_2_<STAGE>",
    },
  ]);
  assert.equal(contract.agentAdapters["grok-build"], "grok");
  assert.ok(!Object.hasOwn(contract.agentAdapters, "hermes"), "agentAdapters must not invent a hermes adapter");
  assert.ok(!Object.hasOwn(contract, "defaultProvider"), "the contract has no default Provider");
});

test("buildContract records the source object it was given", () => {
  const source = readCommitted().source;
  const contract = buildContract(source);
  assert.deepEqual(contract.source, source);
  assert.deepEqual(contract, readCommitted());
});

test("checkContract reports the committed artifact clean", () => {
  assert.deepEqual(checkContract({ root: ROOT }), { ok: true, problems: [] });
});

test("checkContract reports a missing artifact", () => {
  const root = tempRoot();
  const result = checkContract({ root });
  assert.equal(result.ok, false);
  assert.ok(
    result.problems.some((problem) => problem.includes(CONTRACT_FILE) && problem.includes("missing")),
    result.problems.join("\n")
  );
});

test("a hand edit fails: removing a Provider is drift the comparison names", () => {
  const committed = readCommitted();
  const handEdited = structuredClone(committed);
  handEdited.providers = handEdited.providers.filter(
    (provider) => provider !== PROVIDERS[PROVIDERS.length - 1]
  );
  const problems = diffContracts(handEdited, regenerate(committed.source.commit));
  assert.ok(
    problems.some((problem) => problem.startsWith("providers")),
    problems.join("\n")
  );
});

test("a hand edit fails: a changed Stage default is drift the comparison names", () => {
  const committed = readCommitted();
  const handEdited = structuredClone(committed);
  const stage = handEdited.stages.find(({ key }) => key === "DEV_FLOW");
  stage.defaults.effort = "low";
  const problems = diffContracts(handEdited, regenerate(committed.source.commit));
  assert.ok(
    problems.some((problem) => problem.startsWith("stages") && problem.includes("effort")),
    problems.join("\n")
  );
});

test("a hand edit fails: a faked source commit is drift the comparison names", () => {
  const committed = readCommitted();
  const handEdited = structuredClone(committed);
  handEdited.source.commit = "0".repeat(40);
  const problems = diffContracts(handEdited, regenerate(committed.source.commit));
  assert.ok(
    problems.some((problem) => problem.startsWith("source.commit")),
    problems.join("\n")
  );
});

test("the check names non-source drift even when the source repo is blank", () => {
  const root = gitRoot();
  writeDefinitionFiles(root);
  const artifact = structuredClone(readCommitted());
  artifact.providers = artifact.providers.filter(
    (provider) => provider !== PROVIDERS[PROVIDERS.length - 1]
  );
  artifact.source.repo = "";
  artifact.source.sha256 = sourceDigest(readFileSync(join(ROOT, SOURCE_PATH), "utf8"));
  writeInto(root, CONTRACT_FILE, serializeContract(artifact));

  // The source record has its own checks; the other fields still get named.
  const result = checkContract({ root });
  assert.equal(result.ok, false);
  assert.deepEqual(result.problems, [
    `${CONTRACT_FILE}: source.repo "" does not match package.json repository (${resolveSourceRepo(ROOT)}) — regenerate the artifact (npm run contract:emit)`,
    `${CONTRACT_FILE}: providers: committed ${artifact.providers.length} entries but the generator gives ${PROVIDERS.length}`,
    `${CONTRACT_FILE}: providers[${artifact.providers.length}]: committed missing but the generator gives ${JSON.stringify(PROVIDERS[PROVIDERS.length - 1])}`,
  ]);
});

test("the check shows a missing value as missing and any other value as JSON", () => {
  const root = gitRoot();
  writeDefinitionFiles(root);
  const artifact = readCommitted();
  delete artifact.source.commit;
  artifact.source.sha256 = { not: "a digest" };
  writeInto(root, CONTRACT_FILE, serializeContract(artifact));

  const result = checkContract({ root });
  assert.equal(result.ok, false);
  assert.deepEqual(result.problems, [
    `${CONTRACT_FILE}: source.sha256 {"not":"a digest"} does not match today's ${SOURCE_PATH} (sha256 ${sourceDigest(readFileSync(join(ROOT, SOURCE_PATH), "utf8"))}) — regenerate the artifact (npm run contract:emit)`,
    `${CONTRACT_FILE}: source.commit missing is not a full 40-hex commit SHA — regenerate the artifact (npm run contract:emit)`,
  ]);
});

test("a hand edit fails: a faked source digest is drift the comparison names", () => {
  const committed = readCommitted();
  const handEdited = structuredClone(committed);
  handEdited.source.sha256 = "0".repeat(64);
  const problems = diffContracts(handEdited, regenerate(committed.source.commit));
  assert.ok(
    problems.some((problem) => problem.startsWith("source.sha256")),
    problems.join("\n")
  );
});

test("regeneration is idempotent and the check never rewrites the artifact", () => {
  const committed = readCommitted();
  const first = serializeContract(regenerate(committed.source.commit));
  const second = serializeContract(regenerate(committed.source.commit));
  assert.equal(first, second);
  assert.equal(first, readFileSync(CONTRACT_PATH, "utf8"));

  const before = statSync(CONTRACT_PATH);
  assert.deepEqual(checkContract({ root: ROOT }), { ok: true, problems: [] });
  const afterCheck = statSync(CONTRACT_PATH);
  assert.equal(readFileSync(CONTRACT_PATH, "utf8"), first);
  assert.equal(afterCheck.mtimeMs, before.mtimeMs);
});

test("source.commit is a full SHA and, when available, records the source file this tree carries", () => {
  const { source } = readCommitted();
  assert.equal(source.repo, "dyegolara/skillbook");
  assert.equal(source.path, SOURCE_PATH);
  assert.match(source.commit, /^[0-9a-f]{40}$/);
  assert.equal(source.sha256, sourceDigest(readFileSync(join(ROOT, SOURCE_PATH), "utf8")));

  // Provenance is verified when the object is available. After a squash merge
  // it may be absent; the body comparison is the drift guard in that case.
  const known = spawnSync("git", ["cat-file", "-e", `${source.commit}^{commit}`], { cwd: ROOT });
  if (known.status === 0) {
    const shown = spawnSync("git", ["show", `${source.commit}:${SOURCE_PATH}`], {
      cwd: ROOT,
      encoding: "utf8",
    });
    assert.equal(shown.status, 0, shown.stderr);
    assert.equal(shown.stdout, readFileSync(join(ROOT, SOURCE_PATH), "utf8"));
  }
});

test("the committed artifact records every definition file's digest in fixed order", () => {
  const { source } = readCommitted();
  assert.deepEqual(source.files, definitionFiles());
  assert.deepEqual(
    source.files.map(({ path }) => path),
    [SOURCE_PATH, AGENT_COMMANDS_PATH]
  );
});

test("buildContract requires the definition-file records", () => {
  const { source } = readCommitted();
  assert.throws(() => buildContract({ ...source, files: undefined }), /definition file/i);
  assert.throws(() => buildContract({ ...source, files: source.files.slice(0, 1) }), /definition file/i);
  assert.throws(
    () =>
      buildContract({
        ...source,
        files: [source.files[1], source.files[0]],
      }),
    /definition file/i
  );
});

test("a missing source.files record fails the check", () => {
  const root = gitRoot();
  writeDefinitionFiles(root);
  const artifact = readCommitted();
  delete artifact.source.files;
  writeInto(root, CONTRACT_FILE, serializeContract(artifact));

  const result = checkContract({ root });
  assert.equal(result.ok, false);
  assert.ok(
    result.problems.some((problem) => problem.includes("source.files")),
    result.problems.join("\n")
  );
});

test("an invalid source.files entry fails the check", () => {
  const root = gitRoot();
  writeDefinitionFiles(root);
  const artifact = readCommitted();
  artifact.source.files[1].sha256 = "not-a-digest";
  writeInto(root, CONTRACT_FILE, serializeContract(artifact));

  const result = checkContract({ root });
  assert.equal(result.ok, false);
  assert.ok(
    result.problems.some((problem) => problem.includes("source.files[1]")),
    result.problems.join("\n")
  );
});

test("a definition file's digest drift is named against today's bytes", () => {
  const root = gitRoot();
  writeDefinitionFiles(root);
  const artifact = readCommitted();
  artifact.source.files[1].sha256 = "0".repeat(64);
  writeInto(root, CONTRACT_FILE, serializeContract(artifact));

  const result = checkContract({ root });
  assert.equal(result.ok, false);
  assert.ok(
    result.problems.some(
      (problem) => problem.includes(AGENT_COMMANDS_PATH) && problem.includes("does not match today's bytes")
    ),
    result.problems.join("\n")
  );
});

test("a hand edit fails: a faked definition-file digest is drift the comparison names", () => {
  const committed = readCommitted();
  const handEdited = structuredClone(committed);
  handEdited.source.files[1].sha256 = "0".repeat(64);
  const problems = diffContracts(handEdited, regenerate(committed.source.commit));
  assert.ok(
    problems.some((problem) => problem.startsWith("source.files[1].sha256")),
    problems.join("\n")
  );
});

test("squash merge end to end: a present branch commit stays green when the branch ref remains", () => {
  const root = gitRoot();
  writeDefinitionFiles(root);
  commitPath(root, SOURCE_PATH, "main pins");
  commitPath(root, AGENT_COMMANDS_PATH, "main agent commands");
  const branch = spawnSync("git", ["checkout", "-b", "feature"], { cwd: root, encoding: "utf8" });
  assert.equal(branch.status, 0, branch.stderr);

  const pins = readFileSync(join(ROOT, SOURCE_PATH), "utf8");
  const pinsWithTrailingNewline = `${pins}\n`;
  writeInto(root, SOURCE_PATH, pinsWithTrailingNewline);
  const branchEmitCommit = commitPath(root, SOURCE_PATH, "feature pins");

  generateContract({ root });
  commitPath(root, CONTRACT_FILE, "feature contract");
  const afterBranchEmit = readFileSync(join(root, CONTRACT_FILE), "utf8");
  const branchArtifact = JSON.parse(afterBranchEmit);
  assert.equal(branchArtifact.source.commit, branchEmitCommit);

  const back = spawnSync("git", ["checkout", "main"], { cwd: root, encoding: "utf8" });
  assert.equal(back.status, 0, back.stderr);
  const squash = spawnSync("git", ["merge", "--squash", "feature"], { cwd: root, encoding: "utf8" });
  assert.equal(squash.status, 0, squash.stderr);
  const squashCommit = spawnSync("git", [...identity, "commit", "-m", "squash feature"], {
    cwd: root,
    encoding: "utf8",
  });
  assert.equal(squashCommit.status, 0, squashCommit.stderr);

  const present = spawnSync("git", ["cat-file", "-e", `${branchEmitCommit}^{commit}`], { cwd: root });
  assert.equal(present.status, 0, present.stderr);
  const ancestor = spawnSync("git", ["merge-base", "--is-ancestor", branchEmitCommit, "HEAD"], { cwd: root });
  assert.notEqual(ancestor.status, 0, "the branch emit commit must not be on main's history after squash");
  const logOnPins = spawnSync("git", ["log", "-1", "--format=%H", "--", SOURCE_PATH], {
    cwd: root,
    encoding: "utf8",
  });
  assert.equal(logOnPins.status, 0, logOnPins.stderr);
  assert.notEqual(branchEmitCommit, logOnPins.stdout.trim());

  assert.deepEqual(checkContract({ root }), { ok: true, problems: [] });
  generateContract({ root });
  assert.equal(readFileSync(join(root, CONTRACT_FILE), "utf8"), afterBranchEmit);
});

test("squash merge end to end: an absent branch commit stays green and emit is a no-op", () => {
  const root = gitRoot();
  writeDefinitionFiles(root);
  commitPath(root, SOURCE_PATH, "main pins");
  commitPath(root, AGENT_COMMANDS_PATH, "main agent commands");
  const branch = spawnSync("git", ["checkout", "-b", "feature"], { cwd: root, encoding: "utf8" });
  assert.equal(branch.status, 0, branch.stderr);

  const pins = readFileSync(join(ROOT, SOURCE_PATH), "utf8");
  const pinsWithTrailingNewline = `${pins}\n`;
  writeInto(root, SOURCE_PATH, pinsWithTrailingNewline);
  const branchEmitCommit = commitPath(root, SOURCE_PATH, "feature pins");

  generateContract({ root });
  commitPath(root, CONTRACT_FILE, "feature contract");
  const afterBranchEmit = readFileSync(join(root, CONTRACT_FILE), "utf8");
  const branchArtifact = JSON.parse(afterBranchEmit);
  assert.equal(branchArtifact.source.commit, branchEmitCommit);

  const back = spawnSync("git", ["checkout", "main"], { cwd: root, encoding: "utf8" });
  assert.equal(back.status, 0, back.stderr);
  const squash = spawnSync("git", ["merge", "--squash", "feature"], { cwd: root, encoding: "utf8" });
  assert.equal(squash.status, 0, squash.stderr);
  const squashCommit = spawnSync("git", [...identity, "commit", "-m", "squash feature"], {
    cwd: root,
    encoding: "utf8",
  });
  assert.equal(squashCommit.status, 0, squashCommit.stderr);

  const drop = spawnSync("git", ["branch", "-D", "feature"], { cwd: root, encoding: "utf8" });
  assert.equal(drop.status, 0, drop.stderr);
  spawnSync("git", ["reflog", "expire", "--expire=now", "--all"], { cwd: root, encoding: "utf8" });
  spawnSync("git", ["gc", "--prune=now"], { cwd: root, encoding: "utf8" });
  const absent = spawnSync("git", ["cat-file", "-e", `${branchEmitCommit}^{commit}`], { cwd: root });
  assert.notEqual(absent.status, 0, "the branch emit commit must be gone after squash and gc");

  assert.deepEqual(checkContract({ root }), { ok: true, problems: [] });
  generateContract({ root });
  assert.equal(readFileSync(join(root, CONTRACT_FILE), "utf8"), afterBranchEmit);
});

test("a squashed history passes: an absent recorded commit is provenance, not drift", () => {
  const root = gitRoot();
  // Copy the artifact and the sources it names, but commit nothing: the
  // recorded commit object is exactly as absent as it is after a squash merge.
  writeInto(root, CONTRACT_FILE, readFileSync(CONTRACT_PATH, "utf8"));
  writeDefinitionFiles(root);

  const { source } = readCommitted();
  const absent = spawnSync("git", ["cat-file", "-e", `${source.commit}^{commit}`], { cwd: root });
  assert.notEqual(absent.status, 0, "the recorded commit object must be absent from this fresh repo");

  assert.deepEqual(checkContract({ root }), { ok: true, problems: [] });
});

test("a recorded commit that exists but is not an ancestor of HEAD passes", () => {
  const root = gitRoot();
  writeDefinitionFiles(root);
  const sha = commitPath(root, SOURCE_PATH, "source");

  // A second root commit keeps the recorded object in place but off HEAD's
  // history — the state a squash merge leaves when the old object still exists.
  const orphan = spawnSync("git", ["checkout", "--orphan", "unrelated"], { cwd: root, encoding: "utf8" });
  assert.equal(orphan.status, 0, orphan.stderr);
  const second = spawnSync("git", [...identity, "commit", "-m", "unrelated root"], {
    cwd: root,
    encoding: "utf8",
  });
  assert.equal(second.status, 0, second.stderr);
  const ancestor = spawnSync("git", ["merge-base", "--is-ancestor", sha, "HEAD"], { cwd: root });
  assert.notEqual(ancestor.status, 0, "the recorded commit must be off HEAD's history");

  const artifact = readCommitted();
  artifact.source.commit = sha;
  writeInto(root, CONTRACT_FILE, serializeContract(artifact));
  assert.deepEqual(checkContract({ root }), { ok: true, problems: [] });
});

test("a recorded commit that carries a different source file fails", () => {
  const root = gitRoot();
  writeAgentCommands(root);
  const currentSource = readFileSync(join(ROOT, SOURCE_PATH), "utf8");
  // Commit a drifted copy, then leave this tree carrying the real source: the
  // object exists, so the source-at-commit comparison must name the file.
  writeInto(root, SOURCE_PATH, `${currentSource}\n// drifted copy\n`);
  const sha = commitPath(root, SOURCE_PATH, "drifted source");
  writeInto(root, SOURCE_PATH, currentSource);
  assert.match(sha, /^[0-9a-f]{40}$/);
  const artifact = readCommitted();
  artifact.source.commit = sha;
  writeInto(root, CONTRACT_FILE, serializeContract(artifact));

  const result = checkContract({ root });
  assert.equal(result.ok, false);
  assert.deepEqual(result.problems, [
    `${CONTRACT_FILE}: source.commit ${sha} carries a different ${SOURCE_PATH} than this tree — the artifact no longer reflects the source; regenerate the artifact (npm run contract:emit)`,
  ]);
});

test("contract:emit records the last commit that touched the source file, not HEAD", () => {
  const root = gitRoot();
  const source = "export const SOURCE_TOUCH = 1;\n";
  writeInto(root, SOURCE_PATH, source);
  writeAgentCommands(root);
  const sourceCommit = commitPath(root, SOURCE_PATH, "introduce source");

  writeInto(root, "README.md", "later commit\n");
  const head = commitPath(root, "README.md", "unrelated");
  assert.notEqual(head, sourceCommit);

  generateContract({ root });
  const artifact = JSON.parse(readFileSync(join(root, CONTRACT_FILE), "utf8"));
  assert.equal(artifact.source.commit, sourceCommit);
  assert.notEqual(artifact.source.commit, head);
  const shown = spawnSync("git", ["show", `${sourceCommit}:${SOURCE_PATH}`], {
    cwd: root,
    encoding: "utf8",
  });
  assert.equal(shown.status, 0, shown.stderr);
  assert.equal(shown.stdout, source);
  assert.equal(artifact.source.sha256, sourceDigest(source));
  assert.deepEqual(artifact.source.files, [
    { path: SOURCE_PATH, sha256: sourceDigest(source) },
    {
      path: AGENT_COMMANDS_PATH,
      sha256: sourceDigest(readFileSync(join(root, AGENT_COMMANDS_PATH), "utf8")),
    },
  ]);

  writeInto(root, "NOTES.md", "still later\n");
  commitPath(root, "NOTES.md", "still unrelated");
  const before = readFileSync(join(root, CONTRACT_FILE), "utf8");
  generateContract({ root });
  assert.equal(readFileSync(join(root, CONTRACT_FILE), "utf8"), before);
});

test("contract:emit fails when the source file has no commit and writes nothing", () => {
  const root = gitRoot();
  writeInto(root, "README.md", "no source yet\n");
  const head = commitPath(root, "README.md", "unrelated");
  writeInto(root, SOURCE_PATH, "export const NEVER_COMMITTED = 1;\n");

  assert.throws(() => generateContract({ root }), (error) => {
    assert.match(error.message, new RegExp(SOURCE_PATH.replaceAll(".", "\\.")));
    assert.doesNotMatch(error.message, new RegExp(head));
    return true;
  });
  assert.equal(existsSync(join(root, CONTRACT_FILE)), false);
});

test("contract:emit refuses uncommitted source changes against the commit it records", () => {
  const root = gitRoot();
  const source = "export const COMMITTED = 1;\n";
  writeInto(root, SOURCE_PATH, source);
  writeAgentCommands(root);
  const sourceCommit = commitPath(root, SOURCE_PATH, "introduce source");

  writeInto(root, "README.md", "later\n");
  const head = commitPath(root, "README.md", "unrelated");
  assert.notEqual(head, sourceCommit);
  writeInto(root, SOURCE_PATH, `${source}\n`);

  assert.throws(() => generateContract({ root }), (error) => {
    assert.match(error.message, new RegExp(sourceCommit));
    assert.doesNotMatch(error.message, /HEAD/);
    assert.match(error.message, /commit the source change/);
    return true;
  });
  assert.equal(existsSync(join(root, CONTRACT_FILE)), false);
});

test("contract:emit refuses a source change that is not in the recorded commit", () => {
  const root = gitRoot();
  const source = readFileSync(join(ROOT, SOURCE_PATH), "utf8");
  writeInto(root, SOURCE_PATH, source);
  writeAgentCommands(root);
  commitPath(root, SOURCE_PATH, "source");
  writeInto(root, SOURCE_PATH, `${source}\n`);

  assert.throws(
    () => generateContract({ root }),
    /does not match commit [0-9a-f]{40} — commit the source change/
  );
  assert.equal(existsSync(join(root, CONTRACT_FILE)), false);
});

test("contract:emit reads source.repo from package.json, not from the origin remote", () => {
  const packageJson = `${JSON.stringify({ repository: REPOSITORY_FIXTURE })}\n`;
  const root = sourceFixtureRoot(packageJson);
  const remote = spawnSync(
    "git",
    ["remote", "add", "origin", "https://github.com/a-forker/skillbook.git"],
    { cwd: root, encoding: "utf8" }
  );
  assert.equal(remote.status, 0, remote.stderr);

  generateContract({ root });
  const artifact = JSON.parse(readFileSync(join(root, CONTRACT_FILE), "utf8"));
  assert.equal(artifact.source.repo, "dyegolara/skillbook");
});

test("contract:emit fails when package.json has no repository field and writes nothing", () => {
  const root = sourceFixtureRoot("{}\n");

  assert.throws(() => generateContract({ root }), /repository/);
  assert.equal(existsSync(join(root, CONTRACT_FILE)), false);
});

test("contract:emit fails when package.json repository is malformed and writes nothing", () => {
  const root = sourceFixtureRoot(`${JSON.stringify({ repository: { type: "git" } })}\n`);

  assert.throws(() => generateContract({ root }), /repository/);
  assert.equal(existsSync(join(root, CONTRACT_FILE)), false);
});

test("the check rebuilds from the recorded source.repo and names a bad repository field", () => {
  const root = gitRoot("{}\n");
  writeDefinitionFiles(root);
  const artifact = readCommitted();
  artifact.providers = artifact.providers.filter((provider) => provider !== PROVIDERS[PROVIDERS.length - 1]);
  writeInto(root, CONTRACT_FILE, serializeContract(artifact));

  const result = checkContract({ root });
  assert.equal(result.ok, false);
  assert.ok(
    result.problems.some((problem) => problem.includes("repository")),
    result.problems.join("\n")
  );
  assert.ok(
    result.problems.some((problem) => problem.includes("providers")),
    result.problems.join("\n")
  );
});

test("a fork checkout passes the check", () => {
  const root = gitRoot();
  const remote = spawnSync(
    "git",
    ["remote", "add", "origin", "https://github.com/a-forker/skillbook.git"],
    { cwd: root, encoding: "utf8" }
  );
  assert.equal(remote.status, 0, remote.stderr);
  writeDefinitionFiles(root);
  writeInto(root, CONTRACT_FILE, readFileSync(CONTRACT_PATH, "utf8"));

  assert.deepEqual(checkContract({ root }), { ok: true, problems: [] });
  const origin = spawnSync("git", ["remote", "get-url", "origin"], { cwd: root, encoding: "utf8" });
  assert.equal(origin.stdout.trim(), "https://github.com/a-forker/skillbook.git");
});

test("the check names package.json repository when the committed source.repo disagrees", () => {
  const root = gitRoot();
  writeDefinitionFiles(root);
  const artifact = readCommitted();
  artifact.source.repo = "someone/fork";
  writeInto(root, CONTRACT_FILE, serializeContract(artifact));

  const result = checkContract({ root });
  assert.equal(result.ok, false);
  assert.ok(
    result.problems.some((problem) => problem.includes("repository") && problem.includes("someone/fork")),
    result.problems.join("\n")
  );
});

test("the check stays silent on byte-only drift when the committed source.repo is blank", () => {
  const root = gitRoot();
  writeDefinitionFiles(root);
  const artifact = readCommitted();
  artifact.source.repo = "";
  // Every value matches the generator; only the serialized bytes do not. With
  // a blank source.repo the regeneration omits the source record, so the
  // deterministic-bytes problem must not claim the content matches.
  writeInto(root, CONTRACT_FILE, `${JSON.stringify(artifact, null, 4)}\n`);

  assert.deepEqual(checkContract({ root }), {
    ok: false,
    problems: [
      `${CONTRACT_FILE}: source.repo "" does not match package.json repository (${resolveSourceRepo(ROOT)}) — regenerate the artifact (npm run contract:emit)`,
    ],
  });
});

test("the --check CLI exits 0 on the committed tree without touching it", () => {
  const before = readFileSync(CONTRACT_PATH, "utf8");
  const result = spawnSync(process.execPath, [CLI, "--check"], {
    cwd: ROOT,
    encoding: "utf8",
    env: cleanEnv(),
  });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.equal(result.stderr, "");
  assert.match(result.stdout, /\[OK/);
  assert.equal(readFileSync(CONTRACT_PATH, "utf8"), before);
});

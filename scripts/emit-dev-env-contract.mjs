#!/usr/bin/env node
/**
 * emit-dev-env-contract.mjs — the `DEV_ENV_*` contract as generated JSON.
 *
 * A consumer in another repo (the dashboard's settings surface) cannot import
 * `env-defaults.mjs`, and a hand copy of the lists already drifted once
 * (ADR-0010). So this script imports the module — the single source, never a
 * retyped copy — and writes `contracts/dev-env.contract.json`:
 *
 *   contractVersion  the artifact schema's version (integer, bumped only on a
 *                    breaking schema change)
 *   source           repo, the definition files' digests, and the pins file's
 *                    record. `source.repo` is `owner/name` from package.json's
 *                    `repository` field. `source.files` lists every definition
 *                    file the artifact is generated from, in fixed order —
 *                    `env-defaults.mjs` first, then `agent-commands.mjs` — each
 *                    with the SHA-256 of its bytes. `source.path`,
 *                    `source.sha256` and `source.commit` remain the pins
 *                    file's record: the last commit that touched
 *                    `env-defaults.mjs`, the commit that introduced those
 *                    bytes, not HEAD at generation time. A consumer uses
 *                    `source` to say which contract a saved Stage assignment
 *                    was validated against
 *   providers        `PROVIDERS`, the allowed Providers
 *   providerAgents   `PROVIDER_AGENTS`, the one Agent each Provider runs as
 *   providerSlots    `PROVIDER_SLOTS`, the provider order's three slots and
 *                    each slot's provider, model and effort variable names
 *   agents           `AGENTS`, the allowed agents
 *   providerKeyVars  `PROVIDER_KEY_VARS`, each Provider's documented Provider
 *                    key variable (no deprecated aliases: the alias is an
 *                    env-resolution detail, not a contract value)
 *   agentAdapters    each agent's Kepler adapter id, from the Kepler
 *                    multiplexer host
 *   launchStages     `LAUNCH_STAGES`, the launch stage set and both spellings
 *   stages           every Stage in `DEFAULTS.stages` order: its key, launch
 *                    name (`null` for the grill stage), whether it is an
 *                    interactive session, and its default Stage assignment
 *                    (model and effort; the Agent is the Provider's, so the
 *                    defaults carry no agent field)
 *
 * Generation is offline and deterministic: `JSON.stringify(contract, null, 2)`
 * plus a trailing newline, fields in the order above. `--check` is what
 * `npm run verify:contract` runs. It regenerates in memory from the committed
 * artifact's recorded `source.commit` and recorded `source.repo`, compares
 * every field, and validates `source.repo` against package.json's
 * `repository` field. It does not read `git remote`. It checks that
 * `source.commit` is a full 40-hex SHA, and it always checks every
 * `source.files` entry against today's definition-file bytes (a missing or
 * invalid entry is a problem). Those digests are the verifiable source
 * reference in every history. If the history is rewritten, the digests still
 * prove which source bytes the artifact was generated from.
 *
 * The commit is the pins file's recorded provenance, verified only when its
 * object is available. If it exists locally, `git show <commit>:<path>` must
 * byte-match today's `env-defaults.mjs`, so a present commit whose pins bytes
 * differ from this tree fails; a present commit whose bytes match passes even
 * when it is not `git log -1` on the pins file.
 * After a squash merge, a shallow clone, or a rebased history, the object may
 * be gone. The check then skips that verification rather than failing. The
 * field-by-field regeneration of the committed body and the per-file digests
 * are the drift guard, and they survive those histories. A vanished commit
 * pointer cannot be re-authenticated after history is rewritten. That is why
 * the digests exist.
 * Regenerating on any tree of the same history produces no diff by itself,
 * because `source.commit` follows the source file rather than HEAD. After a
 * squash merge the committed artifact may still name a branch commit that is
 * neither `git log -1` on the pins file nor on this checkout's history. When
 * every digest matches today's Definition bytes and the check is clean — with
 * the object present and the pins bytes matching, or with the object absent —
 * emit leaves that provenance pointer in place instead of restamping to
 * `git log -1` on the pins file. A hand edit fails with a concrete diff. The
 * check never writes.
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { AGENTS } from "../skills/software-factory/scripts/agent-commands.mjs";
import {
  DEFAULTS,
  LAUNCH_STAGES,
  PROVIDERS,
  PROVIDER_AGENTS,
  PROVIDER_KEY_VARS,
  PROVIDER_SLOTS,
} from "../skills/software-factory/scripts/env-defaults.mjs";
import { KEPLER_ADAPTERS } from "../skills/software-factory/scripts/host-kepler.mjs";

/** The artifact's schema version; bump only on a breaking schema change. */
export const CONTRACT_VERSION = 2;

/** The generated artifact, relative to the repo root. */
export const CONTRACT_FILE = "contracts/dev-env.contract.json";

/** The pins file — the `source.path`/`sha256`/`commit` record — relative to the repo root. */
export const SOURCE_PATH = "skills/software-factory/scripts/env-defaults.mjs";

/** The Agent launch table and emission module, relative to the repo root. */
export const AGENT_COMMANDS_PATH = "skills/software-factory/scripts/agent-commands.mjs";

/** Every definition file the artifact is generated from, in the artifact's fixed order. */
export const SOURCE_FILES = Object.freeze([SOURCE_PATH, AGENT_COMMANDS_PATH]);

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const COMMIT_SHA = /^[0-9a-f]{40}$/;
const SOURCE_SHA256 = /^[0-9a-f]{64}$/;

/** Remediation shared by the check's problem strings that ask for a fresh artifact. */
const REGENERATE_ARTIFACT = "regenerate the artifact (npm run contract:emit)";

/** Remediation shared by the `package.json` repository errors: where `source.repo` comes from. */
const REPOSITORY_REMEDIATION = "source.repo is read from that field";

/**
 * The three states of the source-at-commit answer: `SAME` when the recorded
 * commit carries this tree's bytes, `ABSENT` when it has no such path, and
 * `DIFFERENT` when it carries other bytes. One authority for the emit-side
 * guard and the check's problem strings, so neither can misspell a state.
 */
const SOURCE_AT_COMMIT_STATES = Object.freeze({
  SAME: "same",
  ABSENT: "absent",
  DIFFERENT: "different",
});

/** The hex SHA-256 of a source file's bytes — the artifact's source reference. */
function digestOf(source) {
  return createHash("sha256").update(source).digest("hex");
}

/** The `{ path, sha256 }` record of every definition file's current bytes. */
function readDefinitionFiles(root) {
  return SOURCE_FILES.map((path) => ({
    path,
    sha256: digestOf(readFileSync(join(root, path), "utf8")),
  }));
}

function isPlainObject(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Whether a value is a string with non-blank content. */
function isNonBlankString(value) {
  return typeof value === "string" && value.trim() !== "";
}

/** A value as error text: `missing`, or the value's JSON form. */
function formatForError(value) {
  return value === undefined ? "missing" : JSON.stringify(value);
}

/**
 * The kebab launch name `LAUNCH_STAGES` gives a Stage key, or `null` for a
 * Stage outside the launch set (the grill stage).
 */
function launchNameFor(stageKey) {
  for (const [name, key] of Object.entries(LAUNCH_STAGES)) {
    if (key === stageKey) return name;
  }
  return null;
}

/**
 * The validated `source.files` records, in the generator's fixed order. A
 * missing or invalid entry is a hard error, so an old artifact without the
 * list cannot be regenerated as if it were current.
 */
function definitionFileRecords(files) {
  const invalid = () => new Error("the contract needs a { path, sha256 } record for every definition file");
  if (!Array.isArray(files) || files.length !== SOURCE_FILES.length) throw invalid();
  return files.map((file, index) => {
    if (
      !isPlainObject(file) ||
      file.path !== SOURCE_FILES[index] ||
      typeof file.sha256 !== "string" ||
      !SOURCE_SHA256.test(file.sha256)
    ) {
      throw invalid();
    }
    return { path: file.path, sha256: file.sha256 };
  });
}

/**
 * The contract for one `source` record (repo, path, commit, sha256, files), the
 * same shape as the artifact field. A pure copy of the imported tables, so the
 * tests and the check regenerate it without touching the filesystem or a
 * network. Field order is the artifact's byte order.
 */
export function buildContract(source) {
  const { repo, path, commit, sha256, files } = source;
  if (commit !== null && !isNonBlankString(commit)) {
    throw new Error("the contract needs the source commit it was generated from");
  }
  if (!isNonBlankString(repo)) {
    throw new Error("the contract needs the source repo (owner/name)");
  }
  if (typeof sha256 !== "string" || !SOURCE_SHA256.test(sha256)) {
    throw new Error("the contract needs the source file's hex SHA-256 digest");
  }
  const fileRecords = definitionFileRecords(files);
  return {
    contractVersion: CONTRACT_VERSION,
    ...(commit === null ? {} : { source: { repo, path, commit, sha256, files: fileRecords } }),
    providers: [...PROVIDERS],
    providerAgents: { ...PROVIDER_AGENTS },
    providerSlots: PROVIDER_SLOTS.map((slot) => ({ ...slot })),
    agents: [...AGENTS],
    providerKeyVars: { ...PROVIDER_KEY_VARS },
    // Every Agent that has a Kepler adapter, read from the Kepler multiplexer host.
    // `hermes` has none, so a consumer can tell a launchable session from a
    // Provider that cannot open one.
    agentAdapters: Object.fromEntries(
      AGENTS.filter((agent) => KEPLER_ADAPTERS[agent] !== undefined).map((agent) => [
        agent,
        KEPLER_ADAPTERS[agent],
      ])
    ),
    launchStages: { ...LAUNCH_STAGES },
    stages: Object.keys(DEFAULTS.stages).map((key) => {
      const launchName = launchNameFor(key);
      return {
        key,
        launchName,
        // A Stage in LAUNCH_STAGES is a CLI launch; the one DEFAULTS.stages key
        // with no launch name (GRILL) is the interactive Kepler session.
        interactive: launchName === null,
        defaults: { ...DEFAULTS.stages[key] },
      };
    }),
  };
}

/** The artifact's deterministic bytes. */
export function serializeContract(contract) {
  return `${JSON.stringify(contract, null, 2)}\n`;
}

function walkDiff(path, committed, regenerated, problems) {
  if (isPlainObject(committed) && isPlainObject(regenerated)) {
    const keys = [
      ...Object.keys(committed),
      ...Object.keys(regenerated).filter((key) => !Object.hasOwn(committed, key)),
    ];
    for (const key of keys) {
      walkDiff(path === "" ? key : `${path}.${key}`, committed[key], regenerated[key], problems);
    }
    return;
  }
  if (Array.isArray(committed) && Array.isArray(regenerated)) {
    if (committed.length !== regenerated.length) {
      problems.push(
        `${path}: committed ${committed.length} entries but the generator gives ${regenerated.length}`
      );
    }
    const length = Math.max(committed.length, regenerated.length);
    for (let index = 0; index < length; index += 1) {
      walkDiff(`${path}[${index}]`, committed[index], regenerated[index], problems);
    }
    return;
  }
  if (JSON.stringify(committed) !== JSON.stringify(regenerated)) {
    problems.push(`${path}: committed ${formatForError(committed)} but the generator gives ${formatForError(regenerated)}`);
  }
}

/** A contract without its `source` record: the fields that have one answer even when the commit does not. */
function withoutSource(contract) {
  const { source: _source, ...rest } = contract;
  return rest;
}

/**
 * Every field of a committed contract that the generator's output disagrees
 * with, as one problem per drifted value. Pure: the check's test seam.
 */
export function diffContracts(committed, regenerated) {
  const problems = [];
  walkDiff("", committed, regenerated, problems);
  return problems;
}

function git(root, args) {
  const result = spawnSync("git", args, { cwd: root, encoding: "utf8", maxBuffer: 16 * 1024 * 1024 });
  if (result.error) {
    throw new Error(`cannot run git in ${root} — the DEV_ENV contract check needs a git checkout (${result.error.message})`);
  }
  return result;
}

function normalizeRepoUrl(rawUrl) {
  const raw = String(rawUrl ?? "").trim();
  let path = null;
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(raw)) {
    try {
      const { hostname, pathname } = new URL(raw);
      if (hostname.includes(".")) path = pathname;
    } catch {
      path = null;
    }
  } else {
    const scp = raw.match(/^[^@/]+@[^:/]+:(.+)$/);
    if (scp) path = scp[1];
  }
  const segments =
    path === null
      ? []
      : path
          .replace(/^\/+/, "")
          .replace(/\/+$/, "")
          .replace(/\.git$/, "")
          .split("/")
          .filter(Boolean);
  if (segments.length < 2) {
    throw new Error(`cannot parse a source repo from "${raw}"`);
  }
  return segments.slice(-2).join("/");
}

/** `owner/name` from package.json's `repository` string or `{ url }` object. */
function repoFromRepositoryField(field) {
  const url = typeof field === "string" ? field.trim() : isPlainObject(field) ? field.url : null;
  let repo = null;
  if (isNonBlankString(url)) {
    try {
      repo = normalizeRepoUrl(url);
    } catch {
      repo = null;
    }
  }
  if (repo === null) {
    throw new Error(
      `package.json repository is malformed — ${REPOSITORY_REMEDIATION}, got ${formatForError(field)}`
    );
  }
  return repo;
}

/**
 * The artifact's `source.repo` (`owner/name`), from the checkout's
 * `package.json` `repository` field. A missing or malformed field is a hard
 * error naming `repository`. The origin remote is not consulted.
 */
export function resolveSourceRepo(root = REPO_ROOT) {
  const path = join(root, "package.json");
  let parsed;
  try {
    parsed = JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    throw new Error(
      `package.json repository is missing or malformed — ${REPOSITORY_REMEDIATION} (${error.message})`
    );
  }
  if (!isPlainObject(parsed) || !Object.hasOwn(parsed, "repository")) {
    throw new Error(`package.json repository is missing — ${REPOSITORY_REMEDIATION}`);
  }
  return repoFromRepositoryField(parsed.repository);
}

/** Last commit that touched the source file. No such commit is a hard error. */
function sourceTouchingCommit(root) {
  const result = git(root, ["log", "-1", "--format=%H", "--", SOURCE_PATH]);
  const sha = result.stdout.trim();
  if (result.status !== 0 || !COMMIT_SHA.test(sha)) {
    const detail = result.stderr.trim();
    throw new Error(
      `${SOURCE_PATH} has no commit in ${root}` +
        (detail ? ` (${detail})` : "") +
        " — refusing to stamp a source.commit that never carried the file"
    );
  }
  return sha;
}

/**
 * What a commit carries at the source path, as one `git show` and one byte
 * comparison, in `SOURCE_AT_COMMIT_STATES` terms: `SAME` when the bytes are
 * this tree's, `ABSENT` when the commit has no such path, `DIFFERENT` when it
 * carries other bytes. The emit-side generation guard and the check's problem
 * strings both read this, so the question has one answer.
 */
function sourceAtCommit(root, commit, currentSource) {
  const recorded = git(root, ["show", `${commit}:${SOURCE_PATH}`]);
  if (recorded.status !== 0) return SOURCE_AT_COMMIT_STATES.ABSENT;
  return recorded.stdout === currentSource
    ? SOURCE_AT_COMMIT_STATES.SAME
    : SOURCE_AT_COMMIT_STATES.DIFFERENT;
}

function assertSourceMatchesCommit(root, commit, currentSource) {
  if (sourceAtCommit(root, commit, currentSource) === SOURCE_AT_COMMIT_STATES.SAME) return;
  throw new Error(
    `${SOURCE_PATH} does not match commit ${commit} — commit the source change, then run npm run contract:emit`
  );
}

/**
 * Verify recorded provenance when it is available: if the recorded commit
 * exists in this checkout, it must carry the very `env-defaults.mjs` this
 * tree has. An absent object is normal — a squash merge drops the branch
 * commits, and a shallow clone or a rebased history lacks them — so it is not
 * a problem; the field-by-field regeneration against the committed body is the
 * drift guard that survives those histories. Ancestry is deliberately not
 * required: after a squash merge the recorded commit is no longer an ancestor
 * of `HEAD` even when the object still exists.
 */
function sourceCommitProblems(root, commit, currentSource) {
  const known = git(root, ["cat-file", "-e", `${commit}^{commit}`]);
  if (known.status !== 0) return [];
  switch (sourceAtCommit(root, commit, currentSource)) {
    case SOURCE_AT_COMMIT_STATES.SAME:
      return [];
    case SOURCE_AT_COMMIT_STATES.ABSENT:
      return [
        `${CONTRACT_FILE}: source.commit ${commit} carries no ${SOURCE_PATH} — ${REGENERATE_ARTIFACT}`,
      ];
    case SOURCE_AT_COMMIT_STATES.DIFFERENT:
      return [
        `${CONTRACT_FILE}: source.commit ${commit} carries a different ${SOURCE_PATH} than this tree — the artifact no longer reflects the source; ${REGENERATE_ARTIFACT}`,
      ];
  }
}

/**
 * The usable source record the check's regeneration carries: the recorded repo
 * when it is non-blank, else the `package.json` answer, and the recorded commit
 * only when the record is usable. `usable` is the block's one decision — the
 * regeneration carries a full artifact source record exactly when the recorded
 * repo and commit are both usable. The caller reads the record's fields once
 * and passes them, so the check navigates `committed.source` nowhere else.
 */
function regenerationSource(recordedRepo, commit, commitIsUsable, repoFromPackage) {
  const usable = isNonBlankString(recordedRepo) && commitIsUsable;
  return {
    repo: isNonBlankString(recordedRepo) ? recordedRepo : repoFromPackage,
    commit: usable ? commit : null,
    usable,
  };
}

/**
 * Every problem with the recorded `source.files` list: it must exist, every
 * entry must be a `{ path, sha256 }` record, the paths must be the generator's
 * fixed order, and every digest must match today's bytes. One answer for the
 * list's shape and its drift, so a missing or invalid entry never passes.
 */
function sourceFileProblems(committed, currentFiles) {
  const recorded = committed.source?.files;
  if (!Array.isArray(recorded)) {
    return [
      `${CONTRACT_FILE}: source.files ${formatForError(recorded)} is not the definition-file list — ${REGENERATE_ARTIFACT}`,
    ];
  }
  for (let index = 0; index < recorded.length; index += 1) {
    const entry = recorded[index];
    if (
      !isPlainObject(entry) ||
      !isNonBlankString(entry.path) ||
      typeof entry.sha256 !== "string" ||
      !SOURCE_SHA256.test(entry.sha256)
    ) {
      return [`${CONTRACT_FILE}: source.files[${index}] is not a { path, sha256 } record — ${REGENERATE_ARTIFACT}`];
    }
  }
  const paths = recorded.map(({ path }) => path);
  if (JSON.stringify(paths) !== JSON.stringify(SOURCE_FILES)) {
    return [
      `${CONTRACT_FILE}: source.files lists ${JSON.stringify(paths)} but the generator reads ${JSON.stringify(SOURCE_FILES)} in that order — ${REGENERATE_ARTIFACT}`,
    ];
  }
  return currentFiles.flatMap(({ path, sha256 }, index) => {
    const recordedDigest = recorded[index].sha256;
    return recordedDigest === sha256
      ? []
      : [
          `${CONTRACT_FILE}: source.files[${index}] (${path}) sha256 ${formatForError(recordedDigest)} does not match today's bytes (sha256 ${sha256}) — ${REGENERATE_ARTIFACT}`,
        ];
  });
}

/**
 * Check a checkout's committed artifact against a fresh in-memory
 * regeneration from its recorded source commit: `{ ok, problems }`, no write,
 * no network. Used by the CLI's `--check` and by the tests.
 */
export function checkContract({ root = REPO_ROOT } = {}) {
  const path = join(root, CONTRACT_FILE);
  if (!existsSync(path)) {
    return { ok: false, problems: [`${CONTRACT_FILE}: missing — run npm run contract:emit`] };
  }
  const text = readFileSync(path, "utf8");
  let committed;
  try {
    committed = JSON.parse(text);
  } catch (error) {
    return { ok: false, problems: [`${CONTRACT_FILE}: not valid JSON — ${error.message}`] };
  }
  if (!isPlainObject(committed)) {
    return { ok: false, problems: [`${CONTRACT_FILE}: expected a JSON object — run npm run contract:emit`] };
  }

  const problems = [];
  const recordedRepo = committed.source?.repo;
  const commit = committed.source?.commit;
  const commitIsUsable = typeof commit === "string" && COMMIT_SHA.test(commit);
  const recordedDigest = committed.source?.sha256;
  const currentSource = readFileSync(join(root, SOURCE_PATH), "utf8");
  const currentDigest = digestOf(currentSource);
  const currentFiles = readDefinitionFiles(root);
  if (recordedDigest !== currentDigest) {
    problems.push(
      `${CONTRACT_FILE}: source.sha256 ${formatForError(recordedDigest)} does not match today's ${SOURCE_PATH} (sha256 ${currentDigest}) — ${REGENERATE_ARTIFACT}`
    );
  }
  problems.push(...sourceFileProblems(committed, currentFiles));
  if (!commitIsUsable) {
    problems.push(
      `${CONTRACT_FILE}: source.commit ${formatForError(commit)} is not a full 40-hex commit SHA — ${REGENERATE_ARTIFACT}`
    );
  } else {
    try {
      problems.push(...sourceCommitProblems(root, commit, currentSource));
    } catch (error) {
      problems.push(error.message);
    }
  }

  let repoFromPackage = null;
  try {
    repoFromPackage = resolveSourceRepo(root);
  } catch (error) {
    problems.push(error.message);
  }
  // Rebuild from the recorded repo. package.json validates that field, and
  // the origin remote is not an input, so a fork checkout does not false-drift.
  if (repoFromPackage !== null && recordedRepo !== repoFromPackage) {
    problems.push(
      `${CONTRACT_FILE}: source.repo ${formatForError(recordedRepo)} does not match package.json repository (${repoFromPackage}) — ${REGENERATE_ARTIFACT}`
    );
  }
  const usableSourceRecord = regenerationSource(recordedRepo, commit, commitIsUsable, repoFromPackage);
  if (usableSourceRecord.repo !== null) {
    // Without a usable source record, the record's own checks above already
    // fail the check. The other fields still have one answer, so the
    // regeneration omits the artifact's source record and the diff names their drift.
    const regenerated = buildContract({
      repo: usableSourceRecord.repo,
      path: SOURCE_PATH,
      commit: usableSourceRecord.commit,
      sha256: currentDigest,
      files: currentFiles,
    });
    const reportDrift = (committedShape) => {
      const drift = diffContracts(committedShape, regenerated);
      for (const problem of drift) problems.push(`${CONTRACT_FILE}: ${problem}`);
      return drift;
    };
    if (usableSourceRecord.usable) {
      const drift = reportDrift(committed);
      if (drift.length === 0 && serializeContract(regenerated) !== text) {
        problems.push(
          `${CONTRACT_FILE}: content matches the generator but the bytes do not — run npm run contract:emit (deterministic JSON: two-space indent, trailing newline)`
        );
      }
    } else {
      reportDrift(withoutSource(committed));
    }
  }
  const ok = problems.length === 0;
  return ok && commitIsUsable
    ? { ok: true, problems: [], sourceCommit: commit }
    : { ok, problems };
}

export function generateContract({ root = REPO_ROOT } = {}) {
  const path = join(root, CONTRACT_FILE);
  const check = checkContract({ root });
  if (existsSync(path) && check.ok) {
    console.log(`[OK  ] ${CONTRACT_FILE} unchanged (source commit ${check.sourceCommit})`);
    return;
  }

  const commit = sourceTouchingCommit(root);
  const source = readFileSync(join(root, SOURCE_PATH), "utf8");
  assertSourceMatchesCommit(root, commit, source);
  const repo = resolveSourceRepo(root);
  const files = readDefinitionFiles(root);
  const sha256 = files[0].sha256;
  const contract = buildContract({ repo, path: SOURCE_PATH, commit, sha256, files });
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, serializeContract(contract));
  console.log(`[OK  ] wrote ${CONTRACT_FILE} (source commit ${commit})`);
}

function check(root) {
  const { ok, problems } = checkContract({ root });
  for (const problem of problems) console.log(`[FAIL] ${problem}`);
  if (!ok) {
    console.log(
      `\n${problems.length} problem(s): ${CONTRACT_FILE} is generated output — run \`npm run contract:emit\` and commit the result.`
    );
    process.exitCode = 1;
    return;
  }
  const { source } = JSON.parse(readFileSync(join(root, CONTRACT_FILE), "utf8"));
  console.log(`[OK  ] ${CONTRACT_FILE} is the generator's output for ${source.repo}@${source.commit}`);
}

function main(argv) {
  const unknown = argv.filter((arg) => arg !== "--check");
  if (unknown.length > 0) {
    console.error(
      `unknown argument(s): ${unknown.join(" ")} — usage: node scripts/emit-dev-env-contract.mjs [--check]`
    );
    process.exitCode = 2;
    return;
  }
  if (argv.includes("--check")) {
    check(REPO_ROOT);
    return;
  }
  generateContract({ root: REPO_ROOT });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    console.error(`[FAIL] ${error.message}`);
    process.exitCode = 1;
  }
}

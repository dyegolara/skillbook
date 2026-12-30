#!/usr/bin/env node
/**
 * status-view.mjs — print the chain status view once through the host contract.
 *
 * One pass prints the branch log, the spec's open fix tickets, every chain
 * place on the worktree, and the places whose text carries a FAILED marker for
 * the spec. No host is named here.
 *
 * Usage:
 *   node status-view.mjs <spec>
 */
import { spawnSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { specNumber, stageLabel } from "./chain-wrapper.mjs";
import { chooseHost } from "./host-registry.mjs";

/** True when `text` carries the wrapper's printed FAILED marker, not a quoted echo. */
export function hasFailedMarker(text, spec) {
  const marker = new RegExp(`(^|[^'])FAILED: chain #${specNumber(spec)} `);
  return String(text)
    .split(/\r?\n/)
    .some((line) => marker.test(line));
}

function run(command, args, { cwd, env }) {
  try {
    const ran = spawnSync(command, args, { cwd, env, encoding: "utf8", maxBuffer: 10 * 1024 * 1024 });
    if (ran.error || ran.status !== 0) return null;
    return String(ran.stdout ?? "");
  } catch {
    return null;
  }
}

function branchLines({ worktreePath, env }) {
  const out = run("git", ["-C", worktreePath, "log", "--oneline", "-6"], { env });
  if (out === null) return ["  (unreadable)"];
  const lines = out.split(/\r?\n/).filter(Boolean);
  return lines.length ? lines : ["  (none)"];
}

function ticketLines({ spec, worktreePath, env }) {
  const out = run(
    "gh",
    ["issue", "list", "--state", "open", "--limit", "100", "--json", "number,state,title,parent"],
    { cwd: worktreePath, env }
  );
  if (out === null) return ["  (unreadable)"];
  let issues;
  try {
    issues = JSON.parse(out);
  } catch {
    return ["  (unreadable)"];
  }
  if (!Array.isArray(issues)) return ["  (unreadable)"];
  const number = Number(spec);
  const lines = issues
    .filter((issue) => issue && issue.parent?.number === number)
    .map((issue) => `#${issue.number} ${issue.state} ${String(issue.title ?? "").slice(0, 60)}`);
  return lines.length ? lines : ["  (none)"];
}

async function placeLines({ spec, host, worktreePath, deps }) {
  let places;
  try {
    places = await host.listPlaces({ worktreePath, deps });
  } catch {
    return { chain: ["  (unreadable)"], failed: ["  (unreadable)"] };
  }
  if (!Array.isArray(places)) return { chain: ["  (unreadable)"], failed: ["  (unreadable)"] };
  const chain = places
    .map((place) => String(place.label ?? ""))
    .filter((label) => label.startsWith("chain #"))
    .map((label) => `  ${label}`)
    .sort();
  const statusLabel = stageLabel(spec, "status");
  const checked = await Promise.all(
    places
      .filter((place) => place.label !== statusLabel && String(place.label ?? "").startsWith("chain #"))
      .map(async (place) => {
        try {
          const text = await host.readPlaceText(place, deps);
          return hasFailedMarker(text, spec) ? `  ${place.label}` : null;
        } catch {
          return `  ${place.label} (unreadable)`;
        }
      })
  );
  const failed = checked.filter(Boolean).sort();
  return {
    chain: chain.length ? chain : ["  (none)"],
    failed: failed.length ? failed : ["  (none)"],
  };
}

/** The status view as lines, one pass. */
export async function statusViewLines({ spec, deps = {} }) {
  const number = specNumber(spec);
  const worktreePath = deps.worktreePath ?? process.cwd();
  const env = deps.env ?? process.env;
  const host = await chooseHost({ ...deps, env, worktreePath });
  const contextDeps = { ...deps, env, worktreePath };
  const places = await placeLines({ spec: number, host, worktreePath, deps: contextDeps });
  return [
    `== chain #${number} (software-factory) ==`,
    "-- branch:",
    ...branchLines({ worktreePath, env }),
    "",
    "-- fix tickets:",
    ...ticketLines({ spec: number, worktreePath, env }),
    "",
    "-- chain terminals:",
    ...places.chain,
    "",
    "-- failed stages:",
    ...places.failed,
  ];
}

export async function main(argv = process.argv.slice(2), deps = {}) {
  const [spec] = argv;
  if (spec === undefined || !/^[0-9]+$/.test(spec)) {
    throw new Error("usage: status-view.mjs <spec>");
  }
  const lines = await statusViewLines({ spec, deps });
  const write = deps.write ?? ((line) => process.stdout.write(`${line}\n`));
  for (const line of lines) write(line);
}

if (
  process.argv[1] &&
  realpathSync(fileURLToPath(import.meta.url)) === realpathSync(process.argv[1])
) {
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}

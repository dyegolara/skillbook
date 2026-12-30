#!/usr/bin/env node
/**
 * status-view.mjs — print the chain status view once through the host contract.
 *
 * One pass prints the branch log, the spec's open fix tickets, every chain
 * place on the worktree, and the failed stages the multiplexer host reports
 * for the spec. No multiplexer host is named here.
 *
 * Usage:
 *   node status-view.mjs <spec>
 */
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import {
  ENDED_WITHOUT_HANDOFF_MARKER_REASON,
  ENDED_WITHOUT_HANDOFF_REASON,
  specNumber,
  stageLabel,
} from "./chain-wrapper.mjs";
import { chooseHost } from "./host-registry.mjs";
import { runCli } from "./host-shared.mjs";
import { stalledMarkerPath } from "./stalled-marker.mjs";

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

async function chainPlaceLines({ host, worktreePath, deps }) {
  let places;
  try {
    places = await host.listPlaces({ worktreePath, deps });
  } catch {
    return ["  (unreadable)"];
  }
  if (!Array.isArray(places)) return ["  (unreadable)"];
  const chain = places
    .map((place) => String(place.label ?? ""))
    .filter((label) => label.startsWith("chain #"))
    .map((label) => `  ${label}`)
    .sort();
  return chain.length ? chain : ["  (none)"];
}

/**
 * The stage whose stalled marker carries the ended-without-handoff reason, or
 * null when the marker is absent, unreadable or names another reason. The
 * status view maps the marker value to the wording the failed entry shows.
 */
function endedWithoutHandoffStage({ worktreePath, spec }) {
  try {
    const marker = JSON.parse(readFileSync(stalledMarkerPath(worktreePath, spec), "utf8"));
    if (marker?.reason !== ENDED_WITHOUT_HANDOFF_MARKER_REASON || !marker.stage) return null;
    return marker.stage;
  } catch {
    return null;
  }
}

async function failedStageLines({ spec, host, worktreePath, deps }) {
  let stages;
  try {
    stages = await host.failedStages({ spec, worktreePath, deps });
  } catch {
    return ["  (unreadable)"];
  }
  if (stages === null || !Array.isArray(stages)) return ["  (unreadable)"];
  const endedStage = endedWithoutHandoffStage({ worktreePath, spec });
  const failed = stages
    .map((stage) => {
      const entry =
        endedStage && stage === stageLabel(spec, endedStage)
          ? `${stage} (${ENDED_WITHOUT_HANDOFF_REASON})`
          : `${stage}`;
      return `  ${entry}`;
    })
    .sort();
  return failed.length ? failed : ["  (none)"];
}

/** The status view as lines, one pass. */
export async function statusViewLines({ spec, deps = {} }) {
  const number = specNumber(spec);
  const worktreePath = deps.worktreePath ?? process.cwd();
  const env = deps.env ?? process.env;
  const host = await chooseHost({ ...deps, env, worktreePath });
  const contextDeps = { ...deps, env, worktreePath };
  const chain = await chainPlaceLines({ host, worktreePath, deps: contextDeps });
  const failed = await failedStageLines({ spec: number, host, worktreePath, deps: contextDeps });
  return [
    `== chain #${number} (software-factory) ==`,
    "-- branch:",
    ...branchLines({ worktreePath, env }),
    "",
    "-- fix tickets:",
    ...ticketLines({ spec: number, worktreePath, env }),
    "",
    "-- chain places:",
    ...chain,
    "",
    "-- failed stages:",
    ...failed,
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

runCli({ toolName: "status-view", moduleUrl: import.meta.url, main });

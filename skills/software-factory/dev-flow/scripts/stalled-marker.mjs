#!/usr/bin/env node
/**
 * stalled-marker.mjs — durable stall notice under .scratch/software-factory/
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { chainFilesRelPath } from "./chain-files.mjs";
import { specNumber } from "./chain-wrapper.mjs";
import { parseFlag, runCli } from "./cli.mjs";

export function stalledMarkerRelPath(spec) {
  return chainFilesRelPath(`stalled-${specNumber(spec)}.json`);
}

export function stalledMarkerPath(worktreePath, spec) {
  return join(worktreePath, stalledMarkerRelPath(spec));
}

/**
 * @param {{ worktreePath: string, spec: string|number, stage: string, reason: string, resumeCommand?: string, handoffPath?: string, at?: string }} record
 */
export function writeStalledMarker({ worktreePath, spec, stage, reason, resumeCommand, handoffPath, at }) {
  const path = stalledMarkerPath(worktreePath, spec);
  const body = {
    stage,
    reason,
    at: at ?? new Date().toISOString(),
    ...(resumeCommand ? { resumeCommand } : {}),
    ...(handoffPath ? { handoffPath } : {}),
  };
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(body, null, 2)}\n`, "utf8");
  return path;
}

/**
 * The stage named by a spec's stalled marker when its reason matches, or null
 * when the marker is absent, unreadable or names another reason.
 */
export function stalledMarkerStage({ worktreePath, spec, reason }) {
  let marker;
  try {
    marker = JSON.parse(readFileSync(stalledMarkerPath(worktreePath, spec), "utf8"));
  } catch {
    return null;
  }
  return marker?.reason === reason && marker.stage ? marker.stage : null;
}

export function main(argv = process.argv.slice(2)) {
  const command = argv[0];
  if (command !== "write") {
    throw new Error("usage: stalled-marker.mjs write --worktree <path> --spec <n> --stage <stage> --reason <reason> [--resume <cmd>] [--handoff <path>]");
  }
  const worktreePath = parseFlag(argv, "--worktree");
  const spec = parseFlag(argv, "--spec");
  const stage = parseFlag(argv, "--stage");
  const reason = parseFlag(argv, "--reason");
  const resumeCommand = parseFlag(argv, "--resume");
  const handoffPath = parseFlag(argv, "--handoff");
  if (!worktreePath || !spec || !stage || !reason) {
    throw new Error("write requires --worktree, --spec, --stage, and --reason");
  }
  const path = writeStalledMarker({ worktreePath, spec, stage, reason, resumeCommand, handoffPath });
  process.stdout.write(`${path}\n`);
}

runCli(import.meta.url, main);
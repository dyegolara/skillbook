#!/usr/bin/env node
/**
 * list-shortcuts.mjs — list ponytail shortcut comments added on the branch.
 *
 * Plain ESM per ADR-0002. Reads `git diff <merge-base>...HEAD` and prints every
 * added line that carries a `shortcut:` marker.
 *
 * Usage:
 *   node skills/software-factory/scripts/list-shortcuts.mjs [<merge-base>]
 *   node skills/software-factory/scripts/list-shortcuts.mjs --format json <merge-base>
 */
import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import {
  collectShortcutsFromDiff,
  formatShortcutsMarkdown,
} from "./shortcut-debt.mjs";

export function runGit(args, cwd) {
  const result = spawnSync("git", args, {
    cwd,
    encoding: "utf8",
    maxBuffer: 32 * 1024 * 1024,
  });
  if (result.error) throw new Error(`cannot run git: ${result.error.message}`);
  if (result.status !== 0) {
    const detail = String(result.stderr ?? "").trim();
    throw new Error(`git ${args.join(" ")} failed${detail ? `: ${detail}` : ""}`);
  }
  return String(result.stdout ?? "");
}

export function readBranchShortcuts({
  mergeBase,
  cwd = process.cwd(),
  runGitImpl = runGit,
} = {}) {
  if (typeof mergeBase !== "string" || mergeBase.trim() === "") {
    throw new Error("merge-base ref is required");
  }
  const diff = runGitImpl(["diff", `${mergeBase.trim()}...HEAD`], cwd);
  const shortcuts = collectShortcutsFromDiff(diff);
  return { mergeBase: mergeBase.trim(), shortcuts };
}

export function main(argv = process.argv.slice(2), deps = {}) {
  const write = deps.write ?? ((line) => process.stdout.write(`${line}\n`));
  const cwd = deps.cwd ?? process.cwd();
  const runGitImpl = deps.runGit ?? runGit;

  let format = "markdown";
  const positional = [];
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--format") {
      format = argv[index + 1] ?? format;
      index += 1;
      continue;
    }
    positional.push(arg);
  }

  const mergeBase =
    positional[0] ??
  (() => {
      try {
        return runGitImpl(["merge-base", "origin/main", "HEAD"], cwd).trim();
      } catch {
        throw new Error(
          "usage: list-shortcuts.mjs [<merge-base>] — pass the review fixed point when origin/main is unavailable"
        );
      }
    })();

  const { shortcuts } = readBranchShortcuts({ mergeBase, cwd, runGitImpl });

  if (format === "json") {
    write(JSON.stringify({ mergeBase, shortcuts }, null, 2));
    return shortcuts;
  }
  write(formatShortcutsMarkdown(shortcuts));
  return shortcuts;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    main();
  } catch (error) {
    console.error(`list-shortcuts: ${error.message}`);
    process.exitCode = 1;
  }
}
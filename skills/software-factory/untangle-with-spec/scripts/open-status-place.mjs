#!/usr/bin/env node
/**
 * open-status-place.mjs — open the chain's status place through the host
 * contract. No host is named here.
 */
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { stageLabel } from "./chain-wrapper.mjs";
import { chooseHost } from "./host-registry.mjs";

export async function openStatusPlace({ spec, deps = {} }) {
  const host = await chooseHost(deps);
  const label = stageLabel(spec, "status");
  const write = deps.write ?? ((line) => process.stdout.write(`${line}\n`));
  const worktreePath = deps.worktreePath ?? process.cwd();
  const env = deps.env ?? process.env;
  const result = await host.openPlace({
    kind: "status",
    spec,
    label,
    worktreePath,
    env,
    deps: { ...deps, env, worktreePath },
  });
  for (const line of host.resultLine("open-status-place", result) ?? []) write(line);
  return result;
}

export async function main(argv = process.argv.slice(2)) {
  const spec = argv[0] ?? process.env.SPEC;
  if (typeof spec !== "string" || !/^[0-9]+$/.test(spec)) {
    throw new Error("usage: open-status-place.mjs <spec>");
  }
  return openStatusPlace({ spec });
}

if (
  process.argv[1] &&
  realpathSync(fileURLToPath(import.meta.url)) === realpathSync(process.argv[1])
) {
  main().catch((error) => {
    if (!error.status) console.error(error.message);
    process.exitCode = error.status ?? 1;
  });
}

#!/usr/bin/env node
/**
 * open-status-place.mjs — open the chain's status place through the host
 * contract. No host is named here.
 *
 * On a host with places the place runs the one status command in a loop every
 * 30 seconds, reusing a live status place. A host with no places prints that
 * command and where its stage logs live instead.
 */
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { shellQuote, specNumber, stageLabel } from "./chain-wrapper.mjs";
import { chooseHost } from "./host-registry.mjs";

/** The one command that prints the status view once, runnable from the worktree. */
export function buildStatusCommand({ spec, scriptPath = fileURLToPath(new URL("./status-view.mjs", import.meta.url)) }) {
  return `node ${shellQuote(scriptPath)} ${specNumber(spec)}`;
}

/** The shell loop a status place runs: the view every 30 seconds, with the host's environment. */
export function buildStatusLoop({ command, worktreePath, env = {} }) {
  const assignments = Object.entries(env)
    .filter(([, value]) => value !== undefined && value !== null && value !== "")
    .map(([name, value]) => `${name}=${shellQuote(value)}`);
  const invocation = assignments.length ? `env ${assignments.join(" ")} ${command}` : command;
  return `cd ${shellQuote(worktreePath)} && while true; do clear 2>/dev/null || true; date; ${invocation}; sleep 30; done`;
}

export async function openStatusPlace({ spec, deps = {} }) {
  const host = await chooseHost(deps);
  const label = stageLabel(spec, "status");
  const write = deps.write ?? ((line) => process.stdout.write(`${line}\n`));
  const worktreePath = deps.worktreePath ?? process.cwd();
  const env = deps.env ?? process.env;
  const contextDeps = { ...deps, env, worktreePath };
  const command = buildStatusCommand({ spec });
  const existing = await host.findPlaceByLabel({ label, worktreePath, deps: contextDeps });
  let result;
  if (existing) {
    result = { ...existing, path: existing.path ?? host.name, label, reused: true, command };
  } else {
    const place = await host.openPlace({
      kind: "status",
      spec,
      label,
      worktreePath,
      env,
      statusCommand: command,
      deps: contextDeps,
    });
    if (place?.placeId || place?.terminalId) {
      const placeEnv = host.placeEnv?.({ spec, label, worktreePath, env, deps: contextDeps }) ?? {};
      const loop = buildStatusLoop({ command, worktreePath, env: placeEnv });
      await host.sendText(place, `${loop}\n`, contextDeps);
      result = { ...place, command };
    } else {
      result = place;
    }
  }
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

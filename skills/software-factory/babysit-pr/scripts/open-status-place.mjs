#!/usr/bin/env node
/**
 * open-status-place.mjs — open the chain's status place through the host
 * contract. No multiplexer host is named here.
 *
 * On a multiplexer host with places the place runs the one status command in a
 * loop every 30 seconds, reusing a live status place. A multiplexer host with
 * no places prints that command and where its stage logs live instead.
 */
import { fileURLToPath } from "node:url";
import { shellEnvironmentAssignments, shellQuote, stageLabel } from "./chain-wrapper.mjs";
import { chooseHost } from "./host-registry.mjs";
import { runCli } from "./host-shared.mjs";
import { specNumber } from "./spec-number.mjs";

/** The one command that prints the status view once, runnable from the worktree. */
export function buildStatusCommand({ spec, scriptPath = fileURLToPath(new URL("./status-view.mjs", import.meta.url)) }) {
  return `node ${shellQuote(scriptPath)} ${specNumber(spec)}`;
}

/** The shell loop a status place runs: the view every 30 seconds, with the multiplexer host's environment. */
export function buildStatusLoop({ command, worktreePath, env = {} }) {
  const assignments = shellEnvironmentAssignments(env, { omitEmpty: true });
  const invocation = assignments ? `env ${assignments} ${command}` : command;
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
    result = { ...existing, label, reused: true, command };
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
    if (place.kind === "place" || place.kind === "api") {
      const placeEnv = host.placeEnv({ spec, label, worktreePath, env, deps: contextDeps });
      const loop = buildStatusLoop({ command, worktreePath, env: placeEnv });
      await host.sendText(place, `${loop}\n`, contextDeps);
      result = { ...place, command };
    } else {
      result = place;
    }
  }
  for (const line of host.resultLine("open-status-place", result)) write(line);
  return result;
}

export async function main(argv = process.argv.slice(2)) {
  const spec = argv[0] ?? process.env.SPEC;
  if (typeof spec !== "string" || !/^[0-9]+$/.test(spec)) {
    throw new Error("usage: open-status-place.mjs <spec>");
  }
  return openStatusPlace({ spec });
}

runCli({ toolName: "open-status-place", moduleUrl: import.meta.url, main });

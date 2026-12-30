#!/usr/bin/env node
/**
 * launch-stage.mjs — open the next stage through the host contract.
 *
 * The host is selected by SKILLBOOK_HOST or the registry; the chain script is
 * chain-wrapper.mjs. No host is named here.
 *
 * Usage:
 *   node skills/software-factory/scripts/launch-stage.mjs <stage> <spec> '<pointers>'
 */
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { stageKey } from "./env-defaults.mjs";
import { chooseHost } from "./host-registry.mjs";
import { confirmStarted } from "./host-place.mjs";
import {
  buildResumeCommand,
  buildTerminalInput,
  missingProviderError,
  stageLabel,
  stageSentinel,
  stageSlots,
  writeLaunchScript,
} from "./chain-wrapper.mjs";

function attachHost(result, host) {
  Object.defineProperty(result, "host", { value: host, enumerable: false });
  return result;
}

export async function launchStage({ stage, spec, pointers, flags, deps = {} }) {
  const env = deps.env ?? process.env;
  const worktreePath = deps.worktreePath ?? process.cwd();
  stageKey(stage); // unknown stage is a hard error, before any launch path
  const label = stageLabel(spec, stage); // spec comes from the argument, never a label
  const host = await chooseHost(deps);
  await host.validateArgs?.({ flags, deps, env });
  if (stageSlots(stage, env).length === 0) throw missingProviderError(stage); // an empty order never reaches a launch path

  const scriptPath = writeLaunchScript(stage, spec, pointers, worktreePath, env, {
    workBegunSeconds: deps.workBegunSeconds,
  });
  const input = buildTerminalInput(scriptPath);
  const sentinel = stageSentinel(spec, stage);
  const stallResumeCommand = buildResumeCommand({ stage, spec, pointers, worktreePath, env });
  const context = {
    stage,
    spec,
    pointers,
    flags,
    label,
    worktreePath,
    env,
    deps: { ...deps, env, worktreePath, stallResumeCommand },
  };

  const existing =
    stage === "code-review-loop"
      ? await host.findPlaceByLabel({ label, worktreePath, flags, deps: context.deps })
      : null;
  const place =
    existing !== null && existing !== undefined
      ? await host.openPlace({ ...context, existing })
      : await host.openPlace({ ...context, existing: null, relaunch: false });
  if (place?.detached) {
    const { detached: _detached, ...fallbackResult } = place;
    return attachHost(fallbackResult, host);
  }

  const reused = Boolean(existing) || Boolean(place?.reused);
  const openPlace = () =>
    reused
      ? host.openPlace({ ...context, existing: existing ?? place })
      : host.openPlace({ ...context, existing: null, relaunch: true });
  const inject = (current) => host.sendText(current, input, { ...context.deps, scriptPath });

  await inject(place);
  const confirmed = await confirmStarted({
    place,
    sentinel,
    injectedLine: reused ? input : undefined,
    sleepImpl: deps.sleepImpl,
    readPlaceText: (current) => host.readPlaceText(current, context.deps),
    close: reused ? async () => {} : (current) => host.close(current, context.deps),
    openPlace,
    inject,
  });

  const result = {
    path: confirmed.path ?? place.path ?? "injected",
    label,
    terminalId: confirmed.terminalId ?? confirmed.placeId ?? place.terminalId ?? place.placeId,
    reused,
  };
  const reach = host.reachPlace?.(confirmed) ?? host.reachPlace?.(place) ?? null;
  if (reach) result.reach = reach;
  if (place.missingSpace !== undefined && !reused) result.missingSpace = place.missingSpace;
  if (confirmed.log !== undefined) result.log = confirmed.log;
  if (confirmed.logPath !== undefined) result.log = confirmed.logPath;
  return attachHost(result, host);
}

export async function main(argv = process.argv.slice(2), deps = {}) {
  const [stage, spec, pointers] = argv;
  if (!stage || spec === undefined || pointers === undefined) {
    throw new Error("usage: launch-stage.mjs <stage> <spec> '<pointers>'");
  }
  const flags = argv.slice(3);
  const result = await launchStage({ stage, spec, pointers, flags, deps });
  const write = deps.write ?? ((line) => process.stdout.write(`${line}\n`));
  for (const line of result.host.resultLine("launch-stage", result) ?? []) write(line);
  return result;
}

if (
  process.argv[1] &&
  realpathSync(fileURLToPath(import.meta.url)) === realpathSync(process.argv[1])
) {
  main().catch((error) => {
    console.error(`launch-stage: ${error.message}`);
    process.exitCode = 1;
  });
}

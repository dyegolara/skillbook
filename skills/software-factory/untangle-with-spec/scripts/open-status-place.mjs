#!/usr/bin/env node
/**
 * open-status-place.mjs — open the chain's status place through the host
 * that is already running this conversation.
 *
 * On Kepler, a fresh chain with no `KEPLER_SESSION_ID` stops before any id
 * flags are used. On hc, the place opens without that variable.
 */
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { stageLabel } from "./launch-stage.mjs";
import { chooseHost } from "./host-place.mjs";

export async function openStatusPlace({ spec, deps = {} }) {
  const kind = await chooseHost(deps);
  const label = stageLabel(spec, "status");
  const write = deps.write ?? ((line) => process.stdout.write(`${line}\n`));
  if (kind === "injected") return deps.host.openPlace({ label, worktreePath: deps.worktreePath });
  if (kind === "hc") {
    const { MISSING_SPACE_LINE, openHcPlace } = await import("./host-hc.mjs");
    const place = await openHcPlace({ label, program: ["bash"], deps });
    if (place.missingSpace) write(MISSING_SPACE_LINE);
    return { path: "hc", label, ...place };
  }
  if (kind === "none") {
    write("open-status-place: no multiplexer is hosting this conversation");
    return { path: "none", label };
  }
  const script = fileURLToPath(new URL("./kepler-status.sh", import.meta.url));
  const run = deps.statusSpawn ?? spawnSync;
  const result = await run("bash", [script], {
    cwd: deps.worktreePath ?? process.cwd(),
    env: { ...(deps.env ?? process.env), SPEC: String(spec) },
    encoding: "utf8",
    stdio: deps.statusSpawn ? "pipe" : "inherit",
  });
  if ((result.status ?? 1) !== 0) {
    const error = new Error(`open-status-place: Kepler status place exited ${result.status ?? 1}`);
    error.status = result.status ?? 1;
    throw error;
  }
  return { path: "kepler", label };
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
  (await import("node:fs")).realpathSync((await import("node:url")).fileURLToPath(import.meta.url)) ===
    (await import("node:fs")).realpathSync(process.argv[1])
) {
  main().catch((error) => {
    if (!error.status) console.error(error.message);
    process.exitCode = error.status ?? 1;
  });
}

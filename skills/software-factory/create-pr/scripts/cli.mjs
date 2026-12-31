/**
 * cli.mjs — the shared CLI flag parser and entrypoint bootstrap for helpers.
 *
 * stage-ending.mjs and stalled-marker.mjs read their options through
 * `parseFlag`. Every helper runs its `main` through `runCli` so the invoked
 * script guard, error line and exit code exist once: the stage helpers call
 * `runCli(moduleUrl, main)` for a synchronous `main` whose error message goes
 * to stderr, and the host routes call `runCli({ toolName, moduleUrl, main })`
 * for an async `main` whose hard error goes through `failureLines`.
 */
import { realpathSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";

/** The value after `name` in `argv`, "" when missing or another flag, undefined when absent. */
export function parseFlag(argv, name) {
  const index = argv.indexOf(name);
  if (index === -1) return undefined;
  const value = argv[index + 1];
  if (value === undefined || value.startsWith("--")) return "";
  return value;
}

/**
 * The shared hard-error report for the grill and wake routes: the route's tool
 * name and the error's message, plus the created place's id when the failure
 * happened after the place existed — so nothing is lost silently.
 */
export function failureLines(toolName, error) {
  const lines = [`${toolName}: ${error.message}`];
  if (error.placeId) {
    lines.push(`${toolName}: place ${error.placeId} was already created — terminate it or reuse it`);
  }
  return lines;
}

function isMainModule(moduleUrl) {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(fileURLToPath(moduleUrl)) === realpathSync(process.argv[1]);
  } catch {
    return moduleUrl === pathToFileURL(process.argv[1]).href;
  }
}

function reportCliError(toolName, error) {
  if (toolName) {
    for (const line of failureLines(toolName, error)) process.stderr.write(`${line}\n`);
    process.exitCode = 1;
    return;
  }
  process.stderr.write(`${error.message}\n`);
  process.exit(1);
}

/**
 * Run `main` when `moduleUrl` is the invoked script. `moduleUrl` is the
 * helper's own `import.meta.url` — this module's URL is never the invoked one.
 * A synchronous `main` error prints its message to stderr and exits 1; a host
 * route's `{ toolName, moduleUrl, main }` prints `failureLines`, awaits an
 * async `main`, and sets exit code 1.
 */
export function runCli(moduleUrlOrOptions, mainArgument) {
  const options =
    typeof moduleUrlOrOptions === "string" || moduleUrlOrOptions instanceof URL
      ? { moduleUrl: moduleUrlOrOptions, main: mainArgument }
      : (moduleUrlOrOptions ?? {});
  const { toolName, moduleUrl, main } = options;
  if (!isMainModule(moduleUrl)) return;
  try {
    const result = main();
    if (result && typeof result.then === "function") {
      result.catch((error) => reportCliError(toolName, error));
    }
  } catch (error) {
    reportCliError(toolName, error);
  }
}

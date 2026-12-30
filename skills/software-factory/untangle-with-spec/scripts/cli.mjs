/**
 * cli.mjs — the shared CLI flag parser and entrypoint bootstrap for helpers.
 *
 * stage-ending.mjs and stalled-marker.mjs read their options through
 * `parseFlag`; stage-ending.mjs, stage-done.mjs and stalled-marker.mjs run
 * their `main` through `runCli` so the guard, error line and exit code exist
 * once.
 */
import { pathToFileURL } from "node:url";

/** The value after `name` in `argv`, "" when missing or another flag, undefined when absent. */
export function parseFlag(argv, name) {
  const index = argv.indexOf(name);
  if (index === -1) return undefined;
  const value = argv[index + 1];
  if (value === undefined || value.startsWith("--")) return "";
  return value;
}

/**
 * Run `main` when `moduleUrl` is the invoked script: a thrown error prints its
 * message to stderr and exits 1. `moduleUrl` is the helper's own
 * `import.meta.url` — this module's URL is never the invoked one.
 */
export function runCli(moduleUrl, main) {
  if (process.argv[1] && moduleUrl === pathToFileURL(process.argv[1]).href) {
    try {
      main();
    } catch (error) {
      process.stderr.write(`${error.message}\n`);
      process.exit(1);
    }
  }
}

#!/usr/bin/env node
/**
 * open-grill-session.mjs — actuate the decision-forcing pause through the
 * host contract.
 *
 * The helper resolves the grill's re-entry prompt (with the allowlisted
 * non-secret run pins) and hands the route to the host's openAgent operation.
 * A host that cannot open the grill returns a pause result; the helper prints
 * the manual re-entry route with the reason the host supplied. No host is
 * named here.
 *
 * Usage:
 *   node skills/software-factory/scripts/open-grill-session.mjs <spec> '<re-entry prompt>'
 */
import { fileURLToPath } from "node:url";
import { runPinEnvironment, shellQuote, stageLabel } from "./chain-wrapper.mjs";
import { chooseHost } from "./host-registry.mjs";
import { extractHandoffPath, parseHandoffFlag, runSessionCli } from "./host-place.mjs";

/** Handoff path embedded in a decision-forcing re-entry prompt, if present. */
export function extractGrillHandoffPath(prompt) {
  return extractHandoffPath(prompt) ?? undefined;
}

/** The exact resume command for a paused grill: this helper, prompt, pins and worktree. */
export function buildGrillResumeCommand({ spec, prompt, worktreePath, env = process.env }) {
  const assignments = Object.entries(runPinEnvironment(env))
    .map(([name, value]) => `${name}=${shellQuote(value)}`)
    .join(" ");
  const script = fileURLToPath(new URL("./open-grill-session.mjs", import.meta.url));
  return (
    `cd ${shellQuote(worktreePath)} && ` +
    `${assignments ? `export ${assignments} && ` : ""}` +
    `node ${shellQuote(script)} ${spec} ${shellQuote(prompt)}`
  );
}

/** Stall-marker fields for a grill name collision during launch. */
export function grillStallMarkerDeps({ spec, prompt, worktreePath, env = process.env, deps = {} }) {
  if (deps.stallHandoffPath || deps.stallResumeCommand) {
    return {
      stallHandoffPath: deps.stallHandoffPath,
      stallResumeCommand: deps.stallResumeCommand,
    };
  }
  const handoffPath = extractGrillHandoffPath(prompt);
  if (handoffPath) return { stallHandoffPath: handoffPath };
  const assignments = Object.entries(runPinEnvironment(env))
    .map(([name, value]) => `${name}=${shellQuote(value)}`)
    .join(" ");
  const script = fileURLToPath(new URL("./open-grill-session.mjs", import.meta.url));
  return {
    stallResumeCommand:
      `cd ${shellQuote(worktreePath)} && ` +
      `${assignments ? `export ${assignments} && ` : ""}` +
      `node ${shellQuote(script)} ${spec} '<re-entry prompt from the stalled code-review-loop output>'`,
  };
}

/** Add only the allowlisted, non-secret run pins to a grill re-entry prompt. */
export function withRunPinContext(prompt, env = process.env) {
  const pins = runPinEnvironment(env);
  const assignments = Object.entries(pins)
    .map(([name, value]) => `${name}=${shellQuote(value)}`)
    .join(" ");
  return (
    `${prompt}\n\n` +
    "Run pin configuration for this chain (empty values intentionally select shared defaults):\n" +
    "```json\n" +
    `${JSON.stringify(pins, null, 2)}\n` +
    "```\n" +
    `Prefix the first launch-helper command with \`env ${assignments}\`. ` +
    "Keep this prefix unchanged; launch-stage propagates it to later handoffs and resumes. " +
    "This context contains pin settings only, never provider credentials."
  );
}

/** The manual re-entry route: the pause plus the re-entry prompt, verbatim. */
export function buildPauseLines({ label, prompt, reason }) {
  return [
    `open-grill-session: ${reason} — grill session not opened`,
    `open-grill-session: ${label} paused. Re-enter with /grill-with-spec and this re-entry prompt:`,
    prompt,
  ];
}

/**
 * Hand the grill route to the selected host's `openAgent` operation. The host
 * owns its adapter, its ids, its place and its success words.
 *
 * @param {{ spec: number|string, prompt: string, flags?: unknown, deps?: Object }} options
 */
export async function openGrillSession({ spec, prompt, flags, deps = {} }) {
  const label = stageLabel(spec, "grill-with-spec"); // a bad spec is a hard error before any fetch
  const env = deps.env ?? process.env;
  const reEntryPrompt = withRunPinContext(prompt, env);
  const write = deps.write ?? ((line) => process.stdout.write(`${line}\n`));
  const host = await chooseHost(deps);
  const worktreePath = deps.worktreePath ?? process.cwd();
  const handoffPath = parseHandoffFlag(flags, deps) ?? extractGrillHandoffPath(prompt);
  const resumeCommand = buildGrillResumeCommand({ spec, prompt, worktreePath, env });
  const result = await host.openAgent({
    kind: "grill",
    spec,
    stage: "grill-with-spec",
    label,
    prompt: reEntryPrompt,
    flags,
    worktreePath,
    env,
    deps: {
      ...deps,
      write,
      worktreePath,
      ...grillStallMarkerDeps({ spec, prompt: reEntryPrompt, worktreePath, env: deps.env, deps }),
    },
  });
  const pauseLines =
    (await host.pauseLines({
      kind: "grill",
      spec,
      stage: "grill-with-spec",
      label: result?.label ?? label,
      finding: prompt,
      handoffPath,
      resumeCommand,
      reason: result?.path === "pause" ? result.reason : undefined,
      worktreePath,
      env,
    })) ?? [];
  if (result?.path === "pause") {
    if (pauseLines.length > 0) {
      for (const line of pauseLines) write(line);
    } else {
      for (const line of buildPauseLines({
        label: result.label ?? label,
        prompt: reEntryPrompt,
        reason: result.reason,
      })) {
        write(line);
      }
    }
  } else {
    for (const line of host.resultLine("open-grill-session", result) ?? []) write(line);
    for (const line of pauseLines) write(line);
  }
  return result;
}

export async function main(argv = process.argv.slice(2), deps = {}) {
  const [spec, prompt] = argv;
  if (spec === undefined || prompt === undefined) {
    throw new Error("usage: open-grill-session.mjs <spec> '<re-entry prompt>'");
  }
  return openGrillSession({ spec, prompt, flags: argv.slice(2), deps });
}

runSessionCli({ toolName: "open-grill-session", moduleUrl: import.meta.url, main });

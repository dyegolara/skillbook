/**
 * mux_hosts.mjs — mux filter parsing and xai-only chain env for integration runs.
 */
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULTS, LAUNCH_STAGES, PROVIDER_KEY_VARS } from "../scripts/env-defaults.mjs";
import { homeVars, isolateEnv } from "../harness/isolated_env.mjs";
import { writeExitStub, writeStubGrok } from "../harness/stub-grok.mjs";

export const INTEGRATION_SPEC = "359";

/** Each multiplexer host and the variable that puts its flows on the real one (ADR-0029). The none multiplexer host has no lab. */
export const MUX_LAB_VARS = Object.freeze({
  hc: "HC_LAB_BIN",
  kepler: "KEPLER_SERVER_ROOT",
  tmux: null,
  none: null,
});

export const ALL_MUX_HOSTS = Object.keys(MUX_LAB_VARS);

/**
 * The multiplexer hosts a run covers: MUX_HOSTS as a comma list, any subset
 * of ALL_MUX_HOSTS. Unset or blank means all four.
 * @returns {string[]}
 */
export function parseMuxHosts(env = process.env) {
  const hosts = (env.MUX_HOSTS ?? "")
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean);
  for (const host of hosts) {
    if (!ALL_MUX_HOSTS.includes(host)) {
      throw new Error(`unknown multiplexer host "${host}"; pick from ${ALL_MUX_HOSTS.join(", ")}`);
    }
  }
  return hosts.length ? hosts : [...ALL_MUX_HOSTS];
}

/** The hc session name inside a throwaway home. Short, so the socket path fits. */
export const HC_PROBE_SESSION = "probe";

/**
 * Throwaway HOME and XDG dirs for a real hc probe (ADR-0029). `isolate(base)`
 * drops `HC_OUTSIDE_VARS` from `base` and lays the throwaway home over it.
 * `socket` is where the throwaway core listens.
 */
export function throwawayHcHome() {
  const root = mkdtempSync(join(tmpdir(), "hc-"));
  const env = homeVars(root);
  const isolate = (base = process.env) => ({ ...isolateEnv(base, root), HC_SESSION: HC_PROBE_SESSION });
  const socket = join(env.XDG_STATE_HOME, "herdr-core", HC_PROBE_SESSION, `${HC_PROBE_SESSION}.sock`);
  return { root, env, isolate, socket };
}

/**
 * The model ids the stub slots carry. env-defaults suggests no xai or
 * openrouter model, and the stubs never call one, so these are the suite's
 * one copy of each.
 */
export const STUB_MODELS = Object.freeze({
  xai: "xai/grok-4.7",
  openrouter: "openrouter/google/gemini-2.5-flash",
});

/** A placeholder Provider key: the stubs read none, the slot checks want one set. */
const STUB_KEY = "integration-stub-key";

/** What the status loop prints for the one open sub-issue the stub `gh` lists. */
export const STUB_TICKET_LINE = "#1 OPEN Stub ticket";

/** A `gh` that lists one open sub-issue of the spec, so no place asks GitHub. */
function writeStubGh(bin) {
  const issues = [{ number: 1, state: "OPEN", title: "Stub ticket", parent: { number: Number(INTEGRATION_SPEC) } }];
  writeFileSync(join(bin, "gh"), `#!/bin/sh\necho '${JSON.stringify(issues)}'\n`, { mode: 0o755 });
}

/**
 * xai-only slot env plus stub agents and a stub `gh` in `bin`, first on PATH, isolated from
 * the operator's multiplexer hosts (`isolateEnv`). Removing `root` is the caller's: nothing here does it.
 */
export function buildStubChainEnv({ handoffPath } = {}) {
  const root = mkdtempSync(join(tmpdir(), "skillbook-mux-stub-"));
  const bin = writeStubGrok(root);
  writeExitStub(root, "pi", 1); // the same `bin`
  writeStubGh(bin);
  const env = isolateEnv({
    DEV_ENV_PROVIDER: "xai",
    DEV_ENV_MODEL_GRILL: STUB_MODELS.xai,
    DEV_ENV_EFFORT_GRILL: DEFAULTS.stages.GRILL.effort,
    [PROVIDER_KEY_VARS.xai]: STUB_KEY,
    [PROVIDER_KEY_VARS.openrouter]: STUB_KEY,
    STUB_AGENT_HANDOFF_PATH: handoffPath,
    PATH: `${bin}:${process.env.PATH}`,
  });
  for (const key of Object.values(LAUNCH_STAGES)) {
    env[`DEV_ENV_MODEL_${key}`] = STUB_MODELS.xai;
    env[`DEV_ENV_EFFORT_${key}`] = DEFAULTS.stages[key].effort;
  }
  return { root, env, bin };
}

/** Two-slot order: openrouter/`pi` fails fast, xai/`grok` stub succeeds. */
export function firstMinuteSlotEnv(handoffPath) {
  const { root, env } = buildStubChainEnv({ handoffPath });
  return {
    root,
    env: {
      ...env,
      DEV_ENV_PROVIDER: "",
      DEV_ENV_PROVIDER_FALLBACK_1: "openrouter",
      DEV_ENV_MODEL_FALLBACK_1_DEV_FLOW: STUB_MODELS.openrouter,
      DEV_ENV_EFFORT_FALLBACK_1_DEV_FLOW: DEFAULTS.stages.DEV_FLOW.effort,
      DEV_ENV_PROVIDER_FALLBACK_2: "xai",
      DEV_ENV_MODEL_FALLBACK_2_DEV_FLOW: STUB_MODELS.xai,
      DEV_ENV_EFFORT_FALLBACK_2_DEV_FLOW: DEFAULTS.stages.DEV_FLOW.effort,
    },
  };
}

/**
 * mux_hosts.mjs — mux filter parsing and xai-only chain env for integration runs.
 */
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULTS, LAUNCH_STAGES, stageKey } from "../scripts/env-defaults.mjs";
import { writeExitStub, writeStubGrok } from "../harness/stub-grok.mjs";

export const INTEGRATION_SPEC = "359";

export const ALL_MUX_HOSTS = ["hc", "kepler", "none"];

/**
 * The hosts a run covers: MUX_HOSTS (or MUX_HOST) as a comma list, any subset
 * of ALL_MUX_HOSTS. Unset or blank means all three.
 * @returns {string[]}
 */
export function parseMuxHosts(env = process.env) {
  const hosts = (env.MUX_HOSTS ?? env.MUX_HOST ?? "")
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean);
  for (const host of hosts) {
    if (!ALL_MUX_HOSTS.includes(host)) {
      throw new Error(`unknown mux host "${host}"; pick from ${ALL_MUX_HOSTS.join(", ")}`);
    }
  }
  return hosts.length ? hosts : [...ALL_MUX_HOSTS];
}

/** The hc session name inside a throwaway home. Short, so the socket path fits. */
export const HC_PROBE_SESSION = "probe";

/**
 * Inherited variables that would point hc at a core outside the throwaway
 * home: an explicit socket, the hosting terminal and its socket, a session,
 * and the runtime and bus dirs a systemd user start reads.
 */
export const HC_OUTSIDE_VARS = Object.freeze([
  "HC_SOCKET",
  "HC_SESSION",
  "HC_SCOPE",
  "HC_TERMINAL_ID",
  "HC_TERMINAL_SOCKET",
  "XDG_RUNTIME_DIR",
  "DBUS_SESSION_BUS_ADDRESS",
]);

/**
 * Throwaway HOME and XDG dirs for a real hc probe (ADR-0029). `isolate(base)`
 * drops `HC_OUTSIDE_VARS` from `base` and lays the throwaway home over it.
 * `socket` is where the throwaway core listens.
 */
export function throwawayHcHome() {
  const root = mkdtempSync(join(tmpdir(), "skillbook-hc-probe-"));
  const env = {
    HOME: root,
    XDG_CONFIG_HOME: join(root, ".config"),
    XDG_STATE_HOME: join(root, ".local", "state"),
    XDG_DATA_HOME: join(root, ".local", "share"),
  };
  const isolate = (base = process.env) => {
    const out = { ...base };
    for (const name of HC_OUTSIDE_VARS) delete out[name];
    return { ...out, ...env, HC_SESSION: HC_PROBE_SESSION };
  };
  const socket = join(env.XDG_STATE_HOME, "herdr-core", HC_PROBE_SESSION, `${HC_PROBE_SESSION}.sock`);
  return { root, env, isolate, socket };
}

/**
 * xai-only slot env plus stub agents on PATH. Returns cleanup via the temp root.
 */
export function buildStubChainEnv({ stage = "dev-flow", handoffPath, slotOverrides = {} } = {}) {
  const root = mkdtempSync(join(tmpdir(), "skillbook-mux-stub-"));
  const grokBin = writeStubGrok(root);
  const piBin = writeExitStub(root, "pi", 1);
  const pin = DEFAULTS.stages[stageKey(stage)];
  const env = {
    DEV_ENV_PROVIDER: "xai",
    DEV_ENV_MODEL_GRILL: "xai/grok-4.7",
    DEV_ENV_EFFORT_GRILL: DEFAULTS.stages.GRILL.effort,
    XAI_API_KEY: "integration-stub-key",
    OPENROUTER_API_KEY: "integration-stub-key",
    STUB_AGENT_HANDOFF_PATH: handoffPath,
    INTEGRATION_EXECUTE_SCRIPT: "1",
    PATH: `${grokBin}:${piBin}:${process.env.PATH}`,
    ...slotOverrides,
  };
  for (const key of Object.values(LAUNCH_STAGES)) {
    env[`DEV_ENV_MODEL_${key}`] = "xai/grok-4.7";
    env[`DEV_ENV_EFFORT_${key}`] = DEFAULTS.stages[key].effort;
  }
  return { root, env, grokBin, piBin };
}

/** Two-slot order: openrouter/`pi` fails fast, xai/`grok` stub succeeds. */
export function firstMinuteSlotEnv(handoffPath) {
  const { root, env, grokBin, piBin } = buildStubChainEnv({ handoffPath });
  return {
    root,
    env: {
      ...env,
      DEV_ENV_PROVIDER: "",
      DEV_ENV_PROVIDER_FALLBACK_1: "openrouter",
      DEV_ENV_MODEL_FALLBACK_1_DEV_FLOW: "openrouter/google/gemini-2.5-flash",
      DEV_ENV_EFFORT_FALLBACK_1_DEV_FLOW: DEFAULTS.stages.DEV_FLOW.effort,
      DEV_ENV_PROVIDER_FALLBACK_2: "xai",
      DEV_ENV_MODEL_FALLBACK_2_DEV_FLOW: "xai/grok-4.7",
      DEV_ENV_EFFORT_FALLBACK_2_DEV_FLOW: DEFAULTS.stages.DEV_FLOW.effort,
      PATH: `${piBin}:${grokBin}:${process.env.PATH}`,
    },
  };
}
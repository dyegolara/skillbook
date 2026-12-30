/**
 * host-registry.mjs — the multiplexer hosts in detection order and the one
 * selection point.
 *
 * A host is one module that fills the same contract: detect itself, open a
 * place, send text, read its text, close it, find a place by label on the
 * worktree, list the chain places on the worktree, free the name of a finished
 * place, open an interactive Agent with a prompt, say how a person reaches a
 * place, supply the environment for a command inside one of its places,
 * supply its own result line, and supply any person-pause lines. Adding a host
 * is one module plus one entry in HOSTS.
 */
import { host as hcHost } from "./host-hc.mjs";
import { host as tmuxHost } from "./host-tmux.mjs";
import { host as keplerHost } from "./host-kepler.mjs";
import { host as noneHost } from "./host-none.mjs";

/** The hosts in automatic detection order. */
export const HOSTS = Object.freeze([hcHost, tmuxHost, keplerHost, noneHost]);

/** The operations every registered host implements. */
export const HOST_CONTRACT_OPERATIONS = Object.freeze([
  "detect",
  "usable",
  "validateArgs",
  "openPlace",
  "sendText",
  "readPlaceText",
  "close",
  "findPlaceByLabel",
  "listPlaces",
  "freeFinishedPlaceName",
  "openAgent",
  "reachPlace",
  "placeEnv",
  "resultLine",
  "pauseLines",
]);

export const HOST_ENV_VAR = "SKILLBOOK_HOST";

export function hostByName(name) {
  return HOSTS.find((host) => host.name === name) ?? null;
}

async function selectForcedHost(name, deps) {
  const host = hostByName(name);
  if (!host) {
    throw new Error(
      `unknown ${HOST_ENV_VAR} "${name}" — expected one of ${HOSTS.map((entry) => entry.name).join(", ")}`
    );
  }
  if (!(await host.usable(deps))) {
    throw new Error(`${HOST_ENV_VAR}=${host.name} is not usable in this process`);
  }
  return host;
}

/**
 * The host for this call. An explicit `deps.host` wins first; SKILLBOOK_HOST
 * forces a host and wins over detection and derived Kepler seams; explicit
 * Kepler deps are the suite's next seam; otherwise the registry detects the
 * host in its order.
 */
export async function chooseHost(deps = {}) {
  if (deps.host) return deps.host;
  const env = deps.env ?? process.env;
  const forced = env?.[HOST_ENV_VAR];
  if (forced !== undefined && forced !== null && String(forced).trim() !== "") {
    return selectForcedHost(String(forced).trim(), deps);
  }
  if (deps.apiBase !== undefined || deps.dataDir !== undefined || deps.fetchImpl !== undefined) {
    return hostByName("kepler");
  }
  return detectHost(deps);
}

/**
 * The first host whose own detection accepts this process, then any host with
 * a weaker installed-only signal, then the none host. tmux is therefore chosen
 * inside a session before a readable Kepler directory, and by its binary on
 * PATH only after it.
 */
export async function detectHost(deps = {}) {
  for (const host of HOSTS) {
    if (host === noneHost) continue;
    if (await host.detect(deps)) return host;
  }
  for (const host of HOSTS) {
    if (host === noneHost || typeof host.installed !== "function") continue;
    if (await host.installed(deps)) return host;
  }
  return noneHost;
}

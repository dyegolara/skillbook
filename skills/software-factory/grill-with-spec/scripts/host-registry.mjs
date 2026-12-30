/**
 * host-registry.mjs — the multiplexer hosts in detection order and the one
 * selection point.
 *
 * A multiplexer host is one module that fills the same contract: detect
 * itself and say why (detect, detectReason, installedReason, usable), validate
 * arguments, open a place, send text, read its text, close it, find a place by
 * label on the worktree, list the chain places on the worktree, report failed
 * stages (from its places or its stage logs), free the name of a finished
 * place, open an interactive Agent with a prompt, say how a person reaches a
 * place and how to operate the chain there (reachPlace, reachGuidance,
 * operateGuidance), supply the environment for a command inside one of its
 * places, supply its own result line, and supply any person-pause lines.
 * Adding a multiplexer host is one module plus one entry in HOSTS.
 *
 * Every `openPlace` and `openAgent` result carries a `kind` naming its route:
 * `place` (a multiplexer place), `api` (a multiplexer host API place or
 * session), `nohup` (a detached launch), `none` (no place), `pause` (the grill
 * could not open), or `fallback` (the wake could not open). The launch helper
 * returns a `nohup` result without injection or confirmation; the status
 * helper sends its loop only for `place` or `api`. Every place record and
 * place result carries the multiplexer host's id for that place in `placeId`;
 * no second id field duplicates it, and result lines and callers read
 * `placeId`. Multiplexer hosts may add their own fields for their `resultLine`;
 * the launch helper adds `reach` from the multiplexer host's `reachPlace`.
 */
import { host as hcHost } from "./host-hc.mjs";
import { host as tmuxHost } from "./host-tmux.mjs";
import { host as keplerHost } from "./host-kepler.mjs";
import { host as noneHost } from "./host-none.mjs";
import { HOST_ENV_VAR } from "./host-shared.mjs";

/** The multiplexer hosts in automatic detection order. */
export const HOSTS = Object.freeze([hcHost, tmuxHost, keplerHost, noneHost]);

/** The operations every registered multiplexer host implements. */
export const HOST_CONTRACT_OPERATIONS = Object.freeze([
  "detect",
  "detectReason",
  "installedReason",
  "usable",
  "validateArgs",
  "openPlace",
  "sendText",
  "readPlaceText",
  "close",
  "findPlaceByLabel",
  "listPlaces",
  "failedStages",
  "freeFinishedPlaceName",
  "openAgent",
  "reachPlace",
  "reachGuidance",
  "operateGuidance",
  "placeEnv",
  "resultLine",
  "pauseLines",
]);

export { HOST_ENV_VAR };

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
  return { host, reason: `forced by ${HOST_ENV_VAR}=${host.name}` };
}

async function detectHostWithReason(deps = {}) {
  for (const host of HOSTS) {
    if (host === noneHost) continue;
    if (!(await host.detect(deps))) continue;
    const reason = await host.detectReason(deps);
    return { host, reason: reason ?? "the multiplexer host detected itself" };
  }
  for (const host of HOSTS) {
    if (host === noneHost) continue;
    const reason = await host.installedReason(deps);
    if (reason) return { host, reason };
  }
  return { host: noneHost, reason: await noneHost.detectReason(deps) };
}

/**
 * The selected multiplexer host and the rule that selected it. A
 * caller-injected multiplexer host (`deps.host`) wins first for tests and flow
 * observers; otherwise SKILLBOOK_HOST forces a multiplexer host; otherwise the
 * registry detects the multiplexer host in its order.
 */
export async function resolveHost(deps = {}) {
  if (deps.host) {
    return {
      host: deps.host,
      reason: `multiplexer host injected by the caller (${deps.host.name ?? "unnamed"})`,
    };
  }
  const env = deps.env ?? process.env;
  const forced = env?.[HOST_ENV_VAR];
  if (forced !== undefined && forced !== null && String(forced).trim() !== "") {
    return selectForcedHost(String(forced).trim(), deps);
  }
  return detectHostWithReason(deps);
}

/**
 * The selected multiplexer host for this call; see resolveHost for the
 * selection order.
 */
export async function chooseHost(deps = {}) {
  return (await resolveHost(deps)).host;
}

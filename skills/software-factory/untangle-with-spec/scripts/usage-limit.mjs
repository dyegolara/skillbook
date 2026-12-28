#!/usr/bin/env node
/**
 * usage-limit.mjs — provider usage-limit patterns beside AGENT_COMMANDS (spec #367).
 */
import { pathToFileURL } from "node:url";
import { AGENTS } from "./agent-commands.mjs"; // roster only — patterns stay beside the launch table

/** @typedef {{ limit: true, resetIso: string|null, label: string } | { limit: false }} UsageLimitMatch */

const RESET_CLAUDE =
  /resets?\s+(?:(\d{1,2}):(\d{2})\s*(am|pm)?\s*\(([^)]+)\)|(\d{4}-\d{2}-\d{2}T[\d:.]+Z))/i;

const HTTP_429_WITH_RESET =
  /(?:HTTP\s+)?429(?!\d)[^\n]*(?:reset|retry(?:-after)?|rate limit)|rate limit(?:\s+exceeded)?[^\n]*(?:HTTP\s+)?429(?!\d)/i;
const HTTP_402_LIMIT = /HTTP\s+402(?!\d)|payment required|status:\s*402\b/i;

const PATTERNS = Object.freeze({
  pi: [{ re: /usage limit|rate limit exceeded/i, label: "usage limit" }, { re: HTTP_429_WITH_RESET, label: "usage limit" }],
  opencode: [{ re: HTTP_402_LIMIT, label: "usage limit" }, { re: /usage limit/i, label: "usage limit" }],
  codex: [{ re: /usage limit|rate limit/i, label: "usage limit" }, { re: HTTP_429_WITH_RESET, label: "usage limit" }],
  "claude-code": [
    {
      re: /You've hit your (5-hour|weekly) limit/i,
      label: "claude usage limit",
      parseReset(text, now = new Date()) {
        const m = RESET_CLAUDE.exec(text);
        if (!m) return null;
        if (m[5]) return new Date(m[5]).toISOString();
        const hour = Number(m[1]);
        const minute = Number(m[2]);
        const ampm = m[3]?.toLowerCase();
        let h = hour % 12;
        if (ampm === "pm") h += 12;
        if (ampm === "am" && hour === 12) h = 0;
        const utc = (m[4] || "UTC").toUpperCase();
        const candidate = new Date(now);
        candidate.setUTCHours(h, minute, 0, 0);
        if (candidate.getTime() <= now.getTime()) candidate.setUTCDate(candidate.getUTCDate() + 1);
        if (utc !== "UTC") return candidate.toISOString();
        return candidate.toISOString();
      },
    },
  ],
  "grok-build": [{ re: /prepaid balance|balance used up|usage limit/i, label: "grok usage limit" }],
  copilot: [{ re: /usage limit|rate limit/i, label: "usage limit" }, { re: HTTP_429_WITH_RESET, label: "usage limit" }],
  hermes: [
    { re: /usage limit|rate limit/i, label: "usage limit" },
    { re: HTTP_429_WITH_RESET, label: "usage limit" },
    { re: HTTP_402_LIMIT, label: "usage limit" },
  ],
});

export const USAGE_LIMIT_PATTERNS = PATTERNS;

/**
 * @param {string} agent
 * @param {string} output
 * @param {Date} [now]
 * @returns {UsageLimitMatch}
 */
export function classifyUsageLimit(agent, output, now = new Date()) {
  const rows = PATTERNS[agent];
  if (!rows) return { limit: false };
  const text = String(output);
  for (const row of rows) {
    if (!row.re.test(text)) continue;
    const resetIso = row.parseReset ? row.parseReset(text, now) : parseGenericReset(text);
    return { limit: true, resetIso, label: row.label };
  }
  return { limit: false };
}

function parseGenericReset(text) {
  const iso = text.match(/\d{4}-\d{2}-\d{2}T[\d:.]+Z/);
  if (iso) return iso[0];
  const retry = text.match(/retry(?:-after)?[:\s]+(\d+)/i);
  if (retry) {
    const sec = Number(retry[1]);
    if (Number.isFinite(sec)) return new Date(Date.now() + sec * 1000).toISOString();
  }
  return null;
}

const WAIT_CAP_SECONDS = 6 * 60 * 60;
const RESET_PADDING_SECONDS = 120;
const FALLBACK_WAIT_SECONDS = 30 * 60;

/**
 * @param {{ resetIso: string|null, nowMs: number, waitedSeconds: number }} input
 */
export function computeUsageLimitWaitSeconds({ resetIso, nowMs, waitedSeconds }) {
  const remainingCap = Math.max(0, WAIT_CAP_SECONDS - waitedSeconds);
  if (remainingCap === 0) return 0;
  let targetMs = nowMs + FALLBACK_WAIT_SECONDS * 1000;
  if (resetIso) {
    const resetMs = new Date(resetIso).getTime() + RESET_PADDING_SECONDS * 1000;
    // A passed reset is retried once. Hit again after a wait, it is not a
    // usable reset (an old log timestamp), so the fallback wait applies.
    if (resetMs > nowMs || waitedSeconds === 0) targetMs = resetMs;
  }
  const sleepMs = Math.max(0, targetMs - nowMs);
  const sleepSeconds = Math.min(remainingCap, Math.ceil(sleepMs / 1000));
  if (sleepSeconds === 0 && remainingCap > 0) return 1;
  return sleepSeconds;
}

export function formatWaitingLine({ spec, stage, provider, untilIso }) {
  return `WAITING: chain #${spec} ${stage} on ${provider} usage limit until ${untilIso}`;
}

function readStdin() {
  return new Promise((resolve, reject) => {
    let data = "";
    process.stdin.setEncoding("utf8");
    process.stdin.on("data", (chunk) => {
      data += chunk;
    });
    process.stdin.on("end", () => resolve(data));
    process.stdin.on("error", reject);
  });
}

export async function cli(argv = process.argv.slice(2)) {
  const [command, ...rest] = argv;
  if (command === "classify") {
    const agentIndex = rest.indexOf("--agent");
    const agent = agentIndex === -1 ? undefined : rest[agentIndex + 1];
    if (!agent || !AGENTS.includes(agent)) throw new Error("classify requires --agent <agent>");
    const nowIndex = rest.indexOf("--now");
    const now = nowIndex === -1 ? new Date() : new Date(rest[nowIndex + 1]);
    const output = await readStdin();
    process.stdout.write(`${JSON.stringify(classifyUsageLimit(agent, output, now))}\n`);
    return;
  }
  if (command === "compute-wait") {
    const resetIndex = rest.indexOf("--reset");
    const resetRaw = resetIndex === -1 ? null : rest[resetIndex + 1];
    const resetIso = resetRaw === "null" || resetRaw === undefined ? null : resetRaw;
    const nowIndex = rest.indexOf("--now-ms");
    const nowMs = nowIndex === -1 ? Date.now() : Number(rest[nowIndex + 1]);
    const waitedIndex = rest.indexOf("--waited");
    const waitedSeconds = waitedIndex === -1 ? 0 : Number(rest[waitedIndex + 1]);
    const seconds = computeUsageLimitWaitSeconds({ resetIso, nowMs, waitedSeconds });
    process.stdout.write(`${seconds}\n`);
    return;
  }
  throw new Error("usage: usage-limit.mjs classify --agent <agent> [--now ISO]  |  compute-wait [--reset ISO|null] --now-ms <ms> --waited <sec>");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  cli().catch((error) => {
    process.stderr.write(`${error.message}\n`);
    process.exit(1);
  });
}
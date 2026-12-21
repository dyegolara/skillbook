#!/usr/bin/env node
/**
 * fake-hc.mjs — a PATH stand-in for the hc adapter.
 *
 * Answers the operations the adapter calls: get, run, send, read, kill, rm.
 * It is not the dev-server fake and it does not talk to a live multiplexer.
 */
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export function writeFakeHc(dir, { space, tab, readText }) {
  const bin = join(dir, "bin");
  mkdirSync(bin, { recursive: true });
  const hc = join(bin, "hc");
  writeFileSync(
    hc,
    `#!/usr/bin/env node
const { appendFileSync } = require("node:fs");
const argv = process.argv.slice(2);
appendFileSync(process.env.FAKE_HC_LOG, JSON.stringify(argv) + "\\n");
const command = argv[0];
if (command === "get") {
  process.stdout.write(JSON.stringify({ labels: { "herdr.space": ${JSON.stringify(space)}, "herdr.tab": ${JSON.stringify(tab)} } }));
} else if (command === "run") {
  process.stdout.write(JSON.stringify({ address: "t-fake" }));
} else if (command === "read") {
  process.stdout.write(JSON.stringify({ text: ${JSON.stringify(readText)} }));
} else if (command === "send" || command === "kill" || command === "rm") {
  process.stdout.write("{}");
} else {
  process.stderr.write("fake-hc: unknown " + command + "\\n");
  process.exit(1);
}
`
  );
  chmodSync(hc, 0o755);
  return bin;
}

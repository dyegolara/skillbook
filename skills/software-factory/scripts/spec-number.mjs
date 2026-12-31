/**
 * spec-number.mjs — the one spec-number guard.
 *
 * The wrapper's labels, sentinel and FAILED marker and the stage ending
 * record's path all validate the spec through it. It lives in its own module
 * so the stage ending helper and the wrapper do not import each other.
 */
export function specNumber(spec) {
  const text = String(spec ?? "");
  if (!/^\d+$/.test(text)) {
    throw new Error(`spec must be a number — got "${spec}"`);
  }
  return text;
}

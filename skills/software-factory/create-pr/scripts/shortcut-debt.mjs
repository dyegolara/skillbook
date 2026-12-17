/**
 * shortcut-debt.mjs — classify ponytail `shortcut:` comments for review and PR listing.
 */

/** Lowercase marker substring ponytail places in deliberate shortcut comments. */
export const SHORTCUT_MARKER = "shortcut:";

const PROTECTED_CONCERN_TERMS = [
  "trust",
  "trust-boundary",
  "boundary",
  "auth",
  "authentication",
  "authorization",
  "permission",
  "validate",
  "validation",
  "saniti",
  "security",
  "secret",
  "credential",
  "password",
  "encrypt",
  "crypto",
  "xss",
  "injection",
  "csrf",
  "data-loss",
  "data loss",
  "persist",
  "backup",
  "rollback",
  "transaction",
  "deletion",
  "delete",
  "accessibility",
  "accessible",
  "a11y",
  "aria",
  "wcag",
  "screen reader",
];

const WEAKENING_TERMS = [
  "skip",
  "skipped",
  "skipping",
  "omit",
  "omitting",
  "without",
  "no ",
  "none ",
  "bypass",
  "ignore",
  "ignored",
  "disabl",
  "defer",
  "todo",
  "later",
  "unsafe",
  "unvalidated",
  "unchecked",
];

function normalizeForMatch(text) {
  return String(text ?? "").toLowerCase();
}

/** Comment marker immediately before optional space and `shortcut:` on a source line. */
const SHORTCUT_COMMENT_INTRO =
  /^\s*(?:\/\/|#|\/\*|--|<!--|;)\s*shortcut:|^\s+\*\s*shortcut:/i;

export function extractShortcutText(line) {
  const raw = String(line ?? "");
  if (!SHORTCUT_COMMENT_INTRO.test(raw)) return "";
  const match = /shortcut:\s*(.*)$/i.exec(raw);
  return match ? match[1].trim() : "";
}

export function lineContainsShortcutMarker(line) {
  return SHORTCUT_COMMENT_INTRO.test(String(line ?? ""));
}

/**
 * True when a shortcut comment weakens trust-boundary validation, data-loss
 * handling, security, or accessibility — those stay normal review findings.
 */
export function shortcutWeakensProtectedConcern(commentText) {
  if (!lineContainsShortcutMarker(commentText)) return false;
  const text = normalizeForMatch(commentText);

  const weakens = (term) => {
    const index = text.indexOf(term);
    if (index === -1) return false;
    const windowStart = Math.max(0, index - 48);
    const windowEnd = Math.min(text.length, index + term.length + 48);
    const slice = text.slice(windowStart, windowEnd);
    return WEAKENING_TERMS.some((weak) => slice.includes(weak));
  };

  return PROTECTED_CONCERN_TERMS.some(weakens);
}

/** Accepted debt when ponytail marked a shortcut that does not weaken protected concerns. */
export function shortcutIsAcceptedDebt(commentText) {
  return lineContainsShortcutMarker(commentText) && !shortcutWeakensProtectedConcern(commentText);
}

/** Whether code-review-loop should report the shortcut as a normal finding. */
export function shortcutCountsAsReviewFinding(commentText) {
  return shortcutWeakensProtectedConcern(commentText);
}

/**
 * Collect every `shortcut:` line added on a branch from a unified diff
 * (`git diff <merge-base>...HEAD`).
 */
export function collectShortcutsFromDiff(diffText) {
  const entries = [];
  const lines = String(diffText ?? "").split("\n");
  let currentFile = null;
  let newLine = 0;

  for (const line of lines) {
    if (line.startsWith("diff --git ")) {
      const match = /^diff --git a\/(.+?) b\/(.+)$/.exec(line);
      currentFile = match ? match[2] : null;
      continue;
    }
    if (line.startsWith("+++ ")) {
      const match = /^\+\+\+ b\/(.+)$/.exec(line);
      if (match) currentFile = match[1];
      continue;
    }
    if (line.startsWith("@@")) {
      const match = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
      newLine = match ? Number(match[1]) : 0;
      continue;
    }
    if (!currentFile || newLine === 0) continue;
    if (line.startsWith("+") && !line.startsWith("+++")) {
      const content = line.slice(1);
      if (lineContainsShortcutMarker(content)) {
        entries.push({
          file: currentFile,
          line: newLine,
          text: extractShortcutText(content),
        });
      }
      newLine += 1;
      continue;
    }
    if (line.startsWith(" ")) {
      newLine += 1;
      continue;
    }
    if (line.startsWith("-")) {
      continue;
    }
  }

  return entries;
}

export function formatShortcutsMarkdown(entries) {
  const lines = ["## Deliberate shortcuts", ""];
  if (entries.length === 0) {
    lines.push("No `shortcut:` comments were added on this branch.");
    lines.push("");
    return lines.join("\n");
  }
  lines.push(
    "Ponytail `shortcut:` comments added on the integration branch (review before merge):",
    ""
  );
  for (const entry of entries) {
    lines.push(`- \`${entry.file}:${entry.line}\` — shortcut: ${entry.text}`);
  }
  lines.push("");
  return lines.join("\n");
}
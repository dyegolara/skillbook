import { test } from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath, pathToFileURL } from "node:url";
import { dirname, join } from "node:path";
import {
  collectShortcutsFromDiff,
  formatShortcutsMarkdown,
  lineContainsShortcutMarker,
  shortcutCountsAsReviewFinding,
  shortcutIsAcceptedDebt,
  shortcutWeakensProtectedConcern,
} from "./shortcut-debt.mjs";
import { readBranchShortcuts } from "./list-shortcuts.mjs";

const SAMPLE_DIFF = `diff --git a/lib/foo.mjs b/lib/foo.mjs
index 111..222 100644
--- a/lib/foo.mjs
+++ b/lib/foo.mjs
@@ -1,3 +1,5 @@
 export function foo() {
+  // shortcut: inline helper, upgrade when second caller
   return 1;
 }
diff --git a/lib/bar.mjs b/lib/bar.mjs
index 111..222 100644
--- a/lib/bar.mjs
+++ b/lib/bar.mjs
@@ -4,6 +4,7 @@
 export function bar(req) {
+  // shortcut: skip auth validation on internal route, upgrade before exposure
   return req.user;
 }
`;

test("collectShortcutsFromDiff lists added shortcut lines with file and line", () => {
  const entries = collectShortcutsFromDiff(SAMPLE_DIFF);
  assert.equal(entries.length, 2);
  assert.deepEqual(entries[0], {
    file: "lib/foo.mjs",
    line: 2,
    text: "inline helper, upgrade when second caller",
  });
  assert.deepEqual(entries[1], {
    file: "lib/bar.mjs",
    line: 5,
    text: "skip auth validation on internal route, upgrade before exposure",
  });
});

test("lineContainsShortcutMarker ignores prose, strings, and regex literals", () => {
  assert.equal(
    lineContainsShortcutMarker("- Ponytail `shortcut:` comments are accepted debt"),
    false
  );
  assert.equal(
    lineContainsShortcutMarker(
      'const text = "// shortcut: fake, never a real comment";'
    ),
    false
  );
  assert.equal(
    lineContainsShortcutMarker('const match = /shortcut:\\s*(.*)$/i.exec(line);'),
    false
  );
});

test("lineContainsShortcutMarker accepts comment-introduced shortcut markers", () => {
  assert.equal(lineContainsShortcutMarker("// shortcut: x, y"), true);
  assert.equal(lineContainsShortcutMarker("# shortcut: x, y"), true);
  assert.equal(lineContainsShortcutMarker(" * shortcut: block line, upgrade later"), true);
});

test("collectShortcutsFromDiff ignores added non-comment shortcut mentions", () => {
  const diff = `diff --git a/doc.md b/doc.md
--- a/doc.md
+++ b/doc.md
@@ -1,1 +1,2 @@
 # Title
+- docs mention shortcut: in prose only
diff --git a/lib.mjs b/lib.mjs
--- a/lib.mjs
+++ b/lib.mjs
@@ -1,1 +2,2 @@
 export const x = 1;
+export const y = "shortcut: not a comment";
`;
  assert.equal(collectShortcutsFromDiff(diff).length, 0);
});

test("benign shortcut is accepted debt, not a review finding", () => {
  const text = "// shortcut: one-liner instead of shared helper, upgrade with second caller";
  assert.equal(shortcutIsAcceptedDebt(text), true);
  assert.equal(shortcutWeakensProtectedConcern(text), false);
  assert.equal(shortcutCountsAsReviewFinding(text), false);
});

test("shortcut that weakens trust-boundary validation is a normal finding", () => {
  const text =
    "// shortcut: skip auth validation on internal route, upgrade before exposing endpoint";
  assert.equal(shortcutWeakensProtectedConcern(text), true);
  assert.equal(shortcutIsAcceptedDebt(text), false);
  assert.equal(shortcutCountsAsReviewFinding(text), true);
});

test("formatShortcutsMarkdown renders maintainer-facing entries", () => {
  const markdown = formatShortcutsMarkdown([
    { file: "lib/foo.mjs", line: 2, text: "inline helper, upgrade when second caller" },
  ]);
  assert.match(markdown, /## Deliberate shortcuts/);
  assert.match(markdown, /`lib\/foo\.mjs:2`/);
  assert.match(markdown, /shortcut: inline helper/);
});

test("readBranchShortcuts uses injected git diff", () => {
  const { shortcuts } = readBranchShortcuts({
    mergeBase: "abc123",
    runGitImpl: (args) => {
      assert.deepEqual(args, ["diff", "abc123...HEAD"]);
      return SAMPLE_DIFF;
    },
  });
  assert.equal(shortcuts.length, 2);
});

test("create-pr packaged list-shortcuts imports shortcut-debt from the same folder", async () => {
  const createPrDir = join(dirname(fileURLToPath(import.meta.url)), "../create-pr/scripts");
  const mod = await import(pathToFileURL(join(createPrDir, "list-shortcuts.mjs")));
  assert.equal(typeof mod.readBranchShortcuts, "function");
});
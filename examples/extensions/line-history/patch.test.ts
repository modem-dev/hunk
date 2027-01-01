import { describe, expect, test } from "bun:test";
import { locateOldLine, parsePatch, removedLines } from "./patch";

const PATCH = `diff --git a/a.ts b/a.ts
index 1234567..89abcde 100644
--- a/a.ts
+++ b/a.ts
@@ -2,5 +2,6 @@ header
 keep
-const total = price * count;
-return total;
+const label = "x";
+const total = price * count * tax;
+return total;
 after
--- looks like a header
+++ also looks like one
@@ -20,2 +21,3 @@
 tail
+added alone
 end
`;

describe("patch line mapping", () => {
  test("reads the old blob and is not fooled by changed lines that resemble headers", () => {
    const patch = parsePatch(PATCH);

    expect(patch.oldBlob).toBe("1234567");
    expect(patch.hunks).toHaveLength(2);
    expect(removedLines(patch.hunks[0]!)).toEqual([3, 4, 6]);
  });

  test("maps context, removed, and expanded lines to old line numbers", () => {
    const patch = parsePatch(PATCH);

    expect(locateOldLine(patch, "new", 2)).toMatchObject({ line: 2, relation: "unchanged" });
    expect(locateOldLine(patch, "old", 3)).toMatchObject({ line: 3, relation: "removed" });
    expect(locateOldLine(patch, "new", 1)).toMatchObject({ line: 1, hunkIndex: null });
    expect(locateOldLine(patch, "new", 15)).toMatchObject({ line: 14, hunkIndex: null });
    expect(locateOldLine(patch, "new", 40)).toMatchObject({ line: 38, hunkIndex: null });
  });

  test("pairs a rewritten line by content rather than by position", () => {
    const patch = parsePatch(PATCH);

    expect(locateOldLine(patch, "new", 4)).toMatchObject({ line: 3, relation: "replaced" });
    expect(locateOldLine(patch, "new", 5)).toMatchObject({ line: 4, relation: "replaced" });
    expect(locateOldLine(patch, "new", 3)).toMatchObject({ relation: "near" });
    expect(locateOldLine(patch, "new", 22)).toEqual({ kind: "added", hunkIndex: 1 });
  });

  test("numbers zero-context hunks from the first changed line", () => {
    const patch = parsePatch("@@ -4,0 +5,2 @@\n+one\n+two\n@@ -9 +10,0 @@\n-gone\n");

    expect(locateOldLine(patch, "new", 5)).toEqual({ kind: "added", hunkIndex: 0 });
    expect(locateOldLine(patch, "new", 7)).toMatchObject({ line: 5 });
    expect(locateOldLine(patch, "old", 9)).toMatchObject({ line: 9, relation: "removed" });
    expect(locateOldLine(patch, "new", 12)).toMatchObject({ line: 11 });
  });
});

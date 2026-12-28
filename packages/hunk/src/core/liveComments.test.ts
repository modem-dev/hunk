import { describe, expect, test } from "bun:test";
import { createTestDiffFile, lines } from "../../../../test/helpers/diff-helpers";
import {
  buildLiveComment,
  findDiffFileByPath,
  findHunkIndexForLine,
  resolveCommentTarget,
} from "./liveComments";
import { reviewHunkRanges } from "./review/geometry";

function createExampleDiffFile() {
  return createTestDiffFile({
    after: lines(
      "export const alpha = 2;",
      "export const keep = true;",
      "export const beta = 2;",
      "export const gamma = true;",
    ),
    before: lines("export const alpha = 1;", "export const keep = true;", "export const beta = 1;"),
    context: 3,
    id: "file:example",
    path: "src/example.ts",
    previousPath: "src/example-old.ts",
  });
}

describe("live comment helpers", () => {
  test("finds a diff file by current or previous path", () => {
    const file = createExampleDiffFile();

    expect(findDiffFileByPath([file], "src/example.ts")?.id).toBe(file.id);
    expect(findDiffFileByPath([file], "src/example-old.ts")?.id).toBe(file.id);
    expect(findDiffFileByPath([file], "missing.ts")).toBeUndefined();
  });

  test("prefers the file at a path over a copy made from it", () => {
    const copy = createTestDiffFile({
      after: lines("one", "two"),
      before: lines("one"),
      id: "file:copy",
      path: "src/a-copy.ts",
      previousPath: "src/source.ts",
    });
    const source = createTestDiffFile({
      after: lines("two"),
      before: lines("one"),
      id: "file:source",
      path: "src/source.ts",
    });

    expect(findDiffFileByPath([copy, source], "src/source.ts")?.id).toBe("file:source");
    expect(findDiffFileByPath([copy, source], "src/a-copy.ts")?.id).toBe("file:copy");
  });

  test("maps old/new line numbers onto the covering hunk", () => {
    const file = createExampleDiffFile();

    expect(findHunkIndexForLine(file, "old", 1)).toBe(0);
    expect(findHunkIndexForLine(file, "new", 2)).toBe(0);
    expect(findHunkIndexForLine(file, "new", 40)).toBe(-1);
  });

  test("resolves hunk-wide comment targets to one stable line", () => {
    const file = createExampleDiffFile();

    expect(
      resolveCommentTarget(file, {
        filePath: "src/example.ts",
        hunkIndex: 0,
        summary: "Explain the whole hunk",
      }),
    ).toMatchObject({
      hunkIndex: 0,
      side: "new",
    });
  });

  test("carries STML markup through to the live annotation", () => {
    const comment = buildLiveComment(
      {
        filePath: "src/example.ts",
        side: "new",
        line: 4,
        summary: "Rendered note",
        markup: "<box border>shape</box>",
      },
      "comment-2",
      "2026-03-22T00:00:00.000Z",
      0,
    );

    expect(comment.markup).toBe("<box border>shape</box>");
  });

  test("builds a live MCP comment annotation", () => {
    const comment = buildLiveComment(
      {
        filePath: "src/example.ts",
        side: "new",
        line: 4,
        summary: "Note",
        rationale: "Why this matters",
        author: "Pi",
      },
      "comment-1",
      "2026-03-22T00:00:00.000Z",
      0,
    );

    expect(comment).toMatchObject({
      id: "comment-1",
      source: "mcp",
      author: "Pi",
      filePath: "src/example.ts",
      hunkIndex: 0,
      side: "new",
      line: 4,
      summary: "Note",
      rationale: "Why this matters",
      newRange: [4, 4],
      tags: ["mcp"],
    });
  });

  // Regression: a hunk with one addition surrounded by lots of context used to report
  // newRange = [start, start] (additions-only), so a comment anchored past the leading
  // context fell outside the hunk's range, annotationOverlapsHunk returned false, and
  // the hunk silently disappeared from getAnnotatedHunkIndices / annotated-cursor lists.
  // Fix: reviewHunkRange uses additionCount/deletionCount (header total, includes context)
  // instead of additionLines/deletionLines (just '+' / '-' counts).
  test("includes context lines when one hunk has many context rows around few changes", () => {
    // 12 leading + 1 added + many trailing context lines on the new side.
    const beforeLines = Array.from({ length: 25 }, (_, i) => `line${i + 1}`);
    const afterLines = [...beforeLines.slice(0, 12), "INSERTED", ...beforeLines.slice(12)];

    const file = createTestDiffFile({
      before: lines(...beforeLines),
      after: lines(...afterLines),
      context: 100,
      id: "file:context-heavy",
      path: "src/sparse.ts",
      previousPath: "src/sparse.ts",
    });

    expect(file.metadata.hunks.length).toBe(1);
    const hunk = file.metadata.hunks[0]!;
    expect(hunk.additionLines).toBe(1);

    const range = reviewHunkRanges(hunk);

    // The range must cover the inserted line at position 13 — additions-only bounds
    // would put newEnd at additionStart and miss it.
    expect(range.newRange[1]).toBeGreaterThanOrEqual(13);
    expect(findHunkIndexForLine(file, "new", 13)).toBe(0);
    expect(findHunkIndexForLine(file, "new", 20)).toBe(0);
  });
});

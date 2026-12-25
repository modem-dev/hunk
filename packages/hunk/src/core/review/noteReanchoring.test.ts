import { describe, expect, test } from "bun:test";
import { createTestDiffFile, lines } from "../../../../../test/helpers/diff-helpers";
import { reviewLineAnchor } from "./anchors";
import { projectReviewDocument } from "./document";
import { createReviewAnchorTracker } from "./noteReanchoring";
import type { ReviewFile, ReviewSide } from "./types";

/** Project one before/after pair the way a reload does. */
function createTestVersion(before: string[], after: string[], context = 3): ReviewFile {
  const file = createTestDiffFile({
    before: before.length > 0 ? lines(...before) : "",
    after: lines(...after),
    context,
  });
  return projectReviewDocument([file]).files[0]!;
}

/** Follow one single-line note and return the line it lands on, or undefined when unsure. */
function followTestLine(previous: ReviewFile, next: ReviewFile, line: number, side: ReviewSide) {
  const anchor = reviewLineAnchor(previous.hunks, { hunkIndex: 0, side, line });
  return createReviewAnchorTracker(previous, next)(anchor)?.preferred?.line;
}

const BASE = Array.from({ length: 40 }, (_unused, index) => `base ${index + 1}`);

/** Copy the base with some 1-based lines each replaced by any number of lines. */
function withTestEdits(edits: Record<number, string[]>, source = BASE) {
  return source.flatMap((line, index) => edits[index + 1] ?? [line]);
}

describe("createReviewAnchorTracker", () => {
  test("follows an added line and an unchanged line past an insertion above them", () => {
    const previous = createTestVersion(BASE, withTestEdits({ 20: ["edited"] }));
    const next = createTestVersion(
      BASE,
      withTestEdits({ 19: ["x", "y", "base 19"], 20: ["edited"] }),
    );

    expect(followTestLine(previous, next, 20, "new")).toBe(22);
    expect(followTestLine(previous, next, 21, "new")).toBe(23);
  });

  test("leaves an old-side line where it is and re-resolves the hunk that owns it", () => {
    const previous = createTestVersion(BASE, withTestEdits({ 20: ["edited"] }));
    const next = createTestVersion(BASE, withTestEdits({ 2: ["x", "y"], 20: ["edited"] }));
    const anchor = reviewLineAnchor(previous.hunks, { hunkIndex: 0, side: "old", line: 20 });

    expect(createReviewAnchorTracker(previous, next)(anchor)).toEqual({
      oldRange: [20, 20],
      preferred: { side: "old", line: 20 },
      intersectingHunkIndices: [1],
      ownerHunkIndex: 1,
    });
  });

  test("follows an old-side line when the old file itself moved", () => {
    const previous = createTestVersion(BASE, withTestEdits({ 20: ["edited"] }));
    const nextBase = ["new top", ...BASE];
    const next = createTestVersion(nextBase, withTestEdits({ 21: ["edited"] }, nextBase));

    expect(followTestLine(previous, next, 20, "old")).toBe(21);
    expect(followTestLine(previous, next, 20, "new")).toBe(21);
  });

  test("follows a repeated line through the unchanged lines around it", () => {
    const block = ["function a() {", "}", "function b() {", "}"];
    const previous = createTestVersion([], block);
    const next = createTestVersion([], ["// top", ...block]);

    expect(followTestLine(previous, next, 2, "new")).toBe(3);
    expect(followTestLine(previous, next, 4, "new")).toBe(5);
  });

  test("follows a last line that gained a newline", () => {
    const previous = projectReviewDocument([
      createTestDiffFile({ before: "", after: "first\nlast", context: 3 }),
    ]).files[0]!;

    expect(
      followTestLine(previous, createTestVersion([], ["top", "first", "last", "more"]), 2, "new"),
    ).toBe(3);
  });

  test("does not follow a changed, removed, or duplicated line", () => {
    const previous = createTestVersion([], ["above", "target", "below"]);

    for (const after of [
      ["x", "above", "target!", "below"],
      ["x", "above", "below"],
      ["above", "target", "x", "target", "below"],
    ]) {
      expect(followTestLine(previous, createTestVersion([], after), 2, "new")).toBeUndefined();
    }
  });

  test("does not take a lone bracket elsewhere for the line it was written on", () => {
    const previous = createTestVersion([], ["function a() {", "}"]);
    const next = createTestVersion([], ["const b = [", "];", "if (c) {", "}"]);

    expect(followTestLine(previous, next, 2, "new")).toBeUndefined();
  });

  test("does not choose between adjacent copies when only one side has a landmark", () => {
    const previous = createTestVersion([], ["a", "}", "b"]);

    expect(
      followTestLine(previous, createTestVersion([], ["a", "}", "}", "b edited"]), 2, "new"),
    ).toBeUndefined();
    expect(
      followTestLine(previous, createTestVersion([], ["a edited", "}", "}", "b"]), 2, "new"),
    ).toBeUndefined();
    expect(
      followTestLine(previous, createTestVersion([], ["x", "a", "}", "b edited"]), 2, "new"),
    ).toBe(3);
  });

  test("does not take the same statement in another function for the line that was fixed", () => {
    const guard = (name: string, exit: string) => [
      `function ${name}(value) {`,
      `  if (!value) {`,
      `    ${exit}`,
      `  }`,
      `  return value.${name};`,
      `}`,
    ];
    const previous = createTestVersion([], guard("first", "return null;"));
    const next = createTestVersion(
      [],
      [...guard("first", "throw new Error();"), ...guard("second", "return null;")],
    );

    expect(followTestLine(previous, next, 3, "new")).toBeUndefined();
  });

  test("does not take a different unchanged line with the same text for the noted one", () => {
    const base = withTestEdits({ 10: ["return;"], 30: ["return;"] });
    const previous = createTestVersion(base, withTestEdits({ 11: ["edited"] }, base));
    const next = createTestVersion(base, withTestEdits({ 1: ["x", "y"], 31: ["edited"] }, base));

    expect(followTestLine(previous, next, 10, "new")).toBeUndefined();
  });

  test("does not follow a line the hunks do not show", () => {
    const previous = createTestVersion(BASE, withTestEdits({ 20: ["edited"] }));
    const next = createTestVersion(BASE, withTestEdits({ 2: ["x", "y"], 20: ["edited"] }));

    expect(followTestLine(previous, next, 10, "new")).toBeUndefined();
  });

  test("moves a two-sided range as a whole, or not at all", () => {
    const previous = createTestVersion(BASE, withTestEdits({ 20: ["new a", "new b"] }));
    const anchor = {
      oldRange: [20, 20] as const,
      newRange: [20, 21] as const,
      preferred: { side: "new", line: 21 } as const,
      intersectingHunkIndices: [0],
      ownerHunkIndex: 0,
    };

    const shifted = createTestVersion(
      BASE,
      withTestEdits({ 2: ["x", "y"], 20: ["new a", "new b"] }),
    );
    expect(createReviewAnchorTracker(previous, shifted)(anchor)).toEqual({
      oldRange: [20, 20],
      newRange: [21, 22],
      preferred: { side: "new", line: 22 },
      intersectingHunkIndices: [1],
      ownerHunkIndex: 1,
    });

    const split = createTestVersion(BASE, withTestEdits({ 20: ["new a", "between", "new b"] }));
    expect(createReviewAnchorTracker(previous, split)(anchor)).toBeUndefined();
  });
});

import { describe, expect, test } from "bun:test";
import {
  createTestDiffFile,
  createTestHeaderOnlyDiffFile,
  lines,
} from "../../../../../test/helpers/diff-helpers";
import { createTestLineCursorList } from "../../../../../test/helpers/file-section-helpers";
import type { DiffFile } from "../../core/changeset/model";
import type { LayoutMode } from "../../core/run/commandInputs";
import { reviewGapId } from "../../core/review/expansion";
import { measureDiffSectionGeometry } from "../diff/diffSectionGeometry";
import { resolveTheme } from "../themes";
import {
  buildLineCursors,
  clampLineCursorToViewport,
  createLineCursorStabilizer,
  EMPTY_LINE_CURSORS,
  findLineCursorAt,
  findLineCursorByRows,
  firstLineCursorInHunk,
  resolveLineCursor,
  type LineCursor,
} from "./lineCursors";

const theme = resolveTheme("github-dark-default", null);

/** Enumerate the stops the review stream renders for these files in one layout. */
function cursorsFor(files: DiffFile[], layout: Exclude<LayoutMode, "auto">) {
  return buildLineCursors(
    files,
    files.map((file) => measureDiffSectionGeometry(file, layout, true, theme)),
  );
}

/** Build a file whose single hunk wraps one changed line in context. */
function createContextWrappedFile(id: string, path: string) {
  return createTestDiffFile({
    id,
    path,
    before: lines("one", "two", "three", "four"),
    after: lines("one", "TWO", "three", "four"),
    context: 1,
  });
}

/** Build a file with two separated single-line changes and no context. */
function createTwoHunkFile(id: string, path: string) {
  return createTestDiffFile({
    id,
    path,
    before: lines("a", "b", "c", "d", "e", "f", "g", "h", "i", "j"),
    after: lines("A", "b", "c", "d", "e", "f", "g", "h", "i", "J"),
    context: 0,
  });
}

/** Build a file whose only change sits below a collapsible gap. */
function createCollapsedGapFile() {
  const before = lines("one", "two", "three", "four", "five", "six");
  return createTestDiffFile({
    id: "alpha",
    path: "alpha.ts",
    before,
    after: lines("one", "two", "three", "four", "five", "SIX"),
    context: 1,
  });
}

describe("buildLineCursors", () => {
  test("walks context and changed lines in rendered order", () => {
    const cursors = cursorsFor([createContextWrappedFile("alpha", "alpha.ts")], "unified");

    expect([...cursors]).toEqual([
      {
        fileId: "alpha",
        hunkIndex: 0,
        stableKey: "line:0:context:1:1",
        target: { side: "new", line: 1 },
      },
      {
        fileId: "alpha",
        hunkIndex: 0,
        stableKey: "line:0:old:2",
        target: { side: "old", line: 2 },
      },
      {
        fileId: "alpha",
        hunkIndex: 0,
        stableKey: "line:0:new:2",
        target: { side: "new", line: 2 },
      },
      {
        fileId: "alpha",
        hunkIndex: 0,
        stableKey: "line:0:context:3:3",
        target: { side: "new", line: 3 },
      },
    ]);
  });

  test("keeps old and new line numbering independent across hunks", () => {
    const cursors = cursorsFor([createTwoHunkFile("alpha", "alpha.ts")], "unified");

    expect(
      [...cursors].map((cursor) => ({ hunkIndex: cursor.hunkIndex, ...cursor.target })),
    ).toEqual([
      { hunkIndex: 0, side: "old", line: 1 },
      { hunkIndex: 0, side: "new", line: 1 },
      { hunkIndex: 1, side: "old", line: 10 },
      { hunkIndex: 1, side: "new", line: 10 },
    ]);
  });

  test("pairs a change block's two sides per row in split layout", () => {
    const file = createTestDiffFile({
      id: "alpha",
      path: "alpha.ts",
      before: lines("a", "b", "c"),
      after: lines("A", "B", "C"),
      context: 0,
    });

    expect([...cursorsFor([file], "split")].map((cursor) => cursor.target)).toEqual([
      { side: "old", line: 1 },
      { side: "new", line: 1 },
      { side: "old", line: 2 },
      { side: "new", line: 2 },
      { side: "old", line: 3 },
      { side: "new", line: 3 },
    ]);
  });

  test("walks a change block one column at a time in unified layout", () => {
    const file = createTestDiffFile({
      id: "alpha",
      path: "alpha.ts",
      before: lines("a", "b", "c"),
      after: lines("A", "B", "C"),
      context: 0,
    });

    expect([...cursorsFor([file], "unified")].map((cursor) => cursor.target)).toEqual([
      { side: "old", line: 1 },
      { side: "old", line: 2 },
      { side: "old", line: 3 },
      { side: "new", line: 1 },
      { side: "new", line: 2 },
      { side: "new", line: 3 },
    ]);
  });

  test("stops on the lines an expanded gap reveals", () => {
    const file = createCollapsedGapFile();
    const source = lines("one", "two", "three", "four", "five", "SIX");
    const collapsed = measureDiffSectionGeometry(file, "unified", true, theme);
    const expanded = measureDiffSectionGeometry(
      file,
      "unified",
      true,
      theme,
      [],
      120,
      true,
      false,
      new Set([reviewGapId("before", 0)]),
      { kind: "loaded", text: source },
    );

    const collapsedLines = [...buildLineCursors([file], [collapsed])].map(
      (cursor) => cursor.target.line,
    );
    const expandedLines = [...buildLineCursors([file], [expanded])].map(
      (cursor) => cursor.target.line,
    );

    expect(collapsedLines).not.toContain(1);
    expect(expandedLines).toContain(1);
    expect(expandedLines.length).toBeGreaterThan(collapsedLines.length);
  });

  test("flattens every visible file into one review stream", () => {
    const cursors = [
      ...cursorsFor(
        [createTwoHunkFile("alpha", "alpha.ts"), createTwoHunkFile("beta", "beta.ts")],
        "unified",
      ),
    ];

    expect(cursors).toHaveLength(8);
    expect(cursors.slice(0, 4).every((cursor) => cursor.fileId === "alpha")).toBe(true);
    expect(cursors.slice(4).every((cursor) => cursor.fileId === "beta")).toBe(true);
  });

  test("gives no stops to a file the stream renders no source lines for", () => {
    const empty = createTestHeaderOnlyDiffFile();
    const cursors = cursorsFor([createTwoHunkFile("alpha", "alpha.ts"), empty], "unified");

    expect([...cursors].some((cursor) => cursor.fileId === "alpha")).toBe(true);
    expect([...cursors].some((cursor) => cursor.fileId === empty.id)).toBe(false);
    expect(firstLineCursorInHunk(cursors, empty.id, 0)).toBeNull();
  });

  test("returns nothing when no files are visible", () => {
    expect([...buildLineCursors([], [])]).toEqual([]);
  });

  test("measures rows only for the file being read", () => {
    const files = [createTwoHunkFile("alpha", "alpha.ts"), createTwoHunkFile("beta", "beta.ts")];
    const geometry = files.map((file) => measureDiffSectionGeometry(file, "unified", true, theme));
    Object.defineProperty(geometry[1]!, "rowBounds", {
      get() {
        throw new Error("Reading alpha must not measure beta's rows");
      },
    });

    const cursors = buildLineCursors(files, geometry);

    expect(cursors.first()?.fileId).toBe("alpha");
    expect(firstLineCursorInHunk(cursors, "alpha", 1)?.target.line).toBe(10);
  });
});

describe("createLineCursorStabilizer", () => {
  test("does not rescan an unchanged measurement during unrelated renders", () => {
    const stabilize = createLineCursorStabilizer();
    const measured = cursorsFor([createContextWrappedFile("alpha", "alpha.ts")], "unified");

    expect(stabilize(measured)).toBe(measured);
    expect(stabilize(measured)).toBe(measured);
  });

  test("preserves stable cursor identity across equivalent remeasurement", () => {
    const stabilize = createLineCursorStabilizer();
    const stable = cursorsFor([createContextWrappedFile("alpha", "alpha.ts")], "unified");
    const measured = cursorsFor([createContextWrappedFile("alpha", "alpha.ts")], "unified");

    expect([...measured]).toEqual([...stable]);
    expect(stabilize(stable)).toBe(stable);
    expect(stabilize(measured)).toBe(stable);
  });

  test("replaces the list when any cursor moves to another target", () => {
    const stabilize = createLineCursorStabilizer();
    const previous = cursorsFor([createContextWrappedFile("alpha", "alpha.ts")], "unified");
    const next = cursorsFor([createTwoHunkFile("alpha", "alpha.ts")], "unified");

    stabilize(previous);
    expect([...stabilize(next)]).toEqual([...next]);
  });
});

describe("findLineCursorAt", () => {
  /** Build a file whose inserted line pushes the trailing context onto different side numbers. */
  function createShiftedContextFile() {
    return createTestDiffFile({
      id: "alpha",
      path: "alpha.ts",
      before: lines("one", "two", "three"),
      after: lines("one", "inserted", "two", "three"),
      context: 3,
    });
  }

  test("finds a changed line by the side the patch numbers it on", () => {
    const cursors = cursorsFor([createTwoHunkFile("alpha", "alpha.ts")], "unified");

    expect(findLineCursorAt(cursors, "alpha", "new", 10)?.target).toEqual({
      side: "new",
      line: 10,
    });
    expect(findLineCursorAt(cursors, "alpha", "old", 10)?.target).toEqual({
      side: "old",
      line: 10,
    });
  });

  test("answers a context row to either side's number, even once they diverge", () => {
    // "three" is old line 3 and new line 4 after the insertion; both address the same row.
    const cursors = cursorsFor([createShiftedContextFile()], "unified");
    const byNew = findLineCursorAt(cursors, "alpha", "new", 4);
    const byOld = findLineCursorAt(cursors, "alpha", "old", 3);

    expect(byNew?.stableKey).toBe("line:0:context:3:4");
    expect(byOld).toEqual(byNew);
  });

  test("stays inside the requested file when two files number the same line", () => {
    const cursors = cursorsFor(
      [createTwoHunkFile("alpha", "alpha.ts"), createTwoHunkFile("beta", "beta.ts")],
      "unified",
    );

    expect(findLineCursorAt(cursors, "beta", "new", 1)?.fileId).toBe("beta");
  });

  test("finds no cursor for a line the stream draws no row for", () => {
    // Line 3 is inside the collapsed gap above the only hunk, so nothing measures it.
    const cursors = cursorsFor([createCollapsedGapFile()], "unified");

    expect(findLineCursorAt(cursors, "alpha", "new", 3)).toBeNull();
    expect(findLineCursorAt(cursors, "alpha", "new", 900)).toBeNull();
    expect(findLineCursorAt(cursors, "missing", "new", 6)).toBeNull();
  });
});

describe("firstLineCursorInHunk", () => {
  const cursors = cursorsFor(
    [createTwoHunkFile("alpha", "alpha.ts"), createTwoHunkFile("beta", "beta.ts")],
    "unified",
  );

  test("seeds at the first line of the requested hunk", () => {
    expect(firstLineCursorInHunk(cursors, "beta", 1)).toEqual({
      fileId: "beta",
      hunkIndex: 1,
      stableKey: "line:1:old:10",
      target: { side: "old", line: 10 },
    });
  });

  test("falls back within the file when the hunk is gone", () => {
    expect(firstLineCursorInHunk(cursors, "beta", 7)?.fileId).toBe("beta");
  });

  test("falls back to the top of the stream without a selected file", () => {
    expect(firstLineCursorInHunk(cursors, undefined, 0)).toEqual(cursors.first()!);
  });

  test("returns nothing when the selected file has no navigable lines", () => {
    expect(firstLineCursorInHunk(cursors, "gamma", 0)).toBeNull();
  });

  test("returns nothing when the stream is empty", () => {
    expect(firstLineCursorInHunk(EMPTY_LINE_CURSORS, "alpha", 0)).toBeNull();
  });
});

describe("resolveLineCursor", () => {
  const cursors = cursorsFor([createTwoHunkFile("alpha", "alpha.ts")], "unified");

  test("keeps a cursor that still points at a real line", () => {
    const current = cursors.inFile("alpha")[2]!;
    expect(resolveLineCursor(cursors, current)).toBe(current);
  });

  test("falls back to the same hunk when the line is gone", () => {
    const movedLine: LineCursor = {
      fileId: "alpha",
      hunkIndex: 1,
      stableKey: "line:1:new:42",
      target: { side: "new", line: 42 },
    };

    expect(resolveLineCursor(cursors, movedLine)).toEqual({
      fileId: "alpha",
      hunkIndex: 1,
      stableKey: "line:1:old:10",
      target: { side: "old", line: 10 },
    });
  });

  test("falls back to the same file when the hunk is gone", () => {
    const retiredHunk: LineCursor = {
      fileId: "alpha",
      hunkIndex: 9,
      stableKey: "line:9:new:1",
      target: { side: "new", line: 1 },
    };

    expect(resolveLineCursor(cursors, retiredHunk)?.fileId).toBe("alpha");
  });

  test("gives up when the file left the review stream", () => {
    const filteredOut: LineCursor = {
      fileId: "gamma",
      hunkIndex: 0,
      stableKey: "line:0:new:1",
      target: { side: "new", line: 1 },
    };

    expect(resolveLineCursor(cursors, filteredOut)).toBeNull();
  });

  test("gives up when there is no cursor to resolve", () => {
    expect(resolveLineCursor(cursors, null)).toBeNull();
  });
});

describe("findLineCursorByRows", () => {
  /** Lay out stops at explicit stream rows and jump between them. */
  function jump(rowsByLine: { top: number; height?: number }[], fromTop: number, rows: number) {
    const stops = rowsByLine.map(
      (_, index): LineCursor => ({
        fileId: "alpha",
        hunkIndex: 0,
        stableKey: `line:0:new:${index + 1}`,
        target: { side: "new", line: index + 1 },
      }),
    );
    const boundsOf = (cursor: LineCursor) => {
      const { top, height = 1 } = rowsByLine[cursor.target.line - 1]!;
      return { top, height };
    };
    return (
      findLineCursorByRows({
        boundsOf,
        cursors: createTestLineCursorList(stops),
        fromTop,
        maxGap: 10,
        rows,
        sectionBoundsOf: () => ({ top: 0, height: 1000 }),
      })?.target.line ?? null
    );
  }

  test("counts the rows that wrapped lines and notes draw", () => {
    // Line 2 wraps over four rows, and a six-row note sits below line 3.
    const lines = [{ top: 0 }, { top: 1, height: 4 }, { top: 5 }, { top: 12 }, { top: 13 }];

    expect(jump(lines, 0, 5)).toBe(3);
    expect(jump(lines, 5, 5)).toBe(4);
    expect(jump(lines, 13, -5)).toBe(3);
    // The wrapped line starts exactly four rows up, although it ends below that row.
    expect(jump(lines, 5, -4)).toBe(2);
  });

  test("stops at the ends and reports when no line lies further that way", () => {
    const lines = [{ top: 2 }, { top: 3 }, { top: 4 }];

    expect(jump(lines, 3, 5)).toBe(3);
    expect(jump(lines, 3, -5)).toBe(1);
    expect(jump(lines, 4, 5)).toBeNull();
    expect(jump(lines, 2, -5)).toBeNull();
  });

  test("refuses to pass over more rows than one screen shows", () => {
    // A tall note, then a wrapped line taller than the screen.
    const lines = [{ top: 0 }, { top: 40 }, { top: 41, height: 30 }, { top: 71 }];

    expect(jump(lines, 0, 10)).toBeNull();
    expect(jump(lines, 40, -10)).toBeNull();
    expect(jump(lines, 40, 1)).toBeNull();
  });
});

describe("clampLineCursorToViewport", () => {
  const list = cursorsFor([createTwoHunkFile("alpha", "alpha.ts")], "unified");
  const cursors = [...list];
  const boundsOf = (cursor: LineCursor) => {
    const index = cursors.findIndex((candidate) => candidate.stableKey === cursor.stableKey);
    return index < 0 ? undefined : { top: index, height: 1 };
  };
  const sectionBoundsOf = () => ({ top: 0, height: cursors.length });

  test("leaves a visible current line where it is", () => {
    expect(
      clampLineCursorToViewport({
        boundsOf,
        current: cursors[1]!,
        cursors: list,
        scrollTop: 0,
        sectionBoundsOf,
        viewportHeight: 3,
      }),
    ).toEqual(cursors[1]!);
  });

  test("snaps down to the first visible line after scrolling past it", () => {
    expect(
      clampLineCursorToViewport({
        boundsOf,
        current: cursors[0]!,
        cursors: list,
        scrollTop: 2,
        sectionBoundsOf,
        viewportHeight: 2,
      }),
    ).toEqual(cursors[2]!);
  });

  test("snaps up to the last visible line after scrolling back above it", () => {
    expect(
      clampLineCursorToViewport({
        boundsOf,
        current: cursors[3]!,
        cursors: list,
        scrollTop: 0,
        sectionBoundsOf,
        viewportHeight: 2,
      }),
    ).toEqual(cursors[1]!);
  });

  test("adopts the first visible line when the current one left the stream", () => {
    const retired: LineCursor = {
      fileId: "alpha",
      hunkIndex: 9,
      stableKey: "line:9:new:1",
      target: { side: "new", line: 1 },
    };

    expect(
      clampLineCursorToViewport({
        boundsOf,
        current: retired,
        cursors: list,
        scrollTop: 1,
        sectionBoundsOf,
        viewportHeight: 2,
      }),
    ).toEqual(cursors[1]!);
  });

  test("keeps the current line when there is nothing to clamp to", () => {
    expect(
      clampLineCursorToViewport({
        boundsOf,
        current: cursors[0]!,
        cursors: EMPTY_LINE_CURSORS,
        scrollTop: 40,
        sectionBoundsOf,
        viewportHeight: 4,
      }),
    ).toEqual(cursors[0]!);
  });

  test("restores the remembered stop once the viewport returns to it", () => {
    expect(
      clampLineCursorToViewport({
        boundsOf,
        current: cursors[2]!,
        clampedFrom: cursors[0]!,
        cursors: list,
        scrollTop: 0,
        sectionBoundsOf,
        viewportHeight: 3,
      }),
    ).toEqual(cursors[0]!);
  });

  test("restores the original stop even when a batched return skips intermediate stops", () => {
    expect(
      clampLineCursorToViewport({
        boundsOf,
        current: cursors[3]!,
        clampedFrom: cursors[0]!,
        cursors: list,
        scrollTop: 0,
        sectionBoundsOf,
        viewportHeight: 2,
      }),
    ).toEqual(cursors[0]!);
  });

  test("checks only the original and current stops throughout a long scroll journey", () => {
    const longCursors = Array.from(
      { length: 4096 },
      (_, index): LineCursor => ({
        ...cursors[0]!,
        stableKey: `line:${index}`,
        target: { side: "new", line: index + 1 },
      }),
    );
    const longList = createTestLineCursorList(longCursors);
    let lookupCount = 0;

    /** Count measured lookups without introducing a linear fixture lookup. */
    const countedBoundsOf = (cursor: LineCursor) => {
      lookupCount += 1;
      return { top: cursor.target.line - 1, height: 1 };
    };

    for (let index = 1; index < longCursors.length; index += 1) {
      clampLineCursorToViewport({
        boundsOf: countedBoundsOf,
        current: longCursors[index]!,
        clampedFrom: longCursors[0]!,
        cursors: longList,
        scrollTop: index,
        sectionBoundsOf,
        viewportHeight: 2,
      });
    }

    expect(lookupCount).toBe(2 * (longCursors.length - 1));
  });

  test("keeps the clamped stop while the remembered one is still off-screen", () => {
    expect(
      clampLineCursorToViewport({
        boundsOf,
        current: cursors[2]!,
        clampedFrom: cursors[0]!,
        cursors: list,
        scrollTop: 2,
        sectionBoundsOf,
        viewportHeight: 2,
      }),
    ).toEqual(cursors[2]!);
  });

  describe("across files", () => {
    const files = ["alpha", "beta", "gamma"].map((id) => createTwoHunkFile(id, `${id}.ts`));
    const streamList = cursorsFor(files, "unified");
    const stream = [...streamList];

    /** Leave a two-row header above each file, as the review stream does. */
    const streamBoundsOf = (cursor: LineCursor) => {
      const index = stream.indexOf(cursor);
      return { top: index + 2 * (Math.floor(index / 4) + 1), height: 1 };
    };
    const streamSectionBoundsOf = (fileId: string) => ({
      top: 6 * files.findIndex((file) => file.id === fileId),
      height: 6,
    });

    test("matches an exhaustive scan from every current line at every scroll position", () => {
      for (const current of stream) {
        for (let viewportHeight = 1; viewportHeight <= 7; viewportHeight += 1) {
          for (let scrollTop = 0; scrollTop <= 18; scrollTop += 1) {
            const bottom = scrollTop + viewportHeight;
            const { top } = streamBoundsOf(current);
            const expected =
              top >= scrollTop && top + 1 <= bottom
                ? current
                : top < scrollTop
                  ? (stream.find((cursor) => streamBoundsOf(cursor).top >= scrollTop) ??
                    stream.at(-1))
                  : (stream.findLast((cursor) => streamBoundsOf(cursor).top + 1 <= bottom) ??
                    stream[0]);

            expect(
              clampLineCursorToViewport({
                boundsOf: streamBoundsOf,
                current,
                cursors: streamList,
                scrollTop,
                sectionBoundsOf: streamSectionBoundsOf,
                viewportHeight,
              }),
            ).toBe(expected!);
          }
        }
      }
    });
  });
});

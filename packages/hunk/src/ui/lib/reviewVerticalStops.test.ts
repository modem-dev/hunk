import { describe, expect, test } from "bun:test";
import { createTestDiffFile, lines } from "../../../../../test/helpers/diff-helpers";
import {
  createTestLineCursorList,
  createTestReviewVerticalStops,
  TEST_SECTION_IDENTITIES,
} from "../../../../../test/helpers/file-section-helpers";
import { measureDiffSectionGeometry, type DiffSectionGeometry } from "../diff/diffSectionGeometry";
import { createVisibleAgentNote } from "./agentAnnotations";
import { buildLineCursors, type LineCursor } from "./lineCursors";
import { resolveTheme } from "../themes";
import {
  buildReviewVerticalStops,
  createReviewVerticalStopStabilizer,
  findLineCursorAboveNoteStop,
  findNextReviewNoteStop,
  findNextReviewVerticalStop,
  retainReviewNoteStops,
  type ReviewVerticalStop,
} from "./reviewVerticalStops";

const theme = resolveTheme("github-dark-default", null);

/** Summarize mixed stops for ordering assertions. */
function stopLabel(stop: ReviewVerticalStop) {
  return stop.kind === "note"
    ? `note:${stop.noteId}`
    : `line:${stop.cursor.target.side}:${stop.cursor.target.line}`;
}

describe("review vertical stops", () => {
  for (const layout of ["split", "unified"] as const) {
    test(`${layout} note-free navigation leaves copy-selection rows lazy`, () => {
      const file = createTestDiffFile({
        before: lines("one", "two"),
        after: lines("ONE", "two"),
        context: 1,
      });
      const geometry = measureDiffSectionGeometry(file, layout, true, theme, [], 80);
      const cursors = buildLineCursors([file], [geometry]);
      Object.defineProperty(geometry, "plannedRows", {
        get() {
          throw new Error("Navigation must not materialize copy-selection rows");
        },
      });

      const stops = buildReviewVerticalStops([file], [geometry], cursors);
      expect([...stops.all]).toEqual([...cursors].map((cursor) => ({ kind: "line", cursor })));
    });
  }

  test("places semantic roots and replies after their rendered source line", () => {
    const file = createTestDiffFile({
      id: "alpha",
      path: "alpha.ts",
      before: lines("one", "two", "three", "four", "five"),
      after: lines("one", "two", "THREE", "four", "five"),
      context: 3,
    });
    const notes = [
      createVisibleAgentNote(file.metadata.hunks, {
        id: "root-card",
        annotation: { source: "user", summary: "root", newRange: [3, 3] },
        thread: { noteId: "root", depth: 0 },
      }),
      createVisibleAgentNote(file.metadata.hunks, {
        id: "reply-card",
        annotation: { source: "user", summary: "reply", newRange: [3, 3] },
        thread: { noteId: "reply", parentId: "root", depth: 1 },
      }),
      createVisibleAgentNote(file.metadata.hunks, {
        id: "sidecar-card",
        annotation: { source: "agent", summary: "decoration", newRange: [3, 3] },
      }),
      createVisibleAgentNote(file.metadata.hunks, {
        id: "draft-card",
        annotation: { source: "user-draft", summary: "draft", newRange: [3, 3] },
        source: "draft",
        thread: { noteId: "draft", depth: 0 },
      }),
    ];
    const geometry = measureDiffSectionGeometry(file, "unified", true, theme, notes, 80);
    const cursors = buildLineCursors([file], [geometry]);
    Object.defineProperty(geometry, "plannedRows", {
      get() {
        throw new Error("Navigation must not materialize copy-selection rows");
      },
    });
    const reviewStops = buildReviewVerticalStops([file], [geometry], cursors);
    const stops = [...reviewStops.all];
    const labels = stops.map(stopLabel);
    const changedLine = labels.indexOf("line:new:3");

    expect(labels.slice(changedLine, changedLine + 4)).toEqual([
      "line:new:3",
      "note:root",
      "note:reply",
      "line:new:4",
    ]);
    expect(labels).not.toContain("note:sidecar-card");
    expect(labels).not.toContain("note:draft");

    const root = stops[changedLine + 1]!;
    const reply = findNextReviewVerticalStop(reviewStops, root, 1);
    expect(reply && stopLabel(reply)).toBe("note:reply");
    expect(stopLabel(findNextReviewVerticalStop(reviewStops, reply, -1)!)).toBe("note:root");
    expect(findNextReviewVerticalStop(reviewStops, stops[0]!, -1)).toBe(stops[0]!);
    expect(findNextReviewVerticalStop(reviewStops, stops.at(-1)!, 1)).toBe(stops.at(-1)!);
    expect(findNextReviewVerticalStop(reviewStops, null, -1)).toBe(stops.at(-1)!);
    expect(findNextReviewNoteStop(reviewStops, stops[changedLine]!, 1)?.noteId).toBe("root");
    expect(findNextReviewNoteStop(reviewStops, stops[changedLine + 3]!, -1)?.noteId).toBe("reply");
  });

  for (const layout of ["split", "unified"] as const) {
    test(`${layout} remeasures cached note targets when semantic identity or draft status changes`, () => {
      const file = createTestDiffFile({
        before: lines("one", "two"),
        after: lines("ONE", "two"),
        context: 1,
      });
      const annotation = {
        id: "stable-card",
        source: "user",
        summary: "Same card",
        newRange: [1, 1] as [number, number],
      };
      const variants = [
        { source: "user" as const, noteId: "first-note", expected: ["first-note"] },
        { source: "user" as const, noteId: "replacement-note", expected: ["replacement-note"] },
        { source: "draft" as const, noteId: "replacement-note", expected: [] },
        { source: "user" as const, noteId: "replacement-note", expected: ["replacement-note"] },
      ];
      for (const { source, noteId, expected } of variants) {
        const note = createVisibleAgentNote(file.metadata.hunks, {
          id: "stable-card",
          annotation,
          source,
          thread: { noteId, depth: 0 },
        });
        const geometry = measureDiffSectionGeometry(file, layout, true, theme, [note], 80);
        const stops = buildReviewVerticalStops(
          [file],
          [geometry],
          buildLineCursors([file], [geometry]),
        );
        expect(
          [...stops.all].filter((stop) => stop.kind === "note").map((stop) => stop.noteId),
        ).toEqual(expected);
      }
    });
  }

  test("uses alternate file-view inline-note rows as selectable stops", () => {
    const file = createTestDiffFile({
      id: "alpha",
      path: "alpha.ts",
      before: lines("one", "two"),
      after: lines("ONE", "two"),
      context: 1,
    });
    const first: LineCursor = {
      fileId: file.id,
      hunkIndex: 0,
      stableKey: "line:0:new:1",
      target: { side: "new", line: 1 },
    };
    const second: LineCursor = {
      fileId: file.id,
      hunkIndex: 0,
      stableKey: "line:0:context:2:2",
      target: { side: "new", line: 2 },
    };
    const note = createVisibleAgentNote(file.metadata.hunks, {
      id: "view-card",
      annotation: { source: "user", summary: "view note", newRange: [1, 1] },
      thread: { noteId: "view-note", depth: 0 },
    });
    const geometry = {
      ...TEST_SECTION_IDENTITIES,
      noteStopIdentity: "test-note",
      bodyHeight: 3,
      hunkAnchorRows: new Map(),
      hunkBounds: new Map(),
      hunkSpans: file.metadata.hunks,
      lineNumberDigits: 1,
      plannedRows: [],
      fileViewRows: [
        {
          kind: "file-view-row",
          key: "row-1",
          stableKey: first.stableKey,
          row: { id: "1", spans: [] },
          rowIndex: 0,
        },
        {
          kind: "inline-note",
          key: "note",
          stableKey: "inline-note:view-card",
          annotation: note.annotation,
          anchorRowIndex: 0,
          anchorSide: "new",
          hunkIndex: 0,
          note,
          noteCount: 1,
          noteIndex: 0,
        },
        {
          kind: "file-view-row",
          key: "row-2",
          stableKey: second.stableKey,
          row: { id: "2", spans: [] },
          rowIndex: 1,
        },
      ],
      rowBounds: [
        {
          key: "row-1",
          stableKey: first.stableKey,
          stableKeys: [first.stableKey],
          top: 0,
          height: 1,
        },
        {
          key: "note",
          stableKey: "inline-note:view-card",
          stableKeys: ["inline-note:view-card"],
          top: 1,
          height: 1,
        },
        {
          key: "row-2",
          stableKey: second.stableKey,
          stableKeys: [second.stableKey],
          top: 2,
          height: 1,
        },
      ],
      rowBoundsByKey: new Map(),
      rowBoundsByStableKey: new Map(),
    } satisfies DiffSectionGeometry;

    const reviewStops = buildReviewVerticalStops(
      [file],
      [geometry],
      createTestLineCursorList([first, second]),
    );
    const stops = [...reviewStops.all];
    expect(stops.map(stopLabel)).toEqual(["line:new:1", "note:view-note", "line:new:2"]);
    expect(findNextReviewNoteStop(reviewStops, stops[0]!, 1)?.noteId).toBe("view-note");
    expect(findNextReviewNoteStop(reviewStops, stops[2]!, -1)?.noteId).toBe("view-note");
  });

  test("stabilizes equivalent remeasurements", () => {
    const stabilize = createReviewVerticalStopStabilizer();
    const cursor: LineCursor = {
      fileId: "alpha",
      hunkIndex: 0,
      stableKey: "line:0:new:1",
      target: { side: "new", line: 1 },
    };
    const first = createTestReviewVerticalStops([{ kind: "line", cursor }]);
    const second = createTestReviewVerticalStops([{ kind: "line", cursor: { ...cursor } }]);

    expect(stabilize(first)).toBe(first);
    expect(stabilize(second)).toBe(first);
  });

  test("finds the nearest rendered source line above a note stop within the same file", () => {
    const fileALine: LineCursor = {
      fileId: "alpha",
      hunkIndex: 0,
      stableKey: "line:0:new:4",
      target: { side: "new", line: 4 },
    };
    const fileBLine: LineCursor = {
      fileId: "beta",
      hunkIndex: 0,
      stableKey: "line:0:new:1",
      target: { side: "new", line: 1 },
    };
    const stops = createTestReviewVerticalStops([
      { kind: "line" as const, cursor: fileALine },
      {
        kind: "note" as const,
        fileId: "alpha",
        hunkIndex: 0,
        noteId: "alpha-root",
        stableKey: "inline-note:alpha-root",
      },
      {
        kind: "note" as const,
        fileId: "alpha",
        hunkIndex: 0,
        noteId: "alpha-sibling",
        stableKey: "inline-note:alpha-sibling",
      },
      {
        kind: "note" as const,
        fileId: "beta",
        hunkIndex: 0,
        noteId: "beta-orphan",
        stableKey: "inline-note:beta-orphan",
      },
      { kind: "line" as const, cursor: fileBLine },
    ]);

    expect(findLineCursorAboveNoteStop(stops, "alpha-root")).toEqual(fileALine);
    expect(findLineCursorAboveNoteStop(stops, "alpha-sibling")).toEqual(fileALine);
    expect(findLineCursorAboveNoteStop(stops, "beta-orphan")).toBeNull();
    expect(findLineCursorAboveNoteStop(stops, "missing")).toBeNull();
  });

  test("drops retired note stops without disturbing files that kept theirs", () => {
    const note = (fileId: string, noteId: string): ReviewVerticalStop => ({
      kind: "note",
      fileId,
      hunkIndex: 0,
      noteId,
      stableKey: `inline-note:${noteId}`,
    });
    const stops = createTestReviewVerticalStops([
      note("alpha", "alpha-kept"),
      note("alpha", "alpha-deleted"),
      note("beta", "beta-kept"),
    ]);

    expect(retainReviewNoteStops(stops, () => true)).toBe(stops);

    const retained = retainReviewNoteStops(stops, (noteId) => noteId !== "alpha-deleted");
    expect([...retained.all].map(stopLabel)).toEqual(["note:alpha-kept", "note:beta-kept"]);
    expect(retained.all.inFile("beta")).toBe(stops.all.inFile("beta"));

    // The next measurement still contains the note, so pruning must not pass for that measurement.
    expect([...retained.all.reconcile(stops.all)]).toHaveLength(3);
  });
});

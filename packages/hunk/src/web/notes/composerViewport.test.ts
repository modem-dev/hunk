import { describe, expect, test } from "bun:test";
import { pickNoteLineInView, scrollToShow, type DrawnNoteLine } from "./composerViewport";

const VIEW = { top: 100, bottom: 500 };

/** One 20 px line of a side at a viewport height. */
function createTestDrawnLine(line: number, top: number, side: "old" | "new" = "new") {
  return { address: { side, line }, top, bottom: top + 20 } satisfies DrawnNoteLine;
}

describe("pickNoteLineInView", () => {
  test("keeps the hunk's default line while it is wholly in view", () => {
    const lines = [createTestDrawnLine(1, 100), createTestDrawnLine(10, 290)];
    expect(pickNoteLineInView(lines, { side: "new", line: 1 }, VIEW)).toEqual({
      side: "new",
      line: 1,
    });
  });

  test("moves to the line nearest the middle once the default is off screen or cut off", () => {
    for (const top of [-2000, 90, 490]) {
      const lines = [
        createTestDrawnLine(1, top),
        createTestDrawnLine(8, 200),
        createTestDrawnLine(9, 280),
        createTestDrawnLine(10, 420),
      ];
      expect(pickNoteLineInView(lines, { side: "new", line: 1 }, VIEW).line).toBe(9);
    }
  });

  test("prefers the new side of a split row, whichever column is read first", () => {
    const old = createTestDrawnLine(30, 290, "old");
    const added = createTestDrawnLine(33, 290);
    for (const lines of [
      [old, added],
      [added, old],
    ]) {
      expect(pickNoteLineInView(lines, { side: "new", line: 1 }, VIEW)).toEqual({
        side: "new",
        line: 33,
      });
    }
  });

  test("falls back to the default when nothing of the hunk is in view", () => {
    const fallback = { side: "old", line: 4 } as const;
    expect(pickNoteLineInView([createTestDrawnLine(9, 900)], fallback, VIEW)).toEqual(fallback);
    expect(pickNoteLineInView([], fallback, VIEW)).toEqual(fallback);
  });
});

describe("scrollToShow", () => {
  test("stays put for an extent in view and moves just far enough for one past an edge", () => {
    expect(scrollToShow({ top: 100, bottom: 500 }, VIEW)).toBe(0);
    expect(scrollToShow({ top: 40, bottom: 200 }, VIEW)).toBe(-68);
    expect(scrollToShow({ top: 400, bottom: 560 }, VIEW)).toBe(68);
  });

  test("shows the top of an extent taller than the view", () => {
    expect(scrollToShow({ top: 300, bottom: 900 }, VIEW)).toBe(192);
  });
});

import { afterEach, describe, expect, test } from "bun:test";
import { createTestPatchedDiffFile } from "../../../../../test/helpers/search-fixtures";
import { projectReviewDocument } from "../../core/review/document";
import { findStatusText } from "./FindBar";
import { FIND_DEBOUNCE_MS, FindController } from "./findController";
import type { FindMatch } from "./findSession";

const files = projectReviewDocument([
  createTestPatchedDiffFile("a.ts", "one\n", "foo one\nfoo two\n"),
  createTestPatchedDiffFile("b.ts", "one\n", "foo\n"),
]).files;
const slots = files.map((file) => ({ key: file.key, file }));
let controller: FindController | undefined;

afterEach(() => controller?.dispose());

/** A controller over two files with three matches of `foo`, and the matches it moved to. */
function createTestController() {
  const moves: FindMatch[] = [];
  const created = new FindController({
    position: () => ({ fileKey: files[0]!.key }),
    onMove: (match) => moves.push(match),
  });
  created.setFiles(slots, "unified");
  controller = created;
  return { controller: created, moves };
}

describe("FindController", () => {
  test("searches once typing pauses, and Enter searches at once without skipping a match", async () => {
    const { controller, moves } = createTestController();
    controller.open();
    controller.type("f");
    controller.type("foo");
    expect(moves).toHaveLength(0);

    controller.step("forward");
    expect(moves).toHaveLength(1);
    expect(controller.getSnapshot().status).toEqual({ index: 1, total: 3, counted: true });

    // The pause that was pending does not search again.
    await Bun.sleep(FIND_DEBOUNCE_MS + 30);
    expect(moves).toHaveLength(1);
    controller.type("foo t");
    await Bun.sleep(FIND_DEBOUNCE_MS + 30);
    expect(moves).toHaveLength(2);
    expect(controller.getSnapshot().status).toEqual({ index: 1, total: 1, counted: true });
  });

  test("Shift+Enter before typing pauses goes backward", () => {
    const { controller, moves } = createTestController();
    controller.open();
    controller.type("foo");
    controller.step("backward");
    expect(moves).toHaveLength(1);
    expect(controller.getSnapshot().status).toEqual({ index: 3, total: 3, counted: true });
  });

  test("steps when the typed text ends where it began", () => {
    const { controller, moves } = createTestController();
    controller.open();
    controller.type("foo");
    controller.step("forward");
    controller.type("foox");
    controller.type("foo");
    controller.step("forward");
    expect(moves.map((match) => match.target.line.lineNumber)).toEqual([1, 2]);
  });

  test("marks only the files near the viewport and the current match's file", () => {
    const { controller } = createTestController();
    controller.open();
    controller.setNearby([]);
    controller.type("foo");
    controller.step("forward");
    expect(Object.keys(controller.getMarks())).toEqual([files[0]!.key]);

    controller.setNearby(files.map((file) => file.key));
    const marks = controller.getMarks();
    expect(Object.keys(marks)).toHaveLength(2);

    // Moving the current mark leaves the other file's array alone.
    controller.step("forward");
    expect(controller.getMarks()[files[1]!.key]).toBe(marks[files[1]!.key]!);
    expect(controller.getMarks()[files[0]!.key]).not.toBe(marks[files[0]!.key]!);
  });

  test("closing clears the marks and reopening repeats the query without moving", () => {
    const { controller, moves } = createTestController();
    controller.open();
    controller.type("foo");
    controller.step("forward");
    controller.close();
    expect(controller.getSnapshot().open).toBe(false);
    expect(controller.getMarks()).toEqual({});

    controller.open();
    expect(controller.getSnapshot().query).toBe("foo");
    expect(controller.getSnapshot().status).toEqual({ total: 3, counted: true });
    expect(moves).toHaveLength(1);
  });
});

describe("findStatusText", () => {
  test("names the place, the total before a move, and an unfinished miss", () => {
    expect(findStatusText(undefined, false)).toBe("");
    expect(findStatusText({ index: 3, total: 42, counted: true }, false)).toBe("3 of 42");
    expect(findStatusText({ total: 1, counted: true }, false)).toBe("1 match");
    expect(findStatusText({ total: 1200, counted: true }, false)).toBe("1,200 matches");
    expect(findStatusText({ total: 0, counted: true }, false)).toBe("No matches");
    expect(findStatusText({ total: 0, counted: true }, true)).toBe("No matches yet");
  });
});

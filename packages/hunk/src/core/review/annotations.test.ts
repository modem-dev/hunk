import { describe, expect, test } from "bun:test";
import type { AgentAnnotation } from "../../extension-api/types";
import { reviewSidecarNoteIds } from "./annotations";

const NOTE: AgentAnnotation = { newRange: [8, 8], summary: "Check the bound", rationale: "Why" };

/** Name one annotation on its own. */
function testNoteId(annotation: AgentAnnotation, fileKey = "alpha") {
  return reviewSidecarNoteIds(fileKey, [annotation])[0]!;
}

describe("reviewSidecarNoteIds", () => {
  test("keeps a note's id through edits that leave its text alone", () => {
    expect(testNoteId({ ...NOTE, updatedAt: "2026-01-01T00:00:00.000Z", tags: ["x"] })).toBe(
      testNoteId(NOTE),
    );
    // A producer that names its notes may move them along with the code.
    expect(testNoteId({ ...NOTE, id: "n1", newRange: [20, 20] })).toBe(
      testNoteId({ ...NOTE, id: "n1" }),
    );
  });

  test("renames a note whose text, file, or unnamed place changed", () => {
    const ids = [
      testNoteId(NOTE),
      testNoteId({ ...NOTE, summary: "Check the other bound" }),
      testNoteId({ ...NOTE, rationale: "Another reason" }),
      testNoteId({ ...NOTE, title: "Bound" }),
      testNoteId({ ...NOTE, markup: "<b>Check</b>" }),
      testNoteId({ ...NOTE, newRange: [9, 9] }),
      testNoteId({ ...NOTE, newRange: undefined, oldRange: [8, 8] }),
      testNoteId(NOTE, "beta"),
      testNoteId({ ...NOTE, id: "n1" }),
      testNoteId({ ...NOTE, id: "n1", summary: "Reworded" }),
    ];

    expect(new Set(ids).size).toBe(ids.length);
  });

  test("tells exact repeats apart by order", () => {
    const [first, second] = reviewSidecarNoteIds("alpha", [NOTE, { ...NOTE }]);

    expect(first).toBe(testNoteId(NOTE));
    expect(second).toBe(`${first}:2`);
  });
});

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

  test("tells exact repeats apart only while the file's notes stay the same", () => {
    const other = { ...NOTE, summary: "Other" };
    const repeats = reviewSidecarNoteIds("alpha", [NOTE, NOTE, other]);

    expect(new Set(repeats).size).toBe(3);
    expect(reviewSidecarNoteIds("alpha", [{ ...NOTE }, { ...NOTE }, { ...other }])).toEqual(
      repeats,
    );
    // A note that is not repeated keeps the id it has on its own.
    expect(repeats[2]).toBe(testNoteId(other));

    for (const edited of [
      [NOTE],
      [other, NOTE],
      [other, NOTE, NOTE],
      [NOTE, NOTE, NOTE],
      [NOTE, NOTE, { ...other, summary: "Other, reworded" }],
    ]) {
      const ids = reviewSidecarNoteIds("alpha", edited);
      expect(ids.filter((id) => repeats.slice(0, 2).includes(id))).toEqual([]);
    }
  });

  test("does not match repeats that share a producer id after they trade lines", () => {
    const near = { ...NOTE, id: "n1" };
    const far = { ...near, newRange: [20, 20] as [number, number] };
    const before = reviewSidecarNoteIds("alpha", [near, far]);

    expect(reviewSidecarNoteIds("alpha", [far, near]).some((id) => before.includes(id))).toBe(
      false,
    );
  });
});

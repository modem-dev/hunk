import { describe, expect, test } from "bun:test";
import { createTestPartialDiffFile } from "../../../../../test/helpers/diff-helpers";
import { projectReviewDocument } from "./document";
import { reviewNoteDiffExcerpt } from "./noteExcerpt";
import { createInitialReviewState } from "./state";
import type { ReviewLineRange } from "./types";
import { changesetFromPatch } from "../changeset/fromPatch";

const PATCH = [
  "diff --git a/a.ts b/a.ts",
  "--- a/a.ts",
  "+++ b/a.ts",
  "@@ -3,3 +3,4 @@",
  " three",
  "-four",
  "+FOUR",
  "+extra",
  " five",
  "@@ -20,2 +21,2 @@",
  "-twenty",
  "+TWENTY",
  " twenty-one",
  "",
].join("\n");

/** Review state over a partial two-hunk patch, whose array indices differ from line numbers. */
function createTestExcerptState() {
  return createInitialReviewState(
    projectReviewDocument(changesetFromPatch(PATCH, "test", "repo", null).files),
  );
}

/** Quote one range pair from a state's only file. */
function excerptOf(
  state: ReturnType<typeof createTestExcerptState>,
  ranges: { oldRange?: ReviewLineRange; newRange?: ReviewLineRange },
) {
  return reviewNoteDiffExcerpt(state, {
    fileKey: state.document.files[0]!.key,
    anchor: { ...ranges, intersectingHunkIndices: [] },
  });
}

describe("reviewNoteDiffExcerpt", () => {
  test("quotes the covered lines of each side in diff order", () => {
    const state = createTestExcerptState();

    expect(excerptOf(state, { newRange: [4, 6] })).toEqual(["+FOUR", "+extra", " five"]);
    expect(excerptOf(state, { oldRange: [4, 4] })).toEqual(["-four"]);
    expect(excerptOf(state, { oldRange: [3, 4], newRange: [3, 4] })).toEqual([
      " three",
      "-four",
      "+FOUR",
    ]);
    expect(excerptOf(state, { newRange: [21, 21] })).toEqual(["+TWENTY"]);
  });

  test("quotes an opened gap's line once its source is loaded, and nothing before", () => {
    const state = createTestExcerptState();
    const file = state.document.files[0]!;
    expect(excerptOf(state, { newRange: [8, 8] })).toEqual([]);

    const source = Array.from({ length: 22 }, (_unused, index) => `source ${index + 1}`);
    const opened = {
      ...state,
      expandedGaps: [{ fileKey: file.key, gapId: "before:1", expanded: true }],
      sourceStatusByFileKey: {
        [file.key]: { kind: "loaded" as const, text: `${source.join("\n")}\n` },
      },
    };
    expect(excerptOf(opened, { newRange: [8, 8] })).toEqual([" source 8"]);
    expect(excerptOf(opened, { newRange: [21, 21] })).toEqual(["+TWENTY"]);

    // Closing a gap keeps its entry and its loaded source, but its lines are hidden again.
    const closed = {
      ...opened,
      expandedGaps: [{ fileKey: file.key, gapId: "before:1", expanded: false }],
    };
    expect(excerptOf(closed, { newRange: [8, 8] })).toEqual([]);
  });

  test("quotes only the shown lines of a gap opened part of the way", () => {
    const state = createTestExcerptState();
    const fileKey = state.document.files[0]!.key;
    const source = Array.from({ length: 22 }, (_unused, index) => `source ${index + 1}`);
    const opened = {
      ...state,
      expandedGaps: [{ fileKey, gapId: "before:1", expanded: true, shownLines: 2 }],
      sourceStatusByFileKey: {
        [fileKey]: { kind: "loaded" as const, text: `${source.join("\n")}\n` },
      },
    };

    // The gap grows upwards from the hunk at new line 21, so only lines 19 and 20 show.
    expect(excerptOf(opened, { newRange: [8, 8] })).toEqual([]);
    expect(excerptOf(opened, { newRange: [18, 21] })).toEqual([
      " source 19",
      " source 20",
      "+TWENTY",
    ]);
  });

  test("quotes a line after the last hunk once the rest of the file is opened", () => {
    const before = Array.from({ length: 20 }, (_unused, index) => `line ${index + 1}\n`).join("");
    const after = before.replace("line 5\n", "changed\n");
    const state = createInitialReviewState(
      projectReviewDocument([createTestPartialDiffFile({ before, after })]),
    );
    const fileKey = state.document.files[0]!.key;
    expect(excerptOf(state, { newRange: [19, 20] })).toEqual([]);

    const opened = {
      ...state,
      expandedGaps: [{ fileKey, gapId: "trailing:0", expanded: true }],
      sourceStatusByFileKey: {
        [fileKey]: { kind: "loaded" as const, text: after, oldLineCount: 20 },
      },
    };
    expect(excerptOf(opened, { newRange: [19, 20] })).toEqual([" line 19", " line 20"]);
  });

  test("quotes nothing for a note that names no lines", () => {
    expect(excerptOf(createTestExcerptState(), {})).toEqual([]);
  });
});

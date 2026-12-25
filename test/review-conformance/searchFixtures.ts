/**
 * Hand-authored fixtures for content search (`core/review/search.ts`).
 *
 * Each fixture builds files and states every match a reader visits, in order, from the start of
 * the review until the search wraps. Files are named by index, and a match by the side and line
 * it is addressed on and the column it starts at. Expectations are written from the semantics.
 */
import type { DiffFile } from "../../packages/hunk/src/core/changeset/model";
import { lines } from "../helpers/diff-helpers";
import { createTestPatchedDiffFile } from "../helpers/search-fixtures";

/** One match as every surface addresses it. */
export interface ConformanceSearchMatch {
  file: number;
  side: "old" | "new";
  line: number;
  start: number;
}

export interface ReviewSearchFixture {
  id: string;
  findings: string[];
  description: string;
  build: () => DiffFile[];
  query: string;
  layout: "split" | "unified";
  /** Every match in the order repeated steps visit them, once each. */
  expected: ConformanceSearchMatch[];
}

/** One surface that searches the review's content. */
export interface ReviewSearchConsumer {
  name: string;
  phase: string;
  project: (fixture: ReviewSearchFixture) => ConformanceSearchMatch[];
}

/** An unchanged line, a two-line replacement, and a second file, all holding the query. */
function replacementReview() {
  return [
    createTestPatchedDiffFile(
      "first.ts",
      lines("ctx foo", "old foo one", "old foo two"),
      lines("ctx foo", "new foo one", "new foo two foo"),
    ),
    createTestPatchedDiffFile("second.ts", lines("bar"), lines("Foo")),
  ];
}

export const REVIEW_SEARCH_FIXTURES: readonly ReviewSearchFixture[] = [
  {
    id: "search-unified-order",
    findings: ["G6"],
    description:
      "Unified view stacks a block's deletions above its additions, and an unchanged line is one match on the new side.",
    build: replacementReview,
    query: "foo",
    layout: "unified",
    expected: [
      { file: 0, side: "new", line: 1, start: 4 },
      { file: 0, side: "old", line: 2, start: 4 },
      { file: 0, side: "old", line: 3, start: 4 },
      { file: 0, side: "new", line: 2, start: 4 },
      { file: 0, side: "new", line: 3, start: 4 },
      { file: 0, side: "new", line: 3, start: 12 },
      { file: 1, side: "new", line: 1, start: 0 },
    ],
  },
  {
    id: "search-split-order",
    findings: ["G6"],
    description:
      "Split view pairs a block row by row, old half first, and still counts an unchanged line drawn in both columns once.",
    build: replacementReview,
    query: "foo",
    layout: "split",
    expected: [
      { file: 0, side: "new", line: 1, start: 4 },
      { file: 0, side: "old", line: 2, start: 4 },
      { file: 0, side: "new", line: 2, start: 4 },
      { file: 0, side: "old", line: 3, start: 4 },
      { file: 0, side: "new", line: 3, start: 4 },
      { file: 0, side: "new", line: 3, start: 12 },
      { file: 1, side: "new", line: 1, start: 0 },
    ],
  },
  {
    id: "search-smart-case",
    findings: ["G6"],
    description: "An uppercase letter in the query makes the whole query case-sensitive.",
    build: replacementReview,
    query: "Foo",
    layout: "unified",
    expected: [{ file: 1, side: "new", line: 1, start: 0 }],
  },
];

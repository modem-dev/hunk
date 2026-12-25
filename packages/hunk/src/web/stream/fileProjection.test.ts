import { describe, expect, test } from "bun:test";
import { projectReviewDocument } from "../../core/review/document";
import type { ReviewSourceStatus } from "../../core/review/state";
import {
  createTestDiffFile,
  createTestPartialDiffFile,
} from "../../../../../test/helpers/diff-helpers";
import { reviewHunkRowFractions } from "../../core/review/geometry";
import {
  planReviewFileRender,
  reviewDrawnRows,
  reviewGapHunkContext,
  reviewGapIdForSeparator,
  type ReviewFileRenderPlan,
} from "./fileProjection";

const BEFORE = Array.from({ length: 40 }, (_unused, index) => `const v${index} = ${index};`);
const AFTER = BEFORE.map((line, index) => (index === 20 ? "const v20 = 2000;" : line));

/** One file with a leading and a trailing gap. */
function createTestGapFile() {
  return projectReviewDocument(
    [
      createTestDiffFile({
        id: "gaps",
        path: "gaps.ts",
        before: `${BEFORE.join("\n")}\n`,
        after: `${AFTER.join("\n")}\n`,
        context: 2,
      }),
    ],
    { sourceLabel: "/test" },
  ).files[0]!;
}

/**
 * A plan of `count` hunks of 10 rows, each after a 5-line gap, with the gap before hunk 10
 * expanded. Built directly: diffing a file this size would dominate the test.
 */
function createTestManyGapPlan(count: number): ReviewFileRenderPlan {
  const hunks = Array.from({ length: count }, (_unused, index) => ({
    splitLineStart: index * 15 + 5,
    splitLineCount: 10,
    unifiedLineStart: index * 15 + 5,
    unifiedLineCount: 10,
  }));
  const gaps = hunks.map((_hunk, index) => ({
    gapId: `before:${index}`,
    address: { position: "before", hunkIndex: index, lineCount: 5 },
    state: index === 10 ? "expanded" : "collapsed",
  }));
  return {
    file: { hunks },
    gaps,
    reservedRows: { split: count * 15, unified: count * 15 },
  } as unknown as ReviewFileRenderPlan;
}

/** Plan with the leading gap expanded and the given source status. */
function planWith(status: ReviewSourceStatus | undefined) {
  const file = createTestGapFile();
  return planReviewFileRender(file, {
    expandedGaps: [{ fileKey: file.key, gapId: "before:0", expanded: true }],
    sourceStatusByFileKey: status ? { [file.key]: status } : {},
  });
}

describe("planReviewFileRender of a VCS patch's trailing gap", () => {
  const after = `${AFTER.join("\n")}\n`;

  /** Plan a one-hunk partial file whose 17 trailing lines the patch leaves out. */
  function planTrailing(expanded: boolean, status?: ReviewSourceStatus) {
    const file = projectReviewDocument([
      createTestPartialDiffFile({ before: `${BEFORE.join("\n")}\n`, after, context: 2 }),
    ]).files[0]!;
    const plan = planReviewFileRender(file, {
      expandedGaps: expanded ? [{ fileKey: file.key, gapId: "trailing:0", expanded: true }] : [],
      sourceStatusByFileKey: status ? { [file.key]: status } : {},
    });
    return { file, plan };
  }

  test("draws and reserves one row until the gap is filled", () => {
    const { plan } = planTrailing(false);
    // Six diff lines in unified view, a leading separator, and the page's own trailing row.
    expect(plan.reservedRows).toEqual({ split: 7, unified: 8 });
    expect(plan.trailingRow).toMatchObject({ gapId: "trailing:0", state: "collapsed" });
    expect(plan.trailingRow?.address.unmeasured).toBe(true);
    expect(planTrailing(true, { kind: "loading" }).plan.trailingRow?.state).toBe("loading");
    expect(planTrailing(true, { kind: "error" }).plan.trailingRow?.state).toBe("error");
  });

  test("fills the gap from loaded source and hands Pierre the lines", () => {
    const { plan } = planTrailing(true, { kind: "loaded", text: after });
    expect(plan.trailingRow).toBeUndefined();
    expect(plan.reservedRows).toEqual({ split: 6 + 17, unified: 7 + 17 });
    const hunk = plan.metadata!.hunks[0]!;
    const tail = hunk.hunkContent.at(-1)!;
    expect(tail).toMatchObject({ type: "context", lines: 17 });
    expect(plan.metadata!.additionLines.slice(tail.additionLineIndex)).toEqual(
      AFTER.slice(23).map((line) => `${line}\n`),
    );
    expect(plan.metadata!.unifiedLineCount).toBe(18 + 6 + 17);
  });

  test("reports source that is not the patch's own as unloadable", () => {
    const { plan } = planTrailing(true, { kind: "loaded", text: `edited since\n${after}` });
    expect(plan.trailingRow?.state).toBe("error");
  });
});

describe("reviewGapHunkContext", () => {
  test("names what the next hunk is in, and nothing after the last hunk", () => {
    const file = createTestGapFile();
    const hunk = file.hunks[0]!;
    const named = {
      ...file,
      hunks: [
        { ...hunk, hunkContext: undefined },
        { ...hunk, hunkContext: "function tail() {" },
      ],
    };

    expect(reviewGapHunkContext(named, "before:0")).toBeUndefined();
    expect(reviewGapHunkContext(named, "before:1")).toBe("function tail() {");
    expect(reviewGapHunkContext(named, "trailing:1")).toBeUndefined();
  });
});

describe("planReviewFileRender", () => {
  test("lists every gap with its state and reserves rows without the folded lines", () => {
    const file = createTestGapFile();
    const plan = planReviewFileRender(file, { expandedGaps: [], sourceStatusByFileKey: {} });

    expect(plan.gaps.map((gap) => [gap.gapId, gap.state])).toEqual([
      ["before:0", "collapsed"],
      ["trailing:0", "collapsed"],
    ]);
    const folded = plan.gaps.reduce((rows, gap) => rows + gap.address.lineCount - 1, 0);
    expect(plan.reservedRows.split).toBe(file.splitLineCount - folded);
    expect(plan.metadata?.hunks[0]?.collapsedBefore).toBe(file.hunks[0]!.collapsedBefore);
  });

  test("reports loading, failure, and too-large from the shared source status", () => {
    expect(planWith(undefined).gaps[0]!.state).toBe("loading");
    expect(planWith({ kind: "loading" }).gaps[0]!.state).toBe("loading");
    expect(planWith({ kind: "error" }).gaps[0]!.state).toBe("error");
    expect(planWith({ kind: "error", reason: "too-large" }).gaps[0]!.state).toBe("too-large");
  });

  // Intent: Pierre skips a re-render when the cache key repeats, so a filled gap must change it.
  test("folds a loaded gap into the hunk and changes the cache key", () => {
    const collapsed = planWith({ kind: "error" });
    const expanded = planWith({ kind: "loaded", text: `${AFTER.join("\n")}\n` });

    expect(expanded.gaps[0]!.state).toBe("expanded");
    expect(expanded.metadata?.hunks[0]?.collapsedBefore).toBe(0);
    expect(expanded.metadata?.hunks[0]?.additionStart).toBe(1);
    expect(expanded.metadata?.cacheKey).not.toBe(collapsed.metadata?.cacheKey);
  });

  // Intent: an overview places hunks by the rows the stream draws; a collapsed gap draws one
  // separator row, so the hunk after it sits that much higher than the model's rows say, and
  // an expanded gap puts it back.
  test("places hunks at the rows drawn, following a gap's expansion", () => {
    const file = createTestGapFile();
    const collapsed = reviewDrawnRows(
      planReviewFileRender(file, { expandedGaps: [], sourceStatusByFileKey: {} }),
    );
    const gap = createTestGapFile().hunks[0]!.collapsedBefore;
    expect(collapsed.hunks[0]!.unifiedLineStart).toBe(file.hunks[0]!.unifiedLineStart - gap + 1);
    expect(reviewHunkRowFractions(collapsed, "unified")[0]!.start).toBeLessThan(
      reviewHunkRowFractions(file, "unified")[0]!.start,
    );

    const expanded = reviewDrawnRows(planWith({ kind: "loaded", text: `${AFTER.join("\n")}\n` }));
    expect(expanded.hunks[0]!.unifiedLineStart).toBe(file.hunks[0]!.unifiedLineStart);
  });

  // Intent: the minimap asks for every file's drawn rows on each repaint, so a file with
  // thousands of gaps costs one read per gap, not one scan of the gap list per hunk.
  test("reads each gap once for a file with thousands of gaps", () => {
    const plan = createTestManyGapPlan(3_000);

    let gapReads = 0;
    const counted = new Proxy(plan.gaps, {
      get(target, key, receiver) {
        if (typeof key === "string" && /^\d+$/.test(key)) gapReads += 1;
        return Reflect.get(target, key, receiver);
      },
    });
    const drawn = reviewDrawnRows({ ...plan, gaps: counted });

    expect(gapReads).toBeLessThanOrEqual(plan.gaps.length);
    // Hunk h sits below h + 1 gaps of 5 lines, each collapsed one drawn as a single separator
    // row (4 rows folded), except the expanded gap before hunk 10, which is drawn in full.
    const start = (hunkIndex: number, foldedGaps: number) => hunkIndex * 15 + 5 - foldedGaps * 4;
    expect(drawn.hunks[0]!.unifiedLineStart).toBe(start(0, 1));
    expect(drawn.hunks[9]!.unifiedLineStart).toBe(start(9, 10));
    expect(drawn.hunks[10]!.unifiedLineStart).toBe(start(10, 10));
    expect(drawn.hunks[2_999]!.splitLineStart).toBe(start(2_999, 2_999));
  });

  test("marks an expanded gap the source cannot fill as an error", () => {
    expect(planWith({ kind: "loaded", text: "short\n" }).gaps[0]!.state).toBe("error");
  });

  test("gives a hunkless file its shared empty reason and no Pierre metadata", () => {
    const file = {
      ...createTestGapFile(),
      hunks: [],
      flags: { untracked: false, binary: true, tooLarge: false, partial: false },
    };
    const plan = planReviewFileRender(file, { expandedGaps: [], sourceStatusByFileKey: {} });

    expect(plan.emptyReason).toBe("binary");
    expect(plan.metadata).toBeUndefined();
  });

  test("maps Pierre separator indices onto core gap ids", () => {
    const file = createTestGapFile();
    expect(reviewGapIdForSeparator(file, 0)).toBe("before:0");
    expect(reviewGapIdForSeparator(file, file.hunks.length)).toBe("trailing:0");
  });
});

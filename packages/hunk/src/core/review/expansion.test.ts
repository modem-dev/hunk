import { describe, expect, test } from "bun:test";
import { createTestPartialDiffFile } from "../../../../../test/helpers/diff-helpers";
import { createTestReviewFile } from "../../../../../test/helpers/review-store-helpers";
import { projectReviewDocument } from "./document";
import {
  parseReviewGapId,
  resolveReviewExpandedLine,
  reviewExpansionSide,
  reviewGapAddress,
  reviewGapId,
  reviewGapLabel,
  reviewGapSourceForFile,
  reviewLeadingGap,
  reviewLoadedSource,
  reviewTrailingGap,
  type ReviewGapHunk,
  type ReviewGapSource,
} from "./expansion";

/** Build one hunk the way a parser reports it: line indices are `start - 1`. */
function hunk(input: {
  collapsedBefore: number;
  additionStart: number;
  additionCount: number;
  deletionStart: number;
  deletionCount: number;
}): ReviewGapHunk {
  return {
    ...input,
    additionLineIndex: input.additionStart - 1,
    deletionLineIndex: input.deletionStart - 1,
    hunkContent: [
      { type: "change", additions: input.additionCount, deletions: input.deletionCount },
    ],
  };
}

/** Build one gap source with per-side line totals stated as counts. */
function source(hunks: ReviewGapHunk[], totals: { old: number; new: number }): ReviewGapSource {
  return {
    hunks,
    deletionLines: Array.from({ length: totals.old }, (_unused, index) => `old ${index + 1}`),
    additionLines: Array.from({ length: totals.new }, (_unused, index) => `new ${index + 1}`),
    isPartial: false,
  };
}

describe("gap ids", () => {
  test("round-trips a position and hunk index", () => {
    expect(reviewGapId("before", 3)).toBe("before:3");
    expect(parseReviewGapId("trailing:0")).toEqual({ position: "trailing", hunkIndex: 0 });
  });

  test("rejects anything that is not a gap address", () => {
    for (const id of ["", "before", "before:", "before:-1", "middle:1", "before:1:2"]) {
      expect(parseReviewGapId(id)).toBeUndefined();
    }
  });
});

describe("reviewLeadingGap", () => {
  test("ends one line before a hunk that has rows on both sides", () => {
    // @@ -6,1 +6,1 @@ with five omitted lines before it.
    const file = source(
      [
        hunk({
          collapsedBefore: 5,
          additionStart: 6,
          additionCount: 1,
          deletionStart: 6,
          deletionCount: 1,
        }),
      ],
      { old: 12, new: 12 },
    );

    expect(reviewLeadingGap(file, 0)).toEqual({
      position: "before",
      hunkIndex: 0,
      oldRange: [1, 5],
      newRange: [1, 5],
      lineCount: 5,
    });
  });

  test("ends at the positioned line on the old side of a pure insertion", () => {
    // @@ -6,0 +7,1 @@ — old lines 1-6 all precede the insertion point, so the gap ends
    // at old line 6 rather than at 5. Ending one line early is the off-by-one the
    // terminal's own copy carried (audit A1).
    const file = source(
      [
        hunk({
          collapsedBefore: 6,
          additionStart: 7,
          additionCount: 1,
          deletionStart: 6,
          deletionCount: 0,
        }),
      ],
      { old: 12, new: 13 },
    );

    expect(reviewLeadingGap(file, 0)).toEqual({
      position: "before",
      hunkIndex: 0,
      oldRange: [1, 6],
      newRange: [1, 6],
      lineCount: 6,
    });
  });

  test("ends at the positioned line on the new side of a pure deletion", () => {
    // @@ -3,1 +2,0 @@ — new line 2 is the last unchanged line before the deletion.
    const file = source(
      [
        hunk({
          collapsedBefore: 1,
          additionStart: 2,
          additionCount: 0,
          deletionStart: 3,
          deletionCount: 1,
        }),
      ],
      { old: 12, new: 11 },
    );

    expect(reviewLeadingGap(file, 0)?.newRange).toEqual([2, 2]);
    expect(reviewLeadingGap(file, 0)?.oldRange).toEqual([2, 2]);
  });

  test("has no address when the patch omitted nothing before the hunk", () => {
    const file = source(
      [
        hunk({
          collapsedBefore: 0,
          additionStart: 1,
          additionCount: 1,
          deletionStart: 1,
          deletionCount: 1,
        }),
      ],
      { old: 3, new: 3 },
    );

    expect(reviewLeadingGap(file, 0)).toBeUndefined();
  });

  test("has no address when the gap would start outside the file", () => {
    const file = source(
      [
        hunk({
          collapsedBefore: 9,
          additionStart: 3,
          additionCount: 1,
          deletionStart: 3,
          deletionCount: 1,
        }),
      ],
      { old: 12, new: 12 },
    );

    expect(reviewLeadingGap(file, 0)).toBeUndefined();
  });
});

describe("reviewTrailingGap", () => {
  test("covers what each side has left after the last hunk", () => {
    const file = source(
      [
        hunk({
          collapsedBefore: 9,
          additionStart: 10,
          additionCount: 1,
          deletionStart: 10,
          deletionCount: 1,
        }),
      ],
      { old: 12, new: 12 },
    );

    expect(reviewTrailingGap(file)).toEqual({
      position: "trailing",
      hunkIndex: 0,
      oldRange: [11, 12],
      newRange: [11, 12],
      lineCount: 2,
    });
  });

  test("has no address when the last hunk reaches the end of the file", () => {
    const file = source(
      [
        hunk({
          collapsedBefore: 11,
          additionStart: 12,
          additionCount: 1,
          deletionStart: 12,
          deletionCount: 1,
        }),
      ],
      { old: 12, new: 12 },
    );

    expect(reviewTrailingGap(file)).toBeUndefined();
  });

  test("counts both tails from the line a zero-count side is positioned at", () => {
    // @@ -6,0 +7,1 @@: old lines 7-12 are new lines 8-13 (audit A2).
    const file = source(
      [
        hunk({
          collapsedBefore: 6,
          additionStart: 7,
          additionCount: 1,
          deletionStart: 6,
          deletionCount: 0,
        }),
      ],
      { old: 12, new: 13 },
    );

    expect(reviewTrailingGap(file)).toMatchObject({
      oldRange: [7, 12],
      newRange: [8, 13],
      lineCount: 6,
    });
  });

  test("has no address when the two sides' tails disagree", () => {
    const file = source(
      [
        hunk({
          collapsedBefore: 5,
          additionStart: 6,
          additionCount: 1,
          deletionStart: 6,
          deletionCount: 1,
        }),
      ],
      { old: 12, new: 13 },
    );

    expect(reviewTrailingGap(file)).toBeUndefined();
  });

  test("has no address for a partial patch nothing can read the rest of", () => {
    const file = {
      ...source(
        [
          hunk({
            collapsedBefore: 9,
            additionStart: 10,
            additionCount: 1,
            deletionStart: 10,
            deletionCount: 1,
          }),
        ],
        { old: 12, new: 12 },
      ),
      isPartial: true,
    };

    expect(reviewTrailingGap(file)).toBeUndefined();
  });
});

describe("reviewTrailingGap of a partial patch", () => {
  const NUMBERED = Array.from({ length: 20 }, (_unused, index) => `line ${index + 1}`);

  /** Resolve the trailing gap of one edit, with the given source text loaded. */
  function trailingGapOf(
    after: string[],
    options: {
      before?: string[];
      context?: number;
      loaded?: string;
      oldText?: string;
      readable?: boolean;
    } = {},
  ) {
    const { before = NUMBERED, context, loaded, oldText, readable } = options;
    const [file] = projectReviewDocument([
      createTestPartialDiffFile({
        before: before.map((line) => `${line}\n`).join(""),
        after: after.map((line) => `${line}\n`).join(""),
        context,
        readable,
      }),
    ]).files;
    expect(file!.flags.partial).toBe(true);
    return reviewTrailingGap(
      reviewGapSourceForFile(
        file!,
        loaded === undefined ? undefined : reviewLoadedSource(loaded, oldText),
      ),
    );
  }

  /** Replace, insert at, or delete one numbered line. */
  const changed = (line: number) => NUMBERED.with(line - 1, "changed");
  const textOf = (values: string[]) => `${values.join("\n")}\n`;

  // Intent: a count nobody has established is never stated, and no line is claimed to exist.
  test("offers the rest of the file unmeasured until its source is loaded", () => {
    const gap = trailingGapOf(changed(10));
    expect(gap).toEqual({
      position: "trailing",
      hunkIndex: 0,
      oldRange: [14, 13],
      newRange: [14, 13],
      lineCount: 0,
      unmeasured: true,
    });
    expect(reviewGapLabel(gap!)).toBe("rest of file");
  });

  test("measures it exactly from loaded source, with or without a final newline", () => {
    for (const loaded of [textOf(changed(10)), changed(10).join("\n"), changed(10).join("\r\n")]) {
      const gap = trailingGapOf(changed(10), { loaded });
      expect(gap).toMatchObject({ oldRange: [14, 20], newRange: [14, 20], lineCount: 7 });
      expect(gap?.unmeasured).toBeUndefined();
    }
  });

  test("has nothing to offer once the source shows the hunk ends the file", () => {
    // Three context lines reach line 20, which the patch alone cannot tell from a longer file.
    expect(trailingGapOf(changed(17))?.unmeasured).toBe(true);
    expect(trailingGapOf(changed(17), { loaded: textOf(changed(17)) })).toBeUndefined();
  });

  test("stays unmeasured when the source is not the text the patch came from", () => {
    const loaded = textOf(["edited since", ...changed(10)]);
    expect(trailingGapOf(changed(10), { loaded })?.unmeasured).toBe(true);
  });

  // Intent: a line the old file never had is not shown as unchanged, whichever way the last hunk
  // is shaped, including a deletion with no new rows to compare against the source.
  test("stays unmeasured when lines after the last hunk were added or removed since", () => {
    const oldText = textOf(NUMBERED);
    for (const context of [0, 3]) {
      for (const after of [changed(10), NUMBERED.toSpliced(9, 1), NUMBERED.toSpliced(9, 0, "in")]) {
        const gapFor = (current: string[]) =>
          trailingGapOf(after, { context, loaded: textOf(current), oldText });
        expect(gapFor(after)?.oldRange[1]).toBe(NUMBERED.length);
        expect(gapFor([...after, "appended"])?.unmeasured).toBe(true);
        expect(gapFor(after.slice(0, -1))?.unmeasured).toBe(true);
      }
    }
  });

  test("has no address when nothing can read the source", () => {
    expect(trailingGapOf(changed(10), { readable: false })).toBeUndefined();
  });

  test("has no address for an added or deleted file", () => {
    for (const [before, after, changeKind] of [
      [[], NUMBERED, "new"],
      [NUMBERED, [], "deleted"],
    ] as const) {
      const diffFile = createTestPartialDiffFile({
        before: before.map((line) => `${line}\n`).join(""),
        after: after.map((line) => `${line}\n`).join(""),
      });
      diffFile.metadata.type = changeKind;
      const [file] = projectReviewDocument([diffFile]).files;
      expect(reviewTrailingGap(reviewGapSourceForFile(file!))).toBeUndefined();
    }
  });

  test("does not offer the rest of a file whose context is cut short", () => {
    const after = ["one", "two", "changed", "four"];
    expect(trailingGapOf(after, { before: ["one", "two", "three", "four"] })).toBeUndefined();
  });

  // Intent: a first-line edit made with little or no context looks exactly like one that fills a
  // short file. Lines the file has are never hidden, so both are offered until source is loaded.
  test("offers the rest after a first-line edit whatever the context width", () => {
    for (const context of [0, 1, 2, 3]) {
      const after = changed(1);
      expect(trailingGapOf(after, { context })?.unmeasured).toBe(true);
      expect(trailingGapOf(after, { context, loaded: textOf(after) })?.lineCount).toBe(
        NUMBERED.length - 1 - context,
      );
    }
    expect(trailingGapOf(["changed"], { before: ["one"] })?.unmeasured).toBe(true);
    expect(trailingGapOf(["changed"], { before: ["one"], loaded: "changed\n" })).toBeUndefined();
  });

  test("ends at a hunk that shows the file's missing final newline", () => {
    const [file] = projectReviewDocument([
      createTestPartialDiffFile({
        before: "one\ntwo\nthree",
        after: "ONE\ntwo\nthree",
        context: 2,
      }),
    ]).files;
    expect(reviewTrailingGap(reviewGapSourceForFile(file!))).toBeUndefined();
  });

  // Intent: whatever the edit and context width, loaded source yields exactly the lines both
  // files share after the last hunk, and a gap withheld before that really is empty.
  test("agrees with the files themselves for every single edit", () => {
    for (const context of [0, 1, 3]) {
      for (let line = 1; line <= NUMBERED.length; line += 1) {
        const edits = [
          changed(line),
          NUMBERED.toSpliced(line, 0, "inserted"),
          NUMBERED.toSpliced(line - 1, 1),
          NUMBERED.with(0, "first").with(line - 1, "changed"),
        ];
        for (const after of edits) {
          const loaded = trailingGapOf(after, { context, loaded: textOf(after) });
          const expectedCount = Math.max(0, NUMBERED.length - line - context);
          expect(loaded?.lineCount ?? 0).toBe(expectedCount);
          if (loaded) {
            const [oldStart, oldEnd] = loaded.oldRange;
            const [newStart, newEnd] = loaded.newRange;
            expect(after.slice(newStart - 1, newEnd)).toEqual(NUMBERED.slice(oldStart - 1, oldEnd));
            expect([oldEnd, newEnd]).toEqual([NUMBERED.length, after.length]);
          }
          if (!trailingGapOf(after, { context })) {
            expect(expectedCount).toBe(0);
          }
        }
      }
    }
  });
});

describe("reviewGapAddress", () => {
  const file = source(
    [
      hunk({
        collapsedBefore: 2,
        additionStart: 3,
        additionCount: 1,
        deletionStart: 3,
        deletionCount: 1,
      }),
      hunk({
        collapsedBefore: 5,
        additionStart: 9,
        additionCount: 1,
        deletionStart: 9,
        deletionCount: 1,
      }),
    ],
    { old: 12, new: 12 },
  );

  test("resolves both positions by id", () => {
    expect(reviewGapAddress(file, "before:1")?.oldRange).toEqual([4, 8]);
    expect(reviewGapAddress(file, "trailing:1")?.oldRange).toEqual([10, 12]);
  });

  test("rejects a trailing id that names a hunk other than the last", () => {
    expect(reviewGapAddress(file, "trailing:0")).toBeUndefined();
  });

  test("rejects an id addressing a hunk that does not exist", () => {
    expect(reviewGapAddress(file, "before:9")).toBeUndefined();
    expect(reviewGapAddress(file, "nonsense")).toBeUndefined();
  });
});

describe("reviewExpansionSide", () => {
  test("reads a deleted file's gaps from the old side and everything else from the new", () => {
    expect(reviewExpansionSide("deleted")).toBe("old");
    for (const kind of ["change", "new", "rename-pure", "rename-changed"] as const) {
      expect(reviewExpansionSide(kind)).toBe("new");
    }
  });
});

describe("resolveReviewExpandedLine", () => {
  const file = createTestReviewFile({ key: "alpha", sourceIdentity: "src:1" });
  const claim = { gapId: "before:1", side: "new" as const, line: 5, sourceIdentity: "src:1" };

  // Intent: a line the patch never showed is addressable exactly while its gap is.
  test("accepts a line inside the gap it names", () => {
    expect(resolveReviewExpandedLine(file, claim)?.hunkIndex).toBe(1);
    // The gap covers lines 2..10 on both sides; its ends are inside it.
    expect(resolveReviewExpandedLine(file, { ...claim, line: 2 })).toBeDefined();
    expect(resolveReviewExpandedLine(file, { ...claim, line: 10 })).toBeDefined();
  });

  test("rejects a line outside the gap it names", () => {
    expect(resolveReviewExpandedLine(file, { ...claim, line: 1 })).toBeUndefined();
    expect(resolveReviewExpandedLine(file, { ...claim, line: 11 })).toBeUndefined();
  });

  test("rejects a gap the file does not have", () => {
    expect(resolveReviewExpandedLine(file, { ...claim, gapId: "before:0" })).toBeUndefined();
    expect(resolveReviewExpandedLine(file, { ...claim, gapId: "nonsense" })).toBeUndefined();
  });

  // Intent: only source the session has read can prove a line past a partial patch exists.
  test("accepts a line after a partial patch only against loaded source", () => {
    const text = (value: string) => `${"a\n".repeat(5)}${value}\n${"b\n".repeat(9)}`;
    const [partial] = projectReviewDocument([
      createTestPartialDiffFile({ before: text("old"), after: text("new"), context: 1 }),
    ]).files;
    const trailing = {
      gapId: "trailing:0",
      side: "new" as const,
      line: 15,
      sourceIdentity: partial!.sourceIdentity!,
    };
    expect(resolveReviewExpandedLine(partial!, trailing)).toBeUndefined();
    const measured = reviewTrailingGap(reviewGapSourceForFile(partial!, { text: text("new") }));
    expect(resolveReviewExpandedLine(partial!, trailing, measured)?.hunkIndex).toBe(0);
    expect(
      resolveReviewExpandedLine(partial!, { ...trailing, line: 16 }, measured),
    ).toBeUndefined();
  });

  // Intent: the same gap over replaced source text is a different set of lines, so a claim
  // about the old content must not resolve against the new.
  test("rejects a claim about source the file no longer has", () => {
    expect(resolveReviewExpandedLine(file, { ...claim, sourceIdentity: "src:2" })).toBeUndefined();
    expect(
      resolveReviewExpandedLine(createTestReviewFile({ key: "alpha" }), claim),
    ).toBeUndefined();
  });
});

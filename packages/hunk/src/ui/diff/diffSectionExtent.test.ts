import { describe, expect, spyOn, test } from "bun:test";
import {
  createTestDiffFile,
  createTestPartialDiffFile,
  lines,
} from "../../../../../test/helpers/diff-helpers";
import type { DiffFile } from "../../core/changeset/model";
import { createVisibleAgentNote, type VisibleAgentNote } from "../lib/agentAnnotations";
import { resolveTheme } from "../themes";
import { measureDiffSectionExtent, measureSectionNoteHeights } from "./diffSectionExtent";
import { measureDiffSectionGeometry } from "./diffSectionGeometry";
import * as rowPlan from "./diffSectionRowPlan";

const theme = resolveTheme("github-dark-default", null);

/** Create a repeatable pseudo-random source so a failing case can be replayed from its seed. */
function createTestRandom(seed: number) {
  let state = seed >>> 0;

  return {
    /** Return an integer from zero up to, but excluding, the limit. */
    below(limit: number) {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
      return Math.floor((state / 2 ** 32) * limit);
    },
    /** Choose one option. */
    pick<T>(options: readonly T[]): T {
      return options[this.below(options.length)]!;
    },
  };
}

// Text whose terminal width differs from its length, or that sanitizing rewrites before drawing.
const TEST_LINE_FRAGMENTS = [
  "const value = compute(input);",
  "\t",
  "\t\treturn",
  " ",
  "",
  "漢字かな交じり",
  "👩‍👩‍👧‍👦 family",
  "e\u0301clair",
  "🇺🇸🇯🇵",
  "\u001b[31mred\u001b[0m",
  "\u0007bell",
  "x".repeat(37),
] as const;

type TestRandom = ReturnType<typeof createTestRandom>;

/** Build one source line from mixed ASCII, tabbed, wide, combining, and control text. */
function createTestLine(random: TestRandom) {
  return Array.from({ length: random.below(6) }, () => random.pick(TEST_LINE_FRAGMENTS)).join("");
}

/** Build a changed file with several hunks, uneven change blocks, and collapsed gaps. */
function createRandomTestDiffFile(random: TestRandom, seed: number) {
  const before = Array.from({ length: 1 + random.below(130) }, () => createTestLine(random));
  const after: string[] = [];

  for (const line of before) {
    const roll = random.below(20);
    if (roll === 0) continue;
    if (roll === 1) {
      after.push(createTestLine(random));
      continue;
    }
    if (roll === 2) {
      after.push(line, ...Array.from({ length: random.below(5) }, () => createTestLine(random)));
      continue;
    }
    after.push(line);
  }

  /** Join lines, sometimes leaving the file without a trailing newline. */
  const contents = (values: string[]) =>
    random.below(4) === 0 ? values.join("\n") : lines(...values);

  const input = {
    after: contents(after),
    before: contents(before),
    context: random.below(4),
    id: `random-${seed}`,
  };
  // Half arrive as VCS patches, whose trailing gap depends on whether their source was read.
  const partial = random.below(2) === 0;
  return {
    file: partial ? createTestPartialDiffFile(input) : createTestDiffFile(input),
    sourceStatus: random.pick([undefined, { kind: "loaded" as const, text: input.after }]),
  };
}

/** Attach notes to arbitrary lines, including lines a collapsed gap hides. */
function createRandomTestNotes(random: TestRandom, file: DiffFile): VisibleAgentNote[] {
  return Array.from({ length: random.below(4) }, (_, index) => {
    const line = 1 + random.below(140);
    return createVisibleAgentNote(file.metadata.hunks, {
      id: `note-${index}`,
      annotation: {
        [random.pick(["newRange", "oldRange"] as const)]: [line, line + random.below(3)],
        rationale: random.pick([undefined, "Because ".repeat(1 + random.below(20))]),
        summary: "Explains the change ".repeat(1 + random.below(8)),
      },
    });
  });
}

describe("measureDiffSectionExtent", () => {
  test("matches the measured row plan across every view option", () => {
    let countedSections = 0;

    for (let seed = 1; seed <= 400; seed += 1) {
      const random = createTestRandom(seed);
      const { file, sourceStatus } = createRandomTestDiffFile(random, seed);
      if (file.metadata.hunks.length === 0) continue;

      const notes = random.below(2) === 0 ? [] : createRandomTestNotes(random, file);
      const scope =
        random.below(3) === 0
          ? new Set(file.metadata.hunks.keys().filter(() => random.below(2) === 0))
          : undefined;
      const options = {
        file,
        hunkGap: random.below(3),
        layout: random.pick(["split", "unified"] as const),
        reserveAddNoteColumn: random.below(2) === 0,
        showHunkHeaders: random.below(2) === 0,
        showLineNumbers: random.below(2) === 0,
        sourceStatus,
        tabWidth: random.pick([1, 2, 4, 8]),
        visibleAgentNotes: notes,
        visibleHunkIndexes: scope,
        width: random.pick([0, 1, 5, 12, 33, 80, 200]),
        wrapLines: random.below(3) > 0,
      };
      const extent = measureDiffSectionExtent({
        ...options,
        noteHeights: measureSectionNoteHeights(notes, options.layout, options.width),
      });
      if (!extent) continue;
      countedSections += 1;

      const geometry = measureDiffSectionGeometry(
        file,
        options.layout,
        options.showHunkHeaders,
        theme,
        notes,
        options.width,
        options.showLineNumbers,
        options.wrapLines,
        undefined,
        sourceStatus,
        options.reserveAddNoteColumn,
        options.tabWidth,
        options.hunkGap,
        scope,
      );
      const lastRow = geometry.rowBounds.at(-1);
      const plan = rowPlan.buildDiffSectionRowPlan({ ...options, theme });

      expect({ seed, ...extent }).toEqual({
        seed,
        bodyHeight: lastRow ? lastRow.top + lastRow.height : 0,
        lineNumberDigits: plan.lineNumberDigits,
      });
    }

    expect(countedSections).toBeGreaterThan(200);
  });

  // Intent: loading source re-measures a section whose gaps are all collapsed, because the
  // source is what decides whether the row after a VCS patch's last hunk exists.
  test("drops the trailing gap row once loaded source shows the file has ended", () => {
    const before = Array.from({ length: 20 }, (_, index) => `line ${index + 1}\n`).join("");
    const after = before.replace("line 17\n", "changed\n");
    const file = createTestPartialDiffFile({ before, after });
    /** Measure the section with a given source text loaded, or none. */
    const heightWith = (text?: string) =>
      measureDiffSectionGeometry(
        file,
        "split",
        true,
        theme,
        [],
        80,
        true,
        false,
        undefined,
        text === undefined ? undefined : { kind: "loaded", text },
      ).bodyHeight;

    const unread = heightWith();
    expect(heightWith(after)).toBe(unread - 1);
    expect(heightWith()).toBe(unread);
  });

  test("sizes the gutter for line numbers that only a collapsed gap reaches", () => {
    const before = Array.from({ length: 120 }, (_, index) => `line ${index + 1}\n`).join("");
    const file = createTestDiffFile({ before, after: before.replace("line 2\n", "changed 2\n") });
    const options = {
      file,
      hunkGap: 0,
      layout: "unified",
      reserveAddNoteColumn: false,
      showHunkHeaders: true,
      showLineNumbers: true,
      tabWidth: 4,
      width: 80,
      wrapLines: true,
    } as const;

    const extent = measureDiffSectionExtent({ ...options, noteHeights: [] });

    expect(extent?.lineNumberDigits).toBe(3);
    expect(extent?.lineNumberDigits).toBe(
      rowPlan.buildDiffSectionRowPlan({ ...options, theme }).lineNumberDigits,
    );
  });

  test("leaves sections to the row plan when a hunk scope decides which notes appear", () => {
    const before = Array.from({ length: 40 }, (_, index) => `line ${index + 1}\n`).join("");
    const file = createTestDiffFile({
      before,
      after: before.replace("line 5\n", "changed 5\n").replace("line 35\n", "changed 35\n"),
    });
    const options = {
      file,
      hunkGap: 0,
      layout: "split",
      reserveAddNoteColumn: false,
      showHunkHeaders: true,
      showLineNumbers: true,
      tabWidth: 4,
      noteHeights: [4],
      width: 80,
      wrapLines: false,
    } as const;

    expect(measureDiffSectionExtent({ ...options, visibleHunkIndexes: new Set([1]) })).toBeNull();
    // A scope that keeps every hunk restricts nothing, so it stays countable.
    expect(measureDiffSectionExtent({ ...options, visibleHunkIndexes: new Set([0, 1]) })).toEqual(
      measureDiffSectionExtent(options),
    );
  });
});

describe("deferred section bounds", () => {
  test("measures a section's height without planning its rows", () => {
    const buildRowPlan = spyOn(rowPlan, "buildDiffSectionRowPlan");
    try {
      const file = createTestDiffFile({ id: "deferred" });
      const geometry = measureDiffSectionGeometry(file, "split", true, theme, [], 40, true, true);

      expect(geometry.bodyHeight).toBeGreaterThan(0);
      expect(buildRowPlan).toHaveBeenCalledTimes(0);

      expect(geometry.rowBounds.length).toBeGreaterThan(0);
      expect(geometry.hunkBounds.size).toBe(file.metadata.hunks.length);
      expect(buildRowPlan).toHaveBeenCalledTimes(1);
    } finally {
      buildRowPlan.mockRestore();
    }
  });
});

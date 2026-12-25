import { describe, expect, test } from "bun:test";
import type { LineCoverage } from "./lcov";
import {
  addV8CoverageLines,
  decodeSourceMapPositions,
  type SourceMapPositions,
} from "./v8-coverage";

/** Place one position per entry, so an offset's execution count shows up on its own line. */
function createTestPositions(offsets: [offset: number, line: number][]): SourceMapPositions {
  return {
    sources: ["packages/a/src/x.ts"],
    positions: offsets.map(([offset, line]) => ({ offset, source: 0, line })),
  };
}

describe("decodeSourceMapPositions", () => {
  test("resolves relative fields across lines, sources, and unmapped segments", () => {
    // Line 1: column 0 -> a:1, column 4 -> a:3, column 8 unmapped. Line 3: column 2 -> b:2.
    const map = { sources: ["a.ts", "b.ts"], mappings: "AAAA,IAEA,I;;ECDA" };
    expect(decodeSourceMapPositions(map, "0123456789\n\nabcdef").positions).toEqual([
      { offset: 0, source: 0, line: 1 },
      { offset: 4, source: 0, line: 3 },
      { offset: 14, source: 1, line: 2 },
    ]);
  });

  test("decodes fields that span several base64 digits", () => {
    // "gCAgCA" encodes column 32 and source line 32.
    const { positions } = decodeSourceMapPositions(
      { sources: ["a.ts"], mappings: "gCAgCA" },
      "x".repeat(40),
    );
    expect(positions).toEqual([{ offset: 32, source: 0, line: 33 }]);
  });
});

describe("addV8CoverageLines", () => {
  test("gives each position the count of its innermost range", () => {
    const coverage: LineCoverage = new Map();
    addV8CoverageLines(
      coverage,
      [
        { ranges: [{ startOffset: 0, endOffset: 100, count: 1 }] },
        {
          ranges: [
            { startOffset: 10, endOffset: 50, count: 7 },
            { startOffset: 20, endOffset: 30, count: 0 },
          ],
        },
      ],
      createTestPositions([
        [5, 1],
        [10, 2],
        [20, 3],
        [30, 4],
        [50, 5],
        [100, 6],
      ]),
      () => true,
    );

    expect([...coverage.get("packages/a/src/x.ts")!]).toEqual([
      [1, 1],
      [2, 7],
      [3, 0],
      [4, 7],
      [5, 1],
      [6, 0],
    ]);
  });

  test("keeps a line's highest count within a run and sums separate runs", () => {
    const coverage: LineCoverage = new Map();
    const functions = [
      {
        ranges: [
          { startOffset: 0, endOffset: 20, count: 2 },
          { startOffset: 10, endOffset: 20, count: 0 },
        ],
      },
    ];
    const positions = createTestPositions([
      [0, 1],
      [10, 1],
      [15, 2],
    ]);

    addV8CoverageLines(coverage, functions, positions, () => true);
    addV8CoverageLines(coverage, functions, positions, () => true);
    expect([...coverage.get("packages/a/src/x.ts")!]).toEqual([
      [1, 4],
      [2, 0],
    ]);
  });

  test("leaves out sources the caller does not measure", () => {
    const coverage: LineCoverage = new Map();
    addV8CoverageLines(
      coverage,
      [{ ranges: [{ startOffset: 0, endOffset: 10, count: 1 }] }],
      createTestPositions([[0, 1]]),
      () => false,
    );
    expect(coverage.size).toBe(0);
  });
});

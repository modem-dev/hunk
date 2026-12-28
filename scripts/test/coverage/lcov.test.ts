import { describe, expect, test } from "bun:test";
import { addLcov, formatLcov, type LineCoverage } from "./lcov";

describe("lcov line coverage", () => {
  test("sums the counts several reports record for one line", () => {
    const coverage: LineCoverage = new Map();
    addLcov(coverage, "TN:\nSF:packages/a/src/x.ts\nFNF:1\nDA:1,2\nDA:2,0\nend_of_record\n");
    addLcov(coverage, "SF:packages\\a\\src\\x.ts\r\nDA:2,3\r\nDA:9,0\r\nend_of_record\r\n");

    expect(coverage).toEqual(
      new Map([
        [
          "packages/a/src/x.ts",
          new Map([
            [1, 2],
            [2, 3],
            [9, 0],
          ]),
        ],
      ]),
    );
  });

  test("formats ordered records that parse back to the same coverage", () => {
    const coverage: LineCoverage = new Map([
      [
        "b.ts",
        new Map([
          [10, 0],
          [2, 4],
        ]),
      ],
      ["a.ts", new Map([[1, 1]])],
    ]);

    const report = formatLcov(coverage);
    expect(report).toBe(
      "TN:\nSF:a.ts\nDA:1,1\nLF:1\nLH:1\nend_of_record\n" +
        "TN:\nSF:b.ts\nDA:2,4\nDA:10,0\nLF:2\nLH:1\nend_of_record\n",
    );

    const parsed: LineCoverage = new Map();
    addLcov(parsed, report);
    expect(parsed).toEqual(coverage);
  });

  test("rejects a malformed line record instead of miscounting it", () => {
    expect(() => addLcov(new Map(), "SF:a.ts\nDA:nope,1\n")).toThrow("DA:nope,1");
    expect(() => addLcov(new Map(), "SF:a.ts\nDA:1\n")).toThrow("DA:1");
  });
});

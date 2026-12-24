import { describe, expect, test } from "bun:test";
import {
  describeHunk,
  formatAge,
  parseBlamePorcelain,
  summarizeLines,
  terminalSafe,
  unquoteGitPath,
} from "./blame";

const A = "a".repeat(40);
const B = "b".repeat(40);
const NONE = "0".repeat(40);
const DAY = 86_400;

const PORCELAIN = [
  `${A} 3 1 1`,
  "author Ada",
  "author-time 100",
  "summary First",
  "boundary",
  "filename old name.ts",
  "\tone",
  `${B} 2 2 1`,
  "author Grace",
  "author-time 200",
  "summary Second",
  `previous ${A} "caf\\303\\251.ts"`,
  "filename new.ts",
  "\t\ttwo",
  `${A} 9 3 1`,
  "\tauthor is code here",
  `${NONE} 4 4 1`,
  "author Not Committed Yet",
  "author-time 300",
  "summary Version of new.ts",
  "filename new.ts",
  "\tfour",
  "",
].join("\n");

describe("blame porcelain", () => {
  test("reuses commit details and keeps code that resembles headers as text", () => {
    const lines = parseBlamePorcelain(PORCELAIN);

    expect(lines.get(1)).toMatchObject({ commit: A, line: 3, path: "old name.ts", boundary: true });
    expect(lines.get(2)).toMatchObject({
      author: "Grace",
      text: "\ttwo",
      previous: { commit: A, path: "café.ts" },
    });
    expect(lines.get(3)).toMatchObject({ author: "Ada", line: 9, text: "author is code here" });
    expect(lines.get(4)?.committed).toBe(false);
  });

  test("summarizes only committed work and reports the rest separately", () => {
    const lines = parseBlamePorcelain(PORCELAIN);

    expect(describeHunk(summarizeLines(lines, [1, 2, 3, 4]), 100 + 400 * DAY)).toBe(
      "This hunk replaces 4 lines (1 not committed) from 2 commits by 2 authors, oldest 1 year ago.",
    );
    expect(describeHunk(summarizeLines(lines, [4]), 0)).toContain("never committed");
    expect(describeHunk(summarizeLines(lines, []), 0)).toBe("This hunk only adds lines.");
  });

  test("formats ages, quoted paths, and hostile text", () => {
    expect(formatAge(0, 45 * DAY)).toBe("1 month ago");
    expect(formatAge(100, 50)).toBe("just now");
    expect(unquoteGitPath('"a\\"b\\\\c\\t"')).toBe('a"b\\c\t');
    expect(terminalSafe("ok\u001b[31m\u202e!\r")).toBe("ok[31m!");
  });
});

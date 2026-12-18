import { describe, expect, test } from "bun:test";
import { maxLogMessageRows, projectLogMessage } from "./message";

describe("log message projection", () => {
  test("wraps a body without truncation when it fits", () => {
    expect(projectLogMessage("First line.\n\nSecond paragraph wraps here.", 16, 10)).toEqual({
      lines: ["First line.", "", "Second paragraph", "wraps here."],
      hiddenLineCount: 0,
    });
  });

  test("ends an overflowing body with a count of hidden rows", () => {
    const body = Array.from({ length: 8 }, (_, index) => `line ${index + 1}`).join("\n");
    const projection = projectLogMessage(body, 60, 4);
    expect(projection.hiddenLineCount).toBe(5);
    expect(projection.lines).toEqual([
      "line 1",
      "line 2",
      "line 3",
      "… 5 more lines · open the commit to read all",
    ]);
  });

  test("returns no rows for subject-only commits or a viewport with no spare rows", () => {
    expect(projectLogMessage(undefined, 60, 10).lines).toEqual([]);
    expect(projectLogMessage("body", 60, 0).lines).toEqual([]);
    expect(maxLogMessageRows(5)).toBe(0);
    expect(maxLogMessageRows(20)).toBe(15);
  });
});

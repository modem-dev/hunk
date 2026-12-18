import { describe, expect, test } from "bun:test";
import { wrapCommitMessageLines } from "./commitMessage";

describe("wrapCommitMessageLines", () => {
  test("keeps paragraph breaks and wraps long lines at word boundaries", () => {
    expect(
      wrapCommitMessageLines("\nFirst paragraph that wraps.\n\nSecond paragraph.\n\n", 16),
    ).toEqual(["First paragraph", "that wraps.", "", "Second", "paragraph."]);
  });

  test("carries indentation onto continuation rows and expands tabs", () => {
    expect(wrapCommitMessageLines("  - alpha beta gamma\n\tcode", 14)).toEqual([
      "  - alpha beta",
      "  gamma",
      "    code",
    ]);
  });

  test("strips terminal controls and returns nothing for empty bodies", () => {
    expect(wrapCommitMessageLines("safe\u001b[31m red", 40)).toEqual(["safe red"]);
    expect(wrapCommitMessageLines(" \n \n", 40)).toEqual([]);
    expect(wrapCommitMessageLines(undefined, 40)).toEqual([]);
    expect(wrapCommitMessageLines("body", 0)).toEqual([]);
  });
});

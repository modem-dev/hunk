import { describe, expect, test } from "bun:test";
import { reviewTabTitle, reviewToolbarTitle } from "./reviewTitles";

describe("review titles", () => {
  test("name a pull request by its number instead of its temporary patch file", () => {
    const pullRequest = {
      title: "Patch review: hunk-pr-7.diff",
      review: { kind: "change-request", provider: "GitHub", id: "#7", title: "Fix it" },
    } as const;
    expect(reviewToolbarTitle(pullRequest)).toBe("GitHub #7");
    expect(reviewTabTitle(pullRequest)).toBe("#7 Fix it");
  });

  test("keep the changeset's title for every other review", () => {
    const commit = {
      title: "repo show HEAD",
      review: { kind: "commit", provider: "Git", title: "Fix it", revision: "abc" },
    } as const;
    expect(reviewToolbarTitle(commit)).toBe("repo show HEAD");
    expect(reviewTabTitle(commit)).toBe("repo show HEAD");
    expect(reviewTabTitle({ title: "working tree" })).toBe("working tree");
  });
});

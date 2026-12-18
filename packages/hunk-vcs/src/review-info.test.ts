import { describe, expect, test } from "bun:test";
import {
  commitReviewBody,
  commitReviewInfo,
  comparisonReviewInfo,
  vcsReviewAuthorLabel,
} from "./review-info";

const commit = {
  revisionId: "a".repeat(40),
  displayId: "aaaaaaaa",
  subject: "Direct commit",
  authorName: "Test User",
  authorEmail: "123+octocat@users.noreply.github.com",
  authoredAt: "2026-09-08T12:00:00Z",
};

describe("provider-neutral review info", () => {
  test("uses the same offline author labels and bounded display fields as history", () => {
    expect(vcsReviewAuthorLabel(commit)).toBe("octocat");
    expect(
      commitReviewInfo("Git", { ...commit, subject: `Direct\n${"界".repeat(1_000)}` }),
    ).toEqual({
      kind: "commit",
      provider: "Git",
      title: `Direct ${"界".repeat(680)}`,
      revision: commit.revisionId,
      displayRevision: commit.displayId,
      author: "octocat",
      authoredAt: commit.authoredAt,
    });
  });

  test("carries a normalized multi-paragraph body and omits empty ones", () => {
    expect(
      commitReviewInfo("Git", {
        ...commit,
        body: "\nFirst paragraph\r\nwraps here.  \n\n\t- item\u001b\n\n",
      }).body,
    ).toBe("First paragraph\nwraps here.\n\n    - item");
    expect("body" in commitReviewInfo("Git", commit)).toBe(false);
    expect("body" in commitReviewInfo("Git", { ...commit, body: " \n\n" })).toBe(false);
  });

  test("bounds oversized bodies with a visible truncation line", () => {
    const body = commitReviewBody("界".repeat(4_000))!;
    expect(new TextEncoder().encode(body).byteLength).toBeLessThanOrEqual(8 * 1024);
    expect(body.endsWith("\n…")).toBe(true);
  });

  test("builds newest-first comparison rows with an exact total when known", () => {
    expect(comparisonReviewInfo("Git", "base", "head", [commit], 3)).toEqual({
      kind: "comparison",
      provider: "Git",
      title: "3 commits",
      base: "base",
      head: "head",
      commitCount: 3,
      commits: [
        {
          title: "Direct commit",
          author: "octocat",
          authoredAt: commit.authoredAt,
          revision: commit.revisionId,
          displayRevision: commit.displayId,
        },
      ],
    });
  });
});

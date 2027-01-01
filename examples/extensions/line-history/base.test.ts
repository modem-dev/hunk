import { describe, expect, test } from "bun:test";
import { baseCandidates } from "./base";

/** List candidates for an ordinary Git review titled the way Hunk titles it. */
function testCandidates(subject: string) {
  return baseCandidates({ sourceLabel: "/work/my app", title: `my app ${subject}`, review: null });
}

describe("base candidates", () => {
  test("reads each kind of Git review title", () => {
    const head = { kind: "revision" as const, revision: "HEAD" };

    expect(testCandidates("working tree")).toEqual([head]);
    expect(testCandidates("staged changes")).toEqual([head]);
    expect(testCandidates("v1..v2")).toEqual([{ kind: "revision", revision: "v1" }, head]);
    expect(testCandidates("main...topic")[0]).toEqual({
      kind: "merge-base",
      left: "main",
      right: "topic",
    });
    expect(testCandidates("show topic~2")[0]).toEqual({ kind: "revision", revision: "topic~2^1" });
    expect(testCandidates("stash")[0]).toEqual({ kind: "revision", revision: "stash@{0}^1" });
  });

  test("prefers review metadata and tries a pull request's remote base", () => {
    const candidates = baseCandidates({
      sourceLabel: "patch",
      title: "Patch review",
      review: { kind: "change-request", provider: "GitHub", title: "Fix", id: "#1", base: "main" },
    });

    expect(candidates).toEqual([
      { kind: "revision", revision: "main" },
      { kind: "revision", revision: "origin/main" },
      { kind: "revision", revision: "HEAD" },
    ]);
  });
});

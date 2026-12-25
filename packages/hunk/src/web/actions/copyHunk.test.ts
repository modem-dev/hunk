import { describe, expect, test } from "bun:test";
import { createTestReviewState } from "../../../../../test/helpers/review-store-helpers";
import { copySelectedHunk } from "./copyHunk";

const FIRST_HUNK = "@@ -1,2 +1,2 @@\n-before\n+after\n context\n";
const SECOND_HUNK = "@@ -9 +9 @@ function tail() {\n-old\n+new\n";
const PATCH = `diff --git a/alpha.ts b/alpha.ts\n--- a/alpha.ts\n+++ b/alpha.ts\n${FIRST_HUNK}${SECOND_HUNK}`;

/** Review state over one file with a two-hunk patch, and the hunk it selects. */
function createTestCopyState(hunkIndex: number, patch = PATCH) {
  const state = createTestReviewState([{ key: "alpha", patch }]);
  return { ...state, selection: { fileKey: "alpha", hunkIndex } };
}

describe("copySelectedHunk", () => {
  test("writes the selected hunk's raw diff text, header and signs included", async () => {
    const written: string[] = [];
    const result = await copySelectedHunk(createTestCopyState(1), async (text) => {
      written.push(text);
    });

    expect(written).toEqual([SECOND_HUNK]);
    expect(result).toEqual({ tone: "info", message: "Copied hunk to clipboard" });
  });

  test("says so and leaves the clipboard alone when the file has no hunk", async () => {
    const written: string[] = [];
    const result = await copySelectedHunk(createTestCopyState(0, ""), async (text) => {
      written.push(text);
    });

    expect(written).toEqual([]);
    expect(result).toEqual({ tone: "info", message: "The selected file has no hunk to copy." });
  });

  test("reports a clipboard the browser refused", async () => {
    const result = await copySelectedHunk(createTestCopyState(0), () =>
      Promise.reject(new Error("denied")),
    );
    expect(result).toEqual({
      tone: "error",
      message: "Could not copy the hunk to the clipboard.",
    });
  });
});

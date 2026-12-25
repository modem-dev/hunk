import { describe, expect, test } from "bun:test";
import type { ReviewPresentationDefaults } from "../../session/reviewSharedState";
import { holdShownPresentation } from "./shownPresentation";

/** Shared state naming one review, as far as holding it reads. */
function createTestShared(generation: string, title: string) {
  return { generation, presentation: { title } as ReviewPresentationDefaults };
}

describe("holdShownPresentation", () => {
  test("keeps naming the review on screen until the next one's files show", () => {
    const first = holdShownPresentation(undefined, createTestShared("one", "First"), "one");
    expect(first?.presentation.title).toBe("First");

    const next = createTestShared("two", "Second");
    const loading = holdShownPresentation(first, next, "one");
    expect(loading?.presentation.title).toBe("First");
    expect(holdShownPresentation(loading, next, "two")?.presentation.title).toBe("Second");
  });

  test("names nothing it was not told about", () => {
    const shared = createTestShared("two", "Second");
    expect(holdShownPresentation(undefined, shared, undefined)).toBeUndefined();
    expect(holdShownPresentation(undefined, shared, "one")).toBeUndefined();
  });
});

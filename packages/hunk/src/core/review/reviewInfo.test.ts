import { describe, expect, test } from "bun:test";
import { formatReviewRelativeTime, reviewInfoDisplayRevision, reviewInfoState } from "./reviewInfo";

describe("review info", () => {
  test("names a draft before its open state, and nothing without a state", () => {
    expect(reviewInfoState({ state: "open", draft: true })).toBe("draft");
    expect(reviewInfoState({ state: "merged", draft: false })).toBe("merged");
    expect(reviewInfoState({})).toBeUndefined();
  });

  test("prefers the provider's short revision", () => {
    expect(reviewInfoDisplayRevision({ revision: "0123456789abcdef" })).toBe("01234567");
    expect(reviewInfoDisplayRevision({ revision: "0123456789", displayRevision: "kxyz" })).toBe(
      "kxyz",
    );
  });

  test("formats past and future times in whole units", () => {
    const now = Date.parse("2026-09-06T12:05:00Z");
    expect(formatReviewRelativeTime("2026-09-06T12:04:30Z", now)).toBe("just now");
    expect(formatReviewRelativeTime("2026-09-06T12:00:00Z", now)).toBe("5 minutes ago");
    expect(formatReviewRelativeTime("2026-09-05T12:00:00Z", now)).toBe("1 day ago");
    expect(formatReviewRelativeTime("2026-09-06T15:05:00Z", now)).toBe("in 3 hours");
  });
});

/**
 * Words the review header shows about where a review came from: a change request's state, a
 * commit's short revision, and how long ago it was authored.
 *
 * The terminal's review-info pane fits these into fixed cells; the browser page lays them out as
 * text and links. Both read the same validated descriptor (`core/reviewDescriptor.ts`), and
 * neither restates how a field is chosen. Every string is provider or repository text, so each
 * surface still escapes what it draws.
 */
import type {
  ExtensionChangeRequestReviewDescriptor,
  ExtensionCommitReviewDescriptor,
} from "../../extension-api/types";

/** The state one change request shows. */
export type ReviewInfoStateKind = "draft" | "open" | "closed" | "merged";

/** Name a change request's state; a draft says so instead of saying it is open. */
export function reviewInfoState(
  review: Pick<ExtensionChangeRequestReviewDescriptor, "state" | "draft">,
): ReviewInfoStateKind | undefined {
  return review.draft ? "draft" : review.state;
}

/** The short revision a commit shows: the provider's, else the revision's first characters. */
export function reviewInfoDisplayRevision(
  review: Pick<ExtensionCommitReviewDescriptor, "revision" | "displayRevision">,
) {
  return review.displayRevision ?? Array.from(review.revision).slice(0, 8).join("");
}

/** Format elapsed time since a commit was authored with stable GitHub-style relative units. */
export function formatReviewRelativeTime(authoredAt: string, now = Date.now()) {
  const deltaSeconds = Math.trunc((now - Date.parse(authoredAt)) / 1000);
  const future = deltaSeconds < 0;
  const seconds = Math.abs(deltaSeconds);
  const [value, unit] =
    seconds < 60
      ? ([0, "moment"] as const)
      : seconds < 3_600
        ? ([Math.floor(seconds / 60), "minute"] as const)
        : seconds < 86_400
          ? ([Math.floor(seconds / 3_600), "hour"] as const)
          : seconds < 2_592_000
            ? ([Math.floor(seconds / 86_400), "day"] as const)
            : seconds < 31_536_000
              ? ([Math.floor(seconds / 2_592_000), "month"] as const)
              : ([Math.floor(seconds / 31_536_000), "year"] as const);
  if (unit === "moment") return future ? "in a moment" : "just now";
  const label = `${value} ${unit}${value === 1 ? "" : "s"}`;
  return future ? `in ${label}` : `${label} ago`;
}

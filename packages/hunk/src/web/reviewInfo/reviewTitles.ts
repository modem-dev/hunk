/**
 * Titles a review for the browser tab and the toolbar.
 *
 * Both normally show the changeset's title. A pull request reaches Hunk as a downloaded patch,
 * whose changeset is titled after a temporary file, so it is named by its number instead. The
 * toolbar leaves the pull request's own title to the review header (`./ReviewInfo.tsx`), which
 * shows it in full; the tab has no header and carries it.
 */
import type { ReviewPresentationDefaults } from "../../session/reviewSharedState";

type TitledReview = Pick<ReviewPresentationDefaults, "title" | "review">;

/** The browser tab's name for one review. */
export function reviewTabTitle({ title, review }: TitledReview) {
  return review?.kind === "change-request" ? `${review.id} ${review.title}` : title;
}

/** The toolbar's name for one review. */
export function reviewToolbarTitle({ title, review }: TitledReview) {
  return review?.kind === "change-request" ? `${review.provider} ${review.id}` : title;
}

/**
 * Keeps the review header naming the review whose files are on screen.
 *
 * Shared state and files arrive separately. While a reload's files load, or after they fail to,
 * the page still shows the previous generation's files, but shared state may already describe the
 * next review: another pull request, or a newer commit. A header that followed shared state would
 * then link and copy the wrong one, and a header that vanished would move the diff twice, so the
 * page holds the presentation that arrived with the files it shows.
 */
import type {
  ReviewPresentationDefaults,
  ReviewSharedState,
} from "../../session/reviewSharedState";

/** The presentation of one generation's review. */
export interface ShownPresentation {
  generation: string;
  presentation: ReviewPresentationDefaults;
}

/**
 * The presentation for the generation on screen: from shared state once the two agree, else the
 * one held for that generation, else nothing.
 */
export function holdShownPresentation(
  held: ShownPresentation | undefined,
  shared: Pick<ReviewSharedState, "generation" | "presentation"> | undefined,
  shownGeneration: string | undefined,
): ShownPresentation | undefined {
  if (shownGeneration === undefined) return undefined;
  if (shared?.generation === shownGeneration) {
    return { generation: shownGeneration, presentation: shared.presentation };
  }
  return held?.generation === shownGeneration ? held : undefined;
}

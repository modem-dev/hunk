/**
 * Which files and hunks a review's notes reach.
 *
 * Annotated navigation — "next hunk that has something to say about it" — plans over this
 * index, and core cannot compute it: notes arrive from sources the semantic document does
 * not carry (a sidecar loaded with the changeset, live agent comments, the reviewer's own
 * notes), and only the consumer that merged them onto the diff model knows the full set.
 * It is therefore a caller-supplied fact (`ReviewIntentFacts.annotations`), but the
 * *derivation* is shared, so the terminal and the producer hand the planner the same
 * answer instead of two that agree by coincidence.
 *
 * A hunk counts as annotated when a note intersects it or resolves to it as its owner,
 * matching the hunk where drawing places that note. File membership is broader still: a
 * file carrying review context without annotations remains on the annotated-file tour.
 */
import { reviewGapOwnerHunkIndex, resolveReviewNoteAnchor } from "./anchors";
import { reviewHunkRanges, reviewRangesOverlap, type ReviewHunkSpan } from "./geometry";
import { reviewContentDigest } from "./identity";
import type { ReviewAnnotationIndex } from "./navigation";
import type { ReviewSidecarNote, ReviewState } from "./state";
import type { AgentAnnotation } from "../../extension-api/types";
import type { DiffFile } from "../changeset/model";
import type { ReviewNoteSource } from "../run/commandInputs";
import type { ReviewLineAddress, ReviewRangeAnchor } from "./types";

/** Whether one annotation lands inside a hunk's visible span on either side. */
export function reviewAnnotationOverlapsHunk(annotation: AgentAnnotation, hunk: ReviewHunkSpan) {
  const ranges = reviewHunkRanges(hunk);
  return (
    (annotation.newRange !== undefined &&
      reviewRangesOverlap(annotation.newRange, ranges.newRange)) ||
    (annotation.oldRange !== undefined && reviewRangesOverlap(annotation.oldRange, ranges.oldRange))
  );
}

/** Resolve the user-facing source for one inline note annotation. */
export function reviewNoteSource(annotation: AgentAnnotation): ReviewNoteSource {
  if (annotation.source === "user") {
    return "user";
  }

  if (annotation.source === "mcp" || annotation.source === "agent") {
    return "agent";
  }

  return "ai";
}

/** A note target declared by the surface that knows where the note was written. */
export interface ReviewAnnotationTarget extends ReviewLineAddress {
  hunkIndex: number;
}

/** Resolve one annotation with the same preferred line and owner used by drawing. */
export function reviewAnnotationAnchor(
  hunks: readonly ReviewHunkSpan[],
  annotation: AgentAnnotation,
  target?: ReviewAnnotationTarget,
): ReviewRangeAnchor {
  const preferred: ReviewLineAddress | undefined = target
    ? { side: target.side, line: target.line }
    : annotation.newRange
      ? { side: "new", line: annotation.newRange[0] }
      : annotation.oldRange
        ? { side: "old", line: annotation.oldRange[0] }
        : undefined;
  const fallbackOwnerHunkIndex =
    target?.hunkIndex ??
    (preferred ? reviewGapOwnerHunkIndex(hunks, preferred.side, preferred.line) : undefined);

  return resolveReviewNoteAnchor(hunks, {
    ...(annotation.oldRange ? { oldRange: annotation.oldRange } : {}),
    ...(annotation.newRange ? { newRange: annotation.newRange } : {}),
    ...(preferred ? { preferred } : {}),
    ...(fallbackOwnerHunkIndex !== undefined ? { fallbackOwnerHunkIndex } : {}),
  });
}

/** Read one annotation field as text; extensions supply annotations without validation. */
function annotationText(value: unknown) {
  return value === undefined || value === null ? "" : String(value);
}

/**
 * Names every sidecar annotation of one file by what it says.
 *
 * Sidecar notes carry an optional id and never enter the note store, so a dismissal needs an
 * address a reload reproduces. The producer's id places the note when there is one, and its
 * lines place it otherwise; its text is always part of the name, so a reworded note is a new
 * note.
 *
 * Only position tells exact repeats apart, and any edit to the file's notes can shift it onto a
 * different repeat. A repeat's id therefore also names the whole list it was counted in: once
 * that list changes, a dismissed repeat is shown again rather than another one hidden for it.
 */
export function reviewSidecarNoteIds(
  fileKey: string,
  annotations: readonly AgentAnnotation[],
): string[] {
  const contentIds = annotations.map((annotation) => {
    const place = annotation.id
      ? ["id", annotationText(annotation.id)]
      : ["lines", annotationText(annotation.oldRange), annotationText(annotation.newRange)];
    return `sidecar:${reviewContentDigest([
      fileKey,
      ...place,
      annotationText(annotation.title),
      annotationText(annotation.summary),
      annotationText(annotation.rationale),
      annotationText(annotation.markup),
    ])}`;
  });
  if (new Set(contentIds).size === contentIds.length) {
    return contentIds;
  }

  const totals = new Map<string, number>();
  for (const contentId of contentIds) {
    totals.set(contentId, (totals.get(contentId) ?? 0) + 1);
  }
  // Repeats that share a producer id can sit on different lines, so the list includes them.
  const listDigest = reviewContentDigest(
    annotations.flatMap((annotation, index) => [
      contentIds[index]!,
      annotationText(annotation.oldRange),
      annotationText(annotation.newRange),
    ]),
  );
  return contentIds.map((contentId, index) =>
    totals.get(contentId) === 1 ? contentId : `${contentId}:${listDigest}:${index}`,
  );
}

/** Read the part of a sidecar note id that exact repeats share. */
function sidecarContentId(noteId: string) {
  return noteId.split(":", 2).join(":");
}

/**
 * Drops dismissals that no longer name one certain note, or returns the same list.
 *
 * When a dismissed note's text is still loaded but its id is not, the note gained, lost, or was
 * recounted among exact repeats. Keeping the id would hide whichever repeat next takes it. An id
 * whose text is absent altogether stays, so a note that is briefly missing returns dismissed.
 */
export function retainCertainDismissals(
  dismissedNoteIds: readonly string[],
  sidecarNotes: readonly Pick<ReviewSidecarNote, "id">[],
): readonly string[] {
  const loaded = new Set(sidecarNotes.map((note) => note.id));
  const loadedContent = new Set(sidecarNotes.map((note) => sidecarContentId(note.id)));
  const retained = dismissedNoteIds.filter(
    (noteId) => loaded.has(noteId) || !loadedContent.has(sidecarContentId(noteId)),
  );
  return retained.length === dismissedNoteIds.length ? dismissedNoteIds : retained;
}

/** Describe every sidecar annotation of a review as the notes its state can address. */
export function projectReviewSidecarNotes(
  files: readonly DiffFile[],
  keyByFileId: ReadonlyMap<string, string>,
): ReviewSidecarNote[] {
  return files.flatMap((file) => {
    const fileKey = keyByFileId.get(file.id);
    const annotations = file.agent?.annotations;
    if (!fileKey || !annotations || annotations.length === 0) {
      return [];
    }
    const ids = reviewSidecarNoteIds(fileKey, annotations);
    return annotations.map((annotation, index) => ({
      id: ids[index]!,
      fileKey,
      source: reviewNoteSource(annotation),
      anchor: reviewAnnotationAnchor(file.metadata.hunks, annotation),
    }));
  });
}

const NO_DISMISSED_POSITIONS: ReadonlySet<number> = new Set();

/**
 * Which of one file's sidecar annotations the reviewer dismissed, by position.
 *
 * Positions rather than a filtered list, because session exports derive ids for id-less
 * annotations from their position and a dismissal must not rename the notes after it.
 */
export function reviewDismissedAnnotationPositions(
  state: Pick<ReviewState, "dismissedNoteIds">,
  fileKey: string | undefined,
  annotations: readonly AgentAnnotation[] | undefined,
): ReadonlySet<number> {
  if (!fileKey || !annotations?.length || !state.dismissedNoteIds?.length) {
    return NO_DISMISSED_POSITIONS;
  }
  const dismissed = new Set(state.dismissedNoteIds);
  return new Set(
    reviewSidecarNoteIds(fileKey, annotations).flatMap((id, index) =>
      dismissed.has(id) ? [index] : [],
    ),
  );
}

/** Mark every intersecting hunk and resolved owner, using any declared surface target. */
export function reviewAnnotatedHunkIndices(
  file: DiffFile | undefined,
  declaredTarget?: (annotation: AgentAnnotation) => ReviewAnnotationTarget | undefined,
): ReadonlySet<number> {
  const annotated = new Set<number>();
  const annotations = file?.agent?.annotations;
  const hunks = file?.metadata.hunks;
  if (!annotations || !hunks) {
    return annotated;
  }

  for (const annotation of annotations) {
    addReviewAnchorAnnotatedHunks(
      reviewAnnotationAnchor(hunks, annotation, declaredTarget?.(annotation)),
      annotated,
    );
  }
  return annotated;
}

/** Mark the hunks one resolved anchor reaches: every intersecting hunk and its owner. */
function addReviewAnchorAnnotatedHunks(anchor: ReviewRangeAnchor, into: Set<number>) {
  for (const hunkIndex of anchor.intersectingHunkIndices) {
    into.add(hunkIndex);
  }
  if (anchor.ownerHunkIndex !== undefined) {
    into.add(anchor.ownerHunkIndex);
  }
}

/**
 * Index annotated files and hunks from notes whose anchors are already resolved.
 *
 * The form a surface that receives notes rather than diff models needs (the browser reads
 * them from the shared-state snapshot, anchors resolved by the producer): the same per-anchor
 * rule as `buildReviewAnnotationIndex`, and the same broader file membership, where
 * `contextFileKeys` names files carrying review context without any note.
 */
export function buildReviewAnnotationIndexFromNotes(
  notes: Iterable<{ fileKey: string; anchor: ReviewRangeAnchor }>,
  contextFileKeys: Iterable<string> = [],
): ReviewAnnotationIndex {
  const hunksByFileKey = new Map<string, Set<number>>();
  const annotatedFileKeys = new Set<string>(contextFileKeys);
  for (const note of notes) {
    annotatedFileKeys.add(note.fileKey);
    const hunks = hunksByFileKey.get(note.fileKey) ?? new Set<number>();
    addReviewAnchorAnnotatedHunks(note.anchor, hunks);
    hunksByFileKey.set(note.fileKey, hunks);
  }
  const annotatedHunkIndicesByFileKey = new Map<string, ReadonlySet<number>>();
  for (const [fileKey, hunks] of hunksByFileKey) {
    if (hunks.size > 0) annotatedHunkIndicesByFileKey.set(fileKey, hunks);
  }
  return { annotatedHunkIndicesByFileKey, annotatedFileKeys };
}

/**
 * Index annotated files and drawing-owned hunks, keyed by semantic file key.
 *
 * The optional target callback supplies stored-note placement; without it, geometry alone
 * determines the owner, as it does for sidecar annotations.
 */
export function buildReviewAnnotationIndex(
  files: readonly DiffFile[],
  keyByFileId: ReadonlyMap<string, string>,
  declaredTarget?: (annotation: AgentAnnotation) => ReviewAnnotationTarget | undefined,
): ReviewAnnotationIndex {
  const annotatedHunkIndicesByFileKey = new Map<string, ReadonlySet<number>>();
  const annotatedFileKeys = new Set<string>();

  for (const file of files) {
    const fileKey = keyByFileId.get(file.id);
    if (!fileKey) {
      continue;
    }
    if (file.agent) {
      annotatedFileKeys.add(fileKey);
    }
    const annotatedHunks = reviewAnnotatedHunkIndices(file, declaredTarget);
    if (annotatedHunks.size > 0) {
      annotatedHunkIndicesByFileKey.set(fileKey, annotatedHunks);
    }
  }

  return { annotatedHunkIndicesByFileKey, annotatedFileKeys };
}

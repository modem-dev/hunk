/**
 * Holds the semantic state of one live review, plus the policies that read it.
 *
 * Every review consumer — terminal UI, session runtime, browser client — observes this
 * shape instead of keeping its own selection, filter, note, and expansion state. It
 * carries no renderer state: no rendered rows, no measured geometry, no framework
 * objects. Renderer-local concerns (measured line cursors, scroll offsets, pane sizes)
 * stay with the renderer that measures them.
 *
 * Policies that interpret a stored value rather than change it live beside the shape
 * they read, so "which notes are visible" or "where does a note hang" gets one named
 * answer instead of an inline conditional per consumer.
 */
import type { ReviewNoteSource } from "../run/commandInputs";
import type {
  ReviewDocument,
  ReviewLineAddress,
  ReviewNote,
  ReviewRangeAnchor,
  ReviewSide,
} from "./types";
import type { ReviewLoadedSource } from "./expansion";

export type ReviewNoteResolution = "active" | "stale" | "orphaned";

/** One mutable note plus the reconciliation verdict its latest anchor check produced. */
export interface ReviewStoredNote {
  note: ReviewNote;
  resolution: ReviewNoteResolution;
}

/**
 * Stored-note visibility policy: a note whose context moved stays visible at its last
 * known anchor. Only a note carrying the `orphaned` verdict is hidden, and no reload
 * produces that verdict: a reviewer's or agent's note never disappears because a diff
 * changed underneath it.
 */
export function isRenderableStoredReviewNote(entry: ReviewStoredNote) {
  return entry.resolution !== "orphaned";
}

/**
 * Decide the resolution of one stored note whose lines a reload could not follow.
 *
 * The reducer first tries to move the note with its unchanged lines (`noteReanchoring.ts`);
 * a note it moved stays active and never reaches this policy. Any other note whose file came
 * back with different content is marked stale, whether or not the hunk it hangs from still
 * exists; the mark labels the note for surfaces that show it and never hides or moves it. A
 * stale note is not followed again: the line it sits on is no longer known to be its own. A
 * note whose file content is unchanged, or whose file is absent from the new document, keeps
 * its verdict, so a later reload that brings the file back shows the note again.
 */
export function reconcileReviewNoteResolution(
  entry: ReviewStoredNote,
  contentChanged: boolean,
): ReviewNoteResolution {
  return contentChanged && entry.resolution === "active" ? "stale" : entry.resolution;
}

/**
 * Decides whether one note stays visible under the agent-notes toggle.
 *
 * Hiding the note layer hides what the review was given, not what the reviewer wrote:
 * their own notes are their working state and stay on screen. Stated once over the
 * normalized source, so no surface can answer it from a raw producer label
 * (`docs/browser-review-seam-audit.md`, B9).
 */
export function reviewNoteVisibleByPolicy(
  note: Pick<ReviewNote, "source">,
  showAgentNotes: boolean,
) {
  return showAgentNotes || note.source === "user";
}

/**
 * Anything carrying a resolved note anchor, whether or not it is a stored note.
 *
 * A surface may hold a note in its own shape — the terminal draws sidecar annotations and
 * open drafts that never became `ReviewNote`s — and still has to ask where that note
 * hangs. Both placement policies read the anchor and nothing else, so they answer for any
 * of them.
 */
export type ReviewAnchoredNote = Pick<ReviewNote, "anchor">;

/**
 * Which hunk renders one note.
 *
 * Ownership is an explicit anchor field rather than a range-containment guess, so a note
 * that core placed through a fallback path is not silently dropped by a consumer that
 * re-derives placement.
 */
export function reviewNoteOwnerHunkIndex(note: ReviewAnchoredNote) {
  return note.anchor.ownerHunkIndex ?? note.anchor.intersectingHunkIndices[0] ?? 0;
}

/** Which line one note hangs beside, falling back to the new side's first line. */
export function reviewNoteAnchorLine(note: ReviewAnchoredNote): ReviewLineAddress {
  return note.anchor.preferred ?? { side: "new", line: 1 };
}

export interface ReviewSemanticSelection {
  /** Null while nothing is addressable, e.g. an empty changeset. */
  fileKey: string | null;
  hunkIndex: number;
}

/** Which anchor a selection asks the renderer to bring into view. */
export type ReviewRevealAnchor = "hunk" | "file-top" | "none";

/**
 * What one selection change asks of the viewport.
 *
 * Every user-driven selection carries a request, including `none` — preserving the
 * viewport is a decision, not the absence of one. State reconciliation (clamping an
 * index, falling back to another file) carries no request at all and leaves the
 * reviewer's scroll position and note preference exactly as they were.
 */
export interface ReviewRevealRequest {
  anchor: ReviewRevealAnchor;
  /** Prefer the selected hunk's note over the hunk itself as the reveal target. */
  scrollToNote: boolean;
}

/**
 * Reveal counters observed by whichever renderer implements each anchor.
 *
 * Renderers reveal on a *change* of the counter, so re-selecting the same target still
 * scrolls, while a selection that deliberately preserves the viewport never does.
 */
export interface ReviewRevealIntent {
  fileTopToken: number;
  hunkToken: number;
  scrollToNote: boolean;
}

/**
 * The viewport-anchor policy: adopt what the viewport already settled on.
 *
 * A renderer that scrolls and then publishes the hunk it came to rest on is reporting
 * where the reviewer is, not asking to be moved. Anchoring therefore requests no anchor
 * and clears any note preference, so the counters stay put and no other attached surface
 * is scrolled by this one's scrolling (`docs/browser-review-seam-audit.md`, B11).
 */
export const REVIEW_VIEWPORT_ANCHOR_REVEAL: ReviewRevealRequest = Object.freeze({
  anchor: "none",
  scrollToNote: false,
});

/** Advance the reveal counters one selection request asks for. */
export function applyReviewRevealRequest(
  current: ReviewRevealIntent,
  request: ReviewRevealRequest,
): ReviewRevealIntent {
  return {
    fileTopToken: current.fileTopToken + (request.anchor === "file-top" ? 1 : 0),
    hunkToken: current.hunkToken + (request.anchor === "hunk" ? 1 : 0),
    scrollToNote: request.scrollToNote,
  };
}

/** Compare two reveal intents by value so an unchanged request stays a no-op. */
export function reviewRevealIntentsEqual(left: ReviewRevealIntent, right: ReviewRevealIntent) {
  return (
    left.fileTopToken === right.fileTopToken &&
    left.hunkToken === right.hunkToken &&
    left.scrollToNote === right.scrollToNote
  );
}

interface ReviewDraftNoteBase {
  id: string;
  fileKey: string;
  hunkIndex: number;
  /** Preferred placement retained for existing terminal and remote projections. */
  side: ReviewSide;
  line: number;
  /** Distinguishes proof-backed legacy lines from ranges that require patch coverage. */
  targetKind?: "line" | "range";
  /** Source authority retained only for a line the patch itself does not cover. */
  expandedLineSource?: {
    sourceIdentity?: string;
    sourceAttested: boolean;
  };
  /** Full resolved anchor retained unchanged when the draft is saved. */
  anchor?: ReviewRangeAnchor;
  body: string;
}

/** One composer transaction, distinguished by what saving it will do. */
export type ReviewDraftNote =
  | (ReviewDraftNoteBase & { kind?: "create" })
  | (ReviewDraftNoteBase & { kind: "edit"; targetNoteId: string })
  | (ReviewDraftNoteBase & { kind: "reply"; parentId: string });

export type ReviewSourceStatus =
  | { kind: "loading" }
  | ({ kind: "loaded" } & ReviewLoadedSource)
  | { kind: "error"; reason?: "too-large" };

export interface ReviewExpandedGapState {
  fileKey: string;
  gapId: string;
  expanded: boolean;
}

/**
 * One read-only note that came with the changeset (`--agent-context`, or an extension's
 * `agent.annotations`), as far as review state needs it: enough to focus and dismiss it.
 *
 * Its text stays on the diff file it was loaded with. `reviewSidecarNoteIds` derives the id
 * from that text, so the same note keeps its id across reloads and a reworded one does not.
 */
export interface ReviewSidecarNote {
  id: string;
  fileKey: string;
  source: ReviewNoteSource;
  anchor: ReviewRangeAnchor;
}

/**
 * Everything a review is, semantically, at one moment: the document plus what the reviewer
 * has done to it. Rows, scroll offsets, widths, and themes belong to the surface drawing
 * it, not here.
 */
export interface ReviewState {
  document: ReviewDocument;
  /** Monotonic counter advanced by every state-changing dispatch. */
  stateRevision: number;
  selection: ReviewSemanticSelection;
  reveal: ReviewRevealIntent;
  filter: string;
  showAgentNotes: boolean;
  /** Stable identity of the stored or sidecar note the reviewer explicitly selected. */
  activeNoteId: string | null;
  /** Notes contributed by agents during the review, in arrival order. */
  liveNotes: ReviewStoredNote[];
  /** Notes written by the reviewer, in creation order. */
  userNotes: ReviewStoredNote[];
  draftNote: ReviewDraftNote | null;
  expandedGaps: ReviewExpandedGapState[];
  sourceStatusByFileKey: Record<string, ReviewSourceStatus>;
  /**
   * Files the reviewer marked viewed, by file key, with the content identity each was viewed
   * at. Shared review state (G1): every surface reads the same marks. A reload drops a mark
   * whose file's content changed. Absent until the first mark.
   */
  viewedFiles?: Record<string, ReviewViewedFileMark>;
  /** Notes loaded with the changeset; absent on surfaces that receive notes another way. */
  sidecarNotes?: readonly ReviewSidecarNote[];
  /**
   * Sidecar notes the reviewer dismissed, oldest first. A reload keeps an id whose note is
   * briefly missing, so it stays dismissed when it returns, and drops one that exact repeats
   * made ambiguous (`retainCertainDismissals`). Absent until the first dismissal.
   */
  dismissedNoteIds?: readonly string[];
}

/** One viewed-file mark: the content the reviewer actually looked at. */
export interface ReviewViewedFileMark {
  contentIdentity: string;
}

/** Create the first authoritative semantic state for one review document. */
export function createInitialReviewState(
  document: ReviewDocument,
  options: { showAgentNotes?: boolean; sidecarNotes?: readonly ReviewSidecarNote[] } = {},
): ReviewState {
  return {
    document,
    stateRevision: 0,
    selection: {
      fileKey: document.files[0]?.key ?? null,
      hunkIndex: 0,
    },
    reveal: {
      fileTopToken: 0,
      hunkToken: 0,
      scrollToNote: false,
    },
    filter: "",
    showAgentNotes: options.showAgentNotes ?? false,
    activeNoteId: null,
    liveNotes: [],
    userNotes: [],
    draftNote: null,
    expandedGaps: [],
    sourceStatusByFileKey: {},
    ...(options.sidecarNotes ? { sidecarNotes: options.sidecarNotes } : {}),
  };
}

/**
 * Declares the actions the reducer executes: decided state transitions only.
 *
 * An action states what changes, not whether it should: lifecycle code and intent plans
 * decide that first. `reduceReviewState` applies one without further validation beyond
 * keeping the state internally consistent, so anything requiring judgement — "save the
 * current draft", "clear these notes" — is planned in `intents.ts` and lowered to these.
 */
import type {
  ReviewDraftNote,
  ReviewResolvedThreadMark,
  ReviewRevealRequest,
  ReviewSourceStatus,
  ReviewStoredNote,
} from "./state";
import type { ReviewDocument } from "./types";

export type ReviewAction =
  /** Adopt a newly loaded document, retiring state derived from content it replaced. */
  | { type: "document/reconcile"; document: ReviewDocument }
  | {
      type: "selection/select";
      fileKey: string;
      hunkIndex: number;
      /** Omitted by state reconciliation, which must not disturb the reviewer's viewport. */
      reveal?: ReviewRevealRequest;
      /** Set only by exact-note navigation; every other selection clears explicit note focus. */
      activeNoteId?: string;
    }
  | { type: "filter/set"; filter: string }
  | { type: "notes/set-visibility"; visible: boolean }
  | { type: "notes/add-live"; notes: readonly ReviewStoredNote[] }
  | { type: "notes/remove-live"; noteId: string }
  /** Clear mutable notes for one file, or for the whole review when no file is named. */
  | { type: "notes/clear"; fileKey?: string; includeUser?: boolean }
  | { type: "notes/remove-user"; noteId: string }
  | { type: "draft/start"; draft: ReviewDraftNote }
  | { type: "draft/update"; body: string }
  | { type: "draft/cancel" }
  /** Persist an active create/reply draft and retire it in one revision. */
  | { type: "draft/save"; note: ReviewStoredNote }
  /** Replace one saved user note in place and retire its edit draft in one revision. */
  | { type: "draft/save-edit"; note: ReviewStoredNote }
  /** Append one reviewer note composed in one step; never touches the shared draft. */
  | { type: "notes/add-user"; note: ReviewStoredNote }
  /** Replace one saved reviewer note in place; never touches the shared draft. */
  | { type: "notes/replace-user"; note: ReviewStoredNote }
  /** Mark or unmark one file viewed at the content identity it currently has. */
  | { type: "files/set-viewed"; fileKey: string; contentIdentity: string; viewed: boolean }
  /** Resolve one thread with its mark, or reopen it when `mark` is absent. */
  | { type: "threads/set-resolved"; rootId: string; mark?: ReviewResolvedThreadMark }
  /** Show or collapse the replies of resolved threads. */
  | { type: "threads/set-visibility"; visible: boolean }
  | { type: "expansion/toggle"; fileKey: string; gapId: string; expanded: boolean }
  | { type: "expansion/set-source-status"; fileKey: string; status: ReviewSourceStatus };

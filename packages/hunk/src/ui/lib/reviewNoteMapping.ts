/**
 * Converts between the terminal's diff model and the shared review model.
 *
 * The store in `packages/hunk/src/core/review` addresses files by semantic key and notes by line
 * anchor; the terminal addresses files by runtime id and renders notes as annotations.
 * Every crossing between the two goes through this module, so no component re-derives
 * the mapping inline and no note loses a field on the way across.
 *
 * Projecting the document itself is `projectReviewDocument` in `core/review/document`, a
 * different operation entirely; what remains here is the terminal's own note and draft
 * shapes, which no other surface renders.
 */
import type { LiveComment } from "../../core/liveComments";
import { reviewLineAnchor } from "../../core/review/anchors";
import type { ReviewAnnotationTarget } from "../../core/review/annotations";
import {
  isRenderableStoredReviewNote,
  reviewNoteAnchorLine,
  reviewNoteOwnerHunkIndex,
  type ReviewDraftNote,
  type ReviewResolvedThreadMark,
  type ReviewStoredNote,
} from "../../core/review/state";
import { reviewResolvedThreadLabel } from "../../core/review/noteLabels";
import type {
  ReviewThreadedStoredNote,
  ReviewVisibleThreadedStoredNote,
} from "../../core/review/selectors";
import type { ReviewNote } from "../../core/review/types";
import type { DiffFile } from "../../core/changeset/model";
import type { AgentAnnotation } from "../../extension-api/types";

// Ingestion is semantic and lives with the live-comment model; re-exported for existing importers.
export { liveCommentToStoredNote } from "../../core/liveComments";

/** One reviewer-authored note as the terminal review stream renders it. */
export interface StoredReviewNoteRenderMetadata {
  reviewNoteId: string;
  parentId?: string;
  threadDepth: number;
  hasReplies?: boolean;
  hasNextSibling?: boolean;
  ancestorHasNextSibling?: readonly boolean[];
  /** Present on every note of a resolved thread; the count marks its collapsed top card. */
  threadResolved?: ReviewResolvedThreadMark & { collapsedReplyCount?: number };
  semanticallyStored: true;
}

/** The thread facts a render projection draws beside one stored note. */
export type StoredReviewNoteThreadGuide = Pick<
  StoredReviewNoteRenderMetadata,
  "ancestorHasNextSibling" | "hasNextSibling" | "threadResolved"
>;

/**
 * The note a card draws for one stored note, with a collapsed resolved thread's top card
 * reduced to its first line and a line naming the resolution.
 *
 * Collapsing is a projection of the note rather than a card mode, so measurement and
 * rendering read the same shortened body and planned row heights stay exact.
 */
export function resolvedThreadCardNote(
  note: ReviewNote,
  visible:
    | Pick<ReviewVisibleThreadedStoredNote, "threadResolved" | "collapsedReplyCount">
    | undefined,
): ReviewNote {
  if (!visible?.threadResolved || visible.collapsedReplyCount === undefined) {
    return note;
  }
  const firstLine = note.summary.split("\n").find((line) => line.trim() !== "") ?? note.summary;
  return {
    ...note,
    summary: firstLine.trim(),
    rationale: reviewResolvedThreadLabel(visible.threadResolved, visible.collapsedReplyCount),
    markup: undefined,
  };
}

/** Read terminal-only semantic note metadata without granting it to static sidecars. */
export function storedReviewNoteMetadata(
  annotation: AgentAnnotation,
): StoredReviewNoteRenderMetadata | undefined {
  const candidate = annotation as AgentAnnotation & Partial<StoredReviewNoteRenderMetadata>;
  return candidate.semanticallyStored === true && typeof candidate.reviewNoteId === "string"
    ? (candidate as AgentAnnotation & StoredReviewNoteRenderMetadata)
    : undefined;
}

/** Read the semantic placement retained on stored terminal note projections. */
export function storedReviewNoteTarget(
  annotation: AgentAnnotation,
): ReviewAnnotationTarget | undefined {
  if (!storedReviewNoteMetadata(annotation)) {
    return undefined;
  }

  const candidate = annotation as AgentAnnotation & {
    hunkIndex?: unknown;
    side?: unknown;
    line?: unknown;
  };
  return Number.isInteger(candidate.hunkIndex) &&
    (candidate.side === "old" || candidate.side === "new") &&
    Number.isInteger(candidate.line)
    ? {
        hunkIndex: candidate.hunkIndex as number,
        side: candidate.side,
        line: candidate.line as number,
      }
    : undefined;
}

/** Compatibility shape accepted by older terminal-only test projections. */
type OptionalStoredReviewNoteRenderMetadata = Partial<StoredReviewNoteRenderMetadata>;

export interface UserReviewNote extends AgentAnnotation, OptionalStoredReviewNoteRenderMetadata {
  id: string;
  source: "user";
  filePath: string;
  hunkIndex: number;
  side: "old" | "new";
  line: number;
  summary: string;
  author: string;
  createdAt: string;
  editable: boolean;
}

/** One in-progress reviewer note, addressed the way the diff pane draws it. */
export interface DraftReviewNote {
  id: string;
  kind?: "create" | "edit" | "reply";
  targetNoteId?: string;
  parentId?: string;
  fileId: string;
  filePath: string;
  hunkIndex: number;
  side: "old" | "new";
  line: number;
  oldRange?: [number, number];
  newRange?: [number, number];
  body: string;
}

/** Carry the annotation fields both note models share, in the terminal's shape. */
function annotationFields(note: ReviewNote) {
  return {
    oldRange: note.anchor.oldRange ? ([...note.anchor.oldRange] as [number, number]) : undefined,
    newRange: note.anchor.newRange ? ([...note.anchor.newRange] as [number, number]) : undefined,
    summary: note.summary,
    rationale: note.rationale,
    markup: note.markup,
    title: note.title,
    tags: note.tags,
    confidence: note.confidence,
  };
}

/** Render one semantic note back as the live comment the terminal review stream draws. */
export function storedNoteToLiveComment(
  note: ReviewNote,
  filePath: string,
  threadDepth = 0,
  hasReplies = false,
  threadGuide?: StoredReviewNoteThreadGuide,
): LiveComment & OptionalStoredReviewNoteRenderMetadata {
  const anchorLine = reviewNoteAnchorLine(note);
  return {
    id: note.id,
    reviewNoteId: note.id,
    ...(note.parentId ? { parentId: note.parentId } : {}),
    threadDepth,
    ...(hasReplies ? { hasReplies: true } : {}),
    ...threadGuide,
    semanticallyStored: true,
    source: "mcp",
    author: note.author,
    createdAt: note.createdAt ?? "1970-01-01T00:00:00.000Z",
    updatedAt: note.updatedAt,
    filePath,
    hunkIndex: reviewNoteOwnerHunkIndex(note),
    side: anchorLine.side,
    line: anchorLine.line,
    ...annotationFields(note),
  };
}

/** Render one semantic note back as the reviewer-authored note the terminal shows. */
export function storedNoteToUserNote(
  note: ReviewNote,
  filePath: string,
  threadDepth = 0,
  hasReplies = false,
  threadGuide?: StoredReviewNoteThreadGuide,
): UserReviewNote {
  const anchorLine = reviewNoteAnchorLine(note);
  return {
    id: note.id,
    reviewNoteId: note.id,
    ...(note.parentId ? { parentId: note.parentId } : {}),
    threadDepth,
    ...(hasReplies ? { hasReplies: true } : {}),
    ...threadGuide,
    semanticallyStored: true,
    source: "user",
    filePath,
    hunkIndex: reviewNoteOwnerHunkIndex(note),
    side: anchorLine.side,
    line: anchorLine.line,
    author: note.author ?? "user",
    createdAt: note.createdAt ?? "1970-01-01T00:00:00.000Z",
    updatedAt: note.updatedAt,
    editable: note.editable,
    ...annotationFields(note),
  };
}

/** Render the semantic draft as the draft the diff pane places and edits. */
export function storedDraftToDraftNote(draft: ReviewDraftNote, file: DiffFile): DraftReviewNote {
  const anchor = draft.anchor ?? reviewLineAnchor(file.metadata.hunks, draft);
  return {
    id: draft.id,
    kind: draft.kind ?? "create",
    ...(draft.kind === "edit" ? { targetNoteId: draft.targetNoteId } : {}),
    ...(draft.kind === "reply" ? { parentId: draft.parentId } : {}),
    fileId: file.id,
    filePath: file.path,
    hunkIndex: draft.hunkIndex,
    side: draft.side,
    line: draft.line,
    oldRange: anchor.oldRange ? ([...anchor.oldRange] as [number, number]) : undefined,
    newRange: anchor.newRange ? ([...anchor.newRange] as [number, number]) : undefined,
    body: draft.body,
  };
}

/**
 * Group renderable stored notes by terminal file id, preserving stored order.
 *
 * Notes whose file left the review are dropped rather than rendered against a stale
 * path; the store keeps them so a reload that brings the file back restores them too.
 */
export function groupStoredNotesByFileId<T>(
  entries: readonly ReviewStoredNote[],
  fileByKey: ReadonlyMap<string, DiffFile>,
  project: (note: ReviewNote, filePath: string) => T,
): Record<string, T[]> {
  const result: Record<string, T[]> = {};
  for (const entry of entries) {
    const file = fileByKey.get(entry.note.fileKey);
    if (!file || !isRenderableStoredReviewNote(entry)) {
      continue;
    }
    (result[file.id] ??= []).push(project(entry.note, file.path));
  }
  return result;
}

/**
 * Group a shared threaded stream by terminal file id without losing derived depth.
 *
 * `include` drops entries from the result after reply facts are derived from the whole stream,
 * so a root whose replies a collapsed thread hides still knows it has replies.
 */
export function groupThreadedStoredNotesByFileId<T>(
  entries: readonly ReviewThreadedStoredNote[],
  fileByKey: ReadonlyMap<string, DiffFile>,
  project: (
    note: ReviewNote,
    filePath: string,
    depth: number,
    hasReplies: boolean,
    threadGuide: Pick<StoredReviewNoteRenderMetadata, "ancestorHasNextSibling" | "hasNextSibling">,
  ) => T,
  include: (item: ReviewThreadedStoredNote) => boolean = () => true,
): Record<string, T[]> {
  const result: Record<string, T[]> = {};
  for (const [index, item] of entries.entries()) {
    const { entry, depth } = item;
    const renderDepth = "visibleDepth" in item ? (item.visibleDepth as number) : depth;
    const file = fileByKey.get(entry.note.fileKey);
    if (!file || !isRenderableStoredReviewNote(entry) || !include(item)) {
      continue;
    }
    const hasReplies = (entries[index + 1]?.depth ?? -1) > depth;
    const threadGuide = {
      hasNextSibling: "hasNextVisibleSibling" in item ? Boolean(item.hasNextVisibleSibling) : false,
      ancestorHasNextSibling:
        "visibleAncestorHasNextSibling" in item && Array.isArray(item.visibleAncestorHasNextSibling)
          ? item.visibleAncestorHasNextSibling
          : [],
    };
    (result[file.id] ??= []).push(
      project(entry.note, file.path, renderDepth, hasReplies, threadGuide),
    );
  }
  return result;
}

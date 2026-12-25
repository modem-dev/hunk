import type { AgentAnnotation } from "../extension-api/types";
import { findFileByPath } from "./changeset/diffPaths";
import type { DiffFile } from "./changeset/model";
import { reviewLineAnchor } from "./review/anchors";
import { reviewNoteSource } from "./review/annotations";
import {
  reviewDefaultHunkLineTarget,
  reviewHunkIndexForLine,
  type ReviewHunkSpan,
} from "./review/geometry";
import type { ReviewStoredNote } from "./review/state";

export type DiffSide = "old" | "new";

/**
 * The one diff line a user note hangs on: which side of the hunk, and the line
 * number on that side. Surfaces resolve a click or cursor position into this
 * before asking for a note, so the note's anchor never depends on rendered rows.
 */
export interface UserNoteLineTarget {
  side: DiffSide;
  line: number;
}

export interface CommentBodyInput {
  summary: string;
  rationale?: string;
  /** Optional STML markup rendered as the note body (see packages/hunk/src/ui/lib/stml). */
  markup?: string;
  author?: string;
}

export type CommentTargetInput = CommentBodyInput &
  (
    | {
        filePath: string;
        hunkIndex: number;
        side?: DiffSide;
        line?: number;
        replyTo?: never;
      }
    | {
        filePath: string;
        hunkIndex?: never;
        side: DiffSide;
        line: number;
        replyTo?: never;
      }
    | {
        filePath?: never;
        hunkIndex?: never;
        side?: never;
        line?: never;
        /** Existing semantic note whose file and anchor this reply inherits. */
        replyTo: string;
      }
  );

export interface LiveComment extends AgentAnnotation {
  id: string;
  parentId?: string;
  source: "mcp";
  author?: string;
  createdAt: string;
  filePath: string;
  hunkIndex: number;
  side: DiffSide;
  line: number;
}

export interface ResolvedCommentTarget {
  hunkIndex: number;
  side: DiffSide;
  line: number;
}

/** Find the diff file matching one current or previous path. */
export function findDiffFileByPath(files: DiffFile[], filePath: string) {
  return findFileByPath(files, filePath);
}

/** Find the first hunk covering one requested side/line location. */
export function findHunkIndexForLine(file: DiffFile, side: DiffSide, line: number) {
  return reviewHunkIndexForLine(file.metadata.hunks, side, line);
}

/** Resolve either a hunk-wide or line-specific target against one visible diff file. */
export function resolveCommentTarget(
  file: DiffFile,
  input: CommentBodyInput & {
    filePath: string;
    hunkIndex?: number;
    side?: DiffSide;
    line?: number;
  },
): ResolvedCommentTarget {
  if (input.hunkIndex !== undefined) {
    const hunk = file.metadata.hunks[input.hunkIndex];
    if (!hunk) {
      throw new Error(`No diff hunk ${input.hunkIndex + 1} exists in ${input.filePath}.`);
    }

    return {
      hunkIndex: input.hunkIndex,
      ...reviewDefaultHunkLineTarget(hunk),
    };
  }

  if (input.side === undefined || input.line === undefined) {
    throw new Error(`Specify either hunkIndex or both side and line for ${input.filePath}.`);
  }

  const hunkIndex = findHunkIndexForLine(file, input.side, input.line);
  if (hunkIndex < 0) {
    throw new Error(`No ${input.side} diff hunk in ${input.filePath} covers line ${input.line}.`);
  }

  return {
    hunkIndex,
    side: input.side,
    line: input.line,
  };
}

/** Convert one incoming session-daemon comment command into a live annotation. */
export function buildLiveComment(
  input: CommentBodyInput & {
    filePath: string;
    side: DiffSide;
    line: number;
    replyTo?: string;
  },
  commentId: string,
  createdAt: string,
  hunkIndex: number,
): LiveComment {
  return {
    id: commentId,
    ...(input.replyTo ? { parentId: input.replyTo } : {}),
    source: "mcp",
    author: input.author,
    createdAt,
    filePath: input.filePath,
    hunkIndex,
    side: input.side,
    line: input.line,
    summary: input.summary,
    rationale: input.rationale,
    markup: input.markup,
    oldRange: input.side === "old" ? [input.line, input.line] : undefined,
    newRange: input.side === "new" ? [input.line, input.line] : undefined,
    tags: ["mcp"],
    confidence: "high",
  };
}

/** Store one agent-authored live comment as a semantic review note. */
export function liveCommentToStoredNote(
  comment: LiveComment,
  fileKey: string,
  hunks: readonly ReviewHunkSpan[],
  replyParent?: ReviewStoredNote,
): ReviewStoredNote {
  return {
    note: {
      id: comment.id,
      ...(replyParent ? { parentId: replyParent.note.id } : {}),
      source: reviewNoteSource(comment),
      originalSource: comment.source,
      fileKey,
      anchor: replyParent ? replyParent.note.anchor : reviewLineAnchor(hunks, comment),
      summary: comment.summary,
      rationale: comment.rationale,
      markup: comment.markup,
      title: comment.title,
      author: comment.author,
      createdAt: comment.createdAt,
      updatedAt: comment.updatedAt,
      editable: false,
      tags: comment.tags,
      confidence: comment.confidence,
    },
    resolution: replyParent?.resolution ?? "active",
  };
}

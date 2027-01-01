import type { Hunk } from "@pierre/diffs";
import type { DiffFile } from "../../core/changeset/model";
import type { ReviewNoteSource } from "../../core/run/commandInputs";
import type { AgentAnnotation } from "../../extension-api/types";
import { sanitizeTerminalLine } from "../../lib/terminalText";
import {
  reviewAnnotationAnchor,
  reviewAnnotationOverlapsHunk,
  reviewNoteSource,
  type ReviewAnnotationTarget,
} from "../../core/review/annotations";
import type { ReviewHunkSpan } from "../../core/review/geometry";
import { reviewNoteRangeLabel } from "../../core/review/noteLabels";
import type { ReviewRangeAnchor } from "../../core/review/types";
import { fileLabel } from "./files";

export interface VisibleAgentNote {
  id: string;
  annotation: AgentAnnotation;
  /**
   * Where this note hangs, as the shared resolver decided it: the owning hunk plus the
   * line the card sits beside. Render planning places the card from this and never from
   * range containment against the rows it happens to have drawn.
   */
  anchor: ReviewRangeAnchor;
  source?: ReviewNoteSource | "draft";
  editable?: boolean;
  /** Whether keyboard note actions currently address this semantic card. */
  active?: boolean;
  /** Resolved keyboard labels advertised while the card is active. */
  actionKeyLabels?: { delete: string; edit: string; reply: string };
  /** Make this semantic card the keyboard action target when its card is clicked. */
  onActivate?: () => void;
  /** Identity of a sidecar card, which has no thread but can be focused and dismissed. */
  sidecarNoteId?: string;
  /** Shared semantic relationship metadata; static sidecars omit it. */
  thread?: {
    noteId: string;
    parentId?: string;
    depth: number;
    hasNextSibling?: boolean;
    ancestorHasNextSibling?: readonly boolean[];
  };
  /** Explicit capabilities for this card; source labels do not grant authority. */
  actions?: {
    onEdit?: () => void;
    onReply?: () => void;
    onDelete?: () => void;
    /** Hide a sidecar card without touching the file it came from. */
    onDismiss?: () => void;
  };
  draft?: {
    body: string;
    focused: boolean;
    onBlur?: () => void;
    onCancel: () => void;
    onFocus?: () => void;
    onInput: (value: string) => void;
    onSave: (editorBody?: string) => void;
    /** Live chord for save, from `hunk.review.saveNote`; omitted when unbound. */
    saveKeyLabel?: string;
  };
}

/** The semantic note one settled card focuses, or nothing for a draft or decoration. */
export function visibleNoteFocusId(
  note: Pick<VisibleAgentNote, "sidecarNoteId" | "source" | "thread">,
) {
  return note.source === "draft" ? undefined : (note.thread?.noteId ?? note.sidecarNoteId);
}

export interface AnnotationAnchor {
  side: "old" | "new";
  lineNumber: number;
}

/** Build the source and author label shown for one inline note. */
export function inlineNoteTitle(annotation: AgentAnnotation, noteIndex: number, noteCount: number) {
  if (annotation.source === "user-draft") {
    return sanitizeTerminalLine(annotation.title?.trim() ?? "") || "Draft note";
  }

  const source = reviewNoteSource(annotation);
  const author = sanitizeTerminalLine(annotation.author?.trim() ?? "");
  const label = source === "user" ? "Your note" : author ? `${author} note` : "Agent note";
  return noteCount > 1 ? `${label} ${noteIndex + 1}/${noteCount}` : label;
}

/** Return the annotations relevant to the currently selected hunk. */
export function getSelectedAnnotations(file: DiffFile | undefined, hunk: Hunk | undefined) {
  if (!file?.agent || !hunk) {
    return [];
  }

  return file.agent.annotations.filter((annotation) =>
    reviewAnnotationOverlapsHunk(annotation, hunk),
  );
}

/** Resolve the primary visual anchor for an annotation. */
export function annotationAnchor(annotation: AgentAnnotation): AnnotationAnchor | null {
  if (annotation.newRange) {
    return {
      side: "new",
      lineNumber: annotation.newRange[0],
    };
  }

  if (annotation.oldRange) {
    return {
      side: "old",
      lineNumber: annotation.oldRange[0],
    };
  }

  return null;
}

/** One note's declared target, from the surface that knows where the note was written. */
export type VisibleNoteTarget = ReviewAnnotationTarget;

/**
 * Builds one note the review stream draws, resolving where it hangs through core.
 *
 * Every kind of note goes through here — sidecar annotations, agent live comments, the
 * reviewer's own notes, and the open draft — so ownership is decided once by the shared
 * resolver. A note that declares its target keeps it; one that only carries ranges hangs
 * from the line those ranges start at, and from the hunk owning the gap that line falls
 * in when no hunk contains it at all.
 */
export function createVisibleAgentNote(
  hunks: readonly ReviewHunkSpan[],
  note: Omit<VisibleAgentNote, "anchor"> & { target?: VisibleNoteTarget },
): VisibleAgentNote {
  const { target, ...visible } = note;

  return {
    ...visible,
    anchor: reviewAnnotationAnchor(hunks, note.annotation, target),
  };
}

/** Build a concise GitHub-style file-and-line label for inline note rows. */
export function annotationRangeLabel(annotation: AgentAnnotation, file?: DiffFile) {
  // The line label is the shared rule (`core/review/noteLabels.ts`); the file label is terminal.
  const location = reviewNoteRangeLabel(annotation);
  return file ? `${fileLabel(file)} ${location}` : location;
}

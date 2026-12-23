/**
 * Captures the part of one live review that a restarted Hunk process restores, and checks a
 * saved copy before it is restored.
 *
 * A terminal that restarts Hunk (`hunk resume <id>`) reloads the review from its input, so the
 * diff itself is never saved. What the reviewer and the agent did to it is: the selected hunk,
 * the note-layer toggle, viewed marks, resolved threads, and every live and reviewer note with its identity, so an
 * agent can keep addressing the comments it placed before the restart.
 *
 * Notes keep the anchors they were saved with. A note whose file came back with different content
 * is marked stale, the same verdict a reload gives it; a note whose file is absent stays stored
 * and reappears if a later reload brings the file back. `ReviewSessionHost` applies the result.
 */
import type {
  ReviewState,
  ReviewStoredNote,
  ReviewNoteResolution,
  ReviewResolvedThreadMark,
  ReviewViewedFileMark,
} from "../../core/review/state";
import { reconcileReviewNoteResolution } from "../../core/review/state";
import type { ReviewDocument } from "../../core/review/types";

/** Where the reviewer was: the semantic file key, plus the path as a fallback address. */
export interface ReviewResumeSelection {
  fileKey: string;
  filePath: string;
  hunkIndex: number;
}

/** The review state one resume state file carries. */
export interface ReviewResumeState {
  selection?: ReviewResumeSelection;
  showAgentNotes: boolean;
  /** Agent notes in arrival order, with the ids the agent was given for them. */
  liveNotes: ReviewStoredNote[];
  /** Reviewer notes in creation order. */
  userNotes: ReviewStoredNote[];
  /** Content identity, when saved, of every file a saved note hangs on. */
  noteFileContentIdentities: Record<string, string>;
  viewedFiles?: Record<string, ReviewViewedFileMark>;
  /** Resolved discussion threads by root note id. */
  resolvedThreads?: Record<string, ReviewResolvedThreadMark>;
  /** Whether resolved threads showed their replies. */
  showResolvedThreads?: boolean;
}

const NOTE_RESOLUTIONS: ReadonlySet<string> = new Set<ReviewNoteResolution>([
  "active",
  "stale",
  "orphaned",
]);
const NOTE_SOURCES: ReadonlySet<string> = new Set(["ai", "agent", "user"]);

/** Capture what a restarted session needs to show this review the way it was left. */
export function captureReviewResumeState(state: ReviewState): ReviewResumeState {
  const selectedFile = state.document.files.find((file) => file.key === state.selection.fileKey);
  const contentIdentityByKey = new Map(
    state.document.files.map((file) => [file.key, file.contentIdentity] as const),
  );
  const noteFileContentIdentities: Record<string, string> = {};
  for (const entry of [...state.liveNotes, ...state.userNotes]) {
    const identity = contentIdentityByKey.get(entry.note.fileKey);
    if (identity !== undefined) {
      noteFileContentIdentities[entry.note.fileKey] = identity;
    }
  }

  return {
    ...(selectedFile
      ? {
          selection: {
            fileKey: selectedFile.key,
            filePath: selectedFile.path,
            hunkIndex: state.selection.hunkIndex,
          },
        }
      : {}),
    showAgentNotes: state.showAgentNotes,
    liveNotes: state.liveNotes,
    userNotes: state.userNotes,
    noteFileContentIdentities,
    ...(state.viewedFiles ? { viewedFiles: state.viewedFiles } : {}),
    ...(state.resolvedThreads && Object.keys(state.resolvedThreads).length > 0
      ? { resolvedThreads: state.resolvedThreads }
      : {}),
    ...(state.showResolvedThreads ? { showResolvedThreads: true } : {}),
  };
}

/**
 * Give each saved note the resolution it has against the document the restart loaded.
 *
 * A note is stale only when its file is present both in the saved identities and in the new
 * document with different content. A file missing from either side is not known to have changed.
 */
export function reconcileResumedNotes(
  notes: readonly ReviewStoredNote[],
  saved: Pick<ReviewResumeState, "noteFileContentIdentities">,
  document: ReviewDocument,
): ReviewStoredNote[] {
  const currentIdentityByKey = new Map(
    document.files.map((file) => [file.key, file.contentIdentity] as const),
  );

  return notes.map((entry) => {
    const savedIdentity = saved.noteFileContentIdentities[entry.note.fileKey];
    const currentIdentity = currentIdentityByKey.get(entry.note.fileKey);
    const contentChanged =
      savedIdentity !== undefined &&
      currentIdentity !== undefined &&
      savedIdentity !== currentIdentity;
    const resolution = reconcileReviewNoteResolution(entry, contentChanged);

    return resolution === entry.resolution ? entry : { ...entry, resolution };
  });
}

/** Return whether a value is a plain JSON object. */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Return whether a value is an optional inclusive `[start, end]` line range. */
function isOptionalLineRange(value: unknown) {
  return (
    value === undefined ||
    (Array.isArray(value) && value.length === 2 && value.every((line) => Number.isInteger(line)))
  );
}

/** Return whether a value has every field the reducer and renderers read from a stored note. */
function isStoredNote(value: unknown): value is ReviewStoredNote {
  if (!isRecord(value) || !isRecord(value.note) || typeof value.resolution !== "string") {
    return false;
  }

  const { note } = value;
  const anchor = note.anchor;
  return (
    NOTE_RESOLUTIONS.has(value.resolution) &&
    typeof note.id === "string" &&
    note.id.length > 0 &&
    typeof note.source === "string" &&
    NOTE_SOURCES.has(note.source) &&
    typeof note.fileKey === "string" &&
    typeof note.summary === "string" &&
    typeof note.editable === "boolean" &&
    (note.parentId === undefined || typeof note.parentId === "string") &&
    (note.rationale === undefined || typeof note.rationale === "string") &&
    (note.markup === undefined || typeof note.markup === "string") &&
    isRecord(anchor) &&
    Array.isArray(anchor.intersectingHunkIndices) &&
    anchor.intersectingHunkIndices.every((index) => Number.isInteger(index)) &&
    (anchor.ownerHunkIndex === undefined || Number.isInteger(anchor.ownerHunkIndex)) &&
    isOptionalLineRange(anchor.oldRange) &&
    isOptionalLineRange(anchor.newRange) &&
    (anchor.preferred === undefined ||
      (isRecord(anchor.preferred) &&
        (anchor.preferred.side === "old" || anchor.preferred.side === "new") &&
        Number.isInteger(anchor.preferred.line)))
  );
}

/** Keep the well-formed notes of one saved list that belong in it, dropping ids already seen. */
function parseStoredNotes(
  value: unknown,
  seenIds: Set<string>,
  belongs: (entry: ReviewStoredNote) => boolean,
): ReviewStoredNote[] {
  if (!Array.isArray(value)) {
    return [];
  }

  const notes: ReviewStoredNote[] = [];
  for (const entry of value) {
    if (!isStoredNote(entry) || !belongs(entry) || seenIds.has(entry.note.id)) {
      continue;
    }
    seenIds.add(entry.note.id);
    notes.push(entry);
  }

  return notes;
}

/**
 * Read the review part of a state file, keeping what is well formed.
 *
 * A state file is Hunk's own, but it may be from another version or cut short by a crash, so a
 * malformed note or mark is dropped instead of failing the whole resume. Returns undefined only
 * when the value is not an object at all.
 */
export function parseReviewResumeState(value: unknown): ReviewResumeState | undefined {
  if (!isRecord(value)) {
    return undefined;
  }

  const seenIds = new Set<string>();
  const liveNotes = parseStoredNotes(
    value.liveNotes,
    seenIds,
    (entry) => entry.note.source !== "user",
  );
  const userNotes = parseStoredNotes(
    value.userNotes,
    seenIds,
    (entry) => entry.note.source === "user",
  );
  const selection = value.selection;
  const identities = isRecord(value.noteFileContentIdentities)
    ? value.noteFileContentIdentities
    : {};
  const viewedFiles = isRecord(value.viewedFiles)
    ? Object.fromEntries(
        Object.entries(value.viewedFiles).filter(
          (entry): entry is [string, ReviewViewedFileMark] =>
            isRecord(entry[1]) && typeof entry[1].contentIdentity === "string",
        ),
      )
    : undefined;
  const resolvedThreads = isRecord(value.resolvedThreads)
    ? Object.fromEntries(
        Object.entries(value.resolvedThreads).flatMap(([rootId, mark]) =>
          isRecord(mark) &&
          typeof mark.resolvedAt === "string" &&
          (mark.resolvedBy === undefined || typeof mark.resolvedBy === "string")
            ? [
                [
                  rootId,
                  {
                    resolvedAt: mark.resolvedAt,
                    ...(mark.resolvedBy !== undefined ? { resolvedBy: mark.resolvedBy } : {}),
                  } satisfies ReviewResolvedThreadMark,
                ] as const,
              ]
            : [],
        ),
      )
    : undefined;

  return {
    ...(isRecord(selection) &&
    typeof selection.fileKey === "string" &&
    typeof selection.filePath === "string" &&
    Number.isInteger(selection.hunkIndex)
      ? {
          selection: {
            fileKey: selection.fileKey,
            filePath: selection.filePath,
            hunkIndex: selection.hunkIndex as number,
          },
        }
      : {}),
    showAgentNotes: value.showAgentNotes === true,
    liveNotes,
    userNotes,
    noteFileContentIdentities: Object.fromEntries(
      Object.entries(identities).filter(
        (entry): entry is [string, string] => typeof entry[1] === "string",
      ),
    ),
    ...(viewedFiles && Object.keys(viewedFiles).length > 0 ? { viewedFiles } : {}),
    ...(resolvedThreads && Object.keys(resolvedThreads).length > 0 ? { resolvedThreads } : {}),
    ...(value.showResolvedThreads === true ? { showResolvedThreads: true } : {}),
  };
}

import { findFileByPath } from "../../core/changeset/diffPaths";
import type {
  HunkSessionRegistration,
  HunkSessionSnapshot,
  ListedSession,
  SelectedSessionContext,
  SessionFileSummary,
  SessionLiveCommentSummary,
  SessionReview,
  SessionReviewNoteSummary,
  SessionReviewFile,
} from "../types";

export interface HunkSessionEntryLike {
  registration: HunkSessionRegistration;
  snapshot: HunkSessionSnapshot;
}

/** Match the live snapshot's file selection by id, then by path. */
function findSelectedFile<File extends SessionFileSummary>(
  files: readonly File[],
  { selectedFileId, selectedFilePath }: HunkSessionSnapshot["state"],
): File | null {
  return (
    files.find((file) => file.id === selectedFileId) ??
    (selectedFilePath === undefined ? undefined : findFileByPath(files, selectedFilePath)) ??
    null
  );
}

/** Reduce one review-export file back to the summary fields used by session listings. */
export function summarizeReviewFile(reviewFile: SessionReviewFile): SessionFileSummary {
  return {
    id: reviewFile.id,
    path: reviewFile.path,
    previousPath: reviewFile.previousPath,
    additions: reviewFile.additions,
    deletions: reviewFile.deletions,
    hunkCount: reviewFile.hunkCount,
  };
}

/** Serialize one review-export file while keeping raw patch text opt-in for callers. */
export function serializeReviewFile(
  reviewFile: SessionReviewFile,
  includePatch: boolean,
): SessionReviewFile {
  return includePatch
    ? reviewFile
    : {
        ...summarizeReviewFile(reviewFile),
        hunks: reviewFile.hunks,
      };
}

/** Project one raw broker entry into the Hunk session list shape used by the CLI. */
export function buildListedHunkSession(entry: HunkSessionEntryLike): ListedSession {
  return {
    sessionId: entry.registration.sessionId,
    pid: entry.registration.pid,
    cwd: entry.registration.cwd,
    repoRoot: entry.registration.repoRoot,
    launchedAt: entry.registration.launchedAt,
    terminal: entry.registration.terminal,
    inputKind: entry.registration.info.inputKind,
    title: entry.registration.info.title,
    sourceLabel: entry.registration.info.sourceLabel,
    experimentalFeatures: entry.registration.info.experimentalFeatures ?? [],
    ...(entry.registration.info.review ? { review: entry.registration.info.review } : {}),
    fileCount: entry.registration.info.files.length,
    files: entry.registration.info.files.map(summarizeReviewFile),
    snapshot: entry.snapshot,
  };
}

/** Project the focused file and hunk for one Hunk session. */
export function buildSelectedHunkSessionContext(session: ListedSession): SelectedSessionContext {
  const selectedFile = findSelectedFile(session.files, session.snapshot.state);

  return {
    sessionId: session.sessionId,
    title: session.title,
    sourceLabel: session.sourceLabel,
    cwd: session.cwd,
    repoRoot: session.repoRoot,
    inputKind: session.inputKind,
    experimentalFeatures: session.experimentalFeatures,
    ...(session.review ? { review: session.review } : {}),
    selectedFile,
    selectedHunk: selectedFile
      ? {
          index: session.snapshot.state.selectedHunkIndex,
          oldRange: session.snapshot.state.selectedHunkOldRange,
          newRange: session.snapshot.state.selectedHunkNewRange,
        }
      : null,
    showAgentNotes: session.snapshot.state.showAgentNotes,
    noteMarkupWidth: session.snapshot.state.noteMarkupWidth,
    liveCommentCount: session.snapshot.state.liveCommentCount,
  };
}

/** Project one raw broker entry into the Hunk review export used by `hunk session review`. */
export function buildHunkSessionReview(
  entry: HunkSessionEntryLike,
  options: { includePatch?: boolean; includeNotes?: boolean } = {},
): SessionReview {
  const selectedFile = findSelectedFile(entry.registration.info.files, entry.snapshot.state);
  const includePatch = options.includePatch ?? false;

  return {
    sessionId: entry.registration.sessionId,
    title: entry.registration.info.title,
    sourceLabel: entry.registration.info.sourceLabel,
    cwd: entry.registration.cwd,
    repoRoot: entry.registration.repoRoot,
    inputKind: entry.registration.info.inputKind,
    experimentalFeatures: entry.registration.info.experimentalFeatures ?? [],
    ...(entry.registration.info.review ? { review: entry.registration.info.review } : {}),
    selectedFile: selectedFile ? serializeReviewFile(selectedFile, includePatch) : null,
    selectedHunk: selectedFile
      ? (selectedFile.hunks[entry.snapshot.state.selectedHunkIndex] ?? null)
      : null,
    showAgentNotes: entry.snapshot.state.showAgentNotes,
    liveCommentCount: entry.snapshot.state.liveCommentCount,
    reviewNoteCount:
      entry.snapshot.state.reviewNoteCount ?? entry.snapshot.state.reviewNotes?.length ?? 0,
    reviewNotes: options.includeNotes ? (entry.snapshot.state.reviewNotes ?? []) : undefined,
    files: entry.registration.info.files.map((file) => serializeReviewFile(file, includePatch)),
  };
}

/** Resolve a `--file` filter to the current path notes carry, as commands that add notes do. */
function resolveNoteFilterPath(session: ListedSession, filePath: string) {
  return findFileByPath(session.files, filePath)?.path ?? filePath;
}

/** Return the visible live comments for one Hunk session, optionally filtered to one file. */
export function listHunkSessionComments(
  session: ListedSession,
  filter: { filePath?: string } = {},
): SessionLiveCommentSummary[] {
  if (!filter.filePath) {
    return session.snapshot.state.liveComments;
  }

  const filePath = resolveNoteFilterPath(session, filter.filePath);
  return session.snapshot.state.liveComments.filter((comment) => comment.filePath === filePath);
}

/** Return review notes for one Hunk session, optionally filtered to a file and source. */
export function listHunkSessionNotes(
  session: ListedSession,
  filter: { filePath?: string; source?: SessionReviewNoteSummary["source"] } = {},
): SessionReviewNoteSummary[] {
  const filePath = filter.filePath ? resolveNoteFilterPath(session, filter.filePath) : undefined;

  return (session.snapshot.state.reviewNotes ?? []).filter((note) => {
    if (filePath && note.filePath !== filePath) {
      return false;
    }

    if (filter.source && note.source !== filter.source) {
      return false;
    }

    return true;
  });
}

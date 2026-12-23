/**
 * Applies one action to the review state and returns the next state.
 *
 * Runs synchronously with no I/O. An action that changes nothing returns the
 * previous state object, so observers can skip work with an identity check.
 * Timestamps and ids never originate here — callers put them on the action.
 */
import type { ReviewAction } from "./actions";
import { resolveReviewNoteAnchor, reviewGapOwnerHunkIndex, reviewLineAnchor } from "./anchors";
import { reviewLineCoveredByHunks, reviewRangeTargetCoverageIssue } from "./geometry";
import { clamp } from "./navigation";
import {
  isReviewNoteWithinClearScope,
  reviewFileKeysWithRetiredContent,
  selectReviewFileByKey,
  selectReviewThreadRootId,
  selectThreadedStoredReviewNotes,
} from "./selectors";
import {
  applyReviewRevealRequest,
  isRenderableStoredReviewNote,
  reconcileReviewNoteResolution,
  reviewNoteVisibleByPolicy,
  reviewRevealIntentsEqual,
  type ReviewDraftNote,
  type ReviewSourceStatus,
  type ReviewState,
  type ReviewStoredNote,
} from "./state";

/** Compare renderer-neutral source statuses by semantic value. */
function sourceStatusesEqual(left: ReviewSourceStatus | undefined, right: ReviewSourceStatus) {
  if (!left || left.kind !== right.kind) {
    return false;
  }
  if (left.kind === "loaded" && right.kind === "loaded") {
    return left.text === right.text;
  }
  if (left.kind === "error" && right.kind === "error") {
    return left.reason === right.reason;
  }
  return true;
}

/** Drop one note by id from a stored-note list, or return the same list when absent. */
function withoutNote(notes: ReviewStoredNote[], noteId: string) {
  const index = notes.findIndex((entry) => entry.note.id === noteId);
  if (index < 0) {
    return notes;
  }
  const next = [...notes];
  next.splice(index, 1);
  return next;
}

/** Keep note focus on a deleted reply's visible parent, or clear it when none applies. */
function nextActiveNoteIdAfterRemoval(
  state: ReviewState,
  removed: ReviewStoredNote | undefined,
  liveNotes: ReviewStoredNote[],
  userNotes: ReviewStoredNote[],
): string | null {
  if (!removed || state.activeNoteId !== removed.note.id) {
    return state.activeNoteId;
  }
  const parentId = removed.note.parentId;
  if (!parentId) {
    return null;
  }
  const parent = [...liveNotes, ...userNotes].find((entry) => entry.note.id === parentId);
  if (
    !parent ||
    !isRenderableStoredReviewNote(parent) ||
    !reviewNoteVisibleByPolicy(parent.note, state.showAgentNotes)
  ) {
    return null;
  }
  return parent.note.id;
}

/** Preserve and re-resolve a draft only while its addressed content still exists. */
function reconcileDraftNote(
  state: ReviewState,
  document: ReviewState["document"],
): ReviewDraftNote | null {
  const draft = state.draftNote;
  if (!draft) return null;
  const previousFile = state.document.files.find((file) => file.key === draft.fileKey);
  const file = document.files.find((candidate) => candidate.key === draft.fileKey);
  if (!previousFile || !file || previousFile.contentIdentity !== file.contentIdentity) return null;

  const oldRange = draft.anchor?.oldRange;
  const newRange = draft.anchor?.newRange;
  const legacyRangeDraft =
    draft.targetKind === undefined &&
    ((oldRange !== undefined && newRange !== undefined) ||
      (oldRange !== undefined && oldRange[0] !== oldRange[1]) ||
      (newRange !== undefined && newRange[0] !== newRange[1]));
  const isRangeDraft = draft.targetKind === "range" || legacyRangeDraft;

  if (!isRangeDraft) {
    const wasExpandedLine = !reviewLineCoveredByHunks(previousFile.hunks, draft.side, draft.line);
    if (wasExpandedLine) {
      const source = draft.expandedLineSource;
      if (
        !source ||
        source.sourceIdentity !== file.sourceIdentity ||
        source.sourceAttested !== (file.sourceAttested === true)
      ) {
        return null;
      }
    }
    if (!file.hunks[draft.hunkIndex]) return null;
    const fallbackOwnerHunkIndex = reviewGapOwnerHunkIndex(file.hunks, draft.side, draft.line);
    if (fallbackOwnerHunkIndex === undefined) return null;
    const anchor = reviewLineAnchor(file.hunks, {
      hunkIndex: fallbackOwnerHunkIndex,
      side: draft.side,
      line: draft.line,
    });
    if (anchor.ownerHunkIndex === undefined) return null;
    return { ...draft, targetKind: "line", hunkIndex: anchor.ownerHunkIndex, anchor };
  }

  const preferred = draft.anchor?.preferred ?? { side: draft.side, line: draft.line };
  const target = {
    ...(oldRange ? { oldRange } : {}),
    ...(newRange ? { newRange } : {}),
    preferred,
  };
  if (reviewRangeTargetCoverageIssue(file.hunks, target)) return null;

  const anchor = resolveReviewNoteAnchor(file.hunks, {
    ...(target.oldRange ? { oldRange: target.oldRange } : {}),
    ...(target.newRange ? { newRange: target.newRange } : {}),
    preferred: target.preferred,
    fallbackOwnerHunkIndex: draft.hunkIndex,
  });
  if (anchor.ownerHunkIndex === undefined) return null;
  return {
    ...draft,
    targetKind: "range",
    hunkIndex: anchor.ownerHunkIndex,
    side: target.preferred.side,
    line: target.preferred.line,
    anchor,
  };
}

/**
 * Keep resolved-thread marks consistent with the notes that now exist.
 *
 * A mark survives only while its id is still a thread root: removing or clearing the root
 * drops it, so a reply promoted to root by its parent's removal does not inherit a verdict
 * about a different discussion. A note that arrives in a resolved thread reopens it, because
 * new discussion must never land collapsed out of sight. Edits leave the mark alone.
 */
export function reconcileResolvedReviewThreads(
  previous: ReviewState,
  next: ReviewState,
): ReviewState {
  const marks = next.resolvedThreads;
  if (
    !marks ||
    Object.keys(marks).length === 0 ||
    (previous.liveNotes === next.liveNotes && previous.userNotes === next.userNotes)
  ) {
    return next;
  }

  const previousIds = new Set(
    [...previous.liveNotes, ...previous.userNotes].map((entry) => entry.note.id),
  );
  const roots = new Set<string>();
  const reopened = new Set<string>();
  for (const item of selectThreadedStoredReviewNotes(next)) {
    if (item.rootId === item.entry.note.id) roots.add(item.rootId);
    if (!previousIds.has(item.entry.note.id)) reopened.add(item.rootId);
  }

  const kept = Object.entries(marks).filter(
    ([rootId]) => roots.has(rootId) && !reopened.has(rootId),
  );
  return kept.length === Object.keys(marks).length
    ? next
    : { ...next, resolvedThreads: Object.fromEntries(kept) };
}

/** Apply one named semantic action without renderer or framework dependencies. */
export function reduceReviewState(state: ReviewState, action: ReviewAction): ReviewState {
  const next = applyReviewAction(state, action);
  return next === state ? state : reconcileResolvedReviewThreads(state, next);
}

/** Apply one action's own transition; `reduceReviewState` then keeps thread marks consistent. */
function applyReviewAction(state: ReviewState, action: ReviewAction): ReviewState {
  switch (action.type) {
    case "document/reconcile": {
      if (action.document === state.document) {
        return state;
      }
      // Selection reconciliation is not done here: which file becomes selected when the
      // current one disappears depends on the consumer's visible stream, so consumers
      // dispatch the follow-up selection they want.
      const retired = reviewFileKeysWithRetiredContent(state.document, action.document);
      const expandedGaps = state.expandedGaps.filter((gap) => !retired.has(gap.fileKey));
      // Loaded text is a cache of what a reader returned, not a fact of the diff: it
      // survives a reload only when the file's reader attested its snapshot. Unattested
      // text is dropped so an open gap refetches instead of rendering lines the source
      // may no longer contain; the gap itself stays open either way.
      const attested = new Set(
        action.document.files.filter((file) => file.sourceAttested).map((file) => file.key),
      );
      const sourceStatusByFileKey = Object.fromEntries(
        Object.entries(state.sourceStatusByFileKey).filter(
          ([fileKey]) => !retired.has(fileKey) && attested.has(fileKey),
        ),
      );
      const draftNote = reconcileDraftNote(state, action.document);
      // A viewed mark names the content the reviewer looked at; it survives only while the
      // file is still in the review with exactly that content.
      const identityByKey = new Map(
        action.document.files.map((file) => [file.key, file.contentIdentity] as const),
      );
      const viewedFiles = state.viewedFiles
        ? Object.fromEntries(
            Object.entries(state.viewedFiles).filter(
              ([fileKey, mark]) => identityByKey.get(fileKey) === mark.contentIdentity,
            ),
          )
        : undefined;
      // Stored notes keep their anchors; only their resolution follows the new content.
      const previousIdentity = new Map(
        state.document.files.map((file) => [file.key, file.contentIdentity] as const),
      );
      const reconcileNotes = (notes: ReviewStoredNote[]) => {
        let changed = false;
        const next = notes.map((entry) => {
          const fileKey = entry.note.fileKey;
          // A file returning after a reload without it is not known to have changed.
          const contentChanged =
            previousIdentity.has(fileKey) &&
            identityByKey.has(fileKey) &&
            previousIdentity.get(fileKey) !== identityByKey.get(fileKey);
          const resolution = reconcileReviewNoteResolution(entry, contentChanged);
          if (resolution === entry.resolution) return entry;
          changed = true;
          return { ...entry, resolution };
        });
        return changed ? next : notes;
      };
      const liveNotes = reconcileNotes(state.liveNotes);
      const userNotes = reconcileNotes(state.userNotes);
      return {
        ...state,
        document: action.document,
        draftNote,
        expandedGaps,
        sourceStatusByFileKey,
        liveNotes,
        userNotes,
        ...(viewedFiles ? { viewedFiles } : {}),
      };
    }
    case "selection/select": {
      const file = selectReviewFileByKey(state, action.fileKey);
      if (!file) {
        return state;
      }
      const hunkIndex = clamp(action.hunkIndex, 0, Math.max(0, file.hunks.length - 1));
      const selectionChanged =
        file.key !== state.selection.fileKey || hunkIndex !== state.selection.hunkIndex;
      const activeNoteId = action.activeNoteId ?? null;
      const activeNoteChanged = activeNoteId !== state.activeNoteId;
      const reveal = action.reveal
        ? applyReviewRevealRequest(state.reveal, action.reveal)
        : state.reveal;
      if (
        !selectionChanged &&
        !activeNoteChanged &&
        reviewRevealIntentsEqual(reveal, state.reveal)
      ) {
        return state;
      }
      return {
        ...state,
        selection: { fileKey: file.key, hunkIndex },
        activeNoteId,
        reveal,
      };
    }
    case "filter/set":
      return action.filter === state.filter ? state : { ...state, filter: action.filter };
    case "notes/set-visibility": {
      if (action.visible === state.showAgentNotes) {
        return state;
      }
      const activeNote = [...state.liveNotes, ...state.userNotes].find(
        (entry) => entry.note.id === state.activeNoteId,
      );
      return {
        ...state,
        showAgentNotes: action.visible,
        activeNoteId:
          !action.visible && activeNote?.note.source !== "user" ? null : state.activeNoteId,
      };
    }
    case "notes/add-live":
      return action.notes.length === 0
        ? state
        : { ...state, liveNotes: [...state.liveNotes, ...action.notes] };
    case "notes/remove-live": {
      const removed = state.liveNotes.find((entry) => entry.note.id === action.noteId);
      const liveNotes = withoutNote(state.liveNotes, action.noteId);
      return liveNotes === state.liveNotes
        ? state
        : {
            ...state,
            liveNotes,
            activeNoteId: nextActiveNoteIdAfterRemoval(state, removed, liveNotes, state.userNotes),
          };
    }
    case "notes/clear": {
      const keep = (entry: ReviewStoredNote) =>
        !isReviewNoteWithinClearScope(entry, action.fileKey);
      const liveNotes = state.liveNotes.filter(keep);
      const userNotes = action.includeUser ? state.userNotes.filter(keep) : state.userNotes;
      if (
        liveNotes.length === state.liveNotes.length &&
        userNotes.length === state.userNotes.length
      ) {
        return state;
      }
      const activeStillExists = [...liveNotes, ...userNotes].some(
        (entry) => entry.note.id === state.activeNoteId,
      );
      return {
        ...state,
        liveNotes,
        userNotes,
        activeNoteId: activeStillExists ? state.activeNoteId : null,
      };
    }
    case "notes/remove-user": {
      const removed = state.userNotes.find((entry) => entry.note.id === action.noteId);
      const userNotes = withoutNote(state.userNotes, action.noteId);
      return userNotes === state.userNotes
        ? state
        : {
            ...state,
            userNotes,
            activeNoteId: nextActiveNoteIdAfterRemoval(state, removed, state.liveNotes, userNotes),
          };
    }
    case "draft/start":
      return { ...state, draftNote: action.draft };
    case "draft/update":
      return !state.draftNote || state.draftNote.body === action.body
        ? state
        : { ...state, draftNote: { ...state.draftNote, body: action.body } };
    case "draft/cancel":
      return state.draftNote ? { ...state, draftNote: null } : state;
    case "draft/save":
      return state.draftNote
        ? {
            ...state,
            draftNote: null,
            userNotes: [...state.userNotes, action.note],
            activeNoteId: action.note.note.id,
          }
        : state;
    case "notes/add-user":
      return { ...state, userNotes: [...state.userNotes, action.note] };
    case "notes/replace-user": {
      const index = state.userNotes.findIndex((entry) => entry.note.id === action.note.note.id);
      if (index < 0) {
        return state;
      }
      const userNotes = [...state.userNotes];
      userNotes[index] = action.note;
      return { ...state, userNotes };
    }
    case "files/set-viewed": {
      const current = state.viewedFiles?.[action.fileKey];
      if (action.viewed ? current?.contentIdentity === action.contentIdentity : !current) {
        return state;
      }
      const viewedFiles = { ...state.viewedFiles };
      if (action.viewed) {
        viewedFiles[action.fileKey] = { contentIdentity: action.contentIdentity };
      } else {
        delete viewedFiles[action.fileKey];
      }
      return { ...state, viewedFiles };
    }
    case "threads/set-resolved": {
      const current = state.resolvedThreads?.[action.rootId];
      if (action.mark ? current !== undefined : current === undefined) {
        // Resolving keeps the first mark; reopening an open thread changes nothing.
        return state;
      }
      // A mark lives only on a thread root; a reply or a missing note is not resolvable.
      if (action.mark && selectReviewThreadRootId(state, action.rootId) !== action.rootId) {
        return state;
      }
      const resolvedThreads = { ...state.resolvedThreads };
      if (action.mark) {
        resolvedThreads[action.rootId] = action.mark;
      } else {
        delete resolvedThreads[action.rootId];
      }
      return { ...state, resolvedThreads };
    }
    case "threads/set-visibility":
      return action.visible === (state.showResolvedThreads === true)
        ? state
        : { ...state, showResolvedThreads: action.visible };
    case "draft/save-edit": {
      if (!state.draftNote) {
        return state;
      }
      const index = state.userNotes.findIndex((entry) => entry.note.id === action.note.note.id);
      if (index < 0) {
        return state;
      }
      const userNotes = [...state.userNotes];
      userNotes[index] = action.note;
      return {
        ...state,
        draftNote: null,
        userNotes,
        activeNoteId: action.note.note.id,
      };
    }
    case "expansion/toggle": {
      const index = state.expandedGaps.findIndex(
        (gap) => gap.fileKey === action.fileKey && gap.gapId === action.gapId,
      );
      if (index >= 0 && state.expandedGaps[index]!.expanded === action.expanded) {
        return state;
      }
      const gap = { fileKey: action.fileKey, gapId: action.gapId, expanded: action.expanded };
      const expandedGaps = [...state.expandedGaps];
      if (index >= 0) {
        expandedGaps[index] = gap;
      } else {
        expandedGaps.push(gap);
      }
      return { ...state, expandedGaps };
    }
    case "expansion/set-source-status":
      return sourceStatusesEqual(state.sourceStatusByFileKey[action.fileKey], action.status)
        ? state
        : {
            ...state,
            sourceStatusByFileKey: {
              ...state.sourceStatusByFileKey,
              [action.fileKey]: action.status,
            },
          };
  }
}

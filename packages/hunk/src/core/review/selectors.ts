/**
 * Answers the questions about review state that more than one consumer asks.
 *
 * State changes go through the reducer; shared questions go through here, so two
 * consumers cannot answer "is this gap expanded" or "what does this clear touch"
 * differently. Selectors stay pure functions of state, and the ones that encode a rule
 * rather than a lookup say so by name.
 */
// picomatch has no `exports` map, so Node's ESM loader needs the file extension.
import picomatch from "picomatch/posix.js";
import { normalizeDiffPath } from "../changeset/diffPaths";
import {
  reviewGapId,
  reviewGapSourceForFile,
  reviewLeadingGap,
  reviewTrailingGap,
} from "./expansion";
import { reviewCanonicalHunkLine } from "./geometry";
import type { ReviewNavigationFile } from "./navigation";
import {
  isRenderableStoredReviewNote,
  reviewNoteAnchorLine,
  reviewNoteOwnerHunkIndex,
  reviewNoteVisibleByPolicy,
  type ReviewSemanticSelection,
  type ReviewState,
  type ReviewStoredNote,
} from "./state";
import type { ReviewDocument, ReviewFile, ReviewLineAddress, ReviewNote } from "./types";

/** Select one semantic file by key. */
export function selectReviewFileByKey(
  state: Pick<ReviewState, "document">,
  fileKey: string | null,
): ReviewFile | undefined {
  return fileKey === null ? undefined : state.document.files.find((file) => file.key === fileKey);
}

/**
 * Whether the reviewer marked one file viewed at the content it has now.
 *
 * A mark taken at different content does not count, whether or not a reload has dropped it
 * yet: viewed means "I looked at exactly this".
 */
export function selectIsReviewFileViewed(
  state: Pick<ReviewState, "document" | "viewedFiles">,
  fileKey: string,
): boolean {
  const mark = state.viewedFiles?.[fileKey];
  const file = mark ? selectReviewFileByKey(state, fileKey) : undefined;
  return file !== undefined && file.contentIdentity === mark!.contentIdentity;
}

/** Resolve stored note ownership against the hunk geometry that exists now. */
export function reviewNoteCurrentOwnerHunkIndex(note: ReviewNote, file: ReviewFile) {
  const stored = reviewNoteOwnerHunkIndex(note);
  return Math.min(Math.max(stored, 0), Math.max(0, file.hunks.length - 1));
}

/**
 * Scope policy for a bulk note clear: naming no file clears the whole review.
 *
 * The reducer removes what this covers and the intent counts it, so "which notes does
 * this clear touch" cannot be answered two ways.
 */
export function isReviewNoteWithinClearScope(entry: ReviewStoredNote, fileKey?: string) {
  return fileKey === undefined || entry.note.fileKey === fileKey;
}

/**
 * Content-retirement policy: which files' content-derived state a new document voids.
 *
 * Expansion and loaded source text describe content, not a path. A file that disappears,
 * or that comes back backed by different source content, must not keep answering with
 * the lines the previous load produced.
 */
export function reviewFileKeysWithRetiredContent(
  previous: ReviewDocument,
  next: ReviewDocument,
): ReadonlySet<string> {
  const nextByKey = new Map(next.files.map((file) => [file.key, file] as const));
  return new Set(
    previous.files
      .filter((file) => {
        const replacement = nextByKey.get(file.key);
        return !replacement || replacement.sourceIdentity !== file.sourceIdentity;
      })
      .map((file) => file.key),
  );
}

/** The file facts the shared filter reads. */
export type ReviewFilterFile = Pick<ReviewFile, "path" | "previousPath" | "agentSummary">;

/** One compiled filter term; a file must satisfy every term of a query. */
interface ReviewFilterTerm {
  /** Whether the term hides the files it matches instead of requiring a match. */
  negated: boolean;
  /** Lowercased literal text, or a glob matcher over paths. */
  match: { kind: "text"; text: string } | { kind: "glob"; test: (path: string) => boolean };
}

// `[` alone stays literal so framework routes such as `app/[slug]/page.tsx` match as typed.
const GLOB_START = /[*?{]/;

/**
 * Compile one glob word, or undefined when picomatch rejects it.
 *
 * A glob without `/` matches any one path segment, as in `.gitignore`: the file name at any
 * depth (`*.ts` finds `src/a.ts`), or a folder, which matches everything under it
 * (`*change*` finds `.changeset/a.md`). A glob with `/` matches the whole path from the
 * root. `**\/` is prepended rather than using picomatch's `basename` option, which stops a
 * glob containing `/` from matching. Review paths always use `/`, so the POSIX build keeps
 * matching platform-independent.
 */
function compileReviewFilterGlob(glob: string): ((path: string) => boolean) | undefined {
  try {
    const patterns = glob.includes("/") ? glob : [`**/${glob}`, `**/${glob}/**`];
    return picomatch(patterns, { dot: true, nocase: true });
  } catch {
    return undefined;
  }
}

/**
 * Split a filter query into terms.
 *
 * Whitespace separates words; `"…"` groups a literal phrase (an unclosed quote runs to the
 * end of the query); a leading `!` negates the word or phrase after it. A term with nothing
 * after its `!` or quotes is dropped, so a query being typed never blinks the list empty.
 * A later OR operator can claim a standalone `|` word here without changing other terms.
 */
function parseReviewFilterTerms(query: string): ReviewFilterTerm[] {
  const terms: ReviewFilterTerm[] = [];
  let index = 0;

  while (index < query.length) {
    if (/\s/.test(query[index]!)) {
      index += 1;
      continue;
    }

    const negated = query[index] === "!";
    if (negated) index += 1;

    let word: string;
    let quoted = false;
    if (query[index] === '"') {
      quoted = true;
      const close = query.indexOf('"', index + 1);
      const end = close === -1 ? query.length : close;
      word = query.slice(index + 1, end);
      index = end + 1;
    } else {
      const start = index;
      while (index < query.length && !/\s/.test(query[index]!)) index += 1;
      word = query.slice(start, index);
    }

    if (!word) continue;

    const glob = !quoted && GLOB_START.test(word) ? compileReviewFilterGlob(word) : undefined;
    terms.push({
      negated,
      match: glob ? { kind: "glob", test: glob } : { kind: "text", text: word.toLowerCase() },
    });
  }

  return terms;
}

/**
 * Compiles the shared review filter once and returns the predicate every surface matches
 * files with.
 *
 * Syntax, case-insensitive, with every term required (AND, any order):
 *
 * - `word`: substring of the current path, the previous path, or the agent's summary. The
 *   fields are joined before matching, so a phrase may span the boundary between them — the
 *   terminal's long-standing behavior (`docs/browser-review-seam-audit.md`, B5).
 * - `"a phrase"`: the same, for a literal that may contain spaces and is never a glob.
 * - a word containing `*`, `?`, or `{`: a glob over the current and previous path only.
 * - `!word`, `!"phrase"`, `!glob`: hides files whose current or previous path matches; a
 *   negation never reads the summary, so prose cannot hide a file.
 *
 * Paths are normalized first: a parser leaving a stray carriage return on a path must not
 * decide whether that file matches.
 */
export function createReviewFileFilter(filter: string): (file: ReviewFilterFile) => boolean {
  const terms = parseReviewFilterTerms(filter.trim());
  if (terms.length === 0) {
    return () => true;
  }

  return (file) => {
    const paths = [normalizeDiffPath(file.path), normalizeDiffPath(file.previousPath)].filter(
      (path): path is string => Boolean(path),
    );
    const lowerPaths = paths.map((path) => path.toLowerCase());
    let haystack: string | undefined;

    return terms.every(({ negated, match }) => {
      if (match.kind === "glob") {
        return paths.some((path) => match.test(path)) !== negated;
      }
      if (negated) {
        return !lowerPaths.some((path) => path.includes(match.text));
      }
      haystack ??= [...paths, file.agentSummary].filter(Boolean).join(" ").toLowerCase();
      return haystack.includes(match.text);
    });
  };
}

/**
 * Matches one file against the shared review filter (see `createReviewFileFilter`).
 *
 * Compiles the query on every call; filter a list through `createReviewFileFilter` instead.
 */
export function reviewFileMatchesFilter(file: ReviewFilterFile, filter: string) {
  return createReviewFileFilter(filter)(file);
}

/** Select the files the current filter leaves visible, in review order. */
export function selectVisibleReviewFiles(
  state: Pick<ReviewState, "document" | "filter">,
): ReviewFile[] {
  return state.document.files.filter(createReviewFileFilter(state.filter));
}

/** Reduce the visible stream to what relative navigation walks over. */
export function selectReviewNavigationFiles(
  state: Pick<ReviewState, "document" | "filter">,
): ReviewNavigationFile[] {
  return selectVisibleReviewFiles(state).map((file) => ({
    fileKey: file.key,
    hunkCount: file.hunks.length,
  }));
}

/**
 * The file a selection falls back to when its own file is gone.
 *
 * The first visible file, or nothing at all. "Nothing" is a real answer: a review whose
 * filter matches no file has no selection to offer, and inventing one would put the
 * reviewer somewhere they never asked to be.
 */
export function selectFallbackFileKey(
  state: Pick<ReviewState, "document" | "filter">,
): string | null {
  return selectVisibleReviewFiles(state)[0]?.key ?? null;
}

/**
 * The file a selection moves to when the caller's surface hides its file by the reader's own
 * choice (a page's "hide viewed"): the next shown file in review order, else the previous one,
 * else nothing.
 *
 * This is deliberately not the filter rule in `selectNormalizedSelection`, which keeps a
 * filtered-out selection: filtering changes what the reviewer browses, while hiding a viewed
 * file follows from finishing it, and a selection left on a file nothing shows has no place in
 * the stream to navigate from. "Nothing" means every file the filter leaves is hidden.
 */
export function selectNearestShownFileKey(
  state: Pick<ReviewState, "document" | "filter">,
  fileKey: string,
  hiddenFileKeys: ReadonlySet<string>,
): string | null {
  const files = state.document.files;
  const matchesFilter = createReviewFileFilter(state.filter);
  const shown = (index: number) => {
    const file = files[index]!;
    return !hiddenFileKeys.has(file.key) && matchesFilter(file);
  };
  // A file the document no longer has starts from the top, as the fallback rule does.
  const index = files.findIndex((file) => file.key === fileKey);
  for (let next = index + 1; next < files.length; next += 1) {
    if (shown(next)) return files[next]!.key;
  }
  for (let previous = index - 1; previous >= 0; previous -= 1) {
    if (shown(previous)) return files[previous]!.key;
  }
  return null;
}

/**
 * The selection every consumer should read, normalized against the current document.
 *
 * Two rules, both of which the prototype's clients answered differently (B4):
 *
 * - A selected file the filter currently hides is still the selection. Filtering changes
 *   what the reviewer is browsing, not what they were last looking at, and quietly
 *   re-pointing the selection at another file would lose their place.
 * - A selected file the document no longer has falls back to the first visible file, and
 *   to nothing when there is none — never to a hidden file.
 *
 * The hunk index is clamped rather than rejected, so a stale index from a file that was
 * re-parsed smaller still lands on a real hunk.
 */
export function selectNormalizedSelection(
  state: Pick<ReviewState, "document" | "filter" | "selection">,
): ReviewSemanticSelection {
  const file = selectReviewFileByKey(state, state.selection.fileKey);
  if (!file) {
    return { fileKey: selectFallbackFileKey(state), hunkIndex: 0 };
  }

  return {
    fileKey: file.key,
    hunkIndex: Math.min(Math.max(state.selection.hunkIndex, 0), Math.max(0, file.hunks.length - 1)),
  };
}

/**
 * The line a reveal should bring into view for the current selection.
 *
 * Resolved from the selected hunk's backed sides rather than from whichever side happens
 * to report a range: every hunk has a position on both sides, so testing for a range
 * scrolls a pure-deletion hunk to a new-side line that does not exist (B6). Undefined
 * means the selection has no hunk to reveal, and the caller should reveal the file
 * instead.
 */
export function selectRevealTarget(
  state: Pick<ReviewState, "document" | "selection">,
): ReviewLineAddress | undefined {
  const hunk = selectReviewFileByKey(state, state.selection.fileKey)?.hunks[
    state.selection.hunkIndex
  ];
  return hunk ? reviewCanonicalHunkLine(hunk) : undefined;
}

/**
 * Return every saved mutable note, live arrival order before reviewer creation order.
 *
 * Unlike render selectors, this preserves stale and orphaned entries: exporters and other
 * authoritative consumers must decide how to report an unplaced note rather than losing it.
 * Drafts are separate state and never appear here.
 */
export function selectStoredReviewNotes(
  state: Pick<ReviewState, "liveNotes" | "userNotes">,
): ReviewStoredNote[] {
  return [...state.liveNotes, ...state.userNotes];
}

/** Find one semantically stored note by its stable identity. */
export function selectStoredReviewNoteById(
  state: Pick<ReviewState, "liveNotes" | "userNotes">,
  noteId: string,
): ReviewStoredNote | undefined {
  return selectStoredReviewNotes(state).find((entry) => entry.note.id === noteId);
}

/** One stored note annotated with its derived place in a reply tree. */
export interface ReviewThreadedStoredNote {
  entry: ReviewStoredNote;
  rootId: string;
  depth: number;
  parentId?: string;
}

/**
 * Flatten stored note trees depth-first while retaining stable root and sibling order.
 *
 * Legacy roots omit `parentId`. Malformed missing-parent or cyclic entries are retained as
 * roots rather than disappearing; intent planning prevents new malformed relationships.
 */
export function selectThreadedStoredReviewNotes(
  state: Pick<ReviewState, "liveNotes" | "userNotes">,
): ReviewThreadedStoredNote[] {
  const entries = selectStoredReviewNotes(state);
  const byId = new Map(entries.map((entry) => [entry.note.id, entry] as const));
  const children = new Map<string, ReviewStoredNote[]>();
  const roots: ReviewStoredNote[] = [];

  for (const entry of entries) {
    const parentId = entry.note.parentId;
    if (!parentId || parentId === entry.note.id || !byId.has(parentId)) {
      roots.push(entry);
      continue;
    }
    const siblings = children.get(parentId) ?? [];
    siblings.push(entry);
    children.set(parentId, siblings);
  }

  const result: ReviewThreadedStoredNote[] = [];
  const visited = new Set<string>();
  const appendTree = (root: ReviewStoredNote, rootId: string) => {
    const pending = [{ entry: root, depth: 0 }];
    while (pending.length > 0) {
      const current = pending.pop()!;
      if (visited.has(current.entry.note.id)) {
        continue;
      }
      visited.add(current.entry.note.id);
      result.push({
        entry: current.entry,
        rootId,
        depth: current.depth,
        ...(current.entry.note.parentId ? { parentId: current.entry.note.parentId } : {}),
      });
      const descendants = children.get(current.entry.note.id) ?? [];
      for (let index = descendants.length - 1; index >= 0; index -= 1) {
        pending.push({ entry: descendants[index]!, depth: current.depth + 1 });
      }
    }
  };

  for (const root of roots) {
    appendTree(root, root.note.id);
  }
  // A pre-existing cycle has no root. Retain its entries without recursing forever so an
  // authoritative export can still report and repair them.
  for (const entry of entries) {
    if (!visited.has(entry.note.id)) {
      appendTree(entry, entry.note.id);
    }
  }
  return result;
}

/** One renderable threaded note with depth and connector facts collapsed across hidden ancestors. */
export interface ReviewVisibleThreadedStoredNote extends ReviewThreadedStoredNote {
  visibleDepth: number;
  visibleParentId?: string;
  hasNextVisibleSibling: boolean;
  /** Whether each visible ancestor has another sibling after its subtree. */
  visibleAncestorHasNextSibling: readonly boolean[];
}

/** Apply shared resolution and agent-note visibility policies to one threaded stream. */
export function selectVisibleThreadedStoredReviewNotes(
  state: Pick<ReviewState, "liveNotes" | "showAgentNotes" | "userNotes">,
): ReviewVisibleThreadedStoredNote[] {
  const threaded = selectThreadedStoredReviewNotes(state);
  const nearestVisibleDepth = new Map<string, number>();
  const nearestVisibleId = new Map<string, string>();
  const visible: Array<
    ReviewThreadedStoredNote & { visibleDepth: number; visibleParentId?: string }
  > = [];

  for (const item of threaded) {
    const { entry } = item;
    const parentDepth = entry.note.parentId
      ? nearestVisibleDepth.get(entry.note.parentId)
      : undefined;
    const visibleParentId = entry.note.parentId
      ? nearestVisibleId.get(entry.note.parentId)
      : undefined;
    if (
      isRenderableStoredReviewNote(entry) &&
      reviewNoteVisibleByPolicy(entry.note, state.showAgentNotes)
    ) {
      const visibleDepth = parentDepth === undefined ? 0 : parentDepth + 1;
      nearestVisibleDepth.set(entry.note.id, visibleDepth);
      nearestVisibleId.set(entry.note.id, entry.note.id);
      visible.push({
        ...item,
        visibleDepth,
        ...(visibleParentId ? { visibleParentId } : {}),
      });
    } else if (parentDepth !== undefined && visibleParentId !== undefined) {
      nearestVisibleDepth.set(entry.note.id, parentDepth);
      nearestVisibleId.set(entry.note.id, visibleParentId);
    }
  }

  const hasNextVisibleSibling = visible.map((item, index) =>
    item.visibleParentId
      ? visible.slice(index + 1).some((candidate) => {
          if (candidate.visibleDepth < item.visibleDepth) {
            return false;
          }
          return candidate.visibleParentId === item.visibleParentId;
        })
      : false,
  );
  const decoratedById = new Map<string, ReviewVisibleThreadedStoredNote>();

  return visible.map((item, index) => {
    const parent = item.visibleParentId ? decoratedById.get(item.visibleParentId) : undefined;
    const decorated: ReviewVisibleThreadedStoredNote = {
      ...item,
      hasNextVisibleSibling: hasNextVisibleSibling[index] ?? false,
      visibleAncestorHasNextSibling: parent
        ? [...parent.visibleAncestorHasNextSibling, parent.hasNextVisibleSibling]
        : [],
    };
    decoratedById.set(item.entry.note.id, decorated);
    return decorated;
  });
}

/** Whether one note owns any direct or transitive replies. */
export function reviewNoteHasDescendants(
  state: Pick<ReviewState, "liveNotes" | "userNotes">,
  noteId: string,
) {
  const children = new Map<string, string[]>();
  for (const { note } of selectStoredReviewNotes(state)) {
    if (!note.parentId) {
      continue;
    }
    const ids = children.get(note.parentId) ?? [];
    ids.push(note.id);
    children.set(note.parentId, ids);
  }
  const pending = [...(children.get(noteId) ?? [])];
  const visited = new Set<string>();
  while (pending.length > 0) {
    const childId = pending.pop()!;
    if (visited.has(childId)) {
      continue;
    }
    visited.add(childId);
    if (childId !== noteId) {
      return true;
    }
    pending.push(...(children.get(childId) ?? []));
  }
  return false;
}

/** Every mutable note currently safe to render, in shared threaded order. */
function renderableNotes(state: Pick<ReviewState, "liveNotes" | "userNotes">): ReviewNote[] {
  return selectThreadedStoredReviewNotes(state)
    .map(({ entry }) => entry)
    .filter(isRenderableStoredReviewNote)
    .map((entry) => entry.note);
}

/**
 * Group one file's notes by the hunk that renders them.
 *
 * Grouping reads the ownership the anchor resolver already decided; it never re-tests
 * range containment. A note core placed through its fallback path — one anchored to an
 * expanded context line, or to a range the current patch collapsed — has an owner but no
 * intersecting hunk, and a consumer that re-filters by containment drops it (B8).
 */
export function selectNotesByHunk(
  state: Pick<ReviewState, "liveNotes" | "userNotes">,
  fileKey: string,
): ReadonlyMap<number, ReviewNote[]> {
  const byHunk = new Map<number, ReviewNote[]>();
  for (const note of renderableNotes(state)) {
    if (note.fileKey !== fileKey) {
      continue;
    }
    const hunkIndex = reviewNoteOwnerHunkIndex(note);
    const notes = byHunk.get(hunkIndex);
    if (notes) {
      notes.push(note);
    } else {
      byHunk.set(hunkIndex, [note]);
    }
  }
  return byHunk;
}

/** One note a reveal could land on, described the way any surface can describe what it draws. */
export interface ReviewRevealNoteCandidate {
  id: string;
  /** The line the note hangs beside; "earliest in the hunk" compares these. */
  line: number;
  /** The reviewer's open draft, which outranks every settled note. */
  draft?: boolean;
  /** The explicitly selected stored note, which outranks unselected settled notes. */
  active?: boolean;
}

/**
 * Picks the note a "jump to the note" reveal targets, among one hunk's notes.
 *
 * Named policy: an open draft wins, because the reviewer is writing it right now;
 * otherwise the note whose anchor sits earliest, with arrival order breaking ties.
 * Candidates arrive already scoped to the hunk being revealed, because *which* notes a
 * surface shows is that surface's own fact — the terminal draws sidecar annotations that
 * never entered the note store — while which of them wins is this one rule. Undefined
 * means the hunk has nothing to reveal and the caller should reveal the hunk itself.
 */
export function resolveReviewRevealNoteId(
  candidates: readonly ReviewRevealNoteCandidate[],
): string | undefined {
  const draft = candidates.find((candidate) => candidate.draft);
  if (draft) {
    return draft.id;
  }
  const active = candidates.find((candidate) => candidate.active);
  if (active) {
    return active.id;
  }

  return candidates
    .map((candidate, arrival) => ({ candidate, arrival }))
    .sort(
      (left, right) => left.candidate.line - right.candidate.line || left.arrival - right.arrival,
    )[0]?.candidate.id;
}

type ActiveNoteState = Pick<
  ReviewState,
  | "activeNoteId"
  | "document"
  | "filter"
  | "liveNotes"
  | "selection"
  | "showAgentNotes"
  | "userNotes"
>;

/** One keyboard-addressable stored note in top-to-bottom review order. */
export interface ReviewNavigableStoredNote extends ReviewVisibleThreadedStoredNote {
  fileKey: string;
  hunkIndex: number;
  line: number;
}

/** Order visible stored notes exactly as keyboard note navigation walks them. */
export function selectNavigableStoredReviewNotes(
  state: ActiveNoteState,
): ReviewNavigableStoredNote[] {
  const files = selectVisibleReviewFiles(state);
  const fileOrder = new Map(files.map((file, index) => [file.key, index] as const));
  const fileByKey = new Map(files.map((file) => [file.key, file] as const));

  return selectVisibleThreadedStoredReviewNotes(state)
    .map((item, threadedOrder) => {
      const file = fileByKey.get(item.entry.note.fileKey);
      return file && file.hunks.length > 0
        ? {
            ...item,
            fileKey: file.key,
            hunkIndex: reviewNoteCurrentOwnerHunkIndex(item.entry.note, file),
            line: reviewNoteAnchorLine(item.entry.note).line,
            threadedOrder,
          }
        : null;
    })
    .filter((item): item is NonNullable<typeof item> => item !== null)
    .sort(
      (left, right) =>
        (fileOrder.get(left.fileKey) ?? 0) - (fileOrder.get(right.fileKey) ?? 0) ||
        left.hunkIndex - right.hunkIndex ||
        left.line - right.line ||
        left.threadedOrder - right.threadedOrder,
    )
    .map(({ threadedOrder: _threadedOrder, ...item }) => item);
}

/** Resolve the explicitly selected stored note keyboard actions target. */
export function selectActiveStoredReviewNote(state: ActiveNoteState): ReviewStoredNote | undefined {
  if (!state.activeNoteId) {
    return undefined;
  }
  const { fileKey, hunkIndex } = selectNormalizedSelection(state);
  if (fileKey === null) {
    return undefined;
  }
  return selectNavigableStoredReviewNotes(state).find(
    (item) =>
      item.entry.note.id === state.activeNoteId &&
      item.fileKey === fileKey &&
      item.hunkIndex === hunkIndex,
  )?.entry;
}

/** Editable reviewer note the keyboard acts on in the selected hunk. */
export function selectActiveEditableReviewNoteId(state: ActiveNoteState) {
  const entry = selectActiveStoredReviewNote(state);
  return entry?.note.source === "user" && entry.note.editable ? entry.note.id : undefined;
}

/** Replyable semantic note the keyboard acts on in the selected hunk. */
export function selectActiveReplyableReviewNoteId(state: ActiveNoteState) {
  return selectActiveStoredReviewNote(state)?.note.id;
}

/** Removable leaf note the keyboard acts on, including its owning collection. */
export function selectActiveRemovableReviewNote(
  state: ActiveNoteState,
): { noteId: string; source: "live" | "user" } | undefined {
  const entry = selectActiveStoredReviewNote(state);
  if (!entry || reviewNoteHasDescendants(state, entry.note.id)) {
    return undefined;
  }
  return {
    noteId: entry.note.id,
    source: entry.note.source === "user" ? "user" : "live",
  };
}

/** Which note a "jump to the note" reveal targets among the notes the store holds. */
export function selectActiveRevealNoteId(
  state: ActiveNoteState & Pick<ReviewState, "draftNote">,
): string | undefined {
  const { fileKey, hunkIndex } = selectNormalizedSelection(state);
  if (fileKey === null) {
    return undefined;
  }

  const draft = state.draftNote;
  const activeNoteId = selectActiveStoredReviewNote(state)?.note.id;
  return resolveReviewRevealNoteId([
    ...(draft && draft.fileKey === fileKey && draft.hunkIndex === hunkIndex
      ? [{ id: draft.id, line: draft.line, draft: true }]
      : []),
    ...selectNavigableStoredReviewNotes(state)
      .filter((item) => item.fileKey === fileKey && item.hunkIndex === hunkIndex)
      .map(({ entry, line }) => ({
        id: entry.note.id,
        line,
        active: entry.note.id === activeNoteId,
      })),
  ]);
}

/** Return whether one collapsed gap is currently expanded. */
export function isReviewGapExpanded(
  state: Pick<ReviewState, "expandedGaps">,
  fileKey: string,
  gapId: string,
) {
  return state.expandedGaps.some(
    (gap) => gap.fileKey === fileKey && gap.gapId === gapId && gap.expanded,
  );
}

/** One collapsed gap, addressed the way an expansion intent names it. */
export interface ReviewGapTarget {
  fileKey: string;
  gapId: string;
}

/**
 * The gap a "toggle unchanged context" command acts on.
 *
 * Named policy, because "the nearest gap" has to mean the same thing wherever the command
 * is invoked from: the selected hunk's own leading gap first, then the leading gap of each
 * later hunk, and finally the file's trailing gap. Undefined means the selection reaches
 * no gap at all — a file with no collapsed context, or one whose content has no expandable
 * source behind it, which is a semantic fact (`sourceIdentity`) rather than a renderer's
 * knowledge of its fetcher.
 */
export function selectReviewGapForSelection(
  state: Pick<ReviewState, "document" | "filter" | "selection">,
): ReviewGapTarget | undefined {
  const { fileKey, hunkIndex } = selectNormalizedSelection(state);
  const file = selectReviewFileByKey(state, fileKey);
  if (!file || file.sourceIdentity === undefined || file.hunks.length === 0) {
    return undefined;
  }

  const gapSource = reviewGapSourceForFile(file);
  for (let index = hunkIndex; index < file.hunks.length; index += 1) {
    if (reviewLeadingGap(gapSource, index)) {
      return { fileKey: file.key, gapId: reviewGapId("before", index) };
    }
  }

  const trailing = reviewTrailingGap(gapSource);
  return trailing
    ? { fileKey: file.key, gapId: reviewGapId("trailing", trailing.hunkIndex) }
    : undefined;
}

/** Select the expanded gap ids of every file that currently has any. */
export function selectExpandedGapIdsByFileKey(
  state: Pick<ReviewState, "expandedGaps">,
): Record<string, ReadonlySet<string>> {
  const result: Record<string, Set<string>> = {};
  for (const gap of state.expandedGaps) {
    const gaps = (result[gap.fileKey] ??= new Set());
    if (gap.expanded) {
      gaps.add(gap.gapId);
    } else {
      gaps.delete(gap.gapId);
    }
  }
  return result;
}

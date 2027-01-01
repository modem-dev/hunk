/**
 * Builds the keyboard's vertical review stops from the rows the active presentation measures.
 * Source lines and semantic note cards share visual order; decoration-only annotations never
 * become stops because they carry no stored-note identity.
 */
import type { DiffFile } from "../../core/changeset/model";
import type { DiffSectionGeometry } from "../diff/diffSectionGeometry";
import { FileSectionedList } from "./fileSectionedList";
import type { LineCursor, LineCursorList } from "./lineCursors";

export type ReviewVerticalStop =
  | { kind: "line"; cursor: LineCursor }
  | {
      kind: "note";
      fileId: string;
      hunkIndex: number;
      noteId: string;
      stableKey: string;
    };

/** Find the source line a number of rendered rows away from one stop, if the view can follow it. */
export type LineByRowsLookup = (from: ReviewVerticalStop, rows: number) => LineCursor | null;

type ReviewNoteStop = Extract<ReviewVerticalStop, { kind: "note" }>;

/** Mixed stops in rendered order, enumerated file by file as each is visited. */
export interface ReviewVerticalStops {
  all: FileSectionedList<ReviewVerticalStop>;
  /** Files with selectable note cards, so note navigation skips every other file. */
  noteFileIds: readonly string[];
}

export const EMPTY_REVIEW_VERTICAL_STOPS: ReviewVerticalStops = {
  all: FileSectionedList.fromSources([]),
  noteFileIds: [],
};

const indexesByFileStops = new WeakMap<
  readonly ReviewVerticalStop[],
  ReadonlyMap<string, number>
>();

/** Return the file whose section renders one stop. */
function stopFileId(stop: ReviewVerticalStop) {
  return stop.kind === "line" ? stop.cursor.fileId : stop.fileId;
}

/** Identify one stop inside its file independently of newly allocated wrapper objects. */
function stopIdInFile(stop: ReviewVerticalStop) {
  return stop.kind === "line" ? `line\u0000${stop.cursor.stableKey}` : `note\u0000${stop.noteId}`;
}

/** Flatten one file's canonical measured rows into source-line and semantic-note stops. */
function buildFileStops(
  fileId: string,
  geometry: DiffSectionGeometry,
  lineCursors: readonly LineCursor[],
): ReviewVerticalStop[] {
  const lineCursorByKey = new Map(lineCursors.map((cursor) => [cursor.stableKey, cursor] as const));
  // Alternate views already own a mounted row plan. Diff geometry carries just the measured
  // note target, so keyboard navigation never materializes its lazy copy-selection content.
  const fileViewRowByStableKey = geometry.fileViewRows
    ? new Map(geometry.fileViewRows.map((row) => [row.stableKey, row] as const))
    : undefined;
  const stops: ReviewVerticalStop[] = [];

  for (const bounds of geometry.rowBounds) {
    const fileViewRow = fileViewRowByStableKey?.get(bounds.stableKey);
    const target =
      fileViewRow?.kind === "inline-note"
        ? fileViewRow.note.source !== "draft" && fileViewRow.note.thread?.noteId
          ? { noteId: fileViewRow.note.thread.noteId, hunkIndex: fileViewRow.hunkIndex }
          : undefined
        : bounds.noteTarget;
    if (target) {
      stops.push({ kind: "note", fileId, ...target, stableKey: bounds.stableKey });
      continue;
    }

    const stableKeys = [
      bounds.stableKey,
      ...bounds.stableKeys.filter((key) => key !== bounds.stableKey),
    ];
    for (const stableKey of stableKeys) {
      const cursor = lineCursorByKey.get(stableKey);
      if (cursor) stops.push({ kind: "line", cursor });
    }
  }

  return stops;
}

/** Describe the measured review stream as ordered source-line and semantic-note stops. */
export function buildReviewVerticalStops(
  files: DiffFile[],
  sectionGeometry: DiffSectionGeometry[],
  lineCursors: LineCursorList,
): ReviewVerticalStops {
  const noteFileIds: string[] = [];
  const all = FileSectionedList.fromSources<ReviewVerticalStop>(
    files.flatMap((file, sectionIndex) => {
      const geometry = sectionGeometry[sectionIndex];
      if (!geometry) return [];
      if (geometry.noteStopIdentity) noteFileIds.push(file.id);

      return [
        {
          fileId: file.id,
          // Line cursors can be switched off while notes stay navigable, so both parts count.
          identity: `${lineCursors.identityOf(file.id) ?? "off"}\u0000${geometry.noteStopIdentity}`,
          build: () => buildFileStops(file.id, geometry, lineCursors.inFile(file.id)),
        },
      ];
    }),
  );

  return { all, noteFileIds };
}

/** Create a stabilizer that keeps identity while remeasurement preserves the visual targets. */
export function createReviewVerticalStopStabilizer() {
  let measured = EMPTY_REVIEW_VERTICAL_STOPS;
  let stable = EMPTY_REVIEW_VERTICAL_STOPS;
  return (next: ReviewVerticalStops) => {
    if (next !== measured) {
      measured = next;
      const all = stable.all.reconcile(next.all);
      if (all === next.all) stable = next;
      else if (all !== stable.all) stable = { all, noteFileIds: next.noteFileIds };
    }
    return stable;
  };
}

/** Return one stop's index among its file's stops, or -1 once it left the stream. */
function stopIndexInFile(stops: ReviewVerticalStops, stop: ReviewVerticalStop) {
  const fileStops = stops.all.inFile(stopFileId(stop));
  let indexes = indexesByFileStops.get(fileStops);
  if (!indexes) {
    // Index each visited file once so repeated vertical movement stays constant-time.
    indexes = new Map(fileStops.map((candidate, index) => [stopIdInFile(candidate), index]));
    indexesByFileStops.set(fileStops, indexes);
  }
  return indexes.get(stopIdInFile(stop)) ?? -1;
}

/** Return every selectable note stop in rendered order. */
function reviewNoteStops(stops: ReviewVerticalStops): ReviewNoteStop[] {
  return stops.noteFileIds.flatMap((fileId) =>
    stops.all.inFile(fileId).filter((stop): stop is ReviewNoteStop => stop.kind === "note"),
  );
}

/** Find the rendered stop that owns one semantic note. */
export function findReviewNoteStop(
  stops: ReviewVerticalStops,
  noteId: string,
): ReviewNoteStop | undefined {
  return reviewNoteStops(stops).find((stop) => stop.noteId === noteId);
}

/** Drop note stops that no longer survive, returning the same stops when all of them do. */
export function retainReviewNoteStops(
  stops: ReviewVerticalStops,
  survives: (noteId: string) => boolean,
): ReviewVerticalStops {
  const replacements = new Map<string, readonly ReviewVerticalStop[]>();
  for (const fileId of stops.noteFileIds) {
    const fileStops = stops.all.inFile(fileId);
    const retained = fileStops.filter((stop) => stop.kind === "line" || survives(stop.noteId));
    if (retained.length !== fileStops.length) replacements.set(fileId, retained);
  }

  return replacements.size === 0
    ? stops
    : { all: stops.all.withFiles(replacements), noteFileIds: stops.noteFileIds };
}

/** Move through mixed review stops, clamping at the first and last rendered target. */
export function findNextReviewVerticalStop(
  stops: ReviewVerticalStops,
  current: ReviewVerticalStop | null,
  delta: number,
): ReviewVerticalStop | null {
  const currentIndex = current ? stopIndexInFile(stops, current) : -1;
  if (!current || currentIndex < 0) {
    return (delta < 0 ? stops.all.last() : stops.all.first()) ?? null;
  }
  return stops.all.step(stopFileId(current), currentIndex, delta) ?? null;
}

/** Move only between semantic note stops using the active surface's rendered order. */
export function findNextReviewNoteStop(
  stops: ReviewVerticalStops,
  current: ReviewVerticalStop | null,
  delta: number,
): ReviewNoteStop | null {
  if (delta === 0) return null;
  const notes = reviewNoteStops(stops);
  if (notes.length === 0) return null;

  if (current?.kind === "note") {
    const currentIndex = notes.findIndex((note) => note.noteId === current.noteId);
    if (currentIndex >= 0) {
      const nextIndex = Math.min(Math.max(currentIndex + delta, 0), notes.length - 1);
      return nextIndex === currentIndex ? null : (notes[nextIndex] ?? null);
    }
  }

  const currentIndex = current ? stopIndexInFile(stops, current) : -1;
  const currentFileIndex = current ? stops.all.fileIndex(stopFileId(current)) : -1;
  // A position that left the stream has nothing to step from, so either direction starts afresh.
  const candidates =
    currentIndex < 0
      ? notes
      : notes.filter((note) => {
          const offset =
            stops.all.fileIndex(note.fileId) - currentFileIndex ||
            stopIndexInFile(stops, note) - currentIndex;
          return delta > 0 ? offset > 0 : offset < 0;
        });
  const nearest = delta > 0 ? candidates[0] : candidates.at(-1);
  if (!nearest) return null;
  const remaining = Math.abs(delta) - 1;
  const nearestIndex = notes.indexOf(nearest);
  return (
    notes[Math.min(Math.max(nearestIndex + Math.sign(delta) * remaining, 0), notes.length - 1)] ??
    null
  );
}

/** Find the rendered source line directly above one note stop in the same file. */
export function findLineCursorAboveNoteStop(
  stops: ReviewVerticalStops,
  noteId: string,
): LineCursor | null {
  const note = findReviewNoteStop(stops, noteId);
  if (!note) return null;
  const fileStops = stops.all.inFile(note.fileId);
  for (let index = stopIndexInFile(stops, note) - 1; index >= 0; index -= 1) {
    const candidate = fileStops[index]!;
    if (candidate.kind === "line") return candidate.cursor;
  }
  return null;
}

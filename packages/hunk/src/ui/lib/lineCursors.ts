/**
 * Line-granular navigation targets for the review stream.
 *
 * Stops come from the measured render plan rather than the parsed diff, so they match the rows the
 * active layout draws and carry the plan anchor rendering, reveal, and note placement already use.
 */

import type { DiffFile } from "../../core/changeset/model";
import type { UserNoteLineTarget } from "../../core/liveComments";
import type { DiffSectionGeometry, DiffSectionRowBounds } from "../diff/diffSectionGeometry";
import {
  contextLineStableKeySides,
  contextLineStableKeyTarget,
  lineStableKey,
  lineStableKeyTarget,
} from "../diff/reviewRenderPlan";
import type { VerticalBounds } from "./diffSpatial";
import { FileSectionedList } from "./fileSectionedList";

export interface LineCursor {
  fileId: string;
  hunkIndex: number;
  /** The render plan's anchor for this row, shared with reveal and highlight lookups. */
  stableKey: string;
  target: UserNoteLineTarget;
  /** Exact collapsed gap that produced this cursor, when it is a revealed source line. */
  expandedGapKey?: string;
}

/** Every navigable line in review order, enumerated file by file as each is visited. */
export type LineCursorList = FileSectionedList<LineCursor>;

export const EMPTY_LINE_CURSORS: LineCursorList = FileSectionedList.fromSources([]);

const stableKeysByFileCursors = new WeakMap<readonly LineCursor[], ReadonlySet<string>>();

/** Index one file's cursors, so checking the current line does not rescan the file per keypress. */
function cursorStableKeys(cursors: readonly LineCursor[]) {
  let stableKeys = stableKeysByFileCursors.get(cursors);
  if (!stableKeys) {
    stableKeys = new Set(cursors.map((cursor) => cursor.stableKey));
    stableKeysByFileCursors.set(cursors, stableKeys);
  }
  return stableKeys;
}

/** Enumerate the navigable stops one measured row renders, left to right. */
function rowLineCursors(fileId: string, bounds: DiffSectionRowBounds): LineCursor[] {
  // A context row shows one source line on both sides, so its sided anchors name the same position.
  const context = contextLineStableKeyTarget(bounds.stableKey);
  if (context) {
    const { hunkIndex, ...target } = context;
    return [
      {
        fileId,
        hunkIndex,
        stableKey: bounds.stableKey,
        target,
        ...(bounds.expandedGapKey ? { expandedGapKey: bounds.expandedGapKey } : {}),
      },
    ];
  }

  const cursors: LineCursor[] = [];
  for (const stableKey of bounds.stableKeys) {
    const anchor = lineStableKeyTarget(stableKey);
    if (!anchor) {
      continue;
    }

    const { hunkIndex, ...target } = anchor;
    cursors.push({
      fileId,
      hunkIndex,
      stableKey,
      target,
      ...(bounds.expandedGapKey ? { expandedGapKey: bounds.expandedGapKey } : {}),
    });
  }

  return cursors;
}

/** Describe the measured review stream as one ordered line cursor list. */
export function buildLineCursors(
  files: DiffFile[],
  sectionGeometry: DiffSectionGeometry[],
): LineCursorList {
  return FileSectionedList.fromSources(
    files.flatMap((file, index) => {
      const geometry = sectionGeometry[index];
      return geometry
        ? [
            {
              fileId: file.id,
              identity: geometry.lineStopIdentity,
              build: () => geometry.rowBounds.flatMap((bounds) => rowLineCursors(file.id, bounds)),
            },
          ]
        : [];
    }),
  );
}

/** Create a cursor stabilizer that keeps list identity while remeasurement moves no target. */
export function createLineCursorStabilizer() {
  let measured = EMPTY_LINE_CURSORS;
  let stable = EMPTY_LINE_CURSORS;

  return (next: LineCursorList) => {
    if (measured !== next) {
      measured = next;
      stable = stable.reconcile(next);
    }
    return stable;
  };
}

/** Find the first cursor in one hunk, then anywhere in its file. */
function nearestCursorInFile(cursors: LineCursorList, fileId: string, hunkIndex: number) {
  const fileCursors = cursors.inFile(fileId);
  return fileCursors.find((cursor) => cursor.hunkIndex === hunkIndex) ?? fileCursors[0];
}

/**
 * Find the first navigable line inside one hunk.
 *
 * Stays inside the requested file: falling back to the top of the stream would move the marker,
 * and with it the selection, off the file the reviewer just picked.
 */
export function firstLineCursorInHunk(
  cursors: LineCursorList,
  fileId: string | undefined,
  hunkIndex: number,
): LineCursor | null {
  if (!fileId) {
    return cursors.first() ?? null;
  }

  return nearestCursorInFile(cursors, fileId, hunkIndex) ?? null;
}

/** Check whether one cursor still names a row the review stream renders. */
export function hasLineCursor(cursors: LineCursorList, cursor: LineCursor | null) {
  return cursor !== null && cursorStableKeys(cursors.inFile(cursor.fileId)).has(cursor.stableKey);
}

/** Keep a cursor pointing at a real line after filtering or a reload retires the one it was on. */
export function resolveLineCursor(
  cursors: LineCursorList,
  current: LineCursor | null,
): LineCursor | null {
  if (!current) {
    return null;
  }

  if (hasLineCursor(cursors, current)) {
    return current;
  }

  return nearestCursorInFile(cursors, current.fileId, current.hunkIndex) ?? null;
}

/**
 * Resolve the navigable line one note target sits on.
 *
 * Notes can address a side the stream does not stop on, so fall back to that line's own anchor,
 * which reveal and rendering still resolve through aliases.
 */
export function lineCursorAt(
  cursors: LineCursorList,
  fileId: string,
  hunkIndex: number,
  target: UserNoteLineTarget,
): LineCursor {
  const stop = cursors
    .inFile(fileId)
    .find(
      (cursor) =>
        cursor.hunkIndex === hunkIndex &&
        cursor.target.side === target.side &&
        cursor.target.line === target.line,
    );
  return (
    stop ?? {
      fileId,
      hunkIndex,
      stableKey: lineStableKey(hunkIndex, target.side, target.line),
      target,
    }
  );
}

/**
 * Check whether one cursor stands on the source line a caller named.
 *
 * A context row carries a single new-side target but renders one line under both sides'
 * numbers, so its old-side number addresses the same stop.
 */
function lineCursorAddresses(cursor: LineCursor, side: "old" | "new", line: number) {
  if (cursor.target.side === side && cursor.target.line === line) {
    return true;
  }

  const context = contextLineStableKeySides(cursor.stableKey);
  return context !== null && (side === "old" ? context.oldLine : context.newLine) === line;
}

/**
 * Find the rendered stop one file's source line sits on, addressed by side and number.
 *
 * Answers only for lines the review stream actually draws: a line hidden inside a collapsed
 * gap, or absent from a partial patch, has no cursor and no measured row to scroll to.
 */
export function findLineCursorAt(
  cursors: LineCursorList,
  fileId: string,
  side: "old" | "new",
  line: number,
): LineCursor | null {
  return cursors.inFile(fileId).find((cursor) => lineCursorAddresses(cursor, side, line)) ?? null;
}

/** Read one cursor's measured extent in whole-stream rows. */
export type LineCursorBoundsLookup = (cursor: LineCursor) => VerticalBounds | undefined;

/** Read one file section's extent in whole-stream rows without resolving the rows inside it. */
export type FileSectionBoundsLookup = (fileId: string) => VerticalBounds | undefined;

/**
 * Find the first index whose bounds satisfy a monotonic viewport test.
 *
 * Stream positions never decrease, so both edges of the viewport resolve by binary search instead
 * of a walk over every file and row in the changeset.
 */
function firstIndexWhere<T>(
  items: readonly T[],
  boundsOf: (item: T) => VerticalBounds | undefined,
  reached: (bounds: VerticalBounds) => boolean,
) {
  let low = 0;
  let high = items.length;

  while (low < high) {
    const middle = (low + high) >>> 1;
    const bounds = boundsOf(items[middle]!);
    if (bounds && reached(bounds)) {
      high = middle;
    } else {
      low = middle + 1;
    }
  }

  return low;
}

/** Find the first cursor whose row starts at or below the viewport's top edge. */
function firstCursorFrom(
  cursors: LineCursorList,
  boundsOf: LineCursorBoundsLookup,
  sectionBoundsOf: FileSectionBoundsLookup,
  scrollTop: number,
) {
  const { fileIds } = cursors;
  // Sections that end above the edge cannot hold it, so their rows are never measured.
  let fileIndex = firstIndexWhere(
    fileIds,
    sectionBoundsOf,
    (bounds) => bounds.top + bounds.height > scrollTop,
  );

  for (; fileIndex < fileIds.length; fileIndex += 1) {
    const fileCursors = cursors.inFile(fileIds[fileIndex]!);
    const index = firstIndexWhere(fileCursors, boundsOf, (bounds) => bounds.top >= scrollTop);
    if (index < fileCursors.length) return fileCursors[index];
  }

  return cursors.last();
}

/** Find the last cursor that starts above `edge` and whose rows do not reach past it. */
function lastCursorBefore(
  cursors: LineCursorList,
  boundsOf: LineCursorBoundsLookup,
  sectionBoundsOf: FileSectionBoundsLookup,
  edge: number,
  reachesPast: (bounds: VerticalBounds) => boolean,
) {
  const { fileIds } = cursors;
  // Sections that start below the edge cannot hold it, so their rows are never measured.
  let fileIndex = firstIndexWhere(fileIds, sectionBoundsOf, (bounds) => bounds.top >= edge) - 1;

  for (; fileIndex >= 0; fileIndex -= 1) {
    const fileCursors = cursors.inFile(fileIds[fileIndex]!);
    const index = firstIndexWhere(fileCursors, boundsOf, reachesPast);
    if (index > 0) return fileCursors[index - 1];
  }

  return cursors.first();
}

/** Find the last cursor whose row ends at or above the viewport's bottom edge. */
function lastCursorWithin(
  cursors: LineCursorList,
  boundsOf: LineCursorBoundsLookup,
  sectionBoundsOf: FileSectionBoundsLookup,
  viewportBottom: number,
) {
  return lastCursorBefore(
    cursors,
    boundsOf,
    sectionBoundsOf,
    viewportBottom,
    (bounds) => bounds.top + bounds.height > viewportBottom,
  );
}

/**
 * Find the line a jump of `rows` rendered rows lands on: the nearest one at least that far away,
 * or the last one before the end of the stream.
 *
 * Wrapped lines, note cards, and headers all count by the rows they draw. Returns null when no line
 * lies that way, or when reaching the next one would pass over more than `maxGap` further rows that
 * the reviewer has not seen, so the caller can scroll through them instead.
 */
export function findLineCursorByRows({
  boundsOf,
  cursors,
  fromTop,
  maxGap,
  rows,
  sectionBoundsOf,
}: {
  boundsOf: LineCursorBoundsLookup;
  cursors: LineCursorList;
  fromTop: number;
  maxGap: number;
  rows: number;
  sectionBoundsOf: FileSectionBoundsLookup;
}): LineCursor | null {
  const targetTop = fromTop + rows;
  const cursor =
    rows > 0
      ? firstCursorFrom(cursors, boundsOf, sectionBoundsOf, targetTop)
      : // Where a line starts decides how far away it is, however many rows it wraps over.
        lastCursorBefore(
          cursors,
          boundsOf,
          sectionBoundsOf,
          targetTop + 1,
          (bounds) => bounds.top > targetTop,
        );
  const bounds = cursor && boundsOf(cursor);
  if (!bounds) return null;

  if (rows > 0 ? bounds.top <= fromTop : bounds.top >= fromTop) return null;
  const farRow = rows > 0 ? bounds.top + bounds.height - 1 : bounds.top;
  return Math.abs(farRow - fromTop) <= Math.abs(rows) + maxGap ? cursor : null;
}

/** Keep the current line inside the viewport after the reviewer scrolls past it. */
export function clampLineCursorToViewport({
  boundsOf,
  current,
  cursors,
  scrollTop,
  sectionBoundsOf,
  viewportHeight,
  clampedFrom,
}: {
  boundsOf: LineCursorBoundsLookup;
  current: LineCursor | null;
  cursors: LineCursorList;
  scrollTop: number;
  sectionBoundsOf: FileSectionBoundsLookup;
  viewportHeight: number;
  /**
   * The original stop displaced by viewport clamping, when the caller knows it.
   *
   * Wheel roundtrips move the viewport past a line and back; without this memory the clamp
   * re-adopts an edge stop on the way out and then keeps it on the way home, so the comment
   * target ends up a few lines (or one gap) away from the line the reviewer is reading.
   */
  clampedFrom?: LineCursor | null;
}): LineCursor | null {
  if (cursors.isEmpty() || viewportHeight <= 0) {
    return current;
  }

  const viewportBottom = scrollTop + viewportHeight;

  // Restore the original stop directly, without retaining or walking intermediate hops.
  // A batched return may skip every viewport-edge stop between here and the original.
  if (clampedFrom) {
    const fromBounds = boundsOf(clampedFrom);
    if (
      fromBounds &&
      fromBounds.top >= scrollTop &&
      fromBounds.top + fromBounds.height <= viewportBottom
    ) {
      return clampedFrom;
    }
  }

  const currentBounds = current ? boundsOf(current) : undefined;
  if (
    currentBounds &&
    currentBounds.top >= scrollTop &&
    currentBounds.top + currentBounds.height <= viewportBottom
  ) {
    return current;
  }

  const scrolledPastAbove = !currentBounds || currentBounds.top < scrollTop;
  return (
    (scrolledPastAbove
      ? firstCursorFrom(cursors, boundsOf, sectionBoundsOf, scrollTop)
      : lastCursorWithin(cursors, boundsOf, sectionBoundsOf, viewportBottom)) ?? null
  );
}

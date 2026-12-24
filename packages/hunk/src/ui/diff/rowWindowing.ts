import type { DiffSectionGeometry } from "./diffSectionGeometry";
import type { PlannedReviewRow } from "./reviewRenderPlan";

/** One visible slice within a file body, measured in file-local row units. */
export interface VisibleBodyBounds {
  top: number;
  height: number;
}

export interface VisiblePlannedRowWindow {
  bottomSpacerHeight: number;
  plannedRows: PlannedReviewRow[];
  topSpacerHeight: number;
}

/** Index-only visible slice shared by Pierre plans and alternate file-view rows. */
export interface VisibleRowIndexWindow {
  bottomSpacerHeight: number;
  endIndex: number;
  startIndex: number;
  topSpacerHeight: number;
}

/**
 * Find the first row whose bottom edge is after the visible top boundary.
 * Requires row bounds to be sorted by non-decreasing row bottom.
 */
function findFirstRowWithBottomAfter(rowBounds: DiffSectionGeometry["rowBounds"], top: number) {
  let low = 0;
  let high = rowBounds.length - 1;
  let result = rowBounds.length;

  while (low <= high) {
    const mid = (low + high) >>> 1;
    const rowBoundsEntry = rowBounds[mid]!;

    if (rowBoundsEntry.top + rowBoundsEntry.height > top) {
      result = mid;
      high = mid - 1;
    } else {
      low = mid + 1;
    }
  }

  return result;
}

/**
 * Find the last row whose top edge is before the visible bottom boundary.
 * Requires row bounds to be sorted by non-decreasing row top.
 */
function findLastRowWithTopBefore(rowBounds: DiffSectionGeometry["rowBounds"], bottom: number) {
  let low = 0;
  let high = rowBounds.length - 1;
  let result = -1;

  while (low <= high) {
    const mid = (low + high) >>> 1;
    const rowBoundsEntry = rowBounds[mid]!;

    if (rowBoundsEntry.top < bottom) {
      result = mid;
      low = mid + 1;
    } else {
      high = mid - 1;
    }
  }

  return result;
}

/** Return whether one measured row overlaps the requested closed-open visible interval. */
function rowOverlapsVisibleRange(
  rowBounds: DiffSectionGeometry["rowBounds"][number],
  minVisibleTop: number,
  maxVisibleBottom: number,
) {
  if (rowBounds.height <= 0) {
    return false;
  }

  const rowBottom = rowBounds.top + rowBounds.height;
  return rowBottom > minVisibleTop && rowBounds.top < maxVisibleBottom;
}

/**
 * Plan the file-local slice of rows to mount around the viewport.
 *
 * Once the overscan is mounted the slice reaches `overscanRows` past both viewport edges. Until
 * then nothing is mounted for the first time outside the viewport: a mounted slice that already
 * covers the visible rows is returned as it is, and one that touches them grows only toward them.
 */
export function planMountedRows({
  bodyHeight,
  mounted,
  overscanMounted,
  overscanRows,
  viewportHeight,
  viewportTop,
}: {
  bodyHeight: number;
  mounted: VisibleBodyBounds | undefined;
  overscanMounted: boolean;
  overscanRows: number;
  viewportHeight: number;
  viewportTop: number;
}) {
  const clampRow = (row: number) => Math.min(bodyHeight, Math.max(0, row));
  const reachTop = clampRow(viewportTop - overscanRows);
  const reachBottom = clampRow(viewportTop + viewportHeight + overscanRows);
  if (overscanMounted) return { top: reachTop, bottom: reachBottom };

  const top = clampRow(viewportTop);
  const bottom = clampRow(viewportTop + viewportHeight);
  if (!mounted) return { top, bottom };

  const mountedBottom = mounted.top + mounted.height;
  if (mounted.top <= top && mountedBottom >= bottom) {
    return { top: mounted.top, bottom: mountedBottom };
  }
  if (mounted.top > bottom || mountedBottom < top) return { top, bottom };

  return {
    top: Math.min(top, Math.max(mounted.top, reachTop)),
    bottom: Math.max(bottom, Math.min(mountedBottom, reachBottom)),
  };
}

/** Resolve a measured visible slice in O(log n + edge structural rows). */
export function resolveVisibleRowIndexWindow({
  bodyHeight,
  rowBounds,
  visibleBodyBounds,
}: {
  bodyHeight: number;
  rowBounds: DiffSectionGeometry["rowBounds"];
  visibleBodyBounds: VisibleBodyBounds;
}): VisibleRowIndexWindow {
  const minVisibleTop = Math.max(0, visibleBodyBounds.top);
  const maxVisibleBottom = Math.min(
    bodyHeight,
    visibleBodyBounds.top + Math.max(0, visibleBodyBounds.height),
  );

  let firstVisibleIndex = findFirstRowWithBottomAfter(rowBounds, minVisibleTop);
  while (
    firstVisibleIndex < rowBounds.length &&
    !rowOverlapsVisibleRange(rowBounds[firstVisibleIndex]!, minVisibleTop, maxVisibleBottom)
  ) {
    firstVisibleIndex += 1;
  }

  let lastVisibleIndex = findLastRowWithTopBefore(rowBounds, maxVisibleBottom);
  while (
    lastVisibleIndex >= 0 &&
    !rowOverlapsVisibleRange(rowBounds[lastVisibleIndex]!, minVisibleTop, maxVisibleBottom)
  ) {
    lastVisibleIndex -= 1;
  }

  if (firstVisibleIndex >= rowBounds.length) {
    firstVisibleIndex = -1;
  }

  // firstVisibleIndex > lastVisibleIndex should not happen with sorted row bounds, but keep the
  // empty-window fallback defensive in case an upstream geometry invariant is ever broken.
  if (firstVisibleIndex < 0 || lastVisibleIndex < 0 || firstVisibleIndex > lastVisibleIndex) {
    const topSpacerHeight = Math.min(bodyHeight, minVisibleTop);

    return {
      bottomSpacerHeight: Math.max(0, bodyHeight - topSpacerHeight),
      endIndex: 0,
      startIndex: 0,
      topSpacerHeight,
    };
  }

  let startIndex = firstVisibleIndex;
  // Zero-height rows still matter structurally: for example, hidden hunk headers keep anchor ids
  // and stable row ordering. If one sits immediately before the visible slice, keep it attached.
  while (startIndex > 0 && rowBounds[startIndex - 1]?.height === 0) {
    startIndex -= 1;
  }

  let endIndex = lastVisibleIndex + 1;
  // Do the same on the trailing edge so hidden structural rows continue to travel with the last
  // visible rendered row instead of being stranded in the spacer region.
  while (endIndex < rowBounds.length && rowBounds[endIndex]?.height === 0) {
    endIndex += 1;
  }

  const startRowBounds = rowBounds[startIndex]!;
  const endRowBounds = rowBounds[endIndex - 1]!;

  return {
    // The top spacer is exactly the skipped body height before the first mounted row.
    topSpacerHeight: startRowBounds.top,
    startIndex,
    endIndex,
    // The bottom spacer is the remaining body height after the last mounted row's bottom edge.
    bottomSpacerHeight: Math.max(0, bodyHeight - (endRowBounds.top + endRowBounds.height)),
  };
}

/**
 * Slice planned rows down to the visible body range while preserving total section height.
 * Geometry and planned rows share array order, so only the final visible slice is allocated.
 */
export function resolveVisiblePlannedRowWindow({
  plannedRows,
  sectionGeometry,
  visibleBodyBounds,
}: {
  plannedRows: PlannedReviewRow[];
  sectionGeometry: DiffSectionGeometry;
  visibleBodyBounds: VisibleBodyBounds;
}): VisiblePlannedRowWindow {
  if (plannedRows.length === 0 || sectionGeometry.rowBounds.length !== plannedRows.length) {
    return { bottomSpacerHeight: 0, plannedRows, topSpacerHeight: 0 };
  }
  const window = resolveVisibleRowIndexWindow({
    bodyHeight: sectionGeometry.bodyHeight,
    rowBounds: sectionGeometry.rowBounds,
    visibleBodyBounds,
  });
  return {
    bottomSpacerHeight: window.bottomSpacerHeight,
    plannedRows: plannedRows.slice(window.startIndex, window.endIndex),
    topSpacerHeight: window.topSpacerHeight,
  };
}

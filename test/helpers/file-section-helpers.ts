import { FileSectionedList } from "../../packages/hunk/src/ui/lib/fileSectionedList";
import type { LineCursor } from "../../packages/hunk/src/ui/lib/lineCursors";
import type {
  ReviewVerticalStop,
  ReviewVerticalStops,
} from "../../packages/hunk/src/ui/lib/reviewVerticalStops";

/** Group already ordered items into one section per file, identified by their content. */
function createTestFileSectionedList<T>(items: readonly T[], fileIdOf: (item: T) => string) {
  const itemsByFileId = new Map<string, T[]>();
  for (const item of items) {
    const fileId = fileIdOf(item);
    itemsByFileId.set(fileId, [...(itemsByFileId.get(fileId) ?? []), item]);
  }

  return FileSectionedList.fromSources(
    [...itemsByFileId].map(([fileId, fileItems]) => ({
      fileId,
      identity: JSON.stringify(fileItems),
      build: () => fileItems,
    })),
  );
}

/** Build the published cursor list from plain cursors that are already in review order. */
export function createTestLineCursorList(cursors: readonly LineCursor[]) {
  return createTestFileSectionedList(cursors, (cursor) => cursor.fileId);
}

/** Build the published vertical stops from plain stops that are already in review order. */
export function createTestReviewVerticalStops(
  stops: readonly ReviewVerticalStop[],
): ReviewVerticalStops {
  return {
    all: createTestFileSectionedList(stops, (stop) =>
      stop.kind === "line" ? stop.cursor.fileId : stop.fileId,
    ),
    noteFileIds: [...new Set(stops.flatMap((stop) => (stop.kind === "note" ? [stop.fileId] : [])))],
  };
}

/** Supply the identities a hand-built section geometry needs when a test never compares them. */
export const TEST_SECTION_IDENTITIES = {
  lineStopIdentity: "test-lines",
  noteStopIdentity: "",
  rowLayoutIdentity: "test-rows",
};

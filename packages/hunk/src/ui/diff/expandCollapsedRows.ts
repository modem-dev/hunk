import {
  reviewGapId,
  reviewGapLabel,
  reviewGapReveal,
  type ReviewExpandedGaps,
} from "../../core/review/expansion";
import { normalizedReviewSourceLines } from "../../core/review/geometry";
import { DEFAULT_TAB_WIDTH } from "../../core/run/tabWidth";
import { sanitizeTerminalLine, sanitizeTerminalSpans } from "../../lib/terminalText";
import { expandDiffTabs } from "./codeColumns";
import type {
  CollapsedGapPosition,
  DiffRow,
  RenderSpan,
  SplitLineCell,
  UnifiedLineCell,
} from "./diffRows";

export type ExpansionLayout = "split" | "unified";

/** Per-file load status for the source text used to fill expanded gaps. */
export type FileSourceStatus =
  | { kind: "loading" }
  | { kind: "loaded"; text: string }
  | { kind: "error"; reason?: "too-large" };

export interface ExpandCollapsedRowsOptions {
  layout: ExpansionLayout;
  expandedKeys: ReviewExpandedGaps;
  sourceStatus: FileSourceStatus | undefined;
  tabWidth?: number;
  /** Optional syntax-aware span resolver for a zero-based source line. */
  sourceLineSpans?: (line: string | undefined, sourceLineNumber: number) => RenderSpan[];
  // Whose side's line indices in the source text. Defaults to "new".
  // For deleted files (no new side) callers should pass "old" instead.
  side?: "old" | "new";
}

function errorRowText(label: string, reason?: "too-large") {
  return reason === "too-large" ? `Source too large to expand ${label}` : `Could not load ${label}`;
}

function spansFor(line: string | undefined, tabWidth: number): RenderSpan[] {
  const text = expandDiffTabs(sanitizeTerminalLine(line ?? ""), tabWidth);
  return text.length > 0 ? [{ text }] : [];
}

function buildSplitContextRow(
  fileId: string,
  hunkIndex: number,
  position: CollapsedGapPosition,
  index: number,
  oldLineNumber: number,
  newLineNumber: number,
  spans: RenderSpan[],
): Extract<DiffRow, { type: "split-line" }> {
  const cell = (lineNumber: number): SplitLineCell => ({
    kind: "context",
    sign: " ",
    lineNumber,
    spans,
  });

  return {
    type: "split-line",
    key: `${fileId}:expanded:${position}:${hunkIndex}:${index}`,
    fileId,
    hunkIndex,
    left: cell(oldLineNumber),
    right: cell(newLineNumber),
    isExpansionRow: true,
    expandedGapKey: reviewGapId(position, hunkIndex),
  };
}

function buildUnifiedContextRow(
  fileId: string,
  hunkIndex: number,
  position: CollapsedGapPosition,
  index: number,
  oldLineNumber: number,
  newLineNumber: number,
  spans: RenderSpan[],
): Extract<DiffRow, { type: "unified-line" }> {
  const cell: UnifiedLineCell = {
    kind: "context",
    sign: " ",
    oldLineNumber,
    newLineNumber,
    spans,
  };

  return {
    type: "unified-line",
    key: `${fileId}:expanded:${position}:${hunkIndex}:${index}`,
    fileId,
    hunkIndex,
    cell,
    isExpansionRow: true,
    expandedGapKey: reviewGapId(position, hunkIndex),
  };
}

/**
 * Replace each expanded collapsed row with the actual unchanged file lines it
 * represents. The original collapsed row stays in place as a status row, and
 * synthesized context rows follow it when source has loaded. When source is
 * still loading or failed, only the row label changes so the user sees the
 * state of the request. Every row whose gap is open carries `expanded`, so its
 * chevron matches what a click does (collapse), whatever the load state.
 *
 * A gap open only part of the way keeps a collapsed row for the lines still
 * hidden, on the far side of the shown lines from the hunk they grew out of.
 */
export function expandCollapsedRows(
  rows: DiffRow[],
  options: ExpandCollapsedRowsOptions,
): DiffRow[] {
  const {
    layout,
    expandedKeys,
    sourceLineSpans,
    sourceStatus,
    tabWidth = DEFAULT_TAB_WIDTH,
    side = "new",
  } = options;

  if (expandedKeys.size === 0) {
    return rows;
  }

  const sourceLines =
    sourceStatus?.kind === "loaded" ? normalizedReviewSourceLines(sourceStatus.text) : [];
  const result: DiffRow[] = [];

  for (const row of rows) {
    if (row.type !== "collapsed") {
      result.push(row);
      continue;
    }

    const key = reviewGapId(row.position, row.hunkIndex);
    const shownLines = expandedKeys.get(key);
    if (shownLines === undefined) {
      result.push(row);
      continue;
    }

    const range = side === "old" ? row.oldRange : row.newRange;
    const lineCount = Math.max(0, range[1] - range[0] + 1);
    const label = reviewGapLabel({ lineCount, unmeasured: row.unmeasured });

    if (sourceStatus?.kind === "loading") {
      result.push({ ...row, text: `Loading ${label}…`, expanded: true });
      continue;
    }

    if (sourceStatus?.kind === "error") {
      result.push({ ...row, text: errorRowText(label, sourceStatus.reason), expanded: true });
      continue;
    }

    if (sourceStatus === undefined) {
      // expandedKeys can briefly contain a key before the controller's load
      // status is committed; keep the original label until status arrives.
      result.push(row);
      continue;
    }

    const sourceStartIndex = range[0] - 1;
    const sourceEndIndex = range[1] - 1;
    if (
      // Loaded text that still leaves the gap unmeasured is not the text the patch came from.
      row.unmeasured ||
      (lineCount > 0 &&
        (sourceStartIndex < 0 ||
          sourceEndIndex < sourceStartIndex ||
          sourceEndIndex >= sourceLines.length))
    ) {
      result.push({ ...row, text: errorRowText(label), expanded: true });
      continue;
    }

    const { shownOffset, shownCount, hidden } = reviewGapReveal({ ...row, lineCount }, shownLines);
    const statusRow: DiffRow = hidden
      ? {
          ...row,
          text: reviewGapLabel(hidden),
          oldRange: [...hidden.oldRange],
          newRange: [...hidden.newRange],
        }
      : { ...row, text: `Hide ${label}`, expanded: true };
    const statusRowFollows = hidden !== undefined && row.position === "trailing";
    if (!statusRowFollows) {
      result.push(statusRow);
    }

    for (let offset = shownOffset; offset < shownOffset + shownCount; offset += 1) {
      const oldLineNumber = row.oldRange[0] + offset;
      const newLineNumber = row.newRange[0] + offset;
      const sourceLineNumber = (side === "old" ? oldLineNumber : newLineNumber) - 1;
      if (sourceLineNumber < 0 || sourceLineNumber >= sourceLines.length) {
        break;
      }

      const text = sourceLines[sourceLineNumber];
      const spans = sourceLineSpans
        ? sanitizeTerminalSpans(sourceLineSpans(text, sourceLineNumber))
        : spansFor(text, tabWidth);

      result.push(
        layout === "split"
          ? buildSplitContextRow(
              row.fileId,
              row.hunkIndex,
              row.position,
              offset,
              oldLineNumber,
              newLineNumber,
              spans,
            )
          : buildUnifiedContextRow(
              row.fileId,
              row.hunkIndex,
              row.position,
              offset,
              oldLineNumber,
              newLineNumber,
              spans,
            ),
      );
    }

    if (statusRowFollows) {
      result.push(statusRow);
    }
  }

  return result;
}

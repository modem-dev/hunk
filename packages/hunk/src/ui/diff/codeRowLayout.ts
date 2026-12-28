/** Plans canonical terminal geometry and height for code rows. */
import type { AppTheme } from "../themes/types";
import {
  resolveSplitCellGeometry,
  resolveSplitPaneWidths,
  resolveUnifiedCellGeometry,
} from "./codeColumns";
import { CODE_ROW_ADD_NOTE_BADGE_WIDTH } from "./codeRowAffordance";
import type { DiffRow, RenderSpan } from "./diffRowModel";
import {
  createPlannedDiffReviewRow,
  type PlannedDiffReviewRow,
  type PlannedReviewRow,
} from "./reviewRenderPlan";
import { measureWrappedSpansLineCount } from "./styledSpanLayout";

/** Concrete width and wrapping decisions for one rendered code cell. */
export interface CodeCellLayoutPlan {
  width: number;
  prefixWidth: number;
  gutterWidth: number;
  contentWidth: number;
  wrappedLineCount: number;
}

/** Inputs that affect the terminal columns reserved by one code row. */
export interface CodeRowLayoutOptions {
  width: number;
  lineNumberDigits: number;
  showLineNumbers: boolean;
  wrapLines: boolean;
  reserveAddNoteColumn?: boolean;
  showAddNoteBadge?: boolean;
}

/** Concrete split or unified layout used to measure, copy, and paint one planned code row. */
export type CodeRowLayoutPlan =
  | {
      kind: "split";
      left: CodeCellLayoutPlan;
      right: CodeCellLayoutPlan;
      leftPaneWidth: number;
      rightPaneWidth: number;
      noteGuideSide?: "old" | "new";
      trailingGuideWidth: number;
      addNoteBadgeWidth: number;
      wrappedLineCount: number;
    }
  | {
      kind: "unified";
      cell: CodeCellLayoutPlan;
      noteGuideSide?: "old" | "new";
      trailingGuideWidth: number;
      addNoteBadgeWidth: number;
      wrappedLineCount: number;
    };

/** Columns one code cell reserves before any of its text is measured. */
export type CodeCellColumns = Omit<CodeCellLayoutPlan, "wrappedLineCount">;

/** Split a cell's outer width into its prefix, gutter, and remaining code columns. */
function codeCellColumns(width: number, prefixWidth: number, gutterWidth: number): CodeCellColumns {
  return {
    width,
    prefixWidth,
    gutterWidth,
    contentWidth: Math.max(0, width - prefixWidth - gutterWidth),
  };
}

const CODE_ROW_PREFIX_WIDTH = 1;

/** Return the columns kept free for the add-note badge at the right edge of a code row. */
function addNoteBadgeColumns({
  wrapLines,
  reserveAddNoteColumn = false,
  showAddNoteBadge = false,
}: CodeRowLayoutOptions) {
  return showAddNoteBadge || (wrapLines && reserveAddNoteColumn)
    ? CODE_ROW_ADD_NOTE_BADGE_WIDTH
    : 0;
}

/**
 * Resolve the columns every split code row shares under one set of layout inputs.
 *
 * Column widths never depend on a row's text, so callers may resolve them once per section.
 */
export function resolveSplitCodeColumns(options: CodeRowLayoutOptions) {
  const { width, lineNumberDigits, showLineNumbers } = options;
  const { leftWidth: leftPaneWidth, rightWidth: rightPaneWidth } = resolveSplitPaneWidths(width);
  const addNoteBadgeWidth = addNoteBadgeColumns(options);

  /** Resolve one pane's cell columns from the width left after trailing affordances. */
  const cell = (cellWidth: number) =>
    codeCellColumns(
      cellWidth,
      CODE_ROW_PREFIX_WIDTH,
      resolveSplitCellGeometry(cellWidth, lineNumberDigits, showLineNumbers, CODE_ROW_PREFIX_WIDTH)
        .gutterWidth,
    );

  return {
    leftPaneWidth,
    rightPaneWidth,
    addNoteBadgeWidth,
    left: cell(leftPaneWidth),
    right: cell(Math.max(0, rightPaneWidth - addNoteBadgeWidth)),
  };
}

/** Resolve the columns every unified code row shares under one set of layout inputs. */
export function resolveUnifiedCodeColumns(options: CodeRowLayoutOptions) {
  const { width, lineNumberDigits, showLineNumbers } = options;
  const addNoteBadgeWidth = addNoteBadgeColumns(options);
  const cellWidth = Math.max(0, width - addNoteBadgeWidth);

  return {
    addNoteBadgeWidth,
    cell: codeCellColumns(
      cellWidth,
      CODE_ROW_PREFIX_WIDTH,
      resolveUnifiedCellGeometry(
        cellWidth,
        lineNumberDigits,
        showLineNumbers,
        CODE_ROW_PREFIX_WIDTH,
      ).gutterWidth,
    ),
  };
}

/** Plan one cell's wrapping inside its resolved columns, measuring text only when asked. */
function planCodeCellLayout(
  spans: RenderSpan[],
  columns: CodeCellColumns,
  wrapLines: boolean,
): CodeCellLayoutPlan {
  let measuredWrappedLineCount: number | undefined;
  return {
    ...columns,
    get wrappedLineCount() {
      measuredWrappedLineCount ??= wrapLines
        ? measureWrappedSpansLineCount(spans, columns.contentWidth)
        : 1;
      return measuredWrappedLineCount;
    },
  };
}

/** Plan all width-sensitive terminal geometry for one complete planned code row. */
export function planCodeRowLayout(
  plannedRow: PlannedReviewRow,
  options: CodeRowLayoutOptions,
): CodeRowLayoutPlan | null {
  if (plannedRow.kind !== "diff-row") {
    return null;
  }

  const row = plannedRow.row;
  if (row.type !== "split-line" && row.type !== "unified-line") {
    return null;
  }

  const { wrapLines } = options;
  // Range guides render in the pane's external annotation gutter and never consume code width.
  const trailingGuideWidth = 0;

  if (row.type === "split-line") {
    const columns = resolveSplitCodeColumns(options);
    const left = planCodeCellLayout(row.left.spans, columns.left, wrapLines);
    const right = planCodeCellLayout(row.right.spans, columns.right, wrapLines);

    let measuredWrappedLineCount: number | undefined;
    return {
      kind: "split",
      left,
      right,
      leftPaneWidth: columns.leftPaneWidth,
      rightPaneWidth: columns.rightPaneWidth,
      noteGuideSide: plannedRow.noteGuideSide,
      trailingGuideWidth,
      addNoteBadgeWidth: columns.addNoteBadgeWidth,
      get wrappedLineCount() {
        measuredWrappedLineCount ??= Math.max(left.wrappedLineCount, right.wrappedLineCount);
        return measuredWrappedLineCount;
      },
    };
  }

  const columns = resolveUnifiedCodeColumns(options);
  const cell = planCodeCellLayout(row.cell.spans, columns.cell, wrapLines);

  return {
    kind: "unified",
    cell,
    noteGuideSide: plannedRow.noteGuideSide,
    trailingGuideWidth,
    addNoteBadgeWidth: columns.addNoteBadgeWidth,
    get wrappedLineCount() {
      return cell.wrappedLineCount;
    },
  };
}

/** Adapt a raw diff row for surfaces that do not use the review render plan. */
export function plannedDiffRowFromRaw(
  row: DiffRow,
  anchorId?: string,
  noteGuideSide?: "old" | "new",
): PlannedDiffReviewRow {
  return createPlannedDiffReviewRow(row, {
    key: row.key,
    stableKey: row.key,
    fileId: row.fileId,
    hunkIndex: row.hunkIndex,
    anchorId,
    noteGuideSide,
  });
}

/** Measure how many terminal rows one complete planned diff row occupies. */
export function measurePlannedRenderedRowHeight(
  plannedRow: PlannedDiffReviewRow,
  options: CodeRowLayoutOptions & { showHunkHeaders: boolean },
) {
  if (plannedRow.row.type === "hunk-header") {
    return options.showHunkHeaders ? 1 : 0;
  }

  if (plannedRow.row.type === "collapsed" || !options.wrapLines) {
    return 1;
  }

  return planCodeRowLayout(plannedRow, options)?.wrappedLineCount ?? 1;
}

/** Measure a raw diff row for renderer-only consumers outside the planned review stream. */
export function measureRenderedRowHeight(
  row: DiffRow,
  width: number,
  lineNumberDigits: number,
  showLineNumbers: boolean,
  showHunkHeaders: boolean,
  wrapLines: boolean,
  _theme: AppTheme,
  reserveAddNoteColumn = false,
) {
  return measurePlannedRenderedRowHeight(plannedDiffRowFromRaw(row), {
    width,
    lineNumberDigits,
    showLineNumbers,
    showHunkHeaders,
    wrapLines,
    reserveAddNoteColumn,
  });
}

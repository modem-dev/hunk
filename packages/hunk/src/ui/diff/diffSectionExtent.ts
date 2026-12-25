/**
 * Counts how tall one file section is without building its rows.
 *
 * Every view change (wrap, layout, theme, line numbers, resize) moves every file in the review, so
 * the stream needs an exact height for all of them while it draws only the handful on screen. This
 * module answers that from hunk arithmetic plus cached line widths. `diffSectionGeometry.ts` stays
 * the authority for where individual rows land and materializes them only for files that are read.
 *
 * The totals must equal what the row plan would measure: both sides walk `diffRowBlocks` and share
 * the column policy in `codeRowLayout.ts`.
 */
import type { FileDiffMetadata } from "@pierre/diffs";
import type { DiffFile } from "../../core/changeset/model";
import type { LayoutMode } from "../../core/run/commandInputs";
import type { ReviewGapFullSource } from "../../core/review/expansion";
import type { ReviewSourceStatus } from "../../core/review/state";
import { measureAgentInlineNoteHeight } from "../components/panes/AgentInlineNote";
import type { VisibleAgentNote } from "../lib/agentAnnotations";
import { isPrintableAsciiText } from "../lib/text";
import { findMaxLineNumber } from "./codeColumns";
import { resolveSplitCodeColumns, resolveUnifiedCodeColumns } from "./codeRowLayout";
import { diffFileFullSource, diffRowBlocks } from "./diffRowBlocks";
import { cleanDiffLine } from "./diffRows";
import { bindingHunkScope } from "./diffSectionRowPlan";
import { measureWrappedSpansLineCount } from "./styledSpanLayout";

/** Marks a line whose wrapping depends on more than its length, such as wide or combining text. */
const NEEDS_TEXT_MEASUREMENT = -1;

/** Rendered widths of one file's patch lines, indexed like Pierre's per-side line arrays. */
interface PatchLineWidths {
  deletions: Int32Array;
  additions: Int32Array;
}

interface CachedPatchLineWidths extends PatchLineWidths {
  tabWidth: number;
}

// Widths depend only on the patch text and tab stops, so one entry survives every other view
// change. Keyed by metadata because reloads that keep a file's diff keep its metadata object.
const PATCH_LINE_WIDTHS = new WeakMap<FileDiffMetadata, CachedPatchLineWidths>();

/** Measure one patch line when its wrapped height is a pure function of its width. */
function printableLineWidth(line: string, tabWidth: number) {
  const text = cleanDiffLine(line, tabWidth);
  return isPrintableAsciiText(text) ? text.length : NEEDS_TEXT_MEASUREMENT;
}

/** Return the cached rendered width of every line in one patch. */
function patchLineWidths(metadata: FileDiffMetadata, tabWidth: number): PatchLineWidths {
  const cached = PATCH_LINE_WIDTHS.get(metadata);
  if (cached?.tabWidth === tabWidth) {
    return cached;
  }

  const measured = {
    tabWidth,
    deletions: Int32Array.from(metadata.deletionLines, (line) =>
      printableLineWidth(line, tabWidth),
    ),
    additions: Int32Array.from(metadata.additionLines, (line) =>
      printableLineWidth(line, tabWidth),
    ),
  };
  PATCH_LINE_WIDTHS.set(metadata, measured);
  return measured;
}

/** Count the terminal rows one patch line wraps onto inside a code column. */
function wrappedPatchLineHeight(
  lines: readonly string[],
  widths: Int32Array,
  lineIndex: number,
  contentWidth: number,
  tabWidth: number,
) {
  if (contentWidth <= 0) {
    return 1;
  }

  // A malformed patch can address lines it does not carry; those render as one blank row.
  const width = widths[lineIndex] ?? 0;
  if (width === NEEDS_TEXT_MEASUREMENT) {
    return measureWrappedSpansLineCount(
      [{ text: cleanDiffLine(lines[lineIndex], tabWidth) }],
      contentWidth,
    );
  }

  return width <= contentWidth ? 1 : Math.ceil(width / contentWidth);
}

export interface DiffSectionExtentOptions {
  file: DiffFile;
  hunkGap: number;
  layout: Exclude<LayoutMode, "auto">;
  /** Card heights from `measureSectionNoteHeights`, one per note the section was given. */
  noteHeights: readonly number[];
  reserveAddNoteColumn: boolean;
  showHunkHeaders: boolean;
  showLineNumbers: boolean;
  /** Loaded source is what measures the gap after a partial patch's last hunk. */
  sourceStatus?: ReviewSourceStatus;
  tabWidth: number;
  visibleHunkIndexes?: ReadonlySet<number>;
  width: number;
  wrapLines: boolean;
}

/** Exact height and gutter size of one file section. */
export interface DiffSectionExtent {
  bodyHeight: number;
  lineNumberDigits: number;
}

/** Measure each note card one section was given, in note order. */
export function measureSectionNoteHeights(
  visibleAgentNotes: readonly VisibleAgentNote[],
  layout: Exclude<LayoutMode, "auto">,
  width: number,
) {
  return visibleAgentNotes.map((note) =>
    measureAgentInlineNoteHeight({
      annotation: note.annotation,
      anchorSide: note.anchor.preferred?.side,
      layout,
      width,
      actions: note.actions,
      threadDepth: note.thread?.depth,
    }),
  );
}

/** Find the gutter digits one file needs, matching the numbers its rows would carry. */
function sectionLineNumberDigits(
  file: DiffFile,
  scopedHunkIndexes: ReadonlySet<number> | undefined,
  fullSource: ReviewGapFullSource | undefined,
) {
  let highest = findMaxLineNumber(file);

  for (const block of diffRowBlocks(file.metadata, scopedHunkIndexes, fullSource)) {
    if (block.kind === "gap") {
      highest = Math.max(highest, block.gap.oldRange[1], block.gap.newRange[1]);
    } else if (block.kind !== "hunk-header") {
      if (block.deletions > 0) {
        highest = Math.max(highest, block.deletionLineNumber + block.deletions - 1);
      }
      if (block.additions > 0) {
        highest = Math.max(highest, block.additionLineNumber + block.additions - 1);
      }
    }
  }

  return String(highest).length;
}

/**
 * Count one file section's rows, or return null when only the row plan can say.
 *
 * Sections are not countable while a hunk scope hides rows that a note may be anchored to, because
 * the plan then decides which cards are drawn. Callers keep expanded source gaps away from here
 * for the same reason: their rows come from loaded source text rather than from the patch.
 */
export function measureDiffSectionExtent({
  file,
  hunkGap,
  layout,
  noteHeights,
  reserveAddNoteColumn,
  showHunkHeaders,
  showLineNumbers,
  sourceStatus,
  tabWidth,
  visibleHunkIndexes,
  width,
  wrapLines,
}: DiffSectionExtentOptions): DiffSectionExtent | null {
  const scopedHunkIndexes = bindingHunkScope(file, visibleHunkIndexes);
  if (scopedHunkIndexes && noteHeights.length > 0) {
    return null;
  }

  const { metadata } = file;
  const fullSource = diffFileFullSource(file, sourceStatus);
  const lineNumberDigits = sectionLineNumberDigits(file, scopedHunkIndexes, fullSource);
  const columnOptions = {
    width,
    lineNumberDigits,
    showLineNumbers,
    wrapLines,
    reserveAddNoteColumn,
  };
  const widths = wrapLines ? patchLineWidths(metadata, tabWidth) : null;

  /** Count the rows an old-side line fills in a column of the given width. */
  const deletionHeight = (lineIndex: number, contentWidth: number) =>
    wrappedPatchLineHeight(
      metadata.deletionLines,
      widths!.deletions,
      lineIndex,
      contentWidth,
      tabWidth,
    );

  /** Count the rows a new-side line fills in a column of the given width. */
  const additionHeight = (lineIndex: number, contentWidth: number) =>
    wrappedPatchLineHeight(
      metadata.additionLines,
      widths!.additions,
      lineIndex,
      contentWidth,
      tabWidth,
    );

  const splitColumns = layout === "split" && widths ? resolveSplitCodeColumns(columnOptions) : null;
  const unifiedColumns =
    layout === "unified" && widths ? resolveUnifiedCodeColumns(columnOptions) : null;

  let bodyHeight = 0;
  for (const block of diffRowBlocks(metadata, scopedHunkIndexes, fullSource)) {
    if (block.kind === "gap") {
      bodyHeight += 1;
      continue;
    }

    if (block.kind === "hunk-header") {
      bodyHeight += (block.hunkIndex > 0 ? Math.max(0, hunkGap) : 0) + (showHunkHeaders ? 1 : 0);
      continue;
    }

    const { deletions, additions, deletionLineIndex, additionLineIndex } = block;
    const pairedLines = Math.max(deletions, additions);

    if (splitColumns) {
      // Paired cells share one row, so the taller side decides its height.
      for (let offset = 0; offset < pairedLines; offset += 1) {
        const left =
          offset < deletions
            ? deletionHeight(deletionLineIndex + offset, splitColumns.left.contentWidth)
            : 1;
        const right =
          offset < additions
            ? additionHeight(additionLineIndex + offset, splitColumns.right.contentWidth)
            : 1;
        bodyHeight += Math.max(left, right);
      }
      continue;
    }

    // Unified context rows print the new side's text once instead of once per side.
    const stackedDeletions = block.kind === "context" ? 0 : deletions;
    if (unifiedColumns) {
      const { contentWidth } = unifiedColumns.cell;
      for (let offset = 0; offset < stackedDeletions; offset += 1) {
        bodyHeight += deletionHeight(deletionLineIndex + offset, contentWidth);
      }
      for (let offset = 0; offset < additions; offset += 1) {
        bodyHeight += additionHeight(additionLineIndex + offset, contentWidth);
      }
      continue;
    }

    bodyHeight += layout === "split" ? pairedLines : stackedDeletions + additions;
  }

  // Every note is anchored to some row of a whole file, so each card is drawn exactly once.
  for (const noteHeight of noteHeights) {
    bodyHeight += noteHeight;
  }

  return { bodyHeight, lineNumberDigits };
}

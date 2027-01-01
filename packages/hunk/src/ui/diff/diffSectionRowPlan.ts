import { reviewExpansionSide, type ReviewExpandedGaps } from "../../core/review/expansion";
import { reviewNoteOwnerHunkIndex } from "../../core/review/state";
import { DEFAULT_TAB_WIDTH } from "../../core/run/tabWidth";
import { DEFAULT_HUNK_GAP } from "../../core/run/reviewGap";
import type { DiffFile } from "../../core/changeset/model";
import type { LayoutMode } from "../../core/run/commandInputs";
import type { VisibleAgentNote } from "../lib/agentAnnotations";
import type { AppTheme } from "../themes";
import { findMaxLineNumber, findMaxLineNumberInRows } from "./codeColumns";
import { expandCollapsedRows, type FileSourceStatus } from "./expandCollapsedRows";
import { diffFileFullSource } from "./diffRowBlocks";
import {
  buildSplitRows,
  buildUnifiedRows,
  type HighlightedDiffCode,
  type RenderSpan,
} from "./diffRows";
import { buildReviewRenderPlan, type PlannedReviewRow } from "./reviewRenderPlan";

const EMPTY_EXPANDED_GAP_KEYS: ReviewExpandedGaps = new Map();
const EMPTY_VISIBLE_AGENT_NOTES: VisibleAgentNote[] = [];

export interface DiffSectionRowPlan {
  lineNumberDigits: number;
  plannedRows: PlannedReviewRow[];
}

export interface BuildDiffSectionRowPlanOptions {
  expandedKeys?: ReviewExpandedGaps;
  file: DiffFile | undefined;
  highlightedDiff?: HighlightedDiffCode | null;
  layout: Exclude<LayoutMode, "auto">;
  showHunkHeaders: boolean;
  sourceLineSpans?: (line: string | undefined, sourceLineNumber: number) => RenderSpan[];
  sourceStatus?: FileSourceStatus | undefined;
  tabWidth?: number;
  hunkGap?: number;
  /** Restrict rendering to these original hunk indexes without rewriting the file model. */
  visibleHunkIndexes?: ReadonlySet<number>;
  theme: AppTheme;
  visibleAgentNotes?: VisibleAgentNote[];
}

/** Build Pierre rows for one file using the selected terminal diff layout. */
function buildBaseRows(
  file: DiffFile,
  layout: Exclude<LayoutMode, "auto">,
  highlightedDiff: HighlightedDiffCode | null | undefined,
  theme: AppTheme,
  tabWidth: number,
  visibleHunkIndexes: ReadonlySet<number> | undefined,
  sourceStatus: FileSourceStatus | undefined,
) {
  const buildRows = layout === "split" ? buildSplitRows : buildUnifiedRows;
  return buildRows(
    file,
    highlightedDiff ?? null,
    theme,
    tabWidth,
    visibleHunkIndexes,
    diffFileFullSource(file, sourceStatus),
  );
}

/**
 * Resolve which hunks actually restrict one file's rows, or undefined for the whole file.
 *
 * A scope that keeps every hunk of the file must render it exactly as an unscoped review would
 * (#1235): restricting the row build is what suppresses the unchanged-lines gap rows, because
 * gap emission is tied to scoping. Dropping such a scope preserves `z`, gap clicks and
 * expanded-lines addressing when it shows a whole file.
 */
export function bindingHunkScope(
  file: DiffFile,
  visibleHunkIndexes: ReadonlySet<number> | undefined,
) {
  const scopeBindsEveryHunk =
    visibleHunkIndexes !== undefined &&
    visibleHunkIndexes.size > 0 &&
    file.metadata.hunks.length > 0 &&
    file.metadata.hunks.every((_, hunkIndex) => visibleHunkIndexes.has(hunkIndex));

  return scopeBindsEveryHunk ? undefined : visibleHunkIndexes;
}

/** Build the shared file-level diff plan consumed by rendering and geometry measurement. */
export function buildDiffSectionRowPlan({
  expandedKeys = EMPTY_EXPANDED_GAP_KEYS,
  file,
  highlightedDiff = null,
  layout,
  showHunkHeaders,
  sourceLineSpans,
  sourceStatus,
  tabWidth = DEFAULT_TAB_WIDTH,
  hunkGap = DEFAULT_HUNK_GAP,
  theme,
  visibleHunkIndexes,
  visibleAgentNotes = EMPTY_VISIBLE_AGENT_NOTES,
}: BuildDiffSectionRowPlanOptions): DiffSectionRowPlan {
  if (!file) {
    return {
      lineNumberDigits: 1,
      plannedRows: [],
    };
  }

  const scopedHunkIndexes = bindingHunkScope(file, visibleHunkIndexes);
  const baseRows = buildBaseRows(
    file,
    layout,
    highlightedDiff,
    theme,
    tabWidth,
    scopedHunkIndexes,
    sourceStatus,
  );
  const rows = expandCollapsedRows(baseRows, {
    layout,
    expandedKeys,
    sourceLineSpans,
    sourceStatus,
    tabWidth,
    side: reviewExpansionSide(file.metadata.type),
  });

  return {
    lineNumberDigits: String(findMaxLineNumberInRows(rows, findMaxLineNumber(file))).length,
    plannedRows: buildReviewRenderPlan({
      fileId: file.id,
      rows,
      showHunkHeaders,
      // A scoped-out owner must not fall back to another hunk's rows. Keep unscoped
      // placement unchanged, including notes anchored to collapsed context. A scope
      // that keeps every hunk retains its ownership, so the filter is a no-op there.
      visibleAgentNotes: scopedHunkIndexes
        ? visibleAgentNotes.filter((note) => scopedHunkIndexes.has(reviewNoteOwnerHunkIndex(note)))
        : visibleAgentNotes,
      hunkGap,
    }),
  };
}

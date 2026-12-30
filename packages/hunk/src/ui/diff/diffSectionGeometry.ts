import type { FileDiffMetadata } from "@pierre/diffs";
import { DEFAULT_HUNK_GAP } from "../../core/run/reviewGap";
import { DEFAULT_TAB_WIDTH } from "../../core/run/tabWidth";
import type { DiffFile } from "../../core/changeset/model";
import { reviewTrailingGap, type ReviewExpandedGaps } from "../../core/review/expansion";
import type { ReviewHunkSpan } from "../../core/review/geometry";
import type { LayoutMode } from "../../core/run/commandInputs";
import { measureAgentInlineNoteHeight } from "../components/panes/AgentInlineNote";
import type { VisibleAgentNote } from "../lib/agentAnnotations";
import type { SectionGeometry, VerticalBounds } from "../lib/diffSpatial";
import { reviewRowId } from "../lib/ids";
import type { AppTheme } from "../themes";
import { findMaxLineNumber } from "./codeColumns";
import { diffFileFullSource } from "./diffRowBlocks";
import { measureDiffSectionExtent, measureSectionNoteHeights } from "./diffSectionExtent";
import {
  bindingHunkScope,
  buildDiffSectionRowPlan,
  type BuildDiffSectionRowPlanOptions,
} from "./diffSectionRowPlan";
import { type FileSourceStatus } from "./expandCollapsedRows";
import {
  plannedReviewRowContributesToHunkBounds,
  type PlannedHunkBounds,
} from "./reviewRowGeometry";
import type { PlannedFileViewRow } from "../fileViews/renderPlan";
import type { PlannedReviewRow } from "./reviewRenderPlan";
import { measurePlannedRenderedRowHeight } from "./codeRowLayout";

const EMPTY_EXPANDED_GAP_KEYS: ReviewExpandedGaps = new Map();
const EMPTY_VISIBLE_AGENT_NOTES: VisibleAgentNote[] = [];

/** Rows a file without hunks fills: one explanatory message and the blank row below it. */
export const EMPTY_DIFF_BODY_HEIGHT = 2;

export interface DiffSectionRowBounds extends VerticalBounds {
  key: string;
  stableKey: string;
  stableKeys: string[];
  /** Exact collapsed gap that produced this synthesized source row. */
  expandedGapKey?: string;
  /** Selectable semantic note at this row; drafts and decoration-only cards omit it. */
  noteTarget?: { noteId: string; hunkIndex: number };
}

/**
 * Cached placeholder sizing and hunk navigation geometry for one file section.
 *
 * The height, gutter, span, and identity fields are cheap for every file in the review. The row and
 * hunk bounds materialize together on first read, so reading them from every section costs a full
 * row build of the whole changeset; keep whole-review passes on the cheap fields.
 *
 * Copy selection occasionally needs the planned rows behind the measured bounds. That row stream
 * stays separately lazy so ordinary scrolling and navigation retain only bounds.
 */
export interface DiffSectionGeometry extends SectionGeometry<PlannedHunkBounds> {
  /** Visible patch extents used by shared comment-range coverage validation. */
  hunkSpans: readonly ReviewHunkSpan[];
  lineNumberDigits: number;
  /**
   * Names the source lines this section stops on, in order. Two measurements of one file share it
   * only when every line cursor is interchangeable, so theme, width, and wrapping never change it.
   */
  lineStopIdentity: string;
  /** Names the selectable note cards and where they hang; empty when the section has none. */
  noteStopIdentity: string;
  /** Names every row's identity and height, so a change means drawn positions moved. */
  rowLayoutIdentity: string;
  plannedRows: PlannedReviewRow[];
  /** Alternate-view rows consume the same measured bounds while raw copy remains unavailable. */
  fileViewRows?: readonly PlannedFileViewRow[];
  rowBounds: DiffSectionRowBounds[];
  rowBoundsByKey: Map<string, DiffSectionRowBounds>;
  rowBoundsByStableKey: Map<string, DiffSectionRowBounds>;
}

/** Fingerprint loaded source text so same-length edits invalidate geometry. */
function sourceTextFingerprint(text: string) {
  let hash = 2166136261;

  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }

  return `${text.length}:${(hash >>> 0).toString(36)}`;
}

/** Stable suffix that captures note content/order for the geometry cache key. */
function notesCacheKey(visibleAgentNotes: VisibleAgentNote[]) {
  if (visibleAgentNotes.length === 0) {
    return "";
  }

  return `:notes:${visibleAgentNotes
    .map(({ annotation, actions, anchor, thread, source }) => {
      const key = JSON.stringify({
        author: annotation.author,
        id: annotation.id,
        markup: annotation.markup,
        newRange: annotation.newRange,
        oldRange: annotation.oldRange,
        rationale: annotation.rationale,
        source: annotation.source,
        summary: annotation.summary,
        title: annotation.title,
        // Row planning places the note from its resolved anchor, so a moved target must rebuild bounds.
        anchor,
        // Bounds also carry keyboard note targets, including whether this card is selectable.
        noteId: thread?.noteId,
        noteSource: source,
        parentId: thread?.parentId,
        threadDepth: thread?.depth,
        actions: actions
          ? {
              edit: Boolean(actions.onEdit),
              reply: Boolean(actions.onReply),
              delete: Boolean(actions.onDelete),
            }
          : undefined,
      });
      return `${key.length}:${key}`;
    })
    .join("")}`;
}

/** Stable suffix that captures expansion state for the geometry cache key. */
function expansionCacheKey(
  file: DiffFile,
  expandedKeys: ReviewExpandedGaps,
  sourceStatus: FileSourceStatus | undefined,
) {
  if (expandedKeys.size === 0) {
    // With nothing expanded, loaded source still measures (or removes) the trailing gap row.
    const trailing =
      sourceStatus?.kind === "loaded"
        ? reviewTrailingGap({
            ...file.metadata,
            fullSource: diffFileFullSource(file, sourceStatus),
          })
        : undefined;
    return sourceStatus?.kind === "loaded" ? `:tail:${trailing?.lineCount ?? "none"}` : "";
  }

  const sortedKeys = [...expandedKeys]
    .map(([gapId, shownLines]) => `${gapId}=${shownLines}`)
    .sort()
    .join(",");
  const statusKey =
    sourceStatus === undefined
      ? "pending"
      : sourceStatus.kind === "loaded"
        ? `loaded:${sourceTextFingerprint(sourceStatus.text)}:${sourceStatus.oldLineCount ?? ""}`
        : sourceStatus.kind;
  return `:${sortedKeys}:${statusKey}`;
}

// Keyed by metadata so every view change of one file reuses the string.
const PATCH_LINE_FINGERPRINTS = new WeakMap<FileDiffMetadata, string>();

/** Name the line numbers one patch draws, independent of its text and presentation. */
function patchLineFingerprint(metadata: FileDiffMetadata) {
  let fingerprint = PATCH_LINE_FINGERPRINTS.get(metadata);
  if (fingerprint === undefined) {
    fingerprint = metadata.hunks
      .map(({ additionStart, deletionStart, hunkContent }) => {
        const blocks = hunkContent.map((content) =>
          content.type === "context"
            ? `=${content.lines}`
            : `-${content.deletions}+${content.additions}`,
        );
        return `@${deletionStart},${additionStart}${blocks.join("")}`;
      })
      .join("");
    PATCH_LINE_FINGERPRINTS.set(metadata, fingerprint);
  }
  return fingerprint;
}

/** Name the selectable cards among one section's notes, in the order the plan places them. */
function noteStopIdentity(visibleAgentNotes: readonly VisibleAgentNote[]) {
  const stops = visibleAgentNotes.flatMap(({ anchor, id, source, thread }) =>
    source !== "draft" && thread?.noteId ? [[thread.noteId, id, anchor]] : [],
  );
  return stops.length > 0 ? JSON.stringify(stops) : "";
}

interface SectionGeometryCacheEntry {
  key: string;
  geometry: DiffSectionGeometry;
}

interface SectionGeometryCacheSlots {
  base?: SectionGeometryCacheEntry;
  notes?: SectionGeometryCacheEntry;
}

// Cache geometry by immutable DiffFile object so hunk navigation can survive parent re-renders
// without rebuilding every file section. Replaced file objects naturally drop from the WeakMap.
// Keep one no-note and one note-aware variant. Note-free nowrap geometry survives resizing;
// width-sensitive variants replace old row-bounds arrays within their own bounded slot.
const SECTION_GEOMETRY_CACHE = new WeakMap<DiffFile, SectionGeometryCacheSlots>();

/** Resolve which bounded per-file cache slot owns one geometry variant. */
function sectionGeometryCacheSlot(visibleAgentNotes: VisibleAgentNote[]) {
  return visibleAgentNotes.length > 0 ? "notes" : "base";
}

/** Read one cached geometry entry when the exact active variant is still retained. */
function getCachedSectionGeometry(
  file: DiffFile,
  slot: keyof SectionGeometryCacheSlots,
  cacheKey: string,
) {
  const cached = SECTION_GEOMETRY_CACHE.get(file)?.[slot];
  return cached?.key === cacheKey ? cached.geometry : null;
}

/** Store one geometry entry, replacing stale variants for the same slot. */
function setCachedSectionGeometry(
  file: DiffFile,
  slot: keyof SectionGeometryCacheSlots,
  cacheKey: string,
  geometry: DiffSectionGeometry,
) {
  const cachedByFile = SECTION_GEOMETRY_CACHE.get(file) ?? {};
  cachedByFile[slot] = { key: cacheKey, geometry };
  SECTION_GEOMETRY_CACHE.set(file, cachedByFile);
}

type SectionRowPlanInputs = Required<
  Pick<
    BuildDiffSectionRowPlanOptions,
    | "expandedKeys"
    | "layout"
    | "showHunkHeaders"
    | "tabWidth"
    | "hunkGap"
    | "theme"
    | "visibleAgentNotes"
  >
> & {
  file: DiffFile;
  sourceStatus: FileSourceStatus | undefined;
  visibleHunkIndexes: ReadonlySet<number> | undefined;
};

/**
 * Copy the inputs that deferred bounds and rows will be built from.
 *
 * The cheap height and everything materialized after it must describe the same immutable input.
 * Callers normally replace these collections; clone only the serializable planning data while
 * preserving note callbacks so later model additions cannot silently fall outside the snapshot.
 */
function snapshotRowPlanInputs(inputs: SectionRowPlanInputs): SectionRowPlanInputs {
  const { expandedKeys, sourceStatus, visibleAgentNotes } = inputs;

  return {
    ...inputs,
    expandedKeys: expandedKeys.size === 0 ? EMPTY_EXPANDED_GAP_KEYS : new Map(expandedKeys),
    sourceStatus: sourceStatus ? structuredClone(sourceStatus) : undefined,
    visibleAgentNotes:
      visibleAgentNotes.length === 0
        ? EMPTY_VISIBLE_AGENT_NOTES
        : visibleAgentNotes.map((note) => ({
            ...note,
            annotation: structuredClone(note.annotation),
          })),
  };
}

interface DiffSectionRowHeightOptions {
  layout: Exclude<LayoutMode, "auto">;
  lineNumberDigits: number;
  showHunkHeaders: boolean;
  showLineNumbers: boolean;
  reserveAddNoteColumn: boolean;
  width: number;
  wrapLines: boolean;
}

/** Measure how many terminal rows one planned row occupies in a concrete section row plan. */
function measurePlannedDiffSectionRowHeight(
  row: PlannedReviewRow,
  {
    layout,
    lineNumberDigits,
    showHunkHeaders,
    reserveAddNoteColumn,
    showLineNumbers,
    width,
    wrapLines,
  }: DiffSectionRowHeightOptions,
) {
  if (row.kind === "inline-note") {
    return measureAgentInlineNoteHeight({
      annotation: row.annotation,
      anchorSide: row.anchorSide,
      layout,
      width,
      actions: row.note.actions,
      threadDepth: row.note.thread?.depth,
    });
  }

  if (row.kind === "hunk-gap") {
    return row.height;
  }

  return measurePlannedRenderedRowHeight(row, {
    lineNumberDigits,
    reserveAddNoteColumn,
    showHunkHeaders,
    showLineNumbers,
    width,
    wrapLines,
  });
}

/** Row and hunk positions measured from one section's planned rows. */
type SectionRowDetail = Pick<
  DiffSectionGeometry,
  | "bodyHeight"
  | "hunkAnchorRows"
  | "hunkBounds"
  | "lineNumberDigits"
  | "rowBounds"
  | "rowBoundsByKey"
  | "rowBoundsByStableKey"
>;

/** Build one section's row plan and record where every row and hunk lands inside it. */
function measureSectionRowDetail(
  rowPlanInputs: SectionRowPlanInputs,
  heightOptions: Omit<DiffSectionRowHeightOptions, "lineNumberDigits">,
): SectionRowDetail {
  const { lineNumberDigits, plannedRows } = buildDiffSectionRowPlan(rowPlanInputs);
  const rowHeightOptions: DiffSectionRowHeightOptions = { ...heightOptions, lineNumberDigits };
  const hunkAnchorRows = new Map<number, number>();
  const hunkBounds = new Map<number, PlannedHunkBounds>();
  const rowBounds: DiffSectionRowBounds[] = [];
  const rowBoundsByKey = new Map<string, DiffSectionRowBounds>();
  const rowBoundsByStableKey = new Map<string, DiffSectionRowBounds>();
  let bodyHeight = 0;

  for (const row of plannedRows) {
    if (row.kind === "diff-row" && row.anchorId && !hunkAnchorRows.has(row.hunkIndex)) {
      hunkAnchorRows.set(row.hunkIndex, bodyHeight);
    }

    const height = measurePlannedDiffSectionRowHeight(row, rowHeightOptions);
    const stableKeys = [
      row.stableKey,
      ...(row.kind === "diff-row" ? (row.stableAliasKeys ?? []) : []),
    ];
    const noteId =
      row.kind === "inline-note" && row.note.source !== "draft"
        ? row.note.thread?.noteId
        : undefined;
    const rowBoundsEntry: DiffSectionRowBounds = {
      key: row.key,
      ...(noteId ? { noteTarget: { noteId, hunkIndex: row.hunkIndex } } : {}),
      stableKey: row.stableKey,
      stableKeys,
      ...(row.kind === "diff-row" &&
      (row.row.type === "split-line" || row.row.type === "unified-line") &&
      row.row.expandedGapKey
        ? { expandedGapKey: row.row.expandedGapKey }
        : {}),
      // Record both the starting top and the measured height so callers can translate between
      // scroll positions and stable review-row identities across wrap/layout changes.
      top: bodyHeight,
      height,
    };
    rowBounds.push(rowBoundsEntry);
    rowBoundsByKey.set(row.key, rowBoundsEntry);
    for (const stableKey of stableKeys) {
      if (!rowBoundsByStableKey.has(stableKey)) {
        rowBoundsByStableKey.set(stableKey, rowBoundsEntry);
      }
    }

    if (height > 0 && plannedReviewRowContributesToHunkBounds(row)) {
      const rowId = reviewRowId(row.key);
      const existingBounds = hunkBounds.get(row.hunkIndex);

      if (existingBounds) {
        existingBounds.endRowId = rowId;
        existingBounds.height += height;
      } else {
        hunkBounds.set(row.hunkIndex, {
          top: bodyHeight,
          height,
          startRowId: rowId,
          endRowId: rowId,
        });
      }
    }

    bodyHeight += height;
  }

  return {
    bodyHeight,
    hunkAnchorRows,
    hunkBounds,
    lineNumberDigits,
    rowBounds,
    rowBoundsByKey,
    rowBoundsByStableKey,
  };
}

/** Assemble geometry whose row bounds and planned rows are each built on first read. */
function createLazySectionGeometry(
  rowPlanInputs: SectionRowPlanInputs,
  heightOptions: Omit<DiffSectionRowHeightOptions, "lineNumberDigits">,
  lineStopIdentity: string,
): DiffSectionGeometry {
  const { expandedKeys, file, layout, visibleAgentNotes } = rowPlanInputs;
  const noteHeights = measureSectionNoteHeights(visibleAgentNotes, layout, heightOptions.width);
  // Expanded gaps draw loaded source text, which the patch alone cannot size.
  const extent =
    expandedKeys.size > 0
      ? null
      : measureDiffSectionExtent({
          file,
          hunkGap: rowPlanInputs.hunkGap,
          noteHeights,
          sourceStatus: rowPlanInputs.sourceStatus,
          tabWidth: rowPlanInputs.tabWidth,
          visibleHunkIndexes: rowPlanInputs.visibleHunkIndexes,
          ...heightOptions,
        });
  let detail: SectionRowDetail | null = null;
  let plannedRows: PlannedReviewRow[] | null = null;

  /** Measure the section's rows once, however many bounds fields are read. */
  const resolveDetail = () => {
    detail ??= measureSectionRowDetail(rowPlanInputs, heightOptions);
    return detail;
  };

  const { bodyHeight, lineNumberDigits } = extent ?? resolveDetail();

  const noteLayoutIdentity =
    visibleAgentNotes.length > 0
      ? JSON.stringify(
          visibleAgentNotes.map((note, index) => [note.id, note.anchor, noteHeights[index]]),
        )
      : "";

  return {
    bodyHeight,
    hunkSpans: file.metadata.hunks,
    lineNumberDigits,
    lineStopIdentity,
    noteStopIdentity: noteStopIdentity(visibleAgentNotes),
    rowLayoutIdentity: `${bodyHeight}:${lineStopIdentity}:${noteLayoutIdentity}`,
    get hunkAnchorRows() {
      return resolveDetail().hunkAnchorRows;
    },
    get hunkBounds() {
      return resolveDetail().hunkBounds;
    },
    get plannedRows() {
      plannedRows ??= buildDiffSectionRowPlan(rowPlanInputs).plannedRows;
      return plannedRows;
    },
    get rowBounds() {
      return resolveDetail().rowBounds;
    },
    get rowBoundsByKey() {
      return resolveDetail().rowBoundsByKey;
    },
    get rowBoundsByStableKey() {
      return resolveDetail().rowBoundsByStableKey;
    },
  };
}

/**
 * Measure one file section, deferring row-level bounds until something reads them.
 *
 * Deferred bounds come from the same row plan DiffSectionBody draws from.
 */
export function measureDiffSectionGeometry(
  file: DiffFile,
  layout: Exclude<LayoutMode, "auto">,
  showHunkHeaders: boolean,
  theme: AppTheme,
  visibleAgentNotes: VisibleAgentNote[] = [],
  width = 0,
  showLineNumbers = true,
  wrapLines = false,
  expandedKeys: ReviewExpandedGaps = EMPTY_EXPANDED_GAP_KEYS,
  sourceStatus: FileSourceStatus | undefined = undefined,
  reserveAddNoteColumn = false,
  tabWidth = DEFAULT_TAB_WIDTH,
  hunkGap = DEFAULT_HUNK_GAP,
  visibleHunkIndexes?: ReadonlySet<number>,
): DiffSectionGeometry {
  if (file.metadata.hunks.length === 0) {
    return {
      bodyHeight: EMPTY_DIFF_BODY_HEIGHT,
      hunkAnchorRows: new Map(),
      hunkBounds: new Map(),
      hunkSpans: file.metadata.hunks,
      lineNumberDigits: String(findMaxLineNumber(file)).length,
      lineStopIdentity: "",
      noteStopIdentity: "",
      plannedRows: [],
      rowBounds: [],
      rowBoundsByKey: new Map(),
      rowBoundsByStableKey: new Map(),
      rowLayoutIdentity: "",
    };
  }

  // Only wrapped code and inline notes have width-sensitive heights. Keep live width for
  // measurement, but reuse note-free nowrap bounds and lazy rows across terminal resizes.
  // Preserve structural and rendering policies, including expansion/source state, in the key.
  const geometryCacheWidth = wrapLines || visibleAgentNotes.length > 0 ? width : 0;
  const themeCacheKey = [
    theme.id,
    theme.syntaxTheme ?? "",
    theme.background,
    theme.panelAlt,
    theme.contextBg,
    theme.addedBg,
    theme.removedBg,
    theme.lineNumberBg,
    theme.lineNumberFg,
  ].join(":");
  // A scope that keeps every hunk plans the unscoped rows, so it shares their cache and identity.
  const scopedHunkIndexes = bindingHunkScope(file, visibleHunkIndexes);
  const scopeCacheKey = scopedHunkIndexes
    ? `:scope:${[...scopedHunkIndexes].sort((a, b) => a - b).join(",")}`
    : "";
  const expansionKey = expansionCacheKey(file, expandedKeys, sourceStatus);
  const cacheKey = `${file.id}:${layout}:${showHunkHeaders ? 1 : 0}:${themeCacheKey}:${geometryCacheWidth}:${showLineNumbers ? 1 : 0}:${wrapLines ? 1 : 0}:${reserveAddNoteColumn ? 1 : 0}:tabs:${tabWidth}:hunkGap:${hunkGap}${scopeCacheKey}${expansionKey}${notesCacheKey(visibleAgentNotes)}`;
  const cacheSlot = sectionGeometryCacheSlot(visibleAgentNotes);
  const cached = getCachedSectionGeometry(file, cacheSlot, cacheKey);
  if (cached) {
    return cached;
  }

  const rowPlanInputs = snapshotRowPlanInputs({
    expandedKeys,
    file,
    layout,
    showHunkHeaders,
    sourceStatus,
    tabWidth,
    hunkGap,
    theme,
    visibleAgentNotes,
    visibleHunkIndexes: scopedHunkIndexes,
  });
  const heightOptions = {
    layout,
    showHunkHeaders,
    reserveAddNoteColumn,
    showLineNumbers,
    width,
    wrapLines,
  };
  // Only loaded source adds rows, so a gap still waiting for its text keeps the same stops.
  const loadedExpansionKey = sourceStatus?.kind === "loaded" ? expansionKey : "";
  const geometry = createLazySectionGeometry(
    rowPlanInputs,
    heightOptions,
    `${layout}${scopeCacheKey}${loadedExpansionKey}${patchLineFingerprint(file.metadata)}`,
  );

  setCachedSectionGeometry(file, cacheSlot, cacheKey, geometry);

  return geometry;
}

/** Estimate the number of diff-body rows for one file section in the windowed path. */
export function estimateDiffSectionBodyRows(
  file: DiffFile,
  layout: Exclude<LayoutMode, "auto">,
  showHunkHeaders: boolean,
  theme: AppTheme,
) {
  return measureDiffSectionGeometry(file, layout, showHunkHeaders, theme).bodyHeight;
}

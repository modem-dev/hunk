/**
 * Turns a parsed diff into the terminal row model every review surface draws from.
 *
 * `DiffRow` is the unit the rest of the UI measures, windows, and paints, so this module is
 * named for that role rather than for Pierre, whose highlighter it calls to build the spans
 * each row carries.
 */
import { cleanLastNewline, renderDiffWithHighlighter, type FileDiffMetadata } from "@pierre/diffs";
import { formatHunkHeader } from "../../core/changeset/hunkHeader";
import {
  reviewGapLabel,
  type ReviewGapAddress,
  type ReviewGapFullSource,
} from "../../core/review/expansion";
import { DEFAULT_TAB_WIDTH } from "../../core/run/tabWidth";
import type { DiffFile, DiffLineMoveKind } from "../../core/changeset/model";
import { blendHex, hexColorDistance } from "../lib/color";
import { measureTextWidth } from "../lib/text";
import { sanitizeTerminalLine, sanitizeTerminalSpans } from "../../lib/terminalText";
import { MIN_EMPHASIS_SEPARATION, TRANSPARENT_BACKGROUND, type AppTheme } from "../themes";
import { expandDiffTabs } from "./codeColumns";
import { diffRowBlocks } from "./diffRowBlocks";
import type { DiffRow, RenderSpan, SplitLineCell, UnifiedLineCell } from "./diffRowModel";
import {
  aliasContextHighlightLines,
  collectHastHighlightRuns,
  compactHighlightRunsForLine,
  highlightDiffInWorker,
  HighlightWorkerClientError,
  supportsHighlightWorkerOffload,
  validateCompactHighlightedDiff,
  type CompactHighlightedDiff,
  type CompactHighlightRun,
  type HastNode,
} from "./worker";
import {
  createSourceBackedHighlightPlan,
  remapSourceBackedHighlight,
  type SourceBackedHighlightPlan,
} from "./sourceBackedHighlight";
import { preserveCrossSpanGraphemes } from "./styledSpanLayout";
import { syntaxHighlightThemeName, themeSupportsHighlightWorker } from "./syntaxHighlightTheme";
import {
  highlightThemeAppearance,
  prepareDocumentHighlighter,
  queueDocumentHighlightWork,
  type HighlightThemeInput,
} from "../syntax/documentHighlightRenderer";
import {
  documentHighlightRunsForLine,
  loadDocumentHighlight,
  type DocumentHighlightResult,
} from "../syntax/documentHighlightService";
import { pierreHighlightRenderOptions } from "../../core/documents/highlightRenderOptions";

export interface LoadHighlightedDiffOptions {
  /** Move eligible highlighting into the syntax worker; static rendering stays inline. */
  offload?: boolean;
  /** Rows between the file and the viewport, so the worker colors what is on screen first. */
  viewportDistance?: () => number;
}

export interface CompactHighlightedDiffCode {
  payload: CompactHighlightedDiff;
  /** Map visible patch-side indexes to full-source payload indexes when source context was used. */
  deletionLineMap?: readonly number[];
  additionLineMap?: readonly number[];
}

export interface HighlightedDiffCode {
  deletionLines: Array<HastNode | undefined>;
  additionLines: Array<HastNode | undefined>;
  /** Holds the worker's compact result without reconstructing a HAST response tree. */
  compact?: CompactHighlightedDiffCode;
  /** Keeps a transient offload failure out of the shared cache so a later visit can retry it. */
  retryable?: true;
}

export type {
  CollapsedGapPosition,
  DiffRow,
  RenderSpan,
  SplitLineCell,
  UnifiedLineCell,
} from "./diffRowModel";

// The expensive part after highlighting is walking Pierre's HAST line tree and flattening it
// into terminal spans. The same highlighted line objects are reused when files remount or when
// we build both split and unified rows, so memoize flattened spans by line node + theme/background.
const flattenedHighlightedLineCache = new WeakMap<HastNode, Map<string, RenderSpan[]>>();
const WORD_DIFF_BLEND_STEP = 0.005;
const WORD_DIFF_MAX_BLEND = 0.2;
const wordDiffBackgroundCache = new Map<string, Record<SplitLineCell["kind"], string>>();

/** Blend toward the semantic sign color just enough to hit the minimum visible contrast. */
function strengthenWordDiffBg(lineBg: string, signColor: string) {
  let strongestCandidate = lineBg;
  const maxSteps = Math.floor(WORD_DIFF_MAX_BLEND / WORD_DIFF_BLEND_STEP);

  for (let step = 1; step <= maxSteps; step += 1) {
    const blendRatio = step * WORD_DIFF_BLEND_STEP;
    const candidate = blendHex(signColor, lineBg, blendRatio);
    strongestCandidate = candidate;

    if (hexColorDistance(candidate, lineBg) >= MIN_EMPHASIS_SEPARATION) {
      return candidate;
    }
  }

  return strongestCandidate;
}

/** Return whether a theme color can safely participate in RGB distance and blend math. */
function isHexThemeColor(color: string) {
  return /^#[0-9a-f]{6}$/i.test(color);
}

/** Strengthen custom-theme overrides whose pair sits too close together. */
export function resolveWordDiffHighlightBg(contentBg: string, lineBg: string, signColor: string) {
  if (contentBg === TRANSPARENT_BACKGROUND || lineBg === TRANSPARENT_BACKGROUND) {
    return contentBg;
  }

  if (!isHexThemeColor(contentBg) || !isHexThemeColor(lineBg)) {
    return contentBg;
  }

  return hexColorDistance(contentBg, lineBg) >= MIN_EMPHASIS_SEPARATION
    ? contentBg
    : strengthenWordDiffBg(lineBg, signColor);
}

/**
 * Resolve the changed-text background for one side of a split-view replacement.
 *
 * Each modified color falls back to the side's own, so a theme may set either one alone. A shared
 * changed-text color stays the same on both sides: when it sits too close to either line color, both
 * sides use the one replacement strengthened toward the theme's modified accent.
 */
function modifiedWordDiffBg(kind: "addition" | "deletion", theme: AppTheme) {
  const sharedBg = theme.modifiedContentBg;
  if (sharedBg) {
    const lineBgs = theme.modifiedBg ? [theme.modifiedBg] : [theme.removedBg, theme.addedBg];
    return (
      lineBgs
        .map((lineBg) => resolveWordDiffHighlightBg(sharedBg, lineBg, theme.fileModified))
        .find((resolved) => resolved !== sharedBg) ?? sharedBg
    );
  }

  const isAddition = kind === "addition";
  return resolveWordDiffHighlightBg(
    isAddition ? theme.addedContentBg : theme.removedContentBg,
    theme.modifiedBg ?? (isAddition ? theme.addedBg : theme.removedBg),
    isAddition ? theme.addedSignColor : theme.removedSignColor,
  );
}

/** Resolve the inline word-diff background, strengthening theme colors that are too subtle to see. */
function wordDiffHighlightBg(
  kind: SplitLineCell["kind"],
  theme: AppTheme,
  modified?: SplitLineCell["modified"],
) {
  if (
    modified &&
    (theme.modifiedBg || theme.modifiedContentBg) &&
    (kind === "addition" || kind === "deletion")
  ) {
    return modifiedWordDiffBg(kind, theme);
  }

  const cacheKey = [
    theme.addedContentBg,
    theme.addedBg,
    theme.addedSignColor,
    theme.removedContentBg,
    theme.removedBg,
    theme.removedSignColor,
    theme.contextContentBg,
    theme.panelAlt,
  ].join(":");
  let cached = wordDiffBackgroundCache.get(cacheKey);
  if (!cached) {
    const addition = resolveWordDiffHighlightBg(
      theme.addedContentBg,
      theme.addedBg,
      theme.addedSignColor,
    );
    const deletion = resolveWordDiffHighlightBg(
      theme.removedContentBg,
      theme.removedBg,
      theme.removedSignColor,
    );

    cached = {
      addition,
      context: theme.contextContentBg,
      deletion,
      empty: theme.panelAlt,
    };
    wordDiffBackgroundCache.set(cacheKey, cached);
  }

  return cached[kind];
}

/** Append a span while coalescing adjacent runs with identical colors. */
function mergeSpan(target: RenderSpan[], next: RenderSpan) {
  if (next.text.length === 0) {
    return;
  }

  const previous = target[target.length - 1];
  if (previous && previous.fg === next.fg && previous.bg === next.bg) {
    previous.text += next.text;
    return;
  }

  target.push(next);
}

/**
 * Turn one line's highlight runs into terminal spans with expanded tabs.
 *
 * Syntax and word-diff runs can start inside an emoji or combining cluster. Each cluster takes the
 * colors it starts with, so every consumer can measure and paint the spans one by one.
 */
function spansFromHighlightRuns(runs: RenderSpan[], tabWidth: number) {
  const spans: RenderSpan[] = [];
  let codeColumn = 0;

  for (const run of preserveCrossSpanGraphemes(sanitizeTerminalSpans(runs))) {
    const text = expandDiffTabs(run.text, tabWidth, codeColumn);
    mergeSpan(spans, { text, fg: run.fg, bg: run.bg });
    codeColumn += measureTextWidth(text);
  }

  return spans;
}

/** Flatten one highlighted HAST line into terminal-friendly styled text spans. */
function flattenHighlightedLine(
  node: HastNode | undefined,
  theme: AppTheme,
  emphasisBg: string,
  tabWidth: number,
) {
  if (!node) {
    return [];
  }

  // The highlighted HAST node is already unique to the content-addressed Shiki theme. Only
  // post-highlight choices belong in the inner key; syntax identity comes from the WeakMap key.
  const cacheKey = `${theme.appearance}:${emphasisBg}:${tabWidth}`;
  const cachedByTheme = flattenedHighlightedLineCache.get(node);
  const cached = cachedByTheme?.get(cacheKey);
  if (cached) {
    return cached;
  }

  // Cache hits here are what make revisiting/remounting already-highlighted files cheap:
  // we skip the full recursive walk and return the already-flattened terminal spans.

  const runs = collectHastHighlightRuns(node, theme.appearance).map((run) => ({
    text: run.text,
    fg: run.fg,
    bg: run.wordDiff ? emphasisBg : undefined,
  }));
  const spans = spansFromHighlightRuns(runs, tabWidth);

  const nextCachedByTheme = cachedByTheme ?? new Map<string, RenderSpan[]>();
  nextCachedByTheme.set(cacheKey, spans);
  if (!cachedByTheme) {
    flattenedHighlightedLineCache.set(node, nextCachedByTheme);
  }

  return spans;
}

/** Flatten compact worker ranges against local text without rebuilding a HAST response tree. */
function flattenCompactHighlightedLine(
  rawLine: string | undefined,
  runs: CompactHighlightRun[],
  emphasisBg: string,
  tabWidth: number,
) {
  const source = cleanLastNewline(rawLine ?? "");
  const textRuns: RenderSpan[] = [];
  let sourceColumn = 0;

  for (const run of runs) {
    textRuns.push(
      { text: source.slice(sourceColumn, run.start) },
      {
        text: source.slice(run.start, run.end),
        fg: run.fg,
        bg: run.wordDiff ? emphasisBg : undefined,
      },
    );
    sourceColumn = run.end;
  }
  textRuns.push({ text: source.slice(sourceColumn) });

  return spansFromHighlightRuns(textRuns, tabWidth);
}

/** Resolve the compact worker runs for one visible patch-side line when present. */
function compactRunsForHighlightedLine(
  highlighted: HighlightedDiffCode | null,
  side: "deletion" | "addition",
  lineIndex: number,
) {
  const compact = highlighted?.compact;
  if (!compact) {
    return undefined;
  }

  const sourceLineMap = side === "deletion" ? compact.deletionLineMap : compact.additionLineMap;
  const sourceIndex = sourceLineMap ? sourceLineMap[lineIndex] : lineIndex;
  const lineCount = compact.payload[side].lineOffsets.length - 1;
  if (
    !Number.isInteger(sourceIndex) ||
    sourceIndex === undefined ||
    sourceIndex < 0 ||
    sourceIndex >= lineCount
  ) {
    return undefined;
  }

  return compactHighlightRunsForLine(compact.payload, side, sourceIndex);
}

/** Normalize one raw diff line before rendering. */
export function cleanDiffLine(line: string | undefined, tabWidth: number) {
  return expandDiffTabs(sanitizeTerminalLine(cleanLastNewline(line ?? "")), tabWidth);
}

/** Build the normalized render model for one split-view cell. */
function makeSplitCell(
  kind: SplitLineCell["kind"],
  lineNumber: number | undefined,
  rawLine: string | undefined,
  highlightedLine: HastNode | undefined,
  theme: AppTheme,
  tabWidth: number,
  moveKind?: DiffLineMoveKind,
  compactRuns?: CompactHighlightRun[],
  modified?: true,
) {
  if (kind === "empty") {
    return {
      kind,
      sign: " ",
      spans: [],
    } satisfies SplitLineCell;
  }

  // Startup renders often build rows before any highlight result exists, so keep that plain-text
  // path cheap. HAST wins for inline work; worker responses decode compact ranges against raw text.
  let spans: RenderSpan[];
  if (highlightedLine !== undefined) {
    spans = flattenHighlightedLine(
      highlightedLine,
      theme,
      wordDiffHighlightBg(kind, theme, modified),
      tabWidth,
    );
  } else if (compactRuns !== undefined) {
    spans = flattenCompactHighlightedLine(
      rawLine,
      compactRuns,
      wordDiffHighlightBg(kind, theme, modified),
      tabWidth,
    );
  } else {
    spans = [];
  }

  if (spans.length === 0) {
    const fallbackText = cleanDiffLine(rawLine, tabWidth);
    spans = fallbackText.length > 0 ? [{ text: fallbackText }] : [];
  }

  return {
    kind,
    sign: kind === "addition" ? "+" : kind === "deletion" ? "-" : " ",
    lineNumber,
    moveKind,
    ...(modified ? { modified } : {}),
    spans,
  } satisfies SplitLineCell;
}

/** Build the normalized render model for one unified-view cell. */
function makeUnifiedCell(
  kind: UnifiedLineCell["kind"],
  oldLineNumber: number | undefined,
  newLineNumber: number | undefined,
  rawLine: string | undefined,
  highlightedLine: HastNode | undefined,
  theme: AppTheme,
  tabWidth: number,
  moveKind?: DiffLineMoveKind,
  compactRuns?: CompactHighlightRun[],
) {
  // Same lazy-fallback strategy as split cells: only normalize raw text when no HAST or compact
  // syntax run is available, or the selected highlighter produced no spans.
  let spans: RenderSpan[];
  if (highlightedLine !== undefined) {
    spans = flattenHighlightedLine(
      highlightedLine,
      theme,
      wordDiffHighlightBg(kind, theme),
      tabWidth,
    );
  } else if (compactRuns !== undefined) {
    spans = flattenCompactHighlightedLine(
      rawLine,
      compactRuns,
      wordDiffHighlightBg(kind, theme),
      tabWidth,
    );
  } else {
    spans = [];
  }

  if (spans.length === 0) {
    const fallbackText = cleanDiffLine(rawLine, tabWidth);
    spans = fallbackText.length > 0 ? [{ text: fallbackText }] : [];
  }

  return {
    kind,
    sign: kind === "addition" ? "+" : kind === "deletion" ? "-" : " ",
    oldLineNumber,
    newLineNumber,
    moveKind,
    spans,
  } satisfies UnifiedLineCell;
}

/** Build the collapsed row one resolved gap address renders as. */
function collapsedGapRow(
  file: DiffFile,
  address: ReviewGapAddress,
  keyPrefix: string,
): Extract<DiffRow, { type: "collapsed" }> {
  return {
    type: "collapsed",
    key: `${file.id}:${keyPrefix}${address.position === "trailing" ? "trailing" : address.hunkIndex}`,
    fileId: file.id,
    hunkIndex: address.hunkIndex,
    text: reviewGapLabel(address),
    position: address.position,
    oldRange: [...address.oldRange] as [number, number],
    newRange: [...address.newRange] as [number, number],
    ...(address.unmeasured ? { unmeasured: true as const } : {}),
  };
}

/** Load and validate authoritative source snapshots for one partial diff when available. */
async function loadSourceBackedHighlightPlan(file: DiffFile) {
  if (!file.metadata.isPartial || !file.sourceFetcher || file.metadata.hunks.length === 0) {
    return null;
  }

  try {
    const [oldText, newText] = await Promise.all([
      file.sourceFetcher.getFullText("old"),
      file.sourceFetcher.getFullText("new"),
    ]);
    return createSourceBackedHighlightPlan(file.metadata, oldText, newText);
  } catch {
    // Full-source highlighting is an enhancement over the patch-only path. Source races,
    // unavailable sides, and size limits must fall back without hiding the visible diff.
    return null;
  }
}

/** Convert Pierre output into partial-diff line indexes without losing side-specific grammar state. */
function finalizeHighlightedDiff(
  file: DiffFile,
  sourcePlan: SourceBackedHighlightPlan | null,
  highlighted: { code: { deletionLines: unknown[]; additionLines: unknown[] } },
): HighlightedDiffCode {
  const code = {
    deletionLines: highlighted.code.deletionLines as Array<HastNode | undefined>,
    additionLines: highlighted.code.additionLines as Array<HastNode | undefined>,
  };

  // Full old/new sources can put identical context text in different lexical states. Preserve
  // those authoritative per-side nodes; aliasing remains safe only for patch-fragment highlighting.
  return sourcePlan
    ? remapSourceBackedHighlight(sourcePlan, code)
    : aliasContextHighlightLines(file.metadata, code);
}

/** Render one metadata snapshot through an already prepared highlighter. */
function renderHighlightedDiff(
  file: DiffFile,
  metadata: FileDiffMetadata,
  highlighter: Awaited<ReturnType<typeof prepareDocumentHighlighter>>,
  theme: HighlightThemeInput,
  sourcePlan: SourceBackedHighlightPlan | null,
) {
  return queueDocumentHighlightWork(() => {
    const highlighted = renderDiffWithHighlighter(
      metadata,
      highlighter,
      pierreHighlightRenderOptions(syntaxHighlightThemeName(theme)),
    );
    return finalizeHighlightedDiff(file, sourcePlan, highlighted);
  });
}

/**
 * Largest diff, in lines across both sides, that is worth syntax highlighting.
 *
 * Past this size the work stops paying for itself twice over: the job occupies the serialized
 * highlight queue for seconds while nothing else can be colorized, and the result is too large for
 * the shared cache to hold beside the files around it, so it evicts its neighbors and is evicted
 * back on the next scroll. Diffs this big are generated output — lockfiles, snapshots, vendored
 * bundles — where color earns little. They render as plain rows instead, immediately.
 *
 * Keep this at or below the cache budget in `highlightedDiffCache.ts`; that is what guarantees no
 * single entry can push the rest of the working set out.
 */
const MAX_HIGHLIGHTED_DIFF_LINES = 10_000;

/** Shared plain-rows result. Read-only, so one instance can back every skipped file. */
const UNHIGHLIGHTED_DIFF: HighlightedDiffCode = Object.freeze({
  deletionLines: [],
  additionLines: [],
});

/** Count the diff lines one file retains when highlighted, across both sides. */
export function highlightedDiffLineCount(metadata: FileDiffMetadata) {
  return (metadata.deletionLines?.length ?? 0) + (metadata.additionLines?.length ?? 0);
}

/** Return whether one metadata snapshot is small enough that highlighting it is worth the work. */
function shouldHighlightMetadata(metadata: FileDiffMetadata) {
  return highlightedDiffLineCount(metadata) <= MAX_HIGHLIGHTED_DIFF_LINES;
}

/** Return whether one file's diff is small enough that highlighting it is worth the work. */
export function shouldHighlightDiff(file: DiffFile) {
  return shouldHighlightMetadata(file.metadata);
}

/**
 * Most characters a file may need tokenized before highlighting it ahead of need costs too much.
 *
 * The worker cannot stop a job it has started, so a wrong guess delays the colors of whatever is on
 * screen next by its whole length. This much ordinary code takes about a third of a second.
 */
const MAX_SPECULATIVE_HIGHLIGHT_CHARACTERS = 25_000;
/** Longest line worth guessing at, because a grammar's cost per character grows with the line. */
const MAX_SPECULATIVE_HIGHLIGHT_LINE_LENGTH = 200;

/**
 * Return whether both sides fit the speculative limits, without reading past them.
 *
 * The worker tokenizes a line both sides share once, so only the changed old lines add to the new
 * side's.
 */
function fitsSpeculativeHighlight({ additionLines, deletionLines }: FileDiffMetadata) {
  let characters = 0;
  const fits = (line: string) => {
    characters += line.length;
    return (
      line.length <= MAX_SPECULATIVE_HIGHLIGHT_LINE_LENGTH &&
      characters <= MAX_SPECULATIVE_HIGHLIGHT_CHARACTERS
    );
  };

  if (!additionLines.every(fits)) return false;
  const shared = new Set(additionLines);
  return deletionLines.every((line) => shared.has(line) || fits(line));
}

/** Speculation verdicts by file snapshot, because the viewport asks again on every scroll. */
const speculationVerdicts = new WeakMap<DiffFile, Promise<boolean>>();

/** Measure what highlighting one file would cover against the speculative limit. */
async function measureSpeculation(file: DiffFile) {
  if (!shouldHighlightDiff(file)) return false;

  return fitsSpeculativeHighlight((await resolveHighlightInput(file)).metadata);
}

/**
 * Return whether a file is small enough to highlight before anything shows it.
 *
 * Reads the file's source, because highlighting a small patch can cover the whole file around it.
 */
export function canSpeculateHighlight(file: DiffFile) {
  let verdict = speculationVerdicts.get(file);
  if (!verdict) {
    verdict = measureSpeculation(file);
    speculationVerdicts.set(file, verdict);
  }
  return verdict;
}

/** Return whether this interactive diff can use the bundled-theme worker path. */
export function shouldOffloadHighlight(
  metadata: FileDiffMetadata,
  theme: HighlightThemeInput,
  options: LoadHighlightedDiffOptions,
) {
  return (
    options.offload === true &&
    supportsHighlightWorkerOffload() &&
    typeof theme !== "string" &&
    themeSupportsHighlightWorker(theme) &&
    shouldHighlightMetadata(metadata)
  );
}

/** Choose what to highlight for one file: its complete source, or only its patch. */
async function resolveHighlightInput(file: DiffFile) {
  const sourcePlan = await loadSourceBackedHighlightPlan(file);
  // A source graft includes every line before the visible hunk. Keep its work bounded, but fall
  // back to the already-eligible patch fragment instead of blanking a small review diff.
  const highlightSourcePlan =
    sourcePlan && shouldHighlightMetadata(sourcePlan.metadata) ? sourcePlan : null;
  return { highlightSourcePlan, metadata: highlightSourcePlan?.metadata ?? file.metadata };
}

/** Return terminal-projected source lengths for compact UTF-16 range validation. */
function compactHighlightLineLengths(metadata: FileDiffMetadata) {
  return {
    deletion: metadata.deletionLines.map((line) => cleanLastNewline(line).length),
    addition: metadata.additionLines.map((line) => cleanLastNewline(line).length),
  };
}

/** Highlight one eligible metadata snapshot off the terminal event loop. */
async function loadWorkerHighlightedDiff(
  file: DiffFile,
  metadata: FileDiffMetadata,
  theme: AppTheme,
  sourcePlan: SourceBackedHighlightPlan | null,
  viewportDistance: LoadHighlightedDiffOptions["viewportDistance"],
) {
  const aliasContext = sourcePlan === null;
  const language = file.language ?? "text";
  const syntaxTheme = syntaxHighlightThemeName(theme);
  const payload = await highlightDiffInWorker({
    aliasContext,
    appearance: theme.appearance,
    language,
    metadata,
    theme: syntaxTheme,
    viewportDistance,
  });
  validateCompactHighlightedDiff(payload, compactHighlightLineLengths(metadata));

  return {
    deletionLines: [],
    additionLines: [],
    compact: {
      payload,
      deletionLineMap: sourcePlan?.deletionLineMap,
      additionLineMap: sourcePlan?.additionLineMap,
    },
  } satisfies HighlightedDiffCode;
}

/** Highlight a diff file and return just the rendered line trees the UI needs. */
export async function loadHighlightedDiff(
  file: DiffFile,
  theme: HighlightThemeInput = "dark",
  options: LoadHighlightedDiffOptions = {},
): Promise<HighlightedDiffCode> {
  // Checked before the source read so an oversized file costs neither I/O nor queue time.
  if (!shouldHighlightDiff(file)) {
    return UNHIGHLIGHTED_DIFF;
  }

  const { highlightSourcePlan, metadata } = await resolveHighlightInput(file);

  if (typeof theme !== "string" && shouldOffloadHighlight(metadata, theme, options)) {
    try {
      return await loadWorkerHighlightedDiff(
        file,
        metadata,
        theme,
        highlightSourcePlan,
        options.viewportDistance,
      );
    } catch (error) {
      // A permanent refusal (unsupported grammar or theme) falls through to the inline path,
      // whose plain-text result is cached; anything else may recover on a recreated worker.
      if (!(error instanceof HighlightWorkerClientError) || error.retryable) {
        return { deletionLines: [], additionLines: [], retryable: true };
      }
    }
  }

  try {
    const highlighter = await prepareDocumentHighlighter(file.language, theme);
    try {
      return await renderHighlightedDiff(file, metadata, highlighter, theme, highlightSourcePlan);
    } catch (error) {
      if (!highlightSourcePlan) {
        throw error;
      }

      // A validated source graft should render like ordinary complete-file metadata. If Pierre
      // still rejects it, preserve the pre-existing patch-fragment behavior rather than blanking it.
      return await renderHighlightedDiff(file, file.metadata, highlighter, theme, null);
    }
  } catch {
    const fallbackTheme = highlightThemeAppearance(theme);
    const highlighter = await prepareDocumentHighlighter("text", fallbackTheme);
    return await renderHighlightedDiff(
      file,
      { ...file.metadata, lang: "text" },
      highlighter,
      fallbackTheme,
      null,
    );
  }
}

/** Return whether source newlines disagree with review geometry's CRLF-only normalization. */
export function sourceHasIncompatibleLoneCarriageReturn(text: string) {
  return /\r(?!\n)/u.test(text);
}

/** Highlight a full source file for unchanged lines synthesized during gap expansion. */
export async function loadHighlightedSourceLines({
  file,
  signal,
  text,
  theme,
}: {
  file: DiffFile;
  signal?: AbortSignal;
  text: string;
  theme: AppTheme;
}): Promise<DocumentHighlightResult> {
  // Review geometry currently treats a lone CR as content, while the document service normalizes
  // it as a newline. Keep line ownership stable by declining syntax paint for that rare source.
  if (sourceHasIncompatibleLoneCarriageReturn(text)) {
    return Object.freeze({
      status: "fallback",
      reason: "invalid-document",
      retryable: false,
    });
  }

  return await loadDocumentHighlight({
    language: file.language ?? "text",
    path: file.path,
    signal,
    text,
    theme,
  });
}

/** Convert one highlighted full-source line into the spans used by expanded context rows. */
export function spansForHighlightedSourceLine(
  rawLine: string | undefined,
  highlighted: DocumentHighlightResult | null | undefined,
  tabWidth = DEFAULT_TAB_WIDTH,
  sourceLineIndex = 0,
): RenderSpan[] {
  const source = cleanLastNewline(rawLine ?? "");
  const runs = documentHighlightRunsForLine(highlighted, sourceLineIndex);
  const textRuns: RenderSpan[] = [];
  let sourceColumn = 0;

  for (const run of runs) {
    textRuns.push(
      { text: source.slice(sourceColumn, run.start) },
      { text: source.slice(run.start, run.end), fg: run.fg },
    );
    sourceColumn = run.end;
  }
  textRuns.push({ text: source.slice(sourceColumn) });

  const spans = spansFromHighlightRuns(textRuns, tabWidth);
  if (spans.length > 0) return spans;
  const fallbackText = cleanDiffLine(rawLine, tabWidth);
  return fallbackText.length > 0 ? [{ text: fallbackText }] : [];
}

/** Expand Pierre metadata into the flat split-view row stream consumed by the renderer. */
export function buildSplitRows(
  file: DiffFile,
  highlighted: HighlightedDiffCode | null,
  theme: AppTheme,
  tabWidth = DEFAULT_TAB_WIDTH,
  visibleHunkIndexes?: ReadonlySet<number>,
  fullSource?: ReviewGapFullSource,
): DiffRow[] {
  const rows: DiffRow[] = [];

  /** Build one side's cell for a source line the patch carries. */
  const cell = (
    kind: "context" | "deletion" | "addition",
    side: "deletion" | "addition",
    lineNumber: number,
    lineIndex: number,
    modified?: true,
  ) =>
    makeSplitCell(
      kind,
      lineNumber,
      file.metadata[`${side}Lines`][lineIndex],
      highlighted?.[`${side}Lines`][lineIndex],
      theme,
      tabWidth,
      kind === "context" ? undefined : file.lineMoveKinds?.[`${side}Lines`][lineIndex],
      compactRunsForHighlightedLine(highlighted, side, lineIndex),
      modified,
    );

  for (const block of diffRowBlocks(file.metadata, visibleHunkIndexes, fullSource)) {
    if (block.kind === "gap") {
      rows.push(collapsedGapRow(file, block.gap, "collapsed:"));
      continue;
    }

    const { hunkIndex } = block;
    if (block.kind === "hunk-header") {
      rows.push({
        type: "hunk-header",
        key: `${file.id}:header:${hunkIndex}`,
        fileId: file.id,
        hunkIndex,
        text: formatHunkHeader(block.hunk),
      });
      continue;
    }

    // Split mode keeps deletions and additions visually paired, padding the shorter side with empty cells.
    const isContext = block.kind === "context";
    const pairedLines = Math.max(block.deletions, block.additions);
    for (let offset = 0; offset < pairedLines; offset += 1) {
      const deletionLineIndex = block.deletionLineIndex + offset;
      const additionLineIndex = block.additionLineIndex + offset;
      // A moved side came from or went elsewhere, so the line beside it did not replace it.
      const modified =
        !isContext &&
        offset < block.deletions &&
        offset < block.additions &&
        !file.lineMoveKinds?.deletionLines[deletionLineIndex] &&
        !file.lineMoveKinds?.additionLines[additionLineIndex]
          ? true
          : undefined;

      rows.push({
        type: "split-line",
        key: `${file.id}:split:${hunkIndex}:${block.kind}:${deletionLineIndex}:${additionLineIndex}`,
        fileId: file.id,
        hunkIndex,
        left:
          offset < block.deletions
            ? cell(
                isContext ? "context" : "deletion",
                "deletion",
                block.deletionLineNumber + offset,
                deletionLineIndex,
                modified,
              )
            : makeSplitCell("empty", undefined, undefined, undefined, theme, tabWidth),
        right:
          offset < block.additions
            ? cell(
                isContext ? "context" : "addition",
                "addition",
                block.additionLineNumber + offset,
                additionLineIndex,
                modified,
              )
            : makeSplitCell("empty", undefined, undefined, undefined, theme, tabWidth),
      });
    }
  }

  return rows;
}

/** Expand Pierre metadata into the flat unified-view row stream consumed by the renderer. */
export function buildUnifiedRows(
  file: DiffFile,
  highlighted: HighlightedDiffCode | null,
  theme: AppTheme,
  tabWidth = DEFAULT_TAB_WIDTH,
  visibleHunkIndexes?: ReadonlySet<number>,
  fullSource?: ReviewGapFullSource,
): DiffRow[] {
  const rows: DiffRow[] = [];

  /** Append one code row whose text comes from the named side of the patch. */
  const pushLine = (
    kind: "context" | "deletion" | "addition",
    side: "deletion" | "addition",
    hunkIndex: number,
    keySuffix: string,
    oldLineNumber: number | undefined,
    newLineNumber: number | undefined,
    lineIndex: number,
  ) => {
    rows.push({
      type: "unified-line",
      key: `${file.id}:unified:${hunkIndex}:${kind}:${keySuffix}`,
      fileId: file.id,
      hunkIndex,
      cell: makeUnifiedCell(
        kind,
        oldLineNumber,
        newLineNumber,
        file.metadata[`${side}Lines`][lineIndex],
        highlighted?.[`${side}Lines`][lineIndex],
        theme,
        tabWidth,
        kind === "context" ? undefined : file.lineMoveKinds?.[`${side}Lines`][lineIndex],
        compactRunsForHighlightedLine(highlighted, side, lineIndex),
      ),
    });
  };

  for (const block of diffRowBlocks(file.metadata, visibleHunkIndexes, fullSource)) {
    if (block.kind === "gap") {
      rows.push(collapsedGapRow(file, block.gap, "unified:collapsed:"));
      continue;
    }

    const { hunkIndex } = block;
    if (block.kind === "hunk-header") {
      rows.push({
        type: "hunk-header",
        key: `${file.id}:unified:header:${hunkIndex}`,
        fileId: file.id,
        hunkIndex,
        text: formatHunkHeader(block.hunk),
      });
      continue;
    }

    const { deletionLineIndex, additionLineIndex, deletionLineNumber, additionLineNumber } = block;
    if (block.kind === "context") {
      for (let offset = 0; offset < block.additions; offset += 1) {
        pushLine(
          "context",
          "addition",
          hunkIndex,
          `${deletionLineIndex + offset}:${additionLineIndex + offset}`,
          deletionLineNumber + offset,
          additionLineNumber + offset,
          additionLineIndex + offset,
        );
      }
      continue;
    }

    for (let offset = 0; offset < block.deletions; offset += 1) {
      pushLine(
        "deletion",
        "deletion",
        hunkIndex,
        `${deletionLineIndex + offset}`,
        deletionLineNumber + offset,
        undefined,
        deletionLineIndex + offset,
      );
    }

    for (let offset = 0; offset < block.additions; offset += 1) {
      pushLine(
        "addition",
        "addition",
        hunkIndex,
        `${additionLineIndex + offset}`,
        undefined,
        additionLineNumber + offset,
        additionLineIndex + offset,
      );
    }
  }

  return rows;
}

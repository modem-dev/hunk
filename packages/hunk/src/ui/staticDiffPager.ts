/**
 * Non-interactive diff renderer for pipelines and captured pager hosts.
 *
 * Hunk's normal pager integration is a full-screen interactive TUI: Git pipes patch text on stdin,
 * and Hunk opens the controlling terminal for keyboard/mouse input. That works for `core.pager`,
 * but tools such as LazyGit invoke custom pagers inside their own diff panel and advertise a
 * constrained environment (notably `TERM=dumb`). Launching the TUI there either hangs, corrupts the
 * host panel with alternate-screen control sequences, or leaves no usable diff output.
 *
 * This module is the output adapter for those contexts and for ordinary commands whose stdout is
 * captured. It intentionally reuses Hunk's
 * normal parse/highlight/render planning stack (`loadAppBootstrap`, Pierre metadata,
 * `loadHighlightedDiff`, and Pierre row builders) and only serializes the resulting rows to ANSI
 * text. Keep it as a thin adapter: do not introduce a second diff parser or a parallel review model
 * here. If the static renderer cannot parse or render safely, callers fall back to the original patch
 * text so pager pipelines keep working.
 */
import { loadAppBootstrap } from "../core/changeset/loaders";
import { reviewEmptyDiffReason, type ReviewEmptyDiffReason } from "../core/review/document";
import { DEFAULT_TAB_WIDTH } from "../core/run/tabWidth";
import type { Changeset, DiffFile } from "../core/changeset/model";
import type { CommonOptions } from "../core/run/commandInputs";
import type { NamedCustomThemeConfig } from "../extension-api/types";
import {
  buildSplitRows,
  buildUnifiedRows,
  loadHighlightedDiff,
  type DiffRow,
  type RenderSpan,
  type SplitLineCell,
} from "./diff/diffRows";
import { resolveSplitPaneWidths, resolveSplitCellGeometry } from "./diff/codeColumns";
import {
  diffRailMarker,
  neutralRailColor,
  splitCellPalette,
  splitGutterText,
  splitLeftRailColor,
  splitRightRailColor,
  unifiedCellPalette,
  unifiedGutterText,
  unifiedRailColor,
} from "./diff/rowStyle";
import { sliceSpansWindow } from "./diff/styledSpanLayout";
import { sliceTextByWidth } from "./lib/text";
import {
  formatTerminalPath,
  sanitizeTerminalLine,
  sanitizeTerminalText,
} from "../lib/terminalText";
import { resolveTheme, withTransparentSurfaces, type AppTheme } from "./themes";
import {
  formatDiffLineMetadataHandshake,
  formatDiffLineMetadataRecord,
} from "../core/process/diffLineMetadata";

const DEFAULT_STATIC_WIDTH = 120;
const MIN_STATIC_WIDTH = 20;
const RESET = "\x1b[0m";

/** Convert a six-digit hex color into one ANSI truecolor code. */
function ansiColor(kind: "fg" | "bg", hex: string | undefined) {
  const normalized = hex?.replace(/^#/, "");
  if (!normalized || !/^[0-9a-f]{6}$/i.test(normalized)) {
    return "";
  }

  const red = Number.parseInt(normalized.slice(0, 2), 16);
  const green = Number.parseInt(normalized.slice(2, 4), 16);
  const blue = Number.parseInt(normalized.slice(4, 6), 16);
  return `\x1b[${kind === "fg" ? 38 : 48};2;${red};${green};${blue}m`;
}

/** Wrap one terminal text fragment in ANSI colors. */
function colorText(text: string, fg?: string, bg?: string) {
  const safeText = sanitizeTerminalLine(text);
  if (!safeText) {
    return "";
  }

  const prefix = `${ansiColor("fg", fg)}${ansiColor("bg", bg)}`;
  return prefix ? `${prefix}${safeText}${RESET}` : safeText;
}

/** Extend one row background to the host panel edge without assuming the panel width. */
function fillRemainingLine(bg: string) {
  const background = ansiColor("bg", bg);
  return background ? `${background}\x1b[K${RESET}` : "";
}

/** Serialize highlighted code spans into ANSI text, preserving a row background when present. */
function serializeSpans(spans: RenderSpan[], rowBg: string) {
  return spans.map((span) => colorText(span.text, span.fg, span.bg ?? rowBg)).join("");
}

/** Serialize one split pane, clipping for terminal hosts but preserving redirected source lines. */
function serializeSplitSpans(
  spans: RenderSpan[],
  rowBg: string,
  width: number,
  preserveFullLines: boolean,
) {
  const { spans: visible, usedWidth } = sliceSpansWindow(
    spans,
    0,
    preserveFullLines ? Number.MAX_SAFE_INTEGER : width,
  );
  let output = serializeSpans(visible, rowBg);

  if (usedWidth < width) {
    output += colorText(" ".repeat(width - usedWidth), undefined, rowBg);
  }

  return output;
}

const marker = diffRailMarker;

function renderHeaderLikeRow(text: string, fg: string, bg: string, theme: AppTheme) {
  return `${colorText(marker(), neutralRailColor(theme), bg)}${colorText(text.trimEnd(), fg, bg)}`;
}

function fixedWidthText(text: string, width: number) {
  const visible = sliceTextByWidth(text, 0, width);
  return `${visible.text}${" ".repeat(Math.max(0, width - visible.width))}`;
}

function staticUnifiedGutterText(
  cell: Extract<DiffRow, { type: "unified-line" }>["cell"],
  lineNumberWidth: number,
  showLineNumbers: boolean,
) {
  return unifiedGutterText(cell, lineNumberWidth, showLineNumbers).padEnd(
    showLineNumbers ? lineNumberWidth * 2 + 5 : 2,
  );
}

function staticSplitGutterText(
  cell: SplitLineCell,
  lineNumberWidth: number,
  showLineNumbers: boolean,
) {
  return splitGutterText(cell, lineNumberWidth, showLineNumbers).padEnd(
    showLineNumbers ? lineNumberWidth + 3 : 2,
  );
}

/** Render one non-interactive unified diff row as ANSI text. */
function renderStaticUnifiedRow(
  row: DiffRow,
  theme: AppTheme,
  lineNumberWidth: number,
  options: CommonOptions,
) {
  if (row.type === "collapsed") {
    return renderHeaderLikeRow(`··· ${row.text} ···`, theme.muted, theme.panelAlt, theme);
  }

  if (row.type === "hunk-header") {
    return options.hunkHeaders === false
      ? ""
      : renderHeaderLikeRow(row.text, theme.badgeNeutral, theme.panelAlt, theme);
  }

  if (row.type !== "unified-line") {
    return "";
  }

  const { cell } = row;
  const palette = unifiedCellPalette(cell.kind, theme, cell.moveKind, cell.modified);
  return `${colorText(marker(), unifiedRailColor(cell.kind, theme, true), theme.panel)}${colorText(
    staticUnifiedGutterText(cell, lineNumberWidth, options.lineNumbers !== false),
    palette.numberColor,
    palette.gutterBg,
  )}${serializeSpans(cell.spans, palette.contentBg)}${fillRemainingLine(palette.contentBg)}`;
}

function renderStaticSplitCell(
  cell: SplitLineCell,
  side: "left" | "right",
  width: number,
  theme: AppTheme,
  lineNumberWidth: number,
  options: CommonOptions,
  preserveFullLines: boolean,
) {
  const palette = splitCellPalette(cell.kind, theme, cell.moveKind, cell.modified);
  const { gutterWidth, contentWidth } = resolveSplitCellGeometry(
    width,
    lineNumberWidth,
    options.lineNumbers !== false,
    marker().length,
  );
  const railColor =
    side === "left"
      ? splitLeftRailColor(cell.kind, theme, true)
      : splitRightRailColor(cell.kind, theme, true);
  const gutterText = fixedWidthText(
    staticSplitGutterText(cell, lineNumberWidth, options.lineNumbers !== false),
    gutterWidth,
  );

  return `${colorText(marker(), railColor, theme.panel)}${colorText(
    gutterText,
    palette.numberColor,
    palette.gutterBg,
  )}${serializeSplitSpans(cell.spans, palette.contentBg, contentWidth, preserveFullLines)}`;
}

/**
 * Tags static rows with OSC 1717 records so a host like LazyGit can stage from Hunk's rendering.
 *
 * Each record goes at the start of the row or split column it describes. Rows that stand for no
 * patch line (collapsed gaps, revealed context, the blank half of a split add/delete) stay
 * untagged, which the host treats as non-actionable.
 */
class StaticRowMetadata {
  private readonly deletionNewLines = new Map<number, number>();

  constructor(private readonly file: DiffFile) {
    // A deletion sits at the new-file line that follows the context and additions above it in
    // its hunk, so consecutive deletions share one new line and differ only by old line (§5.3).
    for (const hunk of file.metadata.hunks) {
      let oldLine = hunk.deletionStart;
      let newLine = hunk.additionStart;

      for (const content of hunk.hunkContent) {
        if (content.type === "context") {
          oldLine += content.lines;
          newLine += content.lines;
          continue;
        }

        for (let offset = 0; offset < content.deletions; offset += 1) {
          this.deletionNewLines.set(oldLine + offset, newLine);
        }

        oldLine += content.deletions;
        newLine += content.additions;
      }
    }
  }

  /** Record for the file header row; it never carries a line number. */
  fileHeader() {
    return formatDiffLineMetadataRecord({ type: "f", path: this.file.path });
  }

  /** Record for a hunk header or unified content row. */
  row(row: DiffRow) {
    if (row.type === "hunk-header") {
      const hunk = this.file.metadata.hunks[row.hunkIndex];
      return hunk
        ? formatDiffLineMetadataRecord({
            type: "h",
            newLine: hunk.additionStart,
            path: this.file.path,
          })
        : "";
    }

    if (row.type !== "unified-line" || row.isExpansionRow) {
      return "";
    }

    const { cell } = row;
    if (cell.kind === "deletion") {
      return this.deletion(cell.oldLineNumber);
    }

    return formatDiffLineMetadataRecord({
      type: cell.kind === "addition" ? "a" : "c",
      newLine: cell.newLineNumber,
      path: this.file.path,
    });
  }

  /** Records for the two columns of a split row; a context line repeats the same record. */
  splitColumns(row: Extract<DiffRow, { type: "split-line" }>) {
    if (row.isExpansionRow) {
      return { left: "", right: "" };
    }

    const context = formatDiffLineMetadataRecord({
      type: "c",
      newLine: row.right.lineNumber,
      path: this.file.path,
    });
    const left =
      row.left.kind === "deletion"
        ? this.deletion(row.left.lineNumber)
        : row.left.kind === "context"
          ? context
          : "";
    const right =
      row.right.kind === "addition"
        ? formatDiffLineMetadataRecord({
            type: "a",
            newLine: row.right.lineNumber,
            path: this.file.path,
          })
        : row.right.kind === "context"
          ? context
          : "";

    return { left, right };
  }

  private deletion(oldLine: number | undefined) {
    const newLine = oldLine === undefined ? undefined : this.deletionNewLines.get(oldLine);
    return newLine === undefined
      ? ""
      : formatDiffLineMetadataRecord({ type: "d", newLine, oldLine, path: this.file.path });
  }
}

/** Render one non-interactive split diff row as ANSI text. */
function renderStaticSplitRow(
  row: DiffRow,
  theme: AppTheme,
  lineNumberWidth: number,
  options: CommonOptions,
  width: number,
  preserveFullLines: boolean,
  metadata: StaticRowMetadata | null,
) {
  if (row.type === "collapsed") {
    return renderHeaderLikeRow(`··· ${row.text} ···`, theme.muted, theme.panelAlt, theme);
  }

  if (row.type === "hunk-header") {
    return options.hunkHeaders === false
      ? ""
      : renderHeaderLikeRow(row.text, theme.badgeNeutral, theme.panelAlt, theme);
  }

  if (row.type !== "split-line") {
    return "";
  }

  const { leftWidth, rightWidth } = resolveSplitPaneWidths(width);
  const records = metadata?.splitColumns(row) ?? { left: "", right: "" };
  return `${records.left}${renderStaticSplitCell(
    row.left,
    "left",
    leftWidth,
    theme,
    lineNumberWidth,
    options,
    preserveFullLines,
  )}${records.right}${renderStaticSplitCell(
    row.right,
    "right",
    rightWidth,
    theme,
    lineNumberWidth,
    options,
    preserveFullLines,
  )}`;
}

function maxLineNumberWidth(file: DiffFile, rows: DiffRow[]) {
  let max = 1;
  for (const row of rows) {
    if (row.type === "unified-line") {
      max = Math.max(
        max,
        row.cell.oldLineNumber ? String(row.cell.oldLineNumber).length : 1,
        row.cell.newLineNumber ? String(row.cell.newLineNumber).length : 1,
      );
      continue;
    }

    if (row.type === "split-line") {
      max = Math.max(
        max,
        row.left.lineNumber ? String(row.left.lineNumber).length : 1,
        row.right.lineNumber ? String(row.right.lineNumber).length : 1,
      );
    }
  }

  return Math.max(max, String(file.metadata.additionLines.length).length);
}

/** Describe the file-level change without exposing raw patch transport headers. */
function fileStatusLabel(file: DiffFile) {
  if (file.isTooLarge) {
    return "skipped large file";
  }

  if (file.isBinary) {
    return "binary";
  }

  switch (file.metadata.type) {
    case "new":
      return file.isUntracked ? "untracked" : "new file";
    case "deleted":
      return "deleted";
    case "rename-pure":
      return "renamed";
    case "rename-changed":
      return "renamed modified";
    case "change":
    default:
      return file.metadata.prevMode && file.metadata.prevMode !== file.metadata.mode
        ? "mode changed"
        : "modified";
  }
}

/**
 * Static-pager wording for each shared reason a file renders no diff rows.
 *
 * Terser than the review stream's: a captured pager pane has one line to spend, so the
 * change-kind reasons collapse into one sentence. The reason itself is shared, so no
 * surface can decide a file is binary while another calls the same file a rename (A8).
 */
const STATIC_DIFF_MESSAGES: Record<ReviewEmptyDiffReason, string> = {
  "rename-only": "No textual changes.",
  binary: "Binary file.",
  "too-large": "Skipped because the file is too large to render.",
  unreadable: "Contents not shown because the file could not be read.",
  "new-file": "No textual changes.",
  "deleted-file": "No textual changes.",
  "no-hunks": "No textual changes.",
};

/** Explain one file with nothing to render, in static pager wording. */
function staticEmptyDiffMessage(file: DiffFile) {
  return STATIC_DIFF_MESSAGES[
    reviewEmptyDiffReason({
      changeKind: file.metadata.type,
      binary: Boolean(file.isBinary),
      tooLarge: Boolean(file.isTooLarge),
      statsTruncated: Boolean(file.statsTruncated),
    })
  ];
}

/** Use an arrow label for renamed files so static output keeps important path metadata. */
function fileDisplayPath(file: DiffFile) {
  const previousPath = file.previousPath ?? file.metadata.prevName;
  return previousPath && previousPath !== file.path
    ? `${formatTerminalPath(previousPath)} → ${formatTerminalPath(file.path)}`
    : formatTerminalPath(file.path);
}

function fileModeText(file: DiffFile) {
  if (
    file.metadata.prevMode &&
    file.metadata.mode &&
    file.metadata.prevMode !== file.metadata.mode
  ) {
    return ` ${file.metadata.prevMode}→${file.metadata.mode}`;
  }

  if ((file.metadata.type === "new" || file.metadata.type === "deleted") && file.metadata.mode) {
    return ` ${file.metadata.mode}`;
  }

  return "";
}

function resolveStaticLayout(options: CommonOptions) {
  // Static pager output has historically defaulted to unified rows even on wide terminals.
  // Honor only an explicit split request here so captured hosts avoid surprise layout changes.
  return options.mode === "split" ? "split" : "unified";
}

/** Format one parsed diff file for static pager hosts like LazyGit's diff panel. */
async function renderStaticFile(
  file: DiffFile,
  theme: AppTheme,
  options: CommonOptions,
  width: number,
  preserveFullLines: boolean,
  diffLineMetadata: boolean,
) {
  const metadata = diffLineMetadata ? new StaticRowMetadata(file) : null;
  const highlighted =
    file.isBinary || file.isTooLarge ? null : await loadHighlightedDiff(file, theme);
  const layout = resolveStaticLayout(options);
  const tabWidth = options.tabWidth ?? DEFAULT_TAB_WIDTH;
  const rows =
    layout === "split"
      ? buildSplitRows(file, highlighted, theme, tabWidth)
      : buildUnifiedRows(file, highlighted, theme, tabWidth);
  const lineNumberWidth = maxLineNumberWidth(file, rows);
  const stats = `${colorText(`+${file.stats.additions}${file.statsTruncated ? "+" : ""}`, theme.badgeAdded)} ${colorText(`-${file.stats.deletions}`, theme.badgeRemoved)}`;
  const status = colorText(`${fileStatusLabel(file)}${fileModeText(file)}`, theme.muted);
  const header = `${metadata?.fileHeader() ?? ""}${colorText(fileDisplayPath(file), theme.text)} ${status} ${stats}`;

  if (rows.length === 0) {
    return [header, colorText(`  ${staticEmptyDiffMessage(file)}`, theme.muted)].join("\n");
  }

  return [
    header,
    ...rows
      .map((row) => {
        const rendered =
          layout === "split"
            ? renderStaticSplitRow(
                row,
                theme,
                lineNumberWidth,
                options,
                width,
                preserveFullLines,
                metadata,
              )
            : renderStaticUnifiedRow(row, theme, lineNumberWidth, options);
        // Split content rows tag each column themselves; every other row is tagged at its start.
        return rendered && metadata && row.type !== "split-line"
          ? `${metadata.row(row)}${rendered}`
          : rendered;
      })
      .filter(Boolean),
  ].join("\n");
}

function fallbackMessage(error: unknown) {
  if (error instanceof Error && error.message) {
    return error.message;
  }

  return String(error || "unknown error");
}

export interface StaticDiffPagerDeps {
  customThemes?: readonly NamedCustomThemeConfig[];
  stderr?: Pick<NodeJS.WriteStream, "write">;
  terminalColumns?: number;
  color?: boolean;
  preserveFullLines?: boolean;
  /** Emit OSC 1717 diff line metadata; set only when the host negotiated it. */
  diffLineMetadata?: boolean;
}

// Piped hosts such as LazyGit can advertise the panel width without a TTY.
// Bound padding to the range of a terminal's unsigned 16-bit column count.
function staticWidthFromEnv() {
  const columns = process.env.COLUMNS;
  if (!columns || !/^\d+$/.test(columns)) return DEFAULT_STATIC_WIDTH;
  const width = Number(columns);
  return width > 0 && width <= 65_535 ? width : DEFAULT_STATIC_WIDTH;
}

function resolveStaticWidth(deps: StaticDiffPagerDeps) {
  return Math.max(
    MIN_STATIC_WIDTH,
    Math.floor(deps.terminalColumns ?? process.stdout.columns ?? staticWidthFromEnv()),
  );
}

function warnFallback(deps: StaticDiffPagerDeps, reason: string) {
  deps.stderr?.write(
    `hunk: static pager render failed; falling back to raw diff (${sanitizeTerminalLine(reason)}).\n`,
  );
}

/** Render one normalized changeset without taking over the terminal screen. */
export async function renderStaticDiff(
  changeset: Changeset,
  options: CommonOptions = {},
  deps: StaticDiffPagerDeps = {},
) {
  const resolvedTheme = resolveTheme(options.theme, null, deps.customThemes);
  const theme = options.transparentBackground
    ? withTransparentSurfaces(resolvedTheme)
    : resolvedTheme;
  const width = resolveStaticWidth(deps);
  const rendered = await Promise.all(
    changeset.files.map((file) =>
      renderStaticFile(
        file,
        theme,
        options,
        width,
        deps.preserveFullLines === true,
        deps.diffLineMetadata === true,
      ),
    ),
  );
  const output = rendered.length > 0 ? `${rendered.join("\n\n")}\n` : "";

  return deps.color === false ? sanitizeTerminalText(output) : output;
}

/** Render diff-like pager stdin as colored static output, falling back to the original patch on failure. */
export async function renderStaticDiffPager(
  text: string,
  options: CommonOptions = {},
  deps: StaticDiffPagerDeps = { stderr: process.stderr },
) {
  // The handshake is the first thing written, even when rendering falls back to the raw patch.
  const handshake = deps.diffLineMetadata ? formatDiffLineMetadataHandshake() : "";
  return handshake + (await renderStaticDiffPagerBody(text, options, deps));
}

async function renderStaticDiffPagerBody(
  text: string,
  options: CommonOptions,
  deps: StaticDiffPagerDeps,
) {
  try {
    const bootstrap = await loadAppBootstrap({
      kind: "patch",
      file: "-",
      text,
      options: {
        ...options,
        pager: true,
      },
    });
    if (bootstrap.changeset.files.length === 0) {
      warnFallback(deps, "no files rendered");
      return sanitizeTerminalText(text);
    }

    return await renderStaticDiff(bootstrap.changeset, options, deps);
  } catch (error) {
    warnFallback(deps, fallbackMessage(error));
    return sanitizeTerminalText(text);
  }
}

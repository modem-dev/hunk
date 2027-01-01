// Headless STML rendering for `hunk markup render`: markup in, terminal text
// out. Gives agents a preview loop — see what a note will look like at a
// given width before publishing it — without launching the TUI.

import type { AppTheme } from "../../themes";
import type { StmlPaintRun } from "./codeHighlight";
import { resolveStmlColor } from "./colors";
import { collectStmlCodeBlocks, layoutStml, type StmlLine, type StmlSpan } from "./layout";

export interface StmlTextRenderResult {
  /** One string per terminal row. */
  lines: string[];
  /** Parse/layout degradation notes, empty when the markup is clean. */
  errors: string[];
}

/**
 * Resolve how spans are painted and which code languages are unknown. The highlighter loads only
 * for markup that needs it, so every other preview keeps its short startup.
 */
async function resolveSpanPaint(lines: readonly StmlLine[], theme: AppTheme) {
  const blocks = collectStmlCodeBlocks(lines);
  if (blocks.length === 0) {
    return {
      paint: (span: StmlSpan): StmlPaintRun[] => [
        { text: span.text, fg: resolveStmlColor(span.fg, theme) },
      ],
      unknownLanguages: [],
    };
  }

  const { loadStmlCodeHighlights, paintStmlSpan, unknownStmlLanguages } =
    await import("./codeHighlight");
  const highlights = await loadStmlCodeHighlights(blocks, theme);
  return {
    paint: (span: StmlSpan) => paintStmlSpan(span, highlights, theme),
    unknownLanguages: unknownStmlLanguages(highlights),
  };
}

/**
 * Render lines to strings via one span formatter, right-trimming each row.
 *
 * Code languages are resolved even when the output has no color, so an agent previewing through
 * a pipe still learns that a `lang` value names no known language.
 */
async function renderLines(
  markup: string,
  width: number,
  theme: AppTheme,
  formatRun: (text: string, span: StmlSpan, fg: string | null) => string,
): Promise<StmlTextRenderResult> {
  const { lines, errors } = layoutStml(markup, width);
  const { paint, unknownLanguages } = await resolveSpanPaint(lines, theme);
  return {
    lines: lines.map((line) =>
      line.spans
        .flatMap((span) => paint(span).map((run) => formatRun(run.text, span, run.fg)))
        .join("")
        .replace(/\s+$/, ""),
    ),
    errors: [
      ...errors,
      ...unknownLanguages.map(
        (language) => `unknown <code> lang ${JSON.stringify(language)}; shown without highlighting`,
      ),
    ],
  };
}

/** Render markup to plain text rows at a given width. */
export function renderStmlToText(
  markup: string,
  width: number,
  theme: AppTheme,
): Promise<StmlTextRenderResult> {
  return renderLines(markup, width, theme, (text) => text);
}

function hexToRgb(color: string): [number, number, number] | null {
  const hex = color.startsWith("#") ? color.slice(1) : color;
  const full =
    hex.length === 3
      ? hex
          .split("")
          .map((c) => c + c)
          .join("")
      : hex;
  // Some syntax themes carry an alpha channel, which SGR colors cannot express.
  if (!/^[0-9a-fA-F]{6}(?:[0-9a-fA-F]{2})?$/.test(full)) {
    return null;
  }
  return [
    parseInt(full.slice(0, 2), 16),
    parseInt(full.slice(2, 4), 16),
    parseInt(full.slice(4, 6), 16),
  ];
}

/** Build the SGR prefix for one painted run of a span; empty when the run is plain. */
function runSgr(span: StmlSpan, fg: string | null, theme: AppTheme): string {
  const codes: string[] = [];
  if (span.bold) {
    codes.push("1");
  }
  if (span.dim) {
    codes.push("2");
  }
  if (span.italic) {
    codes.push("3");
  }
  if (span.underline) {
    codes.push("4");
  }
  if (span.strike) {
    codes.push("9");
  }
  const fgRgb = fg ? hexToRgb(fg) : null;
  if (fgRgb) {
    codes.push(`38;2;${fgRgb[0]};${fgRgb[1]};${fgRgb[2]}`);
  }
  const bg = resolveStmlColor(span.bg, theme);
  const bgRgb = bg ? hexToRgb(bg) : null;
  if (bgRgb) {
    codes.push(`48;2;${bgRgb[0]};${bgRgb[1]};${bgRgb[2]}`);
  }
  return codes.length > 0 ? `\x1b[${codes.join(";")}m` : "";
}

/** Render markup to ANSI-colored rows, resolving colors against a theme. */
export function renderStmlToAnsi(
  markup: string,
  width: number,
  theme: AppTheme,
): Promise<StmlTextRenderResult> {
  return renderLines(markup, width, theme, (text, span, fg) => {
    const sgr = runSgr(span, fg, theme);
    return sgr ? `${sgr}${text}\x1b[0m` : text;
  });
}

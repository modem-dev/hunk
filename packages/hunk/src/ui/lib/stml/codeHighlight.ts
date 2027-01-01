/**
 * Colors STML code blocks through the document highlighter the diff pane's source views use.
 *
 * Note markup is untrusted agent input, so one note highlights at most
 * `STML_MAX_HIGHLIGHTED_CODE_BLOCKS` blocks, one after another: a note full of snippets occupies
 * a single slot of the shared service, never the ones the diff itself needs. Every failure,
 * including a language Shiki does not know, leaves the block's laid-out text as it was.
 */
import { stmlCodeGrammar, type StmlCodeBlock } from "../../../core/review/stml";
import { validateFileViewSyntaxLineProjection } from "../../fileViews/syntaxPaint";
import {
  documentHighlightRunsForLine,
  loadDocumentHighlight,
  type DocumentHighlightInput,
  type DocumentHighlightResult,
} from "../../syntax/documentHighlightService";
import type { AppTheme } from "../../themes";
import { resolveStmlColor } from "./colors";
import type { StmlSpan } from "./layout";

/** Highlighting that has arrived so far, by the block a laid-out span refers to. */
export type StmlCodeHighlights = ReadonlyMap<StmlCodeBlock, DocumentHighlightResult>;

/** One stretch of a span in its concrete foreground; null means the default text color. */
export interface StmlPaintRun {
  text: string;
  fg: string | null;
}

/** Describe one block as a document for the shared highlighter. */
export function stmlCodeHighlightInput(
  block: StmlCodeBlock,
  theme: AppTheme,
): Omit<DocumentHighlightInput, "signal"> {
  return {
    language: stmlCodeGrammar(block) ?? "text",
    // The language is always explicit, so this name only labels the document.
    path: "note",
    text: block.lines.join("\n"),
    theme,
  };
}

/** Highlight blocks one at a time for a headless render that can wait for all of them. */
export async function loadStmlCodeHighlights(
  blocks: readonly StmlCodeBlock[],
  theme: AppTheme,
): Promise<StmlCodeHighlights> {
  const highlights = new Map<StmlCodeBlock, DocumentHighlightResult>();
  for (const block of blocks) {
    highlights.set(block, await loadDocumentHighlight(stmlCodeHighlightInput(block, theme)));
  }
  return highlights;
}

/** List the distinct languages the highlighter does not know, in reading order. */
export function unknownStmlLanguages(highlights: StmlCodeHighlights): string[] {
  const languages = new Set<string>();
  for (const [block, result] of highlights) {
    if (result.status === "fallback" && result.reason === "unsupported-language") {
      languages.add(block.language ?? "");
    }
  }
  return [...languages];
}

/**
 * Split one laid-out span into colored runs whose text joins back to exactly the span's text.
 *
 * Code without usable highlighting, and every other span, is a single run in the span's own color.
 */
export function paintStmlSpan(
  span: StmlSpan,
  highlights: StmlCodeHighlights,
  theme: AppTheme,
): StmlPaintRun[] {
  const base = resolveStmlColor(span.fg, theme);
  const plain = [{ text: span.text, fg: base }];
  const result = span.code && highlights.get(span.code.block);
  if (!span.code || !result) return plain;

  const line = validateFileViewSyntaxLineProjection(
    documentHighlightRunsForLine(result, span.code.line),
  );
  if (!line || line.length < span.text.length) return plain;

  // The span is the line clipped to the note's width, so runs past its end are dropped.
  return line.runs
    .filter((run) => run.start < span.text.length)
    .map((run) => ({ text: span.text.slice(run.start, run.end), fg: run.fg ?? base }));
}

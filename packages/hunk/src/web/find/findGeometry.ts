/**
 * Reads and moves what the stream drew, for the find bar: where a search starts, whether a match
 * is already on screen, and scrolling long code sideways to a match.
 *
 * The first match a reader wants is the first one from the top of what they see, so a search
 * starts at the first line on screen rather than at the selected hunk, which can begin far above
 * it. Vertical moves to a match off screen are the stream's own reveal; this module only decides
 * whether one is needed.
 */
import { drawnCharactersRect, indexDrawnLines, visibleCodeSpan } from "../stream/highlightGeometry";
import { rowIndexOf } from "../stream/hunkGeometry";
import { STREAM_HEADER_HEIGHT_PX, STREAM_ROW_HEIGHT_PX } from "../stream/FileSection";
import type { FindMatch, FindPosition } from "./findSession";

type Layout = "split" | "unified";

/** Room kept beside a match when code scrolls sideways to it, in CSS pixels. */
const SIDEWAYS_MARGIN_PX = 48;

/** The section one file is drawn in. */
function sectionOf(stream: HTMLElement, fileKey: string) {
  return stream.querySelector<HTMLElement>(`section[data-file-key="${CSS.escape(fileKey)}"]`);
}

/** The first of a column's lines, which are in order, ending below one viewport height. */
function firstLineBelow(lines: readonly Element[], y: number) {
  let low = 0;
  let high = lines.length - 1;
  let found: Element | undefined;
  while (low <= high) {
    const middle = (low + high) >> 1;
    if (lines[middle]!.getBoundingClientRect().bottom > y) {
      found = lines[middle];
      high = middle - 1;
    } else {
      low = middle + 1;
    }
  }
  return found;
}

/** The file and line at the top of what the reader sees, under the sticky file header. */
export function firstPositionOnScreen(stream: HTMLElement): FindPosition | undefined {
  const bounds = stream.getBoundingClientRect();
  const y = bounds.top + STREAM_HEADER_HEIGHT_PX + 1;
  const section = stream.ownerDocument
    .elementFromPoint(bounds.left + bounds.width / 2, y)
    ?.closest<HTMLElement>("section[data-file-key]");
  const fileKey = section?.dataset.fileKey;
  if (!section || !fileKey) return undefined;

  const root = section.querySelector("diffs-container")?.shadowRoot;
  const first = Array.from(root?.querySelectorAll("[data-code]") ?? [])
    .flatMap((column) => {
      const line = firstLineBelow(Array.from(column.querySelectorAll("[data-line]")), y);
      // Unchanged lines are numbered by their new side, so split view's old column defers to it.
      const deletions = column.hasAttribute("data-deletions");
      const type = line?.getAttribute("data-line-type") ?? "";
      return line && !(deletions && type.startsWith("context")) ? [line] : [];
    })
    .sort((a, b) => (rowIndexOf(a, "split") ?? 0) - (rowIndexOf(b, "split") ?? 0))[0];
  if (!first) {
    // A drawn file whose lines all end above has only its last border on screen; a file that has
    // not drawn, or is collapsed, starts at its first line.
    const drawn = root?.querySelector("[data-line]");
    return drawn ? { fileKey, line: { side: "new", line: Number.POSITIVE_INFINITY } } : { fileKey };
  }
  const old = (first.getAttribute("data-line-type") ?? "").includes("deletion");
  return {
    fileKey,
    line: { side: old ? "old" : "new", line: Number(first.getAttribute("data-line")) },
  };
}

/** The lines one match is drawn on; the first is the one its characters are read from. */
function drawnMatchLine(stream: HTMLElement, match: FindMatch, layout: Layout) {
  const { side, lineNumber } = match.target.line;
  const section = lineNumber === null ? null : sectionOf(stream, match.fileKey);
  if (!section || lineNumber === null) return undefined;
  const lines = indexDrawnLines(section, layout)?.(side, lineNumber) ?? [];
  // Of the two columns an unchanged line is drawn in, the new side's is last.
  return lines.at(-1);
}

/** Whether one match's line is drawn and fully in view between the file header and the end. */
export function isMatchOnScreen(stream: HTMLElement, match: FindMatch, layout: Layout) {
  const line = drawnMatchLine(stream, match, layout);
  const [start, end] = match.target.line.matchRange;
  const rect = line && drawnCharactersRect(line, start, end);
  if (!rect) return false;
  const bounds = stream.getBoundingClientRect();
  return (
    rect.top >= bounds.top + STREAM_HEADER_HEIGHT_PX &&
    rect.bottom <= bounds.bottom - STREAM_ROW_HEIGHT_PX
  );
}

/**
 * Scroll one file's code sideways so a match on a long line shows, if its column hides it.
 *
 * Returns false while the match's line has not drawn, so the caller can try again.
 */
export function showMatchSideways(stream: HTMLElement, match: FindMatch, layout: Layout) {
  const line = drawnMatchLine(stream, match, layout);
  if (!line) return false;
  const span = visibleCodeSpan(line);
  const [start, end] = match.target.line.matchRange;
  const rect = drawnCharactersRect(line, start, end);
  if (!span || !rect || (rect.left >= span.left && rect.right <= span.right)) return true;

  // A match wider than the column shows its start.
  const past = rect.right + SIDEWAYS_MARGIN_PX - span.right;
  const short = rect.left - SIDEWAYS_MARGIN_PX - span.left;
  const left = span.code.scrollLeft + (rect.left < span.left ? short : Math.min(past, short));
  // Both sides of a split scroll together, as the page's own sideways scrolling does.
  const columns = span.code.parentElement?.querySelectorAll<HTMLElement>("[data-code]") ?? [];
  for (const column of Array.from(columns)) column.scrollLeft = left;
  return true;
}

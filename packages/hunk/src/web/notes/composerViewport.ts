/**
 * Keeps a note composer where the reader is looking: which line `c` writes about, and how far to
 * scroll so the open composer shows.
 *
 * `c` prefers the selected hunk's default line, as every surface does. In a hunk taller than the
 * screen that line can be far off it, so the note goes to the hunk's drawn line nearest the
 * middle of the viewport instead, the same place the selection itself is read from. A composer
 * that still opens past an edge (below the last line on screen, or on a note out of view) is
 * scrolled just far enough to show. This module reads the stream's DOM and scrolls nothing.
 */
import type { ReviewFile, ReviewLineAddress } from "../../core/review/types";
import { STREAM_HEADER_HEIGHT_PX } from "../stream/FileSection";
import { reviewHunkRowRange, rowIndexOf } from "../stream/hunkGeometry";

/** Space left between a revealed composer and the edge it was behind. */
const COMPOSER_MARGIN_PX = 8;

/** A vertical extent in viewport coordinates. */
export interface VerticalExtent {
  top: number;
  bottom: number;
}

/** One drawn line a note could go on. */
export interface DrawnNoteLine extends VerticalExtent {
  address: ReviewLineAddress;
}

/** The part of the stream that shows code: below the sticky file header. */
function codeExtent(stream: HTMLElement): VerticalExtent {
  const bounds = stream.getBoundingClientRect();
  return { top: bounds.top + STREAM_HEADER_HEIGHT_PX, bottom: bounds.bottom };
}

/**
 * Choose the line a new note goes on: the default while it is wholly in view, else the line in
 * view nearest the middle, the new side winning a tie. Returns the default when none is in view.
 */
export function pickNoteLineInView(
  lines: readonly DrawnNoteLine[],
  fallback: ReviewLineAddress,
  view: VerticalExtent,
): ReviewLineAddress {
  const middle = (view.top + view.bottom) / 2;
  let best: { address: ReviewLineAddress; distance: number } | undefined;
  for (const { address, top, bottom } of lines) {
    if (top < view.top || bottom > view.bottom) continue;
    if (address.side === fallback.side && address.line === fallback.line) return fallback;
    const distance = Math.abs((top + bottom) / 2 - middle);
    const closer = !best || distance < best.distance;
    const newSideTie =
      best?.distance === distance && best.address.side === "old" && address.side === "new";
    if (closer || newSideTie) best = { address, distance };
  }
  return best?.address ?? fallback;
}

/** The line of one hunk a new note goes on, given what the stream has drawn of it. */
export function noteLineInView(
  stream: HTMLElement,
  file: ReviewFile,
  hunkIndex: number,
  layout: "split" | "unified",
  fallback: ReviewLineAddress,
): ReviewLineAddress {
  const rows = reviewHunkRowRange(file, hunkIndex, layout);
  const root = stream
    .querySelector(`section[data-file-key="${CSS.escape(file.key)}"]`)
    ?.querySelector("diffs-container")?.shadowRoot;
  if (!rows || !root) return fallback;

  const lines: DrawnNoteLine[] = [];
  for (const element of Array.from(root.querySelectorAll("[data-code] [data-line]"))) {
    const row = rowIndexOf(element, layout);
    // Expanded gap lines sit beside the hunk but are not its own.
    if (row === undefined || row < rows.start || row >= rows.end) continue;
    const old =
      layout === "split"
        ? element.closest("[data-code]")!.hasAttribute("data-deletions")
        : (element.getAttribute("data-line-type") ?? "").includes("deletion");
    const { top, bottom } = element.getBoundingClientRect();
    lines.push({
      address: { side: old ? "old" : "new", line: Number(element.getAttribute("data-line")) },
      top,
      bottom,
    });
  }
  return pickNoteLineInView(lines, fallback, codeExtent(stream));
}

/**
 * How far to scroll so one extent shows, or 0 when it already does. An extent taller than the
 * view shows its top.
 */
export function scrollToShow(extent: VerticalExtent, view: VerticalExtent) {
  const above = extent.top - COMPOSER_MARGIN_PX - view.top;
  if (extent.top < view.top) return above;
  const below = extent.bottom + COMPOSER_MARGIN_PX - view.bottom;
  return extent.bottom > view.bottom ? Math.min(below, above) : 0;
}

/** How far the stream must scroll for one open composer to show. */
export function composerScrollDistance(stream: HTMLElement, composer: HTMLElement) {
  return scrollToShow(composer.getBoundingClientRect(), codeExtent(stream));
}

/**
 * Measures where attention marks fall on the lines Pierre drew: an agent's highlights, and the
 * find bar's matches (`../find/`).
 *
 * A mark names a `[start, end)` character range on one line of one side
 * (`ReviewAgentHighlight`). Pierre has no decoration hook for character ranges, so the page
 * finds the drawn line by its number and side and asks the browser where those characters
 * are, through a DOM `Range` over the line's text, then paints boxes over them. Lines Pierre
 * did not draw (inside a collapsed gap) get no box until the gap opens, as in the terminal.
 *
 * A file can carry thousands of marks, so the drawn lines are indexed once per measurement
 * rather than looked up per mark. An unchanged line that split view draws in both columns is
 * one line and is marked in both, as in the terminal. Code scrolled sideways under the line
 * numbers or past its column's edge gets no box there.
 */
import { rowIndexOf } from "./hunkGeometry";
import type {
  ReviewAgentHighlightTone,
  ReviewAgentHighlight,
} from "../../session/reviewSharedState";

/** One painted box, relative to the top-left of the file's drawing. */
export interface ReviewHighlightBox {
  tone: ReviewAgentHighlightTone;
  side: "old" | "new";
  line: number;
  top: number;
  left: number;
  width: number;
  height: number;
}

/** The side one drawn content line belongs to, in either layout. */
function sideOfLine(element: Element, column: Element, layout: "split" | "unified") {
  if (layout === "split") {
    // A column that names neither side is the new side's, Pierre's order for one-sided files.
    return column.hasAttribute("data-deletions") ? "old" : "new";
  }
  // Unified rows number deletions by their old line and everything else by its new line.
  return (element.getAttribute("data-line-type") ?? "").includes("deletion") ? "old" : "new";
}

/** Finds the elements one source line is drawn in; empty when it is not drawn. */
export type DrawnLineLookup = (side: "old" | "new", line: number) => readonly Element[];

/** Index every line one mounted file drew, by side and number; absent until it has drawn. */
export function indexDrawnLines(
  host: HTMLElement,
  layout: "split" | "unified",
): DrawnLineLookup | undefined {
  const root = host.querySelector("diffs-container")?.shadowRoot;
  if (!root) return undefined;
  const byLine = new Map<string, Element>();
  const contextByRow = new Map<number, Element[]>();
  for (const element of Array.from(root.querySelectorAll("[data-line]"))) {
    const column = element.closest("[data-code]");
    if (!column) continue;
    const key = `${sideOfLine(element, column, layout)}:${element.getAttribute("data-line")}`;
    if (!byLine.has(key)) byLine.set(key, element);
    if (layout !== "split" || !isContextLine(element)) continue;
    const row = rowIndexOf(element, layout);
    if (row !== undefined) contextByRow.set(row, [...(contextByRow.get(row) ?? []), element]);
  }

  return (side, line) => {
    const element = byLine.get(`${side}:${line}`);
    if (!element) return [];
    const row = isContextLine(element) ? rowIndexOf(element, layout) : undefined;
    return (row === undefined ? undefined : contextByRow.get(row)) ?? [element];
  };
}

/** Whether Pierre drew one line as unchanged. */
function isContextLine(element: Element) {
  return (element.getAttribute("data-line-type") ?? "").startsWith("context");
}

/**
 * The horizontal extent of the code one line's column shows, in viewport coordinates, or
 * nothing when the column does not scroll sideways and so hides no code.
 */
export function visibleCodeSpan(line: Element) {
  const code = line.closest<HTMLElement>("[data-code]");
  if (!code || code.scrollWidth <= code.clientWidth) return undefined;
  const { left } = code.getBoundingClientRect();
  // The line numbers stay put over the code scrolling under them.
  const gutter = code.querySelector("[data-gutter]")?.getBoundingClientRect().width ?? 0;
  return { code, left: left + gutter, right: left + code.clientWidth };
}

/** Text nodes under one element, in order. */
function textNodes(element: Element) {
  const nodes: Text[] = [];
  const walker = element.ownerDocument.createTreeWalker(element, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) nodes.push(node as Text);
  return nodes;
}

/** The DOM position of one character offset within a line's text nodes. */
function positionAt(nodes: readonly Text[], offset: number) {
  let remaining = offset;
  for (const node of nodes) {
    const length = node.data.length;
    if (remaining <= length) return { node, offset: remaining };
    remaining -= length;
  }
  const last = nodes[nodes.length - 1];
  return last ? { node: last, offset: last.data.length } : undefined;
}

/** Point a range at one character span of a drawn line; returns whether the line has text. */
function selectCharacters(range: Range, nodes: readonly Text[], start: number, end: number) {
  const from = positionAt(nodes, start);
  const to = positionAt(nodes, end);
  if (!from || !to) return false;
  range.setStart(from.node, from.offset);
  range.setEnd(to.node, to.offset);
  return true;
}

/** Where one character span of a drawn line is, in viewport coordinates, however scrolled. */
export function drawnCharactersRect(line: Element, start: number, end: number) {
  const range = line.ownerDocument.createRange();
  if (!selectCharacters(range, textNodes(line), start, end)) return undefined;
  return range.getBoundingClientRect();
}

/** A box's edges in viewport coordinates. */
interface Edges {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

/**
 * Join a range's rectangles into one box per visual row. The browser reports one per syntax
 * token, and some twice (the token's element and its text), which would stack translucent paint
 * and draw an outline around every token.
 */
export function joinRowRects(rects: Iterable<Edges>): Edges[] {
  const rows: Edges[] = [];
  for (const { left, right, top, bottom } of rects) {
    if (right <= left) continue;
    // Fragments of a row may differ in height by a fallback font; rows never share a middle.
    const middle = (top + bottom) / 2;
    const row = rows.find((candidate) => candidate.top < middle && middle < candidate.bottom);
    if (!row) {
      rows.push({ left, right, top, bottom });
      continue;
    }
    row.left = Math.min(row.left, left);
    row.right = Math.max(row.right, right);
    row.top = Math.min(row.top, top);
    row.bottom = Math.max(row.bottom, bottom);
  }
  return rows;
}

/** Measure every mark that lands on a drawn line of one mounted file. */
export function measureAgentHighlights(
  host: HTMLElement,
  highlights: readonly ReviewAgentHighlight[],
  layout: "split" | "unified",
): ReviewHighlightBox[] {
  if (highlights.length === 0) return [];
  const drawn = indexDrawnLines(host, layout);
  if (!drawn) return [];
  const origin = host.getBoundingClientRect();
  const boxes: ReviewHighlightBox[] = [];
  // One range for every mark: the browser updates each live range on every later DOM change, so
  // a range per mark would make redrawing thousands of boxes take seconds.
  const range = host.ownerDocument.createRange();
  // Several marks often share a line, and every line of a column shares its visible extent.
  const nodesByLine = new Map<Element, Text[]>();
  const spanByColumn = new Map<Element | null, ReturnType<typeof visibleCodeSpan>>();
  for (const mark of highlights) {
    for (const line of drawn(mark.side, mark.line)) {
      let nodes = nodesByLine.get(line);
      if (!nodes) nodesByLine.set(line, (nodes = textNodes(line)));
      const column = line.closest("[data-code]");
      if (!spanByColumn.has(column)) spanByColumn.set(column, visibleCodeSpan(line));
      const span = spanByColumn.get(column);
      if (!selectCharacters(range, nodes, mark.start, mark.end)) continue;
      for (const rect of joinRowRects(Array.from(range.getClientRects()))) {
        const left = span ? Math.max(rect.left, span.left) : rect.left;
        const right = span ? Math.min(rect.right, span.right) : rect.right;
        if (right <= left) continue;
        boxes.push({
          tone: mark.tone,
          side: mark.side,
          line: mark.line,
          top: rect.top - origin.top,
          left: left - origin.left,
          width: right - left,
          height: rect.bottom - rect.top,
        });
      }
    }
  }
  return boxes;
}

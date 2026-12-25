import { PersistentTerminal, type TerminalData } from "ghostty-opentui";
import {
  CORPUS_CASES,
  corpusGlyphs,
  MULTI_SCALAR_GLYPHS,
  type CorpusCase,
  type CorpusSide,
} from "./corpus";

/** One occupied position of the final terminal screen. */
export interface GridCell {
  text: string;
  column: number;
  width: number;
}

/**
 * One disagreement between a screen and the corpus.
 *
 * `failure` means the reader sees wrong content or a broken layout: text lost, altered, or
 * duplicated, a cluster cut in two, or a separator out of line. `difference` means the content is
 * intact but sits in other columns than declared, as tools and terminals may legitimately choose.
 */
export interface CorpusFinding {
  caseId: string;
  severity: "failure" | "difference";
  kind: "text" | "cluster" | "separator" | "path" | "column";
  detail: string;
}

/** Terminals cluster graphemes only while mode 2027 is on; Hunk and other TUIs switch it on. */
const GRAPHEME_MODE = "\x1b[?2027h";
const segmenter = new Intl.Segmenter("en", { granularity: "grapheme" });
const glyphWidths = new Map<string, number>();

/** Ask the terminal emulator, not a width table, how far one glyph moves the cursor. */
function terminalGlyphWidth(text: string) {
  let width = glyphWidths.get(text);
  if (width === undefined) {
    const terminal = new PersistentTerminal({ cols: 20, rows: 2 });
    terminal.feed(`${GRAPHEME_MODE}${text}`);
    width = terminal.getCursor()[0];
    terminal.destroy();
    glyphWidths.set(text, width);
  }
  return width;
}

/** Expand every emulator row into cells, verifying each styled span against its reported width. */
export function gridCells(data: TerminalData): GridCell[][] {
  return data.lines.map((line) => {
    const cells: GridCell[] = [];
    let column = 0;
    for (const span of line.spans) {
      const end = column + span.width;
      for (const { segment } of segmenter.segment(span.text)) {
        const width = terminalGlyphWidth(segment);
        cells.push({ text: segment, column, width });
        column += width;
      }
      if (column !== end) {
        throw new Error(`Cannot place ${JSON.stringify(span.text)} in ${span.width} cells.`);
      }
    }
    return cells;
  });
}

/** Draw the output of a non-interactive tool on a terminal wide enough that nothing wraps. */
export function drawOutput(output: string, cols: number) {
  const rows = output.split("\n").length + 1;
  const terminal = new PersistentTerminal({ cols, rows });
  try {
    terminal.feed(GRAPHEME_MODE + output.replace(/\r?\n/g, "\r\n"));
    return gridCells(terminal.getJson());
  } finally {
    terminal.destroy();
  }
}

/** Join cells into text without blanks, because padding and tab expansion are layout choices. */
export function visibleText(cells: GridCell[]) {
  return cells
    .map(({ text }) => text)
    .join("")
    .replace(/\s/g, "");
}

export interface TagPosition {
  row: number;
  /** Index into the row's cells, which differs from the column once a glyph is not one cell. */
  index: number;
  column: number;
}

/** Find every `[id]` on the screen in reading order. */
export function findTags(rows: GridCell[][], id: string): TagPosition[] {
  const tag = [...`[${id}]`];
  return rows.flatMap((cells, row) =>
    cells.flatMap(({ column }, index) =>
      tag.every((character, offset) => cells[index + offset]?.text === character)
        ? [{ row, index, column }]
        : [],
    ),
  );
}

/** Report where glyphs of a fully visible line sit relative to its tag, against the corpus. */
export function columnDifferences(
  corpusCase: CorpusCase,
  side: CorpusSide,
  cells: GridCell[],
): CorpusFinding[] {
  const text = corpusCase[side];
  const glyphs = corpusGlyphs(text.slice(text.indexOf("[")));
  let expected = cells[0]?.column ?? 0;
  let index = 0;
  for (const glyph of glyphs) {
    // Tab stops belong to the tool, so columns after a tab have no declared position.
    if (glyph.text === "\t") break;
    const cell = cells[index++];
    if (cell?.column !== expected || cell.width !== glyph.width) {
      const actual = cell ? `column ${cell.column}, ${cell.width} cells` : "nothing";
      return [
        {
          caseId: corpusCase.id,
          severity: "difference",
          kind: "column",
          detail: `${side}: ${JSON.stringify(glyph.text)} declared at column ${expected}, ${glyph.width} cells; drawn at ${actual}`,
        },
      ];
    }
    expected += glyph.width;
  }
  return [];
}

/** Find clusters whose scalars are separated by control sequences in a tool's raw output. */
export function interruptedClusters(output: string): CorpusFinding[] {
  const control = "(?:\\x1b\\[[0-9;:?]*[A-Za-z])";
  return MULTI_SCALAR_GLYPHS.flatMap((cluster) => {
    const interrupted = [...cluster]
      .map((scalar) => `\\u{${scalar.codePointAt(0)!.toString(16)}}`)
      .join(`${control}*`);
    const match = [...output.matchAll(new RegExp(interrupted, "gu"))].find(([text]) =>
      text.includes("\x1b"),
    );
    if (!match) return [];
    // Attribute the break to the last tag written before it; paths and headers have none.
    const caseId = output
      .slice(0, match.index)
      .replace(new RegExp(control, "g"), "")
      .match(/.*\[([a-z][\w-]*)\]/s)?.[1];
    return [
      {
        caseId: caseId ?? "",
        severity: "failure" as const,
        kind: "cluster" as const,
        detail: `control sequence inside ${JSON.stringify(cluster)}: ${JSON.stringify(match[0])}`,
      },
    ];
  });
}

/**
 * Check a tool that prints whole, unwrapped lines, one side per row.
 *
 * Text before the tag is the tool's own gutter, so only a combining mark that must have landed
 * there is checked.
 */
export function checkPrintedCorpus(rows: GridCell[][]): CorpusFinding[] {
  return CORPUS_CASES.flatMap((corpusCase) => {
    const printed = findTags(rows, corpusCase.id).map(({ row, index }) => ({
      cells: rows[row]!.slice(index),
      gutter: rows[row]![index - 1]?.text ?? "",
    }));
    return (["before", "after"] as const).flatMap((side): CorpusFinding[] => {
      const text = corpusCase[side];
      const mark = text.slice(0, text.indexOf("["));
      const expected = text.slice(mark.length).replace(/\s/g, "");
      const line = printed.find(
        ({ cells, gutter }) => visibleText(cells) === expected && gutter.endsWith(mark),
      );
      if (line) return columnDifferences(corpusCase, side, line.cells);
      const seen = printed.map(({ cells }) => visibleText(cells).slice(0, 80));
      return [
        {
          caseId: corpusCase.id,
          severity: "failure",
          kind: "text",
          detail: `${side}: no row shows ${JSON.stringify(expected.slice(0, 80))}; saw ${JSON.stringify(seen)}`,
        },
      ];
    });
  });
}

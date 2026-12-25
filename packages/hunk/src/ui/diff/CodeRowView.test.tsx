import { describe, expect, test } from "bun:test";
import { testRender } from "@opentui/react/test-utils";
import { Children, act, isValidElement, type ReactNode } from "react";
import { capturedTestColorToHex } from "../../../../../test/helpers/test-color-helpers";
import { resolveTheme } from "../themes";
import { CodeRowView, type CodeRowViewProps } from "./CodeRowView";
import { planCodeRowLayout } from "./codeRowLayout";
import type { PlannedCodeReviewRow } from "./reviewRenderPlan";
import {
  cursorGutterMarker,
  cursorLineHighlightBg,
  selectionHighlightBg,
  unifiedCellPalette,
  unifiedRailColor,
} from "./rowStyle";

/** Return the normalized background painted behind matching captured text. */
function backgroundForText(
  capture: ReturnType<Awaited<ReturnType<typeof testRender>>["captureSpans"]>,
  text: string,
) {
  const span = capture.lines
    .flatMap((line) => line.spans)
    .find((candidate) => candidate.text.includes(text));
  return capturedTestColorToHex(span?.bg)?.toLowerCase();
}

/** Return the normalized foreground of the first captured span carrying text. */
function foregroundForText(
  capture: ReturnType<Awaited<ReturnType<typeof testRender>>["captureSpans"]>,
  text: string,
) {
  const span = capture.lines
    .flatMap((line) => line.spans)
    .find((candidate) => candidate.text.includes(text));
  return capturedTestColorToHex(span?.fg)?.toLowerCase();
}

test("CodeRowView limits character selections to source text instead of cell chrome", async () => {
  const theme = resolveTheme("github-dark-default", null);
  const plannedRow: PlannedCodeReviewRow = {
    kind: "diff-row",
    key: "diff-row:character-range",
    stableKey: "line:0:new:1",
    fileId: "paint",
    hunkIndex: 0,
    row: {
      type: "unified-line",
      key: "character-range",
      fileId: "paint",
      hunkIndex: 0,
      cell: {
        kind: "addition",
        sign: "+",
        newLineNumber: 1,
        spans: [{ text: "selected" }],
      },
    },
  };
  const setup = await testRender(
    <CodeRowView
      plannedRow={plannedRow}
      width={16}
      lineNumberDigits={1}
      showLineNumbers={false}
      wrapLines={false}
      codeHorizontalOffset={0}
      theme={theme}
      selected={false}
      copySelectedRowRange={{ startCol: 5, endCol: 7 }}
    />,
    { width: 20, height: 2 },
  );

  try {
    await act(async () => {
      await setup.renderOnce();
    });
    const spans = setup.captureSpans();
    const palette = unifiedCellPalette("addition", theme);

    expect(backgroundForText(spans, "lec")).toBe(
      selectionHighlightBg(palette.contentBg, theme).toLowerCase(),
    );
    expect(backgroundForText(spans, "se")).toBe(palette.contentBg.toLowerCase());
    expect(backgroundForText(spans, "+ ")).toBe(palette.gutterBg.toLowerCase());
    expect(backgroundForText(spans, "▌")).toBe(theme.panel.toLowerCase());
    expect(foregroundForText(spans, "+ ")).toBe(palette.numberColor.toLowerCase());
    expect(foregroundForText(spans, "▌")).toBe(
      unifiedRailColor("addition", theme, false).toLowerCase(),
    );
  } finally {
    await act(async () => {
      setup.renderer.destroy();
    });
  }
});

test("CodeRowView mounts ordinary wrapped split lines under one hover target", async () => {
  const theme = resolveTheme("github-dark-default", null);
  const hoveredRows: string[] = [];
  const plannedRow: PlannedCodeReviewRow = {
    kind: "diff-row",
    key: "diff-row:wrapped-fast-path",
    stableKey: "line:0:new:1",
    fileId: "paint",
    hunkIndex: 0,
    row: {
      type: "split-line",
      key: "wrapped-fast-path",
      fileId: "paint",
      hunkIndex: 0,
      left: {
        kind: "deletion",
        sign: "-",
        lineNumber: 1,
        spans: [{ text: "abcdefghijklmnopqrstuvwxyz0123456789" }],
      },
      right: {
        kind: "addition",
        sign: "+",
        lineNumber: 1,
        spans: [{ text: "abcdefghijklmnopqrstuvwxyz0123456789" }],
      },
    },
  };

  const rendered = CodeRowView({
    plannedRow,
    width: 20,
    lineNumberDigits: 1,
    showLineNumbers: false,
    wrapLines: true,
    codeHorizontalOffset: 0,
    theme,
    selected: false,
    onHoverRow: (rowKey) => hoveredRows.push(rowKey),
    onStartUserNoteAtHunk: () => {},
  });
  if (
    !isValidElement<{
      children?: ReactNode;
      onMouseMove?: () => void;
    }>(rendered)
  ) {
    throw new Error("Expected CodeRowView to return a wrapped row element");
  }
  const visualLines = Children.toArray(rendered.props.children);

  expect(visualLines.length).toBeGreaterThan(1);
  expect(
    visualLines.every(
      (line) =>
        isValidElement<{ onMouseMove?: () => void }>(line) &&
        line.type === "text" &&
        line.props.onMouseMove === undefined,
    ),
  ).toBe(true);
  const setup = await testRender(rendered, { width: 20, height: 6 });
  try {
    await act(async () => {
      await setup.renderOnce();
      // Exercise a continuation line rather than invoking the parent's prop directly.
      await setup.mockMouse.moveTo(5, 2);
    });
    expect(hoveredRows).toEqual(["wrapped-fast-path"]);
  } finally {
    await act(async () => setup.renderer.destroy());
  }
});

test("CodeRowView paints wrapped selection boundaries per visual line", async () => {
  const theme = resolveTheme("github-dark-default", null);
  const plannedRow: PlannedCodeReviewRow = {
    kind: "diff-row",
    key: "diff-row:wrapped-selection",
    stableKey: "line:0:new:1",
    fileId: "paint",
    hunkIndex: 0,
    row: {
      type: "unified-line",
      key: "wrapped-selection",
      fileId: "paint",
      hunkIndex: 0,
      cell: {
        kind: "addition",
        sign: "+",
        newLineNumber: 1,
        spans: [{ text: "abcdefghijklmnopqrstuvwx" }],
      },
    },
  };
  const width = 12;
  const layout = planCodeRowLayout(plannedRow, {
    width,
    lineNumberDigits: 1,
    showLineNumbers: false,
    wrapLines: true,
  });
  if (!layout || layout.kind !== "unified") throw new Error("Expected unified layout");
  const contentStart = layout.cell.prefixWidth + layout.cell.gutterWidth;
  const setup = await testRender(
    <CodeRowView
      plannedRow={plannedRow}
      width={width}
      lineNumberDigits={1}
      showLineNumbers={false}
      wrapLines
      codeHorizontalOffset={0}
      theme={theme}
      selected={false}
      copySelectedRowRange={{
        startCol: contentStart + 2,
        endCol: width - 1,
        visualLineRanges: [
          { startCol: contentStart + 2, endCol: width - 1 },
          { startCol: 0, endCol: width - 1 },
          { startCol: 0, endCol: contentStart + 1 },
        ],
      }}
    />,
    { width, height: 4 },
  );

  try {
    await act(async () => {
      await setup.renderOnce();
    });
    const lines = setup.captureSpans().lines;
    const selectedBg = selectionHighlightBg(
      unifiedCellPalette("addition", theme).contentBg,
      theme,
    ).toLowerCase();
    const backgroundInLine = (line: (typeof lines)[number], text: string) =>
      capturedTestColorToHex(
        line.spans.find((span) => span.text.includes(text))?.bg,
      )?.toLowerCase();

    expect(backgroundInLine(lines[0]!, "ab")).toBe(
      unifiedCellPalette("addition", theme).contentBg.toLowerCase(),
    );
    expect(backgroundInLine(lines[0]!, "c")).toBe(selectedBg);
    expect(backgroundInLine(lines[1]!, "j")).toBe(selectedBg);
    expect(backgroundInLine(lines[2]!, "s")).toBe(selectedBg);
    expect(backgroundInLine(lines[2]!, "u")).toBe(
      unifiedCellPalette("addition", theme).contentBg.toLowerCase(),
    );
  } finally {
    await act(async () => setup.renderer.destroy());
  }
});

test("CodeRowView gives copy selection precedence over cursor paint", async () => {
  const theme = resolveTheme("github-dark-default", null);
  const plannedRow: PlannedCodeReviewRow = {
    kind: "diff-row",
    key: "diff-row:precedence",
    stableKey: "line:0:new:1",
    fileId: "paint",
    hunkIndex: 0,
    row: {
      type: "unified-line",
      key: "precedence",
      fileId: "paint",
      hunkIndex: 0,
      cell: {
        kind: "addition",
        sign: "+",
        newLineNumber: 1,
        spans: [{ text: "selected" }],
      },
    },
  };
  const setup = await testRender(
    <CodeRowView
      plannedRow={plannedRow}
      width={16}
      lineNumberDigits={1}
      showLineNumbers={false}
      wrapLines={false}
      codeHorizontalOffset={0}
      theme={theme}
      selected={false}
      copySelectedRowRange={{ startCol: 0, endCol: Number.MAX_SAFE_INTEGER }}
      cursorHighlight={{ stableKey: plannedRow.stableKey, side: "new", style: "row" }}
    />,
    { width: 20, height: 2 },
  );

  try {
    await act(async () => {
      await setup.renderOnce();
    });
    const background = backgroundForText(setup.captureSpans(), "selected");
    const baseBackground = unifiedCellPalette("addition", theme).contentBg;

    expect(background).toBe(selectionHighlightBg(baseBackground, theme).toLowerCase());
    expect(background).not.toBe(cursorLineHighlightBg(baseBackground, theme).toLowerCase());
  } finally {
    await act(async () => {
      setup.renderer.destroy();
    });
  }
});

test("CodeRowView overlays the nowrap add-note badge instead of shifting the note guide", async () => {
  const theme = resolveTheme("github-dark-default", null);
  const plannedRow: PlannedCodeReviewRow = {
    kind: "diff-row",
    key: "diff-row:note-guide-hover",
    stableKey: "line:0:new:1",
    fileId: "paint",
    hunkIndex: 0,
    anchorId: "note-guide",
    noteGuideSide: "new",
    row: {
      type: "unified-line",
      key: "note-guide-hover",
      fileId: "paint",
      hunkIndex: 0,
      cell: {
        kind: "addition",
        sign: "+",
        newLineNumber: 1,
        spans: [{ text: "selected" }],
      },
    },
  };
  const setup = await testRender(
    <CodeRowView
      plannedRow={plannedRow}
      width={16}
      lineNumberDigits={1}
      showLineNumbers={false}
      wrapLines={false}
      codeHorizontalOffset={0}
      theme={theme}
      selected={false}
      showAddNoteBadge
      onStartUserNoteAtHunk={() => {}}
    />,
    { width: 17, height: 2 },
  );

  try {
    await act(async () => {
      await setup.renderOnce();
    });
    const line = setup.captureCharFrame().split("\n")[0] ?? "";

    expect(line.slice(0, 16)).toEndWith("[+]");
    expect(line.slice(0, 16)).not.toContain("│[+]");
    expect(line[16]).toBe("│");
  } finally {
    await act(async () => {
      setup.renderer.destroy();
    });
  }
});

describe("gutter cursor style", () => {
  const theme = resolveTheme("github-dark-default", null);
  const spans = [{ text: "abcdefghijklmnopqrstuvwxyz0123456789" }];
  const planned = {
    kind: "diff-row",
    key: "diff-row:gutter",
    stableKey: "line:0:new:1",
    fileId: "paint",
    hunkIndex: 0,
  } as const;
  const unifiedRow: PlannedCodeReviewRow = {
    ...planned,
    row: {
      type: "unified-line",
      key: "gutter",
      fileId: "paint",
      hunkIndex: 0,
      cell: { kind: "addition", sign: "+", newLineNumber: 1, spans },
    },
  };

  /** Build one split row whose halves are either a change pair or the same context line. */
  function createTestSplitRow(kind: "change" | "context"): PlannedCodeReviewRow {
    return {
      ...planned,
      row: {
        type: "split-line",
        key: "gutter",
        fileId: "paint",
        hunkIndex: 0,
        left:
          kind === "change"
            ? { kind: "deletion", sign: "-", lineNumber: 1, spans }
            : { kind: "context", sign: " ", lineNumber: 1, spans },
        right:
          kind === "change"
            ? { kind: "addition", sign: "+", lineNumber: 1, spans }
            : { kind: "context", sign: " ", lineNumber: 1, spans },
      },
    };
  }

  /** Render one row and flatten it into one text/foreground/background entry per character. */
  async function paintedCells(
    props: Partial<CodeRowViewProps> & { plannedRow: typeof unifiedRow },
  ) {
    const setup = await testRender(
      <CodeRowView
        width={40}
        lineNumberDigits={1}
        showLineNumbers
        wrapLines={false}
        codeHorizontalOffset={0}
        theme={theme}
        selected
        {...props}
      />,
      { width: 40, height: 4 },
    );
    try {
      await act(async () => {
        await setup.renderOnce();
      });
      return setup.captureSpans().lines.map((line) =>
        line.spans.flatMap((span) =>
          [...span.text].map((text) => ({
            text,
            fg: capturedTestColorToHex(span.fg)?.toLowerCase(),
            bg: capturedTestColorToHex(span.bg)?.toLowerCase(),
          })),
        ),
      );
    } finally {
      await act(async () => setup.renderer.destroy());
    }
  }

  const split = { change: createTestSplitRow("change"), context: createTestSplitRow("context") };
  const cases: Array<{
    name: string;
    plannedRow: PlannedCodeReviewRow;
    side: "old" | "new";
    options?: Partial<CodeRowViewProps>;
    markers: Array<[line: number, column: number]>;
  }> = [
    { name: "unified", plannedRow: unifiedRow, side: "new", markers: [[0, 0]] },
    {
      name: "unified without line numbers",
      plannedRow: unifiedRow,
      side: "new",
      options: { showLineNumbers: false },
      markers: [[0, 0]],
    },
    {
      name: "every line of a wrapped unified row",
      plannedRow: unifiedRow,
      side: "new",
      options: { wrapLines: true, width: 24 },
      markers: [
        [0, 0],
        [1, 0],
        [2, 0],
      ],
    },
    { name: "split old side", plannedRow: split.change, side: "old", markers: [[0, 0]] },
    { name: "split new side", plannedRow: split.change, side: "new", markers: [[0, 20]] },
    {
      name: "both halves of split context",
      plannedRow: split.context,
      side: "new",
      markers: [
        [0, 0],
        [0, 20],
      ],
    },
    {
      name: "every line of a wrapped split side",
      plannedRow: split.change,
      side: "new",
      options: { wrapLines: true, showLineNumbers: false },
      markers: [
        [0, 20],
        [1, 20],
        [2, 20],
      ],
    },
    {
      name: "a copy-selected row",
      plannedRow: unifiedRow,
      side: "new",
      options: { copySelectedRowRange: { startCol: 5, endCol: 9 } },
      markers: [[0, 0]],
    },
  ];

  test.each(cases)(
    "replaces only the rail cell: $name",
    async ({ plannedRow, side, options, markers }) => {
      const unmarked = await paintedCells({ plannedRow, ...options });
      const marked = await paintedCells({
        plannedRow,
        ...options,
        cursorHighlight: { stableKey: plannedRow.stableKey, side, style: "gutter" },
      });

      const expected = unmarked.map((line) => [...line]);
      for (const [line, column] of markers) {
        expect(unmarked[line]![column]!.text).toBe("▌");
        expected[line]![column] = {
          ...unmarked[line]![column]!,
          text: cursorGutterMarker(),
          fg: theme.accent.toLowerCase(),
        };
      }
      expect(marked).toEqual(expected);
    },
  );
});

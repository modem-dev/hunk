import { describe, expect, mock, spyOn, test } from "bun:test";
import {
  CliRenderEvents,
  MouseButton,
  type Renderable,
  type ScrollBoxRenderable,
  TextRenderable,
} from "@opentui/core";
import { MouseButtons } from "@opentui/core/testing";
import { useKeyboard } from "@opentui/react";
import { testRender } from "@opentui/react/test-utils";
import { act, createRef, useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import type { MenuId } from "./chrome/menu";
import type { AppBootstrap } from "../../core/bootstrap";
import type { DiffFile } from "../../core/changeset/model";
import { createTestVcsAppBootstrap } from "../../../../../test/helpers/app-bootstrap";
import { capturedTestColorToHex } from "../../../../../test/helpers/test-color-helpers";
import {
  createTestDiffFile as buildTestDiffFile,
  createTestSourceFetcher,
  lines,
} from "../../../../../test/helpers/diff-helpers";
import { createVisibleAgentNote } from "../lib/agentAnnotations";
import { hexColorDistance } from "../lib/color";
import { RAPID_SCROLL_OVERSCAN_IDLE_MS } from "../lib/adaptiveScrollOverscan";
import { resolveTheme } from "../themes";
import { measureDiffSectionGeometry } from "../diff/diffSectionGeometry";
import * as diffSectionRowPlan from "../diff/diffSectionRowPlan";
import { buildFileSectionLayouts, buildInStreamFileHeaderHeights } from "../lib/fileSectionLayout";
import { builtinCommandKeyDefaults, builtinCommandMatchProbes } from "../lib/appCommands";
import { resolveCommandKeys } from "../lib/keymap";
import type { CurrentLineAlignment, LineRevealPlacement } from "../lib/hunkScroll";
import type { LineCursor } from "../lib/lineCursors";
import type { ReviewSelectionActionsHandle } from "./panes/DiffPane";

const { TestAppHost: AppHost } = await import("../../../../../test/helpers/app-host");
const { toReadOnlyFileViews } = await import("../../extensions/events");
const { FlexFileSidebar } = await import("../../extensions/default/ui/sidebar");
const { HelpDialog } = await import("./chrome/HelpDialog");
const { ThemeSelectorDialog } = await import("./chrome/ThemeSelectorDialog");
const { AgentCard } = await import("./panes/AgentCard");
const { AgentInlineNote, measureAgentInlineNoteHeight } = await import("./panes/AgentInlineNote");
const { DiffPane, storedReviewNoteActions } = await import("./panes/DiffPane");
const { MenuBar } = await import("./chrome/MenuBar");
const { MenuDropdown } = await import("./chrome/MenuDropdown");
const { DiffFileHeaderRow } = await import("./panes/DiffFileHeaderRow");
const { FileDirectoryRow, FileListItem } = await import("./panes/FileListItem");
const { DiffSectionBody } = await import("../diff/DiffSectionBody");
const { measurePlannedRenderedRowHeight, measureRenderedRowHeight } =
  await import("../diff/codeRowLayout");
const { DiffRowView } = await import("../diff/DiffRowView");
const { RawDiffRowView } = await import("../diff/RawDiffRowView");

function createTestDiffFile(
  id: string,
  path: string,
  before: string,
  after: string,
  withAgent = false,
): DiffFile {
  return buildTestDiffFile({
    after,
    agent: withAgent
      ? {
          annotations: [
            {
              confidence: "high",
              newRange: [2, 2],
              rationale: `Why ${path} changed`,
              summary: `Annotation for ${path}`,
              tags: ["review"],
            },
          ],
          path,
          summary: `${path} note`,
        }
      : null,
    before,
    context: 3,
    id,
    path,
  });
}

function createWindowingFiles(count: number) {
  return Array.from({ length: count }, (_, index) =>
    createTestDiffFile(
      `window-${index + 1}`,
      `window-${index + 1}.ts`,
      lines(`export const file${index + 1} = ${index + 1};`),
      lines(
        `export const file${index + 1} = ${index + 10};`,
        `export const file${index + 1}Extra = true;`,
      ),
    ),
  );
}

/** Build a file whose rename changed no lines, leaving a message in place of diff rows. */
function createRenameOnlyDiffFile(id: string): DiffFile {
  const file = createTestDiffFile(id, `${id}.ts`, lines("same"), lines("same"));
  return {
    ...file,
    previousPath: `${id}-before.ts`,
    metadata: { ...file.metadata, hunks: [], type: "rename-pure", prevName: `${id}-before.ts` },
  };
}

function createHighlightPrefetchWindowFiles() {
  return Array.from({ length: 4 }, (_, index) => {
    const marker = `prefetchMarker${index + 1}`;
    const before = lines(
      `export const ${marker} = ${index + 1};`,
      ...Array.from(
        { length: 8 },
        (_, lineIndex) =>
          `export function keep${index + 1}_${lineIndex}(value: number) { return value + ${lineIndex}; }`,
      ),
    );
    const after = lines(
      `export const ${marker} = ${index + 100};`,
      ...Array.from(
        { length: 8 },
        (_, lineIndex) =>
          `export function keep${index + 1}_${lineIndex}(value: number) { return value * ${lineIndex + 2}; }`,
      ),
    );

    return createTestDiffFile(`prefetch-${index + 1}`, `prefetch-${index + 1}.ts`, before, after);
  });
}

function createMultiHunkDiffFile(id: string, path: string) {
  const before = lines(
    "export const line1 = 1;",
    "export const line2 = 2;",
    "export const line3 = 3;",
    "export const line4 = 4;",
    "export const line5 = 5;",
    "export const line6 = 6;",
    "export const line7 = 7;",
    "export const line8 = 8;",
    "export const line9 = 9;",
    "export const line10 = 10;",
    "export const line11 = 11;",
    "export const line12 = 12;",
  );
  const after = lines(
    "export const line1 = 1;",
    "export const line2 = 200;",
    "export const line3 = 3;",
    "export const line4 = 4;",
    "export const line5 = 5;",
    "export const line6 = 6;",
    "export const line7 = 7;",
    "export const line8 = 8;",
    "export const line9 = 9;",
    "export const line10 = 10;",
    "export const line11 = 1100;",
    "export const line12 = 12;",
  );

  return createTestDiffFile(id, path, before, after);
}

/** Build one tall file with two distant changed lines so the diff parser produces two hunks. */
function createWideTwoHunkDiffFile(id: string, path: string, start = 1) {
  const beforeLines = Array.from(
    { length: 80 },
    (_, index) => `export const line${start + index} = ${start + index};`,
  );
  const afterLines = [...beforeLines];

  afterLines[0] = `export const line${start} = ${start + 1000};`;
  afterLines[59] = `export const line${start + 59} = ${start + 5900};`;

  return createTestDiffFile(id, path, lines(...beforeLines), lines(...afterLines));
}

/** Convert one desired viewport-center offset into the scrollTop that centers it on screen. */
function scrollTopForCenter(centerOffset: number, viewportHeight: number) {
  return Math.max(0, centerOffset - Math.max(0, Math.floor((viewportHeight - 1) / 2)));
}

function createViewportSizedBottomHunkDiffFile(id: string, path: string) {
  const beforeLines = Array.from(
    { length: 20 },
    (_, index) => `export const line${index + 1} = ${index + 1};`,
  );
  const afterLines = [...beforeLines];

  afterLines[1] = "export const line2 = 200;";
  afterLines[13] = "export const line14 = 1400;";
  afterLines[14] = "export const line15 = 1500;";
  afterLines[15] = "export const line16 = 1600;";

  return createTestDiffFile(id, path, lines(...beforeLines), lines(...afterLines));
}

function createWrappedViewportSizedBottomHunkDiffFile(id: string, path: string) {
  const beforeLines = Array.from(
    { length: 20 },
    (_, index) => `export const line${index + 1} = ${index + 1};`,
  );
  const afterLines = [...beforeLines];

  afterLines[1] = "export const line2 = 200;";
  afterLines[13] =
    "export const line14 = 'this is a long wrapped replacement for line 14 in the selected hunk';";
  afterLines[14] =
    "export const line15 = 'this is a long wrapped replacement for line 15 in the selected hunk';";

  return createTestDiffFile(id, path, lines(...beforeLines), lines(...afterLines));
}

function createTallDiffFile(id: string, path: string, count: number) {
  const before = lines(
    ...Array.from({ length: count }, (_, index) => `export const line${index + 1} = ${index + 1};`),
  );
  const after = lines(
    ...Array.from(
      { length: count },
      (_, index) => `export const line${index + 1} = ${index + 1001};`,
    ),
  );

  return createTestDiffFile(id, path, before, after);
}

function createCollapsedTopDiffFile(
  id: string,
  path: string,
  totalLines: number,
  changedLine: number,
) {
  const beforeLines = Array.from(
    { length: totalLines },
    (_, index) => `export const line${String(index + 1).padStart(3, "0")} = ${index + 1};`,
  );
  const afterLines = [...beforeLines];
  afterLines[changedLine - 1] = `export const line${changedLine} = 9999;`;

  return createTestDiffFile(id, path, lines(...beforeLines), lines(...afterLines));
}

/** Build a file whose first hunk leaves a collapsed gap that can be expanded. */
function createExpandableContextDiffFile(
  id: string,
  path: string,
  sourceFetcher?: DiffFile["sourceFetcher"],
) {
  const before = Array.from({ length: 30 }, (_, i) => `line ${i + 1}\n`).join("");
  const after = before.replace("line 5\n", "line 5 modified\n");

  return {
    after,
    file: buildTestDiffFile({ after, before, context: 3, id, path, sourceFetcher }),
  };
}

function createDiffPaneProps(
  files: DiffFile[],
  theme = resolveTheme("github-dark-default", null),
  overrides: Partial<Parameters<typeof DiffPane>[0]> = {},
): Parameters<typeof DiffPane>[0] {
  return {
    diffContentWidth: 72,
    files,
    headerLabelWidth: 40,
    headerStatsWidth: 16,
    layout: "split" as const,
    scrollRef: createRef<ScrollBoxRenderable>(),
    selectedFileId: files[0]?.id,
    selectedHunkIndex: 0,
    separatorWidth: 68,
    showAgentNotes: false,
    showLineNumbers: true,
    showHunkHeaders: true,
    wrapLines: false,
    wrapToggleScrollTop: null,
    theme,
    width: 76,
    onSelectFile: () => {},
    ...overrides,
  };
}

function settleDiffPane(setup: Awaited<ReturnType<typeof testRender>>) {
  return act(async () => {
    await setup.renderOnce();
    await Bun.sleep(100);
    await setup.renderOnce();
  });
}

async function waitForFrame(
  setup: Awaited<ReturnType<typeof testRender>>,
  predicate: (frame: string) => boolean,
  attempts = 8,
) {
  let frame = setup.captureCharFrame();

  for (let attempt = 0; attempt < attempts; attempt += 1) {
    if (predicate(frame)) {
      return frame;
    }

    await act(async () => {
      await Bun.sleep(50);
      await setup.renderOnce();
    });
    frame = setup.captureCharFrame();
  }

  return frame;
}

function createBootstrap(): AppBootstrap {
  return createTestVcsAppBootstrap({
    agentSummary: "Changeset summary",
    changesetId: "changeset:ui",
    files: [
      createTestDiffFile(
        "alpha",
        "alpha.ts",
        "export const alpha = 1;\n",
        "export const alpha = 2;\nexport const add = true;\n",
        true,
      ),
      createTestDiffFile(
        "beta",
        "beta.ts",
        "export const beta = 1;\n",
        "export const betaValue = 1;\n",
      ),
    ],
    initialMode: "split",
    inputMode: "auto",
    summary: "Patch summary",
  });
}

function createWrapBootstrap(): AppBootstrap {
  return createTestVcsAppBootstrap({
    changesetId: "changeset:wrap",
    files: [
      createTestDiffFile(
        "wrap",
        "wrap.ts",
        "export const message = 'short';\n",
        "export const message = 'this is a very long wrapped line for diff rendering coverage';\n",
      ),
    ],
  });
}

function createEmptyDiffFile(type: "change" | "rename-pure" | "new" | "deleted"): DiffFile {
  return {
    id: `empty:${type}`,
    path: `${type}.ts`,
    patch: "",
    language: "typescript",
    stats: {
      additions: 0,
      deletions: 0,
    },
    metadata: {
      hunks: [],
      type,
    } as never,
    agent: null,
  };
}

/** Count the renderables below one node that match, whether or not they are on screen. */
function countTestRenderables(
  node: Renderable,
  matches: (renderable: Renderable) => boolean,
): number {
  return node
    .getChildren()
    .reduce(
      (total, child) => total + (matches(child) ? 1 : 0) + countTestRenderables(child, matches),
      0,
    );
}

async function captureFrame(node: ReactNode, width = 120, height = 24) {
  const setup = await testRender(node, { width, height });

  try {
    await act(async () => {
      await setup.renderOnce();
    });

    return setup.captureCharFrame();
  } finally {
    await act(async () => {
      setup.renderer.destroy();
    });
  }
}

function frameHasHighlightedMarker(
  frame: { lines: Array<{ spans: Array<{ text: string; fg?: unknown; bg?: unknown }> }> },
  marker: string,
) {
  return frame.lines.some((line) => {
    const text = line.spans.map((span) => span.text).join("");

    if (!text.includes(marker)) {
      return false;
    }

    return line.spans.some(
      (span) => span.text.includes(marker) && span.text.trim().length < text.trim().length,
    );
  });
}

/** Measure the rendered background contrast between one word-diff span and its surrounding line. */
function renderedWordDiffBackgroundDistance(
  frame: { lines: Array<{ spans: Array<{ text: string; bg?: { buffer?: ArrayLike<number> } }> }> },
  marker: string,
) {
  for (const line of frame.lines) {
    const spanIndex = line.spans.findIndex((span) => span.text.includes(marker));
    if (spanIndex <= 0) {
      continue;
    }

    const wordBg = capturedTestColorToHex(line.spans[spanIndex]?.bg);
    const surroundingBg = capturedTestColorToHex(line.spans[spanIndex - 1]?.bg);
    if (!wordBg || !surroundingBg) {
      continue;
    }

    return hexColorDistance(wordBg, surroundingBg);
  }

  return null;
}

describe("UI components", () => {
  test("directory rows toggle only for the primary mouse button", () => {
    const toggled: string[] = [];
    const element = FileDirectoryRow({
      collapsed: false,
      entry: {
        kind: "directory",
        id: "directory:src",
        path: "src",
        label: "src/",
        depth: 0,
        descendantFileCount: 2,
      },
      onToggleDirectory: (path) => toggled.push(path),
      textWidth: 32,
      theme: resolveTheme("github-dark-default", null),
    }) as unknown as { props: { onMouseUp: (event: { button: MouseButton }) => void } };

    element.props.onMouseUp({ button: MouseButton.RIGHT });
    expect(toggled).toEqual([]);

    element.props.onMouseUp({ button: MouseButton.LEFT });
    expect(toggled).toEqual(["src"]);
  });

  test("collapsed directory rows right-align singular and plural file counts", async () => {
    const theme = resolveTheme("github-dark-default", null);
    const renderCollapsedCount = (descendantFileCount: number) =>
      captureFrame(
        <FileDirectoryRow
          collapsed={true}
          entry={{
            kind: "directory",
            id: `directory:components:${descendantFileCount}`,
            path: "src/very-long-directory/components",
            label: "very-long-directory-name/",
            depth: 8,
            descendantFileCount,
          }}
          onToggleDirectory={() => {}}
          paddingLeft={0}
          statsWidth={10}
          textWidth={32}
          theme={theme}
        />,
        36,
        1,
      );

    const singular = (await renderCollapsedCount(1)).split("\n")[0]!;
    const plural = (await renderCollapsedCount(12)).split("\n")[0]!;

    expect(singular.slice(0, 32)).toEndWith("1 file");
    expect(plural.slice(0, 32)).toEndWith("12 files");
    expect(singular.slice(32).trim()).toBe("");
    expect(plural.slice(32).trim()).toBe("");
  });

  test("file rows keep a readable filename when the tree nests deeper than the sidebar is wide", async () => {
    const theme = resolveTheme("github-dark-default", null);
    const frame = await captureFrame(
      <FileListItem
        entry={{
          kind: "file",
          id: "file:deep",
          name: "deeply-nested-file.ts",
          depth: 12,
          changeType: "change",
          isUntracked: false,
          agentCommentsText: null,
          additionsText: "+12",
          deletionsText: "-3",
        }}
        onSelectFile={() => {}}
        paddingLeft={0}
        selected={false}
        statsWidth={6}
        textWidth={32}
        theme={theme}
      />,
      36,
      1,
    );

    const row = frame.split(/\r?\n/)[0]!;

    expect(row).toContain("deeply-n");
  });

  test("the bundled sidebar view renders grouped file rows from the public props", async () => {
    const theme = resolveTheme("github-dark-default", null);
    const files = [
      createTestDiffFile(
        "app",
        "src/ui/App.tsx",
        "export const app = 1;\n",
        "export const app = 2;\nexport const view = true;\n",
        true,
      ),
      createTestDiffFile(
        "menu",
        "src/ui/MenuDropdown.tsx",
        lines(
          "export const menu = 1;",
          "export const remove1 = true;",
          "export const remove2 = true;",
          "export const remove3 = true;",
        ),
        "export const menu = 1;\n",
      ),
      createTestDiffFile(
        "watch",
        "src/core/watch/signature.ts",
        "export const watch = 1;\n",
        lines(
          "export const watch = 1;",
          "export const add1 = true;",
          "export const add2 = true;",
          "export const add3 = true;",
          "export const add4 = true;",
          "export const add5 = true;",
        ),
      ),
      {
        ...createTestDiffFile(
          "rename",
          "src/ui/Renamed.tsx",
          "export const renamed = true;\n",
          "export const renamed = true;\n",
        ),
        previousPath: "src/ui/Legacy.tsx",
        stats: { additions: 0, deletions: 0 },
      },
      createTestDiffFile(
        "root",
        "zzz-root.ts",
        "export const root = 1;\n",
        "export const root = 2;\n",
      ),
    ];
    const frame = await captureFrame(
      <FlexFileSidebar
        // The exact frozen file views the extension pipeline hands any sidebar.
        files={toReadOnlyFileViews(files)}
        selectedFileId="app"
        selectedHunkIndex={0}
        reviewGeneration={null}
        theme={theme}
        width={30}
        keybindings={{ matches: () => false, getKeys: () => [] }}
        actions={{
          copyText: () => false,
          selectFile: () => {},
          selectHunk: () => {},
          revealLine: () => {},
          setPresentationScope: () => false,
          clearPresentationScope: () => {},
          notify: () => {},
        }}
      />,
      36,
      12,
    );

    expect(frame).toContain("src/ui/");
    expect(frame).toContain("src/core/");
    expect(frame).toContain("./");
    expect(frame).toContain(" zzz-root.ts");
    expect(frame.indexOf("src/ui/")).toBeLessThan(frame.indexOf("./"));
    expect(frame).toContain("▌ M App.tsx");
    expect(frame).toContain(" MenuDropdown.tsx");
    expect(frame).toContain(" signature.ts");
    expect(frame).toContain("*1 +2 -1");
    expect(frame).toContain("+5");
    expect(frame).toContain("-3");
    expect(frame).not.toContain("+0");
    expect(frame).not.toContain("-0");
    expect(frame).not.toContain("M +2 -1 AI");
  });

  test("the bundled sidebar switches to its expanded tree at 32 content columns", async () => {
    const theme = resolveTheme("github-dark-default", null);
    const files = toReadOnlyFileViews([
      createTestDiffFile("alpha", "src/ui/alpha.ts", "a\n", "aa\n"),
      createTestDiffFile("beta", "src/ui/beta.ts", "b\n", "bb\n"),
    ]);
    const sharedProps = {
      actions: {
        copyText: () => false,
        selectFile: () => {},
        selectHunk: () => {},
        revealLine: () => {},
        setPresentationScope: () => false,
        clearPresentationScope: () => {},
        notify: () => {},
      },
      files,
      keybindings: { matches: () => false, getKeys: () => [] },
      selectedFileId: "alpha",
      selectedHunkIndex: 0,
      reviewGeneration: null,
      theme,
    };
    const flatFrame = await captureFrame(<FlexFileSidebar {...sharedProps} width={33} />, 36, 8);
    const treeFrame = await captureFrame(<FlexFileSidebar {...sharedProps} width={34} />, 36, 8);

    expect(flatFrame).toContain("src/ui/");
    expect(
      flatFrame
        .split("\n")
        .find((line) => line.includes("src/ui/"))
        ?.indexOf("src/ui/"),
    ).toBe(1);
    expect(treeFrame).not.toContain("src/ui/");
    expect(treeFrame).toContain("⌄ src/");
    expect(treeFrame).toContain("⌄ ui/");
    const treeLines = treeFrame.split("\n");
    expect(treeLines.find((line) => line.includes("src/"))?.indexOf("src/")).toBe(3);
    expect(treeLines.find((line) => line.includes("ui/"))?.indexOf("ui/")).toBe(5);
    expect(treeFrame).toContain("alpha.ts");
    expect(treeFrame).toContain("beta.ts");
  });

  test("DiffPane renders all diff sections in file order", async () => {
    const bootstrap = createBootstrap();
    const theme = resolveTheme("github-dark-default", null);
    const frame = await captureFrame(
      <DiffPane
        diffContentWidth={72}
        files={bootstrap.changeset.files}
        headerLabelWidth={40}
        headerStatsWidth={16}
        layout="split"
        scrollRef={createRef()}
        selectedFileId="alpha"
        selectedHunkIndex={0}
        separatorWidth={68}
        showAgentNotes={false}
        showLineNumbers={true}
        showHunkHeaders={true}
        wrapLines={false}
        wrapToggleScrollTop={null}
        theme={theme}
        width={76}
        onSelectFile={() => {}}
      />,
      80,
      18,
    );

    expect(frame).toContain("alpha.ts");
    expect(frame).toContain("beta.ts");
    expect(frame).toContain("@@ -1,1 +1,2 @@");
    expect(frame).toContain("@@ -1,1 +1,1 @@");
    expect(frame).not.toContain("[AI]");
    expect(frame.indexOf("alpha.ts")).toBeLessThan(frame.indexOf("beta.ts"));
  });

  test("DiffFileHeaderRow leaves one column after line counts", async () => {
    const theme = resolveTheme("github-dark-default", null);
    const frame = await captureFrame(
      <DiffFileHeaderRow
        file={createTestDiffFile(
          "stats-align",
          "stats-align.ts",
          lines("export const value = 1;"),
          lines("export const value = 2;", "export const next = 3;"),
        )}
        headerLabelWidth={20}
        headerStatsWidth={8}
        theme={theme}
      />,
      40,
      2,
    );
    const firstLine = frame.split("\n")[0] ?? "";
    const statsIndex = firstLine.indexOf("+2 -1");

    expect(statsIndex).toBeGreaterThanOrEqual(0);
    expect(firstLine[statsIndex + "+2 -1".length]).toBe(" ");
    expect(firstLine[statsIndex + "+2 -1".length + 1]).toBe(" ");
  });

  test("DiffRowView renders a clickable add-note affordance for a hovered diff row", async () => {
    const theme = resolveTheme("github-dark-default", null);
    const startUserNote = mock(() => undefined);
    const setup = await testRender(
      <RawDiffRowView
        row={{
          type: "unified-line",
          key: "alpha:line:1",
          fileId: "alpha",
          hunkIndex: 0,
          cell: {
            kind: "addition",
            sign: "+",
            newLineNumber: 2,
            spans: [{ text: "export const alpha = 2;" }],
          },
        }}
        width={72}
        lineNumberDigits={1}
        showLineNumbers={true}
        showHunkHeaders={true}
        wrapLines={false}
        codeHorizontalOffset={0}
        theme={theme}
        selected={false}
        showAddNoteBadge={true}
        onStartUserNoteAtHunk={startUserNote}
      />,
      { width: 80, height: 3 },
    );

    try {
      await act(async () => {
        await setup.renderOnce();
      });
      const frame = setup.captureCharFrame();
      expect(frame).toContain("[+]");
      const addNoteY = frame.split("\n").findIndex((line) => line.includes("[+]"));
      const addNoteX = frame.split("\n")[addNoteY]?.indexOf("[+]") ?? -1;
      expect(addNoteY).toBeGreaterThanOrEqual(0);
      expect(addNoteX).toBeGreaterThanOrEqual(0);

      await act(async () => {
        await setup.mockMouse.click(4, addNoteY);
      });
      expect(startUserNote).not.toHaveBeenCalled();

      await act(async () => {
        await setup.mockMouse.click(addNoteX + 1, addNoteY);
      });
      expect(startUserNote).toHaveBeenCalledWith(0, { side: "new", line: 2 });
    } finally {
      await act(async () => {
        setup.renderer.destroy();
      });
    }
  });

  test("DiffPane selects the exact split line side on click without consuming add-note clicks", async () => {
    const file = createTestDiffFile(
      "click-line",
      "click-line.ts",
      lines("export const answer = 41;", "", "export const stable = true;"),
      lines("export const answer = 42;", "", "export const stable = true;"),
    );
    const theme = resolveTheme("github-dark-default", null);
    const copyText = mock((_text: string) => undefined);
    const selectLine = mock((_cursor: LineCursor) => undefined);
    const startUserNote = mock(() => undefined);
    const SelectionDiffPane = () => {
      const selectionActionsRef = useRef<ReviewSelectionActionsHandle | null>(null);
      useKeyboard((key) => {
        if (key.name === "y" || key.sequence === "y") selectionActionsRef.current?.copy();
      });
      return (
        <DiffPane
          {...createDiffPaneProps([file], theme, {
            cursorLine: "row",
            onCopySelectionText: copyText,
            onStartUserNoteAtHunk: startUserNote,
            onViewportLineCursorChange: selectLine,
          })}
          selectionActionsRef={selectionActionsRef}
        />
      );
    };
    const setup = await testRender(<SelectionDiffPane />, { width: 80, height: 8 });

    try {
      await settleDiffPane(setup);
      const frame = setup.captureCharFrame();
      const changedY = frame.split("\n").findIndex((line) => line.includes("answer = 41"));
      const changedLine = frame.split("\n")[changedY] ?? "";
      const oldX = changedLine.indexOf("answer = 41") + 2;
      const newX = changedLine.indexOf("answer = 42") + 2;
      expect(changedY).toBeGreaterThanOrEqual(0);
      expect(oldX).toBeGreaterThan(1);
      expect(newX).toBeGreaterThan(oldX);

      await act(async () => {
        await setup.mockMouse.click(oldX, changedY);
      });
      expect(selectLine).toHaveBeenLastCalledWith(
        expect.objectContaining({ fileId: file.id, target: { side: "old", line: 1 } }),
      );

      await act(async () => {
        await setup.mockMouse.click(newX, changedY);
      });
      expect(selectLine).toHaveBeenLastCalledWith(
        expect.objectContaining({ fileId: file.id, target: { side: "new", line: 1 } }),
      );

      selectLine.mockClear();
      await act(async () => {
        await setup.mockMouse.click(newX, changedY + 1);
      });
      expect(selectLine).toHaveBeenLastCalledWith(
        expect.objectContaining({ fileId: file.id, target: { side: "new", line: 2 } }),
      );

      await act(async () => {
        await Bun.sleep(400);
        selectLine.mockClear();
        await setup.mockMouse.drag(oldX, changedY, oldX + 1, changedY, MouseButtons.LEFT);
      });
      expect(selectLine).toHaveBeenLastCalledWith(
        expect.objectContaining({ fileId: file.id, target: { side: "old", line: 1 } }),
      );
      expect(copyText).not.toHaveBeenCalled();

      await act(async () => {
        await Bun.sleep(400);
        selectLine.mockClear();
        await setup.mockMouse.drag(oldX, changedY, oldX + 4, changedY, MouseButtons.LEFT);
      });
      expect(copyText).not.toHaveBeenCalled();
      expect(selectLine).not.toHaveBeenCalled();

      await act(async () => setup.mockInput.typeText("y"));
      expect(copyText).toHaveBeenCalled();

      await act(async () => {
        await setup.mockMouse.moveTo(newX, changedY);
        await setup.renderOnce();
      });
      const affordanceFrame = await waitForFrame(
        setup,
        (nextFrame) => nextFrame.split("\n")[changedY]?.includes("[+]") === true,
        12,
      );
      const addNoteX = affordanceFrame.split("\n")[changedY]?.indexOf("[+]") ?? -1;
      expect(addNoteX).toBeGreaterThanOrEqual(0);
      selectLine.mockClear();

      await act(async () => {
        await setup.mockMouse.click(addNoteX + 1, changedY);
      });
      expect(startUserNote).toHaveBeenCalled();
      expect(selectLine).not.toHaveBeenCalled();
      expect(setup.renderer.hasSelection).toBe(false);
    } finally {
      await act(async () => {
        setup.renderer.destroy();
      });
    }
  });

  test("DiffRowView keeps wrapped text stable when showing the add-note affordance", async () => {
    const theme = resolveTheme("github-dark-default", null);
    const row = {
      type: "unified-line" as const,
      key: "alpha:line:hover-wrap",
      fileId: "alpha",
      hunkIndex: 0,
      cell: {
        kind: "addition" as const,
        sign: "+" as const,
        newLineNumber: 2,
        spans: [{ text: "abcdefghij klmnopqrst uvwxyz" }],
      },
    };
    const renderRow = (showAddNoteBadge: boolean) =>
      captureFrame(
        <RawDiffRowView
          row={row}
          width={24}
          lineNumberDigits={1}
          showLineNumbers={true}
          showHunkHeaders={true}
          wrapLines={true}
          codeHorizontalOffset={0}
          theme={theme}
          selected={false}
          showAddNoteBadge={showAddNoteBadge}
          onStartUserNoteAtHunk={() => {}}
        />,
        32,
        5,
      );
    const normalize = (frame: string) =>
      frame
        .replace("[+]", "")
        .split("\n")
        .map((line) => line.trimEnd())
        .filter(Boolean);

    const hiddenFrame = await renderRow(false);
    const shownFrame = await renderRow(true);

    expect(normalize(shownFrame)).toEqual(normalize(hiddenFrame));
  });

  test("DiffRowView fills the reserved wrapped add-note column with row background", async () => {
    const theme = resolveTheme("github-dark-default", null);
    const setup = await testRender(
      <RawDiffRowView
        row={{
          type: "unified-line",
          key: "alpha:line:hover-wrap-bg",
          fileId: "alpha",
          hunkIndex: 0,
          cell: {
            kind: "addition",
            sign: "+",
            newLineNumber: 2,
            spans: [{ text: "abcdefghij klmnopqrst uvwxyz" }],
          },
        }}
        width={24}
        lineNumberDigits={1}
        showLineNumbers={true}
        showHunkHeaders={true}
        wrapLines={true}
        codeHorizontalOffset={0}
        theme={theme}
        selected={false}
        onStartUserNoteAtHunk={() => {}}
      />,
      { width: 32, height: 5 },
    );

    try {
      await act(async () => {
        await setup.renderOnce();
      });
      const line = setup
        .captureSpans()
        .lines.find((nextLine) => nextLine.spans.some((span) => span.text.includes("abcdefghij")));
      const hasAddedBgSpacer = line?.spans.some(
        (span) =>
          span.text === " ".repeat(3) &&
          capturedTestColorToHex(span.bg)?.toLowerCase() === theme.addedBg.toLowerCase(),
      );

      expect(hasAddedBgSpacer).toBe(true);
    } finally {
      await act(async () => {
        setup.renderer.destroy();
      });
    }
  });

  test("DiffRowView keeps metadata row background within the measured row width", async () => {
    const theme = resolveTheme("github-dark-default", null);
    const setup = await testRender(
      <RawDiffRowView
        row={{
          type: "hunk-header",
          key: "alpha:hunk:0",
          fileId: "alpha",
          hunkIndex: 0,
          text: "@@ -1 +1 @@",
        }}
        width={24}
        lineNumberDigits={1}
        showLineNumbers={true}
        showHunkHeaders={true}
        wrapLines={true}
        codeHorizontalOffset={0}
        theme={theme}
        selected={false}
      />,
      { width: 32, height: 2 },
    );

    try {
      await act(async () => {
        await setup.renderOnce();
      });
      const panelAltWidth = setup.captureSpans().lines[0]?.spans.reduce((total, span) => {
        return capturedTestColorToHex(span.bg)?.toLowerCase() === theme.panelAlt.toLowerCase()
          ? total + span.text.length
          : total;
      }, 0);

      expect(panelAltWidth).toBe(24);
    } finally {
      await act(async () => {
        setup.renderer.destroy();
      });
    }
  });

  test("DiffRowView preserves zero-width combining spans in nowrap and wrapped rows", async () => {
    const theme = resolveTheme("github-dark-default", null);
    const row = {
      type: "unified-line" as const,
      key: "alpha:line:combining",
      fileId: "alpha",
      hunkIndex: 0,
      cell: {
        kind: "addition" as const,
        sign: "+" as const,
        newLineNumber: 2,
        spans: [{ text: "\u0301" }, { text: "e" }, { text: "x" }],
      },
    };

    for (const wrapLines of [false, true]) {
      const setup = await testRender(
        <RawDiffRowView
          row={row}
          width={40}
          lineNumberDigits={1}
          showLineNumbers={true}
          showHunkHeaders={true}
          wrapLines={wrapLines}
          codeHorizontalOffset={0}
          theme={theme}
          selected={false}
        />,
        { width: 48, height: 3 },
      );

      try {
        await act(async () => {
          await setup.renderOnce();
        });
        expect(setup.captureCharFrame()).toContain("\u0301ex");
        expect(row.cell.spans.map((span) => span.text)).toEqual(["\u0301", "e", "x"]);
      } finally {
        await act(async () => {
          setup.renderer.destroy();
        });
      }
    }
  });

  test("DiffRowView height matches geometry for repeated composing scalars", async () => {
    const theme = resolveTheme("github-dark-default", null);
    const row = {
      type: "unified-line" as const,
      key: "alpha:line:repeated-composition",
      fileId: "alpha",
      hunkIndex: 0,
      cell: {
        kind: "addition" as const,
        sign: "+" as const,
        newLineNumber: 2,
        spans: [{ text: "ำำ" }],
      },
    };
    const measuredHeight = measureRenderedRowHeight(row, 4, 1, false, true, true, theme);
    const setup = await testRender(
      <RawDiffRowView
        row={row}
        width={4}
        lineNumberDigits={1}
        showLineNumbers={false}
        showHunkHeaders={true}
        wrapLines={true}
        codeHorizontalOffset={0}
        theme={theme}
        selected={false}
      />,
      { width: 8, height: 3 },
    );

    try {
      await act(async () => {
        await setup.renderOnce();
      });
      const renderedHeight = setup
        .captureSpans()
        .lines.filter((line) =>
          line.spans.some(
            (span) =>
              capturedTestColorToHex(span.bg)?.toLowerCase() === theme.addedBg.toLowerCase(),
          ),
        ).length;
      expect(measuredHeight).toBe(1);
      expect(renderedHeight).toBe(measuredHeight);
    } finally {
      await act(async () => {
        setup.renderer.destroy();
      });
    }
  });

  test("DiffRowView matches planned split and unified geometry at guide and add-note wrap boundaries", async () => {
    const theme = resolveTheme("github-dark-default", null);
    const plannedRows = [
      {
        kind: "diff-row" as const,
        key: "alpha:split:guide-boundary",
        stableKey: "alpha:split:guide-boundary",
        fileId: "alpha",
        hunkIndex: 0,
        noteGuideSide: "new" as const,
        row: {
          type: "split-line" as const,
          key: "alpha:split:guide-boundary",
          fileId: "alpha",
          hunkIndex: 0,
          left: { kind: "empty" as const, sign: " " as const, spans: [] },
          right: {
            kind: "addition" as const,
            sign: "+" as const,
            lineNumber: 1,
            spans: [{ text: "1234567" }],
          },
        },
        width: 20,
      },
      {
        kind: "diff-row" as const,
        key: "alpha:unified:guide-boundary",
        stableKey: "alpha:unified:guide-boundary",
        fileId: "alpha",
        hunkIndex: 0,
        noteGuideSide: "new" as const,
        row: {
          type: "unified-line" as const,
          key: "alpha:unified:guide-boundary",
          fileId: "alpha",
          hunkIndex: 0,
          cell: {
            kind: "addition" as const,
            sign: "+" as const,
            newLineNumber: 1,
            spans: [{ text: "1234567" }],
          },
        },
        width: 10,
      },
    ];

    for (const { width, ...plannedRow } of plannedRows) {
      for (const reserveAddNoteColumn of [false, true]) {
        const measuredHeight = measurePlannedRenderedRowHeight(plannedRow, {
          width,
          lineNumberDigits: 1,
          reserveAddNoteColumn,
          showLineNumbers: false,
          showHunkHeaders: true,
          wrapLines: true,
        });
        const setup = await testRender(
          <DiffRowView
            plannedRow={plannedRow}
            width={width}
            lineNumberDigits={1}
            showLineNumbers={false}
            showHunkHeaders={true}
            wrapLines={true}
            codeHorizontalOffset={0}
            theme={theme}
            selected={false}
            onStartUserNoteAtHunk={reserveAddNoteColumn ? () => {} : undefined}
          />,
          { width: 24, height: 5 },
        );

        try {
          await act(async () => {
            await setup.renderOnce();
          });
          const renderedHeight = setup
            .captureSpans()
            .lines.filter((line) =>
              line.spans.some(
                (span) =>
                  capturedTestColorToHex(span.bg)?.toLowerCase() === theme.addedBg.toLowerCase(),
              ),
            ).length;
          expect(measuredHeight).toBe(reserveAddNoteColumn ? 2 : 1);
          expect(renderedHeight).toBe(measuredHeight);
        } finally {
          await act(async () => {
            setup.renderer.destroy();
          });
        }
      }
    }
  });

  test("DiffRowView height matches geometry for composition-sensitive styled spans", async () => {
    const theme = resolveTheme("github-dark-default", null);

    for (const { spans, expectedHeight } of [
      { spans: [{ text: "\u0301" }, { text: "日" }], expectedHeight: 2 },
      { spans: [{ text: "\u0301日" }], expectedHeight: 2 },
      { spans: [{ text: "\u0301" }, { text: "🇯🇵" }], expectedHeight: 2 },
      {
        spans: [
          { text: "👍", fg: "#ff0000" },
          { text: "🏽", fg: "#00ff00" },
        ],
        expectedHeight: 1,
      },
      {
        spans: [
          { text: "🇯", fg: "#ff0000" },
          { text: "🇵", fg: "#00ff00" },
        ],
        expectedHeight: 1,
      },
      {
        spans: [{ text: "👩", fg: "#ff0000" }, { text: "‍" }, { text: "💻", fg: "#00ff00" }],
        expectedHeight: 1,
      },
      {
        spans: [
          { text: "؀", fg: "#ff0000" },
          { text: "A", fg: "#00ff00" },
        ],
        expectedHeight: 1,
      },
      {
        spans: [
          { text: "A", fg: "#ff0000" },
          { text: "́", fg: "#00ff00" },
        ],
        expectedHeight: 1,
      },
      {
        spans: [
          { text: "ᄀ", fg: "#ff0000" },
          { text: "ᅡ", fg: "#00ff00" },
        ],
        expectedHeight: 1,
      },
      { spans: [{ text: "日" }, { text: "áá" }], expectedHeight: 2 },
    ]) {
      const row = {
        type: "unified-line" as const,
        key: "alpha:line:zero-before-wide",
        fileId: "alpha",
        hunkIndex: 0,
        cell: {
          kind: "addition" as const,
          sign: "+" as const,
          newLineNumber: 2,
          spans,
        },
      };
      const measuredHeight = measureRenderedRowHeight(row, 4, 1, false, true, true, theme);
      const setup = await testRender(
        <RawDiffRowView
          row={row}
          width={4}
          lineNumberDigits={1}
          showLineNumbers={false}
          showHunkHeaders={true}
          wrapLines={true}
          codeHorizontalOffset={0}
          theme={theme}
          selected={false}
        />,
        { width: 8, height: 3 },
      );

      try {
        await act(async () => {
          await setup.renderOnce();
        });
        const renderedHeight = setup
          .captureSpans()
          .lines.filter((line) =>
            line.spans.some(
              (span) =>
                capturedTestColorToHex(span.bg)?.toLowerCase() === theme.addedBg.toLowerCase(),
            ),
          ).length;
        expect(measuredHeight).toBe(expectedHeight);
        expect(renderedHeight).toBe(measuredHeight);
      } finally {
        await act(async () => {
          setup.renderer.destroy();
        });
      }
    }
  });

  test("DiffPane geometry memo depends on add-note presence instead of callback identity", async () => {
    const source = await Bun.file(new URL("./panes/DiffPane.tsx", import.meta.url)).text();
    const baseMemo = source.slice(
      source.indexOf("const baseSectionGeometry = useMemo"),
      source.indexOf("const sectionGeometry = useMemo"),
    );
    const noteAwareMemo = source.slice(
      source.indexOf("const sectionGeometry = useMemo"),
      source.indexOf("const estimatedBodyHeights = useMemo"),
    );

    expect(baseMemo).toContain("reserveAddNoteColumn");
    expect(baseMemo).not.toContain("onStartUserNoteAtHunk,");
    expect(noteAwareMemo).toContain("reserveAddNoteColumn");
    expect(noteAwareMemo).not.toContain("onStartUserNoteAtHunk,");
  });

  test("DiffPane accepts add-note hover on the first wrapped frame", async () => {
    const files = createWindowingFiles(6);
    const theme = resolveTheme("github-dark-default", null);
    const scrollRef = createRef<ScrollBoxRenderable>();
    const props = createDiffPaneProps(files, theme, {
      diffContentWidth: 88,
      scrollRef,
      onStartUserNoteAtHunk: () => {},
      separatorWidth: 84,
      width: 92,
      wrapLines: true,
    });
    const setup = await testRender(<DiffPane {...props} />, {
      width: 96,
      height: 12,
    });

    try {
      await act(async () => {
        await setup.renderOnce();
        await setup.mockMouse.moveTo(32, 4);
        await setup.renderOnce();
      });
      let frame = await waitForFrame(setup, (nextFrame) => nextFrame.includes("[+]"), 12);
      expect(frame).toContain("[+]");

      await act(async () => {
        await setup.mockMouse.scroll(32, 4, "down");
        await Bun.sleep(0);
        await setup.renderOnce();
      });
      frame = await waitForFrame(setup, (nextFrame) => !nextFrame.includes("[+]"), 12);
      expect(frame).not.toContain("[+]");

      await act(async () => {
        await Bun.sleep(250);
        await setup.renderOnce();
      });
      frame = setup.captureCharFrame();
      expect(frame).not.toContain("[+]");

      await act(async () => {
        await setup.mockMouse.moveTo(34, 4);
        await setup.renderOnce();
      });
      frame = await waitForFrame(setup, (nextFrame) => nextFrame.includes("[+]"), 12);
      expect(frame).toContain("[+]");

      await act(async () => {
        scrollRef.current?.scrollTo({ x: 0, y: 2 });
        await Bun.sleep(0);
        await setup.renderOnce();
      });
      frame = await waitForFrame(setup, (nextFrame) => !nextFrame.includes("[+]"), 12);
      expect(frame).not.toContain("[+]");
    } finally {
      await act(async () => {
        setup.renderer.destroy();
      });
    }
  });

  test("DiffPane registers one renderer blur listener however many files are mounted", async () => {
    const files = createWindowingFiles(14);
    const props = createDiffPaneProps(files, resolveTheme("github-dark-default", null), {
      onStartUserNoteAtHunk: () => {},
    });
    const setup = await testRender(<DiffPane {...props} />, { width: 80, height: 120 });

    try {
      await settleDiffPane(setup);
      const frame = setup.captureCharFrame();
      expect(frame).toContain("window-1.ts");
      expect(frame).toContain("window-14.ts");
      expect(setup.renderer.listenerCount("blur")).toBe(1);
    } finally {
      await act(async () => {
        setup.renderer.destroy();
      });
    }
  });

  test("DiffPane hides the add-note affordance when the terminal loses focus", async () => {
    const files = createWindowingFiles(6);
    const props = createDiffPaneProps(files, resolveTheme("github-dark-default", null), {
      diffContentWidth: 88,
      onStartUserNoteAtHunk: () => {},
      separatorWidth: 84,
      width: 92,
      wrapLines: true,
    });
    const setup = await testRender(<DiffPane {...props} />, { width: 96, height: 12 });

    try {
      await act(async () => {
        await setup.renderOnce();
        await setup.mockMouse.moveTo(32, 4);
        await setup.renderOnce();
      });
      let frame = await waitForFrame(setup, (nextFrame) => nextFrame.includes("[+]"), 12);
      expect(frame).toContain("[+]");

      await act(async () => {
        setup.renderer.emit("blur");
        await setup.renderOnce();
      });
      frame = await waitForFrame(setup, (nextFrame) => !nextFrame.includes("[+]"), 12);
      expect(frame).not.toContain("[+]");
    } finally {
      await act(async () => {
        setup.renderer.destroy();
      });
    }
  });

  test("DiffPane add-note clicks keep targeting the current hunk after navigation", async () => {
    const file = createWideTwoHunkDiffFile("target", "target.ts");
    const files = [file];
    const theme = resolveTheme("github-dark-default", null);
    const scrollRef = createRef<ScrollBoxRenderable>();
    const calls: Array<{
      fileId: string;
      hunkIndex: number;
      target?: { side: "old" | "new"; line: number };
    }> = [];
    let navigateToSecondHunk: (() => void) | null = null;

    function AddNoteNavigationHarness() {
      const [selectedHunk, setSelectedHunk] = useState(0);
      navigateToSecondHunk = () => setSelectedHunk(1);
      const startUserNote = useCallback(
        (fileId: string, hunkIndex: number, target?: { side: "old" | "new"; line: number }) => {
          if (selectedHunk < 0) {
            return;
          }
          calls.push({ fileId, hunkIndex, target });
        },
        [selectedHunk],
      );

      return (
        <DiffPane
          {...createDiffPaneProps(files, theme, {
            diffContentWidth: 96,
            scrollRef,
            selectedHunkIndex: selectedHunk,
            selectedHunkRevealRequestId: selectedHunk,
            separatorWidth: 92,
            width: 100,
            onStartUserNoteAtHunk: startUserNote,
          })}
        />
      );
    }

    const setup = await testRender(<AddNoteNavigationHarness />, {
      width: 104,
      height: 14,
    });

    try {
      await settleDiffPane(setup);
      await act(async () => {
        navigateToSecondHunk?.();
        await setup.renderOnce();
      });
      // Let navigation's deferred viewport read clear hover before starting mouse input.
      await settleDiffPane(setup);
      const secondHunkFrame = await waitForFrame(setup, (frame) => frame.includes("line60"), 12);
      const secondHunkY = secondHunkFrame.split("\n").findIndex((line) => line.includes("line60"));
      expect(secondHunkY).toBeGreaterThanOrEqual(0);

      await act(async () => {
        await setup.mockMouse.moveTo(32, secondHunkY);
        await setup.renderOnce();
      });
      const affordanceFrame = await waitForFrame(
        setup,
        (frame) =>
          frame.split("\n").some((line) => line.includes("line60") && line.includes("[+]")),
        12,
      );
      const affordanceLines = affordanceFrame.split("\n");
      const addNoteY = affordanceLines.findIndex(
        (line) => line.includes("line60") && line.includes("[+]"),
      );
      const addNoteX = affordanceLines[addNoteY]?.indexOf("[+]") ?? -1;
      expect(addNoteY).toBeGreaterThanOrEqual(0);
      expect(addNoteX).toBeGreaterThanOrEqual(0);

      await act(async () => {
        await setup.mockMouse.moveTo(addNoteX + 1, addNoteY);
        await setup.renderOnce();
      });
      const stableAffordanceFrame = await waitForFrame(
        setup,
        (frame) => {
          const targetLine = frame.split("\n")[addNoteY];
          return Boolean(targetLine?.includes("line60") && targetLine.includes("[+]"));
        },
        12,
      );
      expect(stableAffordanceFrame.split("\n")[addNoteY]).toContain("[+]");
      await act(async () => {
        await setup.mockMouse.click(addNoteX + 1, addNoteY);
        await setup.renderOnce();
      });

      expect(calls).toEqual([
        { fileId: "target", hunkIndex: 1, target: { side: "new", line: 60 } },
      ]);
    } finally {
      await act(async () => {
        setup.renderer.destroy();
      });
    }
  });

  test("DiffPane first nowrap paint fills a tall viewport past the overscan neighbor", async () => {
    const files = createWindowingFiles(8);
    const theme = resolveTheme("github-dark-default", null);
    const props = createDiffPaneProps(files, theme, {
      diffContentWidth: 88,
      separatorWidth: 84,
      width: 92,
    });
    const setup = await testRender(<DiffPane {...props} />, {
      width: 96,
      height: 40,
    });

    try {
      await act(async () => {
        await setup.renderOnce();
      });
      const frame = setup.captureCharFrame();

      expect(frame).toContain("window-3.ts");
      expect(frame).toContain("file3Extra = true");
    } finally {
      await act(async () => {
        setup.renderer.destroy();
      });
    }
  });

  for (const wrapLines of [false, true]) {
    test(`DiffPane plans rows only near the viewport with ${wrapLines ? "wrapped" : "unwrapped"} lines`, async () => {
      const files = createWindowingFiles(80);
      const theme = resolveTheme("github-dark-default", null);
      const props = createDiffPaneProps(files, theme, {
        diffContentWidth: 88,
        separatorWidth: 84,
        width: 92,
        wrapLines,
      });
      const buildRowPlan = spyOn(diffSectionRowPlan, "buildDiffSectionRowPlan");
      const setup = await testRender(<DiffPane {...props} />, {
        width: 96,
        height: 12,
      });

      try {
        await settleDiffPane(setup);
        const plannedFileIds = new Set(buildRowPlan.mock.calls.map(([{ file }]) => file?.id));

        expect(setup.captureCharFrame()).toContain("window-1.ts");
        expect(plannedFileIds.size).toBeGreaterThan(0);
        expect(plannedFileIds.size).toBeLessThan(25);
      } finally {
        buildRowPlan.mockRestore();
        await act(async () => {
          setup.renderer.destroy();
        });
      }
    });

    test(`DiffPane keeps the exact stream height with ${wrapLines ? "wrapped" : "unwrapped"} offscreen files unmounted`, async () => {
      // A rename-only file draws a message instead of rows, so it is measured on its own path.
      const files = createWindowingFiles(80).flatMap((file, index) =>
        index % 8 === 0 ? [createRenameOnlyDiffFile(`renamed-${index}`), file] : [file],
      );
      const theme = resolveTheme("github-dark-default", null);
      const scrollRef = createRef<ScrollBoxRenderable>();
      const props = createDiffPaneProps(files, theme, {
        diffContentWidth: 28,
        scrollRef,
        separatorWidth: 24,
        width: 32,
        wrapLines,
      });
      const setup = await testRender(<DiffPane {...props} />, {
        width: 36,
        height: 12,
      });

      try {
        await settleDiffPane(setup);
        const initialHeight = scrollRef.current!.scrollHeight;

        // Walk the whole stream so every spacer is swapped for the section it stood in for.
        for (let top = 0; top < initialHeight; top += 60) {
          await act(async () => {
            scrollRef.current!.scrollTo(top);
          });
          await settleDiffPane(setup);
          expect(scrollRef.current!.scrollHeight).toBe(initialHeight);
        }

        await act(async () => {
          scrollRef.current!.scrollTo(initialHeight);
        });
        await settleDiffPane(setup);
        expect(setup.captureCharFrame()).toContain("window-80.ts");
      } finally {
        await act(async () => {
          setup.renderer.destroy();
        });
      }
    });
  }

  for (const cursorLine of ["row", "off"] as const) {
    test(`DiffPane keeps the visible file selected while a widening pane shortens the stream with cursor line ${cursorLine}`, async () => {
      const longLine = "export const wrapped = 'text long enough to wrap in a narrow review pane';";
      const longLines = Array.from({ length: 40 }, (_, index) => `${longLine} // ${index}`);
      const files = [
        createTestDiffFile("long", "long.ts", lines("before"), lines(...longLines)),
        ...createWindowingFiles(1),
      ];
      const theme = resolveTheme("github-dark-default", null);
      const scrollRef = createRef<ScrollBoxRenderable>();
      const adoptedFileIds: string[] = [];
      let setWidth: (width: number) => void = () => {};

      /** Resize the pane the way a sliding sidebar does, one width per commit. */
      function SlidingPane() {
        const [width, updateWidth] = useState(40);
        setWidth = updateWidth;
        return (
          <DiffPane
            {...createDiffPaneProps(files, theme, {
              diffContentWidth: width - 4,
              cursorLine,
              onViewportCenteredHunkChange: (fileId) => adoptedFileIds.push(fileId),
              onViewportLineCursorChange: (cursor) => adoptedFileIds.push(cursor.fileId),
              scrollRef,
              separatorWidth: width - 8,
              width,
              wrapLines: true,
            })}
          />
        );
      }

      const setup = await testRender(<SlidingPane />, { width: 180, height: 16 });

      try {
        await settleDiffPane(setup);
        await act(async () => {
          scrollRef.current!.scrollTo(scrollRef.current!.scrollHeight);
        });
        await settleDiffPane(setup);
        const narrowHeight = scrollRef.current!.scrollHeight;
        adoptedFileIds.length = 0;

        // Commit the shorter stream together with a scroll position read from the longer one.
        await act(async () => {
          scrollRef.current!.scrollTo(scrollRef.current!.scrollTop - 1);
          await Bun.sleep(40);
          setWidth(150);
        });
        await settleDiffPane(setup);

        expect(scrollRef.current!.scrollHeight).toBeLessThan(narrowHeight / 2);
        expect(adoptedFileIds).not.toContain("window-1");
      } finally {
        await act(async () => {
          setup.renderer.destroy();
        });
      }
    });
  }

  test("DiffPane scrolls a later selected file into view in the windowed path", async () => {
    const files = createWindowingFiles(6);
    const theme = resolveTheme("github-dark-default", null);
    const props = createDiffPaneProps(files, theme, {
      diffContentWidth: 88,
      selectedFileId: files[5]?.id,
      separatorWidth: 84,
      width: 92,
    });
    const setup = await testRender(<DiffPane {...props} />, {
      width: 96,
      height: 12,
    });

    try {
      await settleDiffPane(setup);
      const frame = await waitForFrame(
        setup,
        (nextFrame) => nextFrame.includes("window-6.ts") && nextFrame.includes("file6Extra = true"),
        20,
      );

      expect(frame).toContain("window-6.ts");
      expect(frame).toContain("export const file6Extra = true;");
      expect(frame).not.toContain("window-1.ts");
    } finally {
      await act(async () => {
        setup.renderer.destroy();
      });
    }
  });

  test("DiffPane scrolls to the selected later hunk when hunk headers are hidden", async () => {
    const theme = resolveTheme("github-dark-default", null);
    const files = [
      createTestDiffFile(
        "intro",
        "intro.ts",
        lines("export const intro = 1;"),
        lines("export const intro = 2;", "export const introExtra = true;"),
      ),
      createMultiHunkDiffFile("target", "target.ts"),
    ];
    const props = createDiffPaneProps(files, theme, {
      diffContentWidth: 96,
      headerLabelWidth: 48,
      selectedFileId: "target",
      selectedHunkIndex: 1,
      separatorWidth: 92,
      showHunkHeaders: false,
      width: 100,
    });
    const setup = await testRender(<DiffPane {...props} />, {
      width: 104,
      height: 12,
    });

    try {
      await settleDiffPane(setup);
      const frame = setup.captureCharFrame();

      expect(frame).toContain("11 - export const line11 = 11;");
      expect(frame).toContain("11 + export const line11 = 1100;");
      expect(frame).not.toContain("2 - export const line2 = 2;");
      expect(frame).not.toContain("2 + export const line2 = 200;");
      expect(frame).not.toContain("intro.ts");
      expect(frame).not.toContain("@@ -1,3 +1,3 @@");
    } finally {
      await act(async () => {
        setup.renderer.destroy();
      });
    }
  });

  test("DiffPane aligns the current rendered line to top, center, and bottom", async () => {
    const theme = resolveTheme("github-dark-default", null);
    const files = [createTallDiffFile("target", "target.ts", 100)];
    const scrollRef = createRef<ScrollBoxRenderable>();
    let requestAlignment: (alignment: CurrentLineAlignment) => void = () => {};
    let targetReady = false;

    function LineAlignmentHarness() {
      const [lineCursor, setLineCursor] = useState<LineCursor | null>(null);
      const [request, setRequest] = useState<{
        id: number;
        alignment: CurrentLineAlignment;
      }>({ id: 0, alignment: "center" });
      requestAlignment = (alignment) =>
        setRequest((current) => ({ id: current.id + 1, alignment }));

      return (
        <DiffPane
          {...createDiffPaneProps(files, theme, {
            cursorLine: "row",
            diffContentWidth: 96,
            lineCursor,
            lineCursorAlignmentRequest: request,
            scrollRef,
            selectedHunkRevealRequestId: 0,
            separatorWidth: 92,
            width: 100,
          })}
          onLineCursorsChange={(cursors) => {
            if (lineCursor) return;
            const measured = [...cursors];
            const target = measured[Math.floor(measured.length / 2)];
            if (!target) return;
            targetReady = true;
            setLineCursor(target);
          }}
        />
      );
    }

    const setup = await testRender(<LineAlignmentHarness />, {
      width: 104,
      height: 14,
    });

    try {
      for (let attempt = 0; attempt < 10 && !targetReady; attempt += 1) {
        await settleDiffPane(setup);
      }
      expect(targetReady).toBe(true);
      expect(scrollRef.current?.viewport.height ?? 0).toBeGreaterThan(0);

      const positions = {} as Record<CurrentLineAlignment, number>;
      for (const alignment of ["top", "center", "bottom"] as const) {
        await act(async () => {
          requestAlignment(alignment);
          await setup.renderOnce();
          await Bun.sleep(0);
          await setup.renderOnce();
        });
        positions[alignment] = scrollRef.current?.scrollTop ?? 0;
      }

      // For one row well inside a tall stream, putting it at the viewport top
      // requires the greatest scroll, followed by center and then bottom.
      expect(positions.top).toBeGreaterThan(positions.center);
      expect(positions.center).toBeGreaterThan(positions.bottom);
    } finally {
      await act(async () => {
        setup.renderer.destroy();
      });
    }
  });

  test("DiffPane defers command alignment until navigation reconciles the current line", async () => {
    const theme = resolveTheme("github-dark-default", null);
    const files = [createWideTwoHunkDiffFile("target", "target.ts")];
    const scrollRef = createRef<ScrollBoxRenderable>();
    let requestNavigationAndAlignment = () => {};
    let reconcileCurrentLine = () => {};
    let cursorsReady = false;

    function DeferredAlignmentHarness() {
      const [selectedHunkIndex, setSelectedHunkIndex] = useState(0);
      const [selectedHunkRevealRequestId, setSelectedHunkRevealRequestId] = useState(0);
      const [lineCursor, setLineCursor] = useState<LineCursor | null>(null);
      const [request, setRequest] = useState<{
        id: number;
        alignment: CurrentLineAlignment;
      }>({ id: 0, alignment: "top" });
      const targetCursorRef = useRef<LineCursor | null>(null);

      requestNavigationAndAlignment = () => {
        setSelectedHunkIndex(1);
        setSelectedHunkRevealRequestId((current) => current + 1);
        setRequest((current) => ({ id: current.id + 1, alignment: "top" }));
      };
      reconcileCurrentLine = () => {
        if (targetCursorRef.current) setLineCursor(targetCursorRef.current);
      };

      return (
        <DiffPane
          {...createDiffPaneProps(files, theme, {
            cursorLine: "row",
            diffContentWidth: 96,
            lineCursor,
            lineCursorAlignmentRequest: request,
            scrollRef,
            selectedHunkIndex,
            selectedHunkRevealRequestId,
            separatorWidth: 92,
            width: 100,
          })}
          onLineCursorsChange={(cursors) => {
            const measured = [...cursors];
            const initialCursor = measured.find((cursor) => cursor.hunkIndex === 0);
            targetCursorRef.current = measured.find((cursor) => cursor.hunkIndex === 1) ?? null;
            if (!initialCursor || !targetCursorRef.current) return;
            cursorsReady = true;
            if (!lineCursor) setLineCursor(initialCursor);
          }}
        />
      );
    }

    const setup = await testRender(<DeferredAlignmentHarness />, {
      width: 104,
      height: 14,
    });

    try {
      for (let attempt = 0; attempt < 10 && !cursorsReady; attempt += 1) {
        await settleDiffPane(setup);
      }
      expect(cursorsReady).toBe(true);
      const scrollBox = scrollRef.current;
      expect(scrollBox).not.toBeNull();
      const scrollToSpy = spyOn(scrollBox!, "scrollTo");
      scrollToSpy.mockClear();

      await act(async () => {
        requestNavigationAndAlignment();
        await setup.renderOnce();
        await setup.renderOnce();
      });
      expect(scrollToSpy).toHaveBeenCalled();
      const selectionRevealCallCount = scrollToSpy.mock.calls.length;
      const selectionRevealTarget = scrollToSpy.mock.calls.at(-1)?.[0];
      expect(typeof selectionRevealTarget).toBe("number");
      const selectionRevealScrollTop =
        typeof selectionRevealTarget === "number" ? selectionRevealTarget : 0;

      await act(async () => {
        // Reconcile before the selection reveal's zero-delay retry fires. The
        // successful explicit alignment must supersede that scheduled work.
        reconcileCurrentLine();
        await setup.renderOnce();
      });
      expect(scrollToSpy.mock.calls.length).toBeGreaterThan(selectionRevealCallCount);
      const alignedTarget = scrollToSpy.mock.calls.at(-1)?.[0];
      expect(typeof alignedTarget).toBe("number");
      const alignedScrollTop = typeof alignedTarget === "number" ? alignedTarget : 0;
      expect(alignedScrollTop).toBeGreaterThan(selectionRevealScrollTop);

      const alignedCallCount = scrollToSpy.mock.calls.length;
      await act(async () => {
        await Bun.sleep(150);
        await setup.renderOnce();
      });
      expect(scrollToSpy).toHaveBeenCalledTimes(alignedCallCount);
      expect(scrollBox?.scrollTop ?? 0).toBe(alignedScrollTop);
      scrollToSpy.mockRestore();
    } finally {
      await act(async () => {
        setup.renderer.destroy();
      });
    }
  });

  test("DiffPane keeps a cross-file line reveal against the selection reveal retry", async () => {
    const theme = resolveTheme("github-dark-default", null);
    // Two files, so revealing a line in the second one also changes the
    // selected file — the case that schedules selection-reveal retries. The
    // second file is one tall hunk, so a line near its end sits far from the
    // hunk anchor the retry would scroll to, making the two outcomes
    // unmistakably different rather than a row apart.
    const files = [
      createWideTwoHunkDiffFile("first", "first.ts", 1),
      createTallDiffFile("second", "second.ts", 60),
    ];
    const scrollRef = createRef<ScrollBoxRenderable>();
    let revealDeepLineInSecondFile = () => {};
    let cursorReady = false;

    function CrossFileRevealHarness() {
      const [selection, setSelection] = useState({
        fileId: files[0]!.id,
        hunkIndex: 0,
      });
      const [selectedHunkRevealRequestId, setSelectedHunkRevealRequestId] = useState(0);
      const [lineCursor, setLineCursor] = useState<LineCursor | null>(null);
      const [revealRequest, setRevealRequest] = useState<{
        id: number;
        placement: LineRevealPlacement;
      }>({ id: 0, placement: "nearest" });
      const deepCursorRef = useRef<LineCursor | null>(null);

      revealDeepLineInSecondFile = () => {
        const cursor = deepCursorRef.current;
        if (!cursor) return;
        // Exactly what a `revealLine` into another file produces: a new
        // selection, a hunk reveal request, and an explicit line reveal.
        setSelection({ fileId: cursor.fileId, hunkIndex: cursor.hunkIndex });
        setSelectedHunkRevealRequestId((current) => current + 1);
        setLineCursor(cursor);
        setRevealRequest((current) => ({ id: current.id + 1, placement: "reveal" }));
      };

      return (
        <DiffPane
          {...createDiffPaneProps(files, theme, {
            cursorLine: "row",
            diffContentWidth: 96,
            lineCursor,
            lineCursorRevealRequest: revealRequest,
            scrollRef,
            selectedFileId: selection.fileId,
            selectedHunkIndex: selection.hunkIndex,
            selectedHunkRevealRequestId,
            separatorWidth: 92,
            width: 100,
          })}
          onLineCursorsChange={(cursors) => {
            const deep = cursors.inFile(files[1]!.id).at(-1);
            if (!deep) return;
            deepCursorRef.current = deep;
            cursorReady = true;
          }}
        />
      );
    }

    const setup = await testRender(<CrossFileRevealHarness />, { width: 104, height: 14 });

    try {
      for (let attempt = 0; attempt < 10 && !cursorReady; attempt += 1) {
        await settleDiffPane(setup);
      }
      expect(cursorReady).toBe(true);

      await act(async () => {
        revealDeepLineInSecondFile();
        await setup.renderOnce();
        await setup.renderOnce();
      });
      const revealedScrollTop = scrollRef.current?.scrollTop ?? 0;

      // The selection reveal schedules a zero-delay retry plus a 120ms
      // pinned-header settle window. Both must leave the exact line where the
      // reveal put it; without superseding they scroll back to the hunk anchor.
      await act(async () => {
        await Bun.sleep(150);
        await setup.renderOnce();
      });

      expect(scrollRef.current?.scrollTop ?? 0).toBe(revealedScrollTop);
      // Guard the guard: if the fixture ever put the revealed line at the hunk
      // anchor, this test would pass without proving anything.
      expect(revealedScrollTop).toBeGreaterThan(20);
    } finally {
      await act(async () => {
        setup.renderer.destroy();
      });
    }
  });

  test("DiffPane viewport-follow selection does not move the scroll position", async () => {
    const theme = resolveTheme("github-dark-default", null);
    const files = [
      createTestDiffFile(
        "first",
        "first.ts",
        lines("export const alpha = 1;"),
        lines("export const alpha = 2;"),
      ),
      createWideTwoHunkDiffFile("second", "second.ts", 100),
    ];
    const scrollRef = createRef<ScrollBoxRenderable>();
    let latestSelection = { fileId: files[0]!.id, hunkIndex: 0 };

    function ViewportSelectionHarness() {
      const [selection, setSelection] = useState(latestSelection);

      return (
        <DiffPane
          {...createDiffPaneProps(files, theme, {
            diffContentWidth: 96,
            headerLabelWidth: 48,
            scrollRef,
            selectedFileId: selection.fileId,
            selectedHunkIndex: selection.hunkIndex,
            selectedHunkRevealRequestId: 0,
            separatorWidth: 92,
            width: 100,
          })}
          onViewportCenteredHunkChange={(fileId, hunkIndex) => {
            latestSelection = { fileId, hunkIndex };
            setSelection(latestSelection);
          }}
        />
      );
    }

    const setup = await testRender(<ViewportSelectionHarness />, {
      width: 104,
      height: 12,
    });

    const sectionGeometry = files.map((file) =>
      measureDiffSectionGeometry(file, "split", true, theme, [], 96, true, false),
    );
    const fileSectionLayouts = buildFileSectionLayouts(
      files,
      sectionGeometry.map((geometry) => geometry.bodyHeight),
      buildInStreamFileHeaderHeights(files),
    );

    try {
      await settleDiffPane(setup);

      const viewportHeight = scrollRef.current?.viewport.height ?? 0;
      expect(viewportHeight).toBeGreaterThan(0);

      const secondFileSecondHunkTop =
        fileSectionLayouts[1]!.bodyTop + sectionGeometry[1]!.hunkBounds.get(1)!.top;
      const targetScrollTop = scrollTopForCenter(secondFileSecondHunkTop, viewportHeight);

      await act(async () => {
        scrollRef.current?.scrollTo(targetScrollTop);
      });
      await settleDiffPane(setup);

      expect(latestSelection).toEqual({ fileId: "second", hunkIndex: 1 });
      expect(scrollRef.current?.scrollTop ?? 0).toBe(targetScrollTop);
    } finally {
      await act(async () => {
        setup.renderer.destroy();
      });
    }
  });

  test("DiffPane releases viewport-follow selection after an align request that needs no scrolling", async () => {
    const theme = resolveTheme("github-dark-default", null);
    const files = [
      createTestDiffFile(
        "first",
        "first.ts",
        lines("export const alpha = 1;"),
        lines("export const alpha = 2;"),
      ),
      createWideTwoHunkDiffFile("second", "second.ts", 100),
    ];
    const scrollRef = createRef<ScrollBoxRenderable>();
    let latestSelection = { fileId: files[0]!.id, hunkIndex: 0 };
    let bumpAlignRequest = () => {};

    function FileTopAlignHarness() {
      const [selection, setSelection] = useState(latestSelection);
      const [alignRequestId, setAlignRequestId] = useState(0);
      bumpAlignRequest = () => setAlignRequestId((current) => current + 1);

      return (
        <DiffPane
          {...createDiffPaneProps(files, theme, {
            diffContentWidth: 96,
            headerLabelWidth: 48,
            scrollRef,
            selectedFileId: selection.fileId,
            selectedFileTopAlignRequestId: alignRequestId,
            selectedHunkIndex: selection.hunkIndex,
            selectedHunkRevealRequestId: 0,
            separatorWidth: 92,
            width: 100,
          })}
          onViewportCenteredHunkChange={(fileId, hunkIndex) => {
            latestSelection = { fileId, hunkIndex };
            setSelection(latestSelection);
          }}
        />
      );
    }

    const setup = await testRender(<FileTopAlignHarness />, {
      width: 104,
      height: 12,
    });

    const sectionGeometry = files.map((file) =>
      measureDiffSectionGeometry(file, "split", true, theme, [], 96, true, false),
    );
    const fileSectionLayouts = buildFileSectionLayouts(
      files,
      sectionGeometry.map((geometry) => geometry.bodyHeight),
      buildInStreamFileHeaderHeights(files),
    );

    try {
      await settleDiffPane(setup);

      // Align the already-aligned first file: the stream has nowhere to travel, so the align is
      // done the moment it is requested and must not keep owning the viewport afterwards.
      await act(async () => {
        bumpAlignRequest();
      });
      await settleDiffPane(setup);

      const viewportHeight = scrollRef.current?.viewport.height ?? 0;
      expect(viewportHeight).toBeGreaterThan(0);

      const secondFileSecondHunkTop =
        fileSectionLayouts[1]!.bodyTop + sectionGeometry[1]!.hunkBounds.get(1)!.top;
      const targetScrollTop = scrollTopForCenter(secondFileSecondHunkTop, viewportHeight);

      await act(async () => {
        scrollRef.current?.scrollTo(targetScrollTop);
      });
      await settleDiffPane(setup);

      expect(latestSelection).toEqual({ fileId: "second", hunkIndex: 1 });
      expect(scrollRef.current?.scrollTop ?? 0).toBe(targetScrollTop);
    } finally {
      await act(async () => {
        setup.renderer.destroy();
      });
    }
  });

  test("DiffPane keeps the sticky-header lane stable through the divider and next-header handoff", async () => {
    const theme = resolveTheme("github-dark-default", null);
    const firstFile = createTallDiffFile("first", "first.ts", 18);
    const secondFile = createTallDiffFile("second", "second.ts", 18);
    const scrollRef = createRef<ScrollBoxRenderable>();
    const props = createDiffPaneProps([firstFile, secondFile], theme, {
      diffContentWidth: 88,
      headerLabelWidth: 48,
      headerStatsWidth: 16,
      scrollRef,
      separatorWidth: 84,
      width: 92,
    });
    const setup = await testRender(<DiffPane {...props} />, {
      width: 96,
      height: 10,
    });

    const firstBodyHeight = measureDiffSectionGeometry(
      firstFile,
      "split",
      true,
      theme,
      [],
      88,
      true,
      false,
    ).bodyHeight;
    const secondHeaderTop = firstBodyHeight + 1;
    const separatorTop = firstBodyHeight;
    const renderStickyScroll = () =>
      act(async () => {
        await setup.renderOnce();
      });

    try {
      await settleDiffPane(setup);

      let frame = setup.captureCharFrame();
      expect((frame.match(/first\.ts/g) ?? []).length).toBe(1);

      await act(async () => {
        scrollRef.current?.scrollTo(3);
      });
      await renderStickyScroll();

      frame = await waitForFrame(setup, (nextFrame) => nextFrame.includes("first.ts"));
      expect(frame).toContain("first.ts");
      const stickyViewportHeight = scrollRef.current?.viewport.height ?? 0;
      expect(stickyViewportHeight).toBeGreaterThan(0);

      await act(async () => {
        scrollRef.current?.scrollTo(separatorTop);
      });
      await renderStickyScroll();

      frame = await waitForFrame(
        setup,
        (nextFrame) => nextFrame.includes("first.ts") && nextFrame.includes("────"),
      );
      expect(frame).toContain("first.ts");
      expect(frame).toContain("────");
      expect(scrollRef.current?.viewport.height ?? 0).toBe(stickyViewportHeight);

      await act(async () => {
        scrollRef.current?.scrollTo(secondHeaderTop);
      });
      await renderStickyScroll();

      frame = await waitForFrame(
        setup,
        (nextFrame) => nextFrame.includes("first.ts") && nextFrame.includes("second.ts"),
      );
      expect(frame).toContain("first.ts");
      expect(frame).toContain("second.ts");
      expect(scrollRef.current?.viewport.height ?? 0).toBe(stickyViewportHeight);

      await act(async () => {
        scrollRef.current?.scrollTo(secondHeaderTop + 1);
      });
      await renderStickyScroll();

      frame = await waitForFrame(
        setup,
        (nextFrame) => nextFrame.includes("second.ts") && !nextFrame.includes("first.ts"),
      );
      expect(frame).not.toContain("first.ts");
      expect(frame).toContain("second.ts");
      expect(frame).toContain("@@ -1,18 +1,18 @@");
      expect(scrollRef.current?.viewport.height ?? 0).toBe(stickyViewportHeight);

      await act(async () => {
        scrollRef.current?.scrollTo(secondHeaderTop + 2);
      });
      await renderStickyScroll();

      frame = await waitForFrame(
        setup,
        (nextFrame) => nextFrame.includes("second.ts") && !nextFrame.includes("@@ -1,18 +1,18 @@"),
      );
      expect(frame).toContain("second.ts");
      expect(frame).not.toContain("@@ -1,18 +1,18 @@");
      expect(scrollRef.current?.viewport.height ?? 0).toBe(stickyViewportHeight);
    } finally {
      await act(async () => {
        setup.renderer.destroy();
      });
    }
  });

  test("DiffPane positions later files after expanded context rows", async () => {
    const theme = resolveTheme("github-dark-default", null);
    const beforeLines = Array.from({ length: 30 }, (_, index) => `first line ${index + 1}`);
    const afterLines = [...beforeLines];
    afterLines[4] = "first line 5 changed";
    const after = lines(...afterLines);
    const firstFile = buildTestDiffFile({
      after,
      before: lines(...beforeLines),
      context: 0,
      id: "first-expanded",
      path: "first-expanded.ts",
    });
    const secondFile = createTestDiffFile(
      "second-after-expanded",
      "second-after-expanded.ts",
      "export const second = 1;\n",
      "export const second = 2;\n",
    );
    const files = [firstFile, secondFile];
    const expandedKeys = new Set(["trailing:0"]);
    const sourceStatus = { kind: "loaded", text: after } as const;
    const firstGeometry = measureDiffSectionGeometry(
      firstFile,
      "split",
      true,
      theme,
      [],
      88,
      true,
      false,
      expandedKeys,
      sourceStatus,
    );
    const secondGeometry = measureDiffSectionGeometry(secondFile, "split", true, theme, [], 88);
    const fileSectionLayouts = buildFileSectionLayouts(
      files,
      [firstGeometry.bodyHeight, secondGeometry.bodyHeight],
      buildInStreamFileHeaderHeights(files),
    );
    const scrollRef = createRef<ScrollBoxRenderable>();
    const props = createDiffPaneProps(files, theme, {
      diffContentWidth: 88,
      expandedGapsByFileId: { [firstFile.id]: expandedKeys },
      headerLabelWidth: 48,
      headerStatsWidth: 16,
      scrollRef,
      separatorWidth: 84,
      sourceStatusByFileId: { [firstFile.id]: sourceStatus },
      width: 92,
    });
    const setup = await testRender(<DiffPane {...props} />, {
      width: 96,
      height: 10,
    });

    try {
      await settleDiffPane(setup);

      let frame = setup.captureCharFrame();
      expect(frame).toContain("Hide 25 unchanged lines");
      expect(frame).toContain("first line 6");
      expect(frame).not.toContain("second-after-expanded.ts");

      await act(async () => {
        scrollRef.current?.scrollTo(fileSectionLayouts[1]!.sectionTop);
      });
      await settleDiffPane(setup);

      frame = await waitForFrame(setup, (nextFrame) =>
        nextFrame.includes("second-after-expanded.ts"),
      );
      expect(frame).toContain("second-after-expanded.ts");
    } finally {
      await act(async () => {
        setup.renderer.destroy();
      });
    }
  });

  test("DiffPane advances the review stream under the always-pinned file header above a collapsed gap", async () => {
    const theme = resolveTheme("github-dark-default", null);
    const firstFile = createCollapsedTopDiffFile("late", "late.ts", 400, 366);
    const secondFile = createTallDiffFile("second", "second.ts", 4);
    const scrollRef = createRef<ScrollBoxRenderable>();
    const props = createDiffPaneProps([firstFile, secondFile], theme, {
      diffContentWidth: 88,
      headerLabelWidth: 48,
      headerStatsWidth: 16,
      scrollRef,
      separatorWidth: 84,
      width: 92,
    });
    const setup = await testRender(<DiffPane {...props} />, {
      width: 96,
      height: 9,
    });

    try {
      await settleDiffPane(setup);

      let frame = setup.captureCharFrame();
      expect(frame).toContain("late.ts");
      expect(frame).toContain("··· 362 unchanged lines ···");
      expect(frame).not.toContain("366 - export const line366 = 366;");

      await act(async () => {
        scrollRef.current?.scrollTo(1);
      });
      await settleDiffPane(setup);

      frame = await waitForFrame(setup, (nextFrame) =>
        nextFrame.includes("366 - export const line366 = 366;"),
      );
      expect(frame).toContain("366 - export const line366 = 366;");
    } finally {
      await act(async () => {
        setup.renderer.destroy();
      });
    }
  });

  test("DiffPane returns cleanly to the collapsed-gap view after scrolling back up under the pinned file header", async () => {
    const theme = resolveTheme("github-dark-default", null);
    const firstFile = createCollapsedTopDiffFile("late", "late.ts", 400, 366);
    const secondFile = createTallDiffFile("second", "second.ts", 4);
    const scrollRef = createRef<ScrollBoxRenderable>();
    const props = createDiffPaneProps([firstFile, secondFile], theme, {
      diffContentWidth: 88,
      headerLabelWidth: 48,
      headerStatsWidth: 16,
      scrollRef,
      separatorWidth: 84,
      width: 92,
    });
    const setup = await testRender(<DiffPane {...props} />, {
      width: 96,
      height: 9,
    });

    try {
      await settleDiffPane(setup);

      await act(async () => {
        scrollRef.current?.scrollTo(1);
      });
      await settleDiffPane(setup);

      let frame = await waitForFrame(setup, (nextFrame) =>
        nextFrame.includes("366 - export const line366 = 366;"),
      );
      expect((frame.match(/late\.ts/g) ?? []).length).toBe(1);

      await act(async () => {
        scrollRef.current?.scrollTo(0);
      });
      await settleDiffPane(setup);

      frame = await waitForFrame(
        setup,
        (nextFrame) =>
          nextFrame.includes("··· 362 unchanged lines ···") &&
          (nextFrame.match(/late\.ts/g) ?? []).length === 1,
      );
      expect(frame).toContain("··· 362 unchanged lines ···");
      expect(frame).not.toContain("366 - export const line366 = 366;");
      expect((frame.match(/late\.ts/g) ?? []).length).toBe(1);
    } finally {
      await act(async () => {
        setup.renderer.destroy();
      });
    }
  });

  test("DiffPane keeps bottom scroll stable when offscreen agent notes are windowed out", async () => {
    const theme = resolveTheme("github-dark-default", null);
    const firstFile = createTallDiffFile("first", "first.ts", 18);
    firstFile.agent = {
      path: firstFile.path,
      summary: "first.ts note",
      annotations: [
        {
          newRange: [2, 2],
          summary: "Offscreen note should still reserve geometry at EOF.",
          rationale:
            "If measurement drops this note after first.ts leaves the viewport, max scroll shrinks.",
        },
      ],
    };
    const files = [firstFile, createTallDiffFile("last", "last.ts", 24)];
    const scrollRef = createRef<ScrollBoxRenderable>();
    const props = createDiffPaneProps(files, theme, {
      diffContentWidth: 88,
      headerLabelWidth: 48,
      headerStatsWidth: 16,
      scrollRef,
      selectedFileId: undefined,
      separatorWidth: 84,
      showAgentNotes: true,
      width: 92,
    });
    const setup = await testRender(<DiffPane {...props} />, {
      width: 96,
      height: 10,
    });

    try {
      await settleDiffPane(setup);

      let bottomScrollTop = 0;
      await act(async () => {
        scrollRef.current?.scrollTo(1_000_000);
        bottomScrollTop = scrollRef.current?.scrollTop ?? 0;
      });
      expect(bottomScrollTop).toBeGreaterThan(0);

      await settleDiffPane(setup);
      expect(scrollRef.current?.scrollTop ?? 0).toBe(bottomScrollTop);

      await act(async () => {
        scrollRef.current?.scrollTo(bottomScrollTop + 1);
      });
      await settleDiffPane(setup);

      expect(scrollRef.current?.scrollTop ?? 0).toBe(bottomScrollTop);

      // Regression: once rapid-scroll overscan decays back to zero, a noted file above the
      // viewport stays mounted only through file overscan. Its section must still render note
      // rows, or the content height shrinks and this over-scroll clamps below the real bottom.
      await act(async () => {
        await Bun.sleep(RAPID_SCROLL_OVERSCAN_IDLE_MS + 50);
        await setup.renderOnce();
      });
      await settleDiffPane(setup);

      await act(async () => {
        scrollRef.current?.scrollTo(bottomScrollTop + 1);
      });
      await settleDiffPane(setup);

      expect(scrollRef.current?.scrollTop ?? 0).toBe(bottomScrollTop);
    } finally {
      await act(async () => {
        setup.renderer.destroy();
      });
    }
  });

  test("DiffPane lets manual scrolling move away from a bottom-clamped file-top alignment", async () => {
    const theme = resolveTheme("github-dark-default", null);
    const files = [
      createTallDiffFile("first", "first.ts", 30),
      createTestDiffFile(
        "second",
        "second.ts",
        lines(
          "export const shortLine1 = 1;",
          "export const shortLine2 = 2;",
          "export const shortLine3 = 3;",
        ),
        lines(
          "export const shortLine1 = 10;",
          "export const shortLine2 = 20;",
          "export const shortLine3 = 30;",
        ),
      ),
    ];
    const scrollRef = createRef<ScrollBoxRenderable>();

    function BottomAlignedFileHarness() {
      const [selectedFileTopAlignRequestId, setSelectedFileTopAlignRequestId] = useState(0);

      useEffect(() => {
        setSelectedFileTopAlignRequestId(1);
      }, []);

      return (
        <DiffPane
          {...createDiffPaneProps(files, theme, {
            diffContentWidth: 88,
            headerLabelWidth: 48,
            headerStatsWidth: 16,
            scrollRef,
            selectedFileId: "second",
            selectedHunkIndex: 0,
            selectedFileTopAlignRequestId,
            separatorWidth: 84,
            width: 92,
          })}
        />
      );
    }

    const setup = await testRender(<BottomAlignedFileHarness />, {
      width: 96,
      height: 10,
    });

    try {
      await settleDiffPane(setup);

      const bottomScrollTop = scrollRef.current?.scrollTop ?? 0;
      expect(bottomScrollTop).toBeGreaterThan(0);

      await act(async () => {
        scrollRef.current?.scrollTo(bottomScrollTop - 1);
      });
      await settleDiffPane(setup);

      expect(scrollRef.current?.scrollTop ?? 0).toBe(bottomScrollTop - 1);
    } finally {
      await act(async () => {
        setup.renderer.destroy();
      });
    }
  });

  test("DiffPane keeps a viewport-sized selected hunk fully visible when it fits", async () => {
    const theme = resolveTheme("github-dark-default", null);
    const props = createDiffPaneProps(
      [createViewportSizedBottomHunkDiffFile("target", "target.ts")],
      theme,
      {
        diffContentWidth: 96,
        headerLabelWidth: 48,
        selectedFileId: "target",
        selectedHunkIndex: 1,
        separatorWidth: 92,
        showHunkHeaders: false,
        width: 100,
      },
    );
    const setup = await testRender(<DiffPane {...props} />, {
      width: 104,
      height: 12,
    });

    try {
      await settleDiffPane(setup);
      const frame = setup.captureCharFrame();

      expect(frame).toContain("export const line11 = 11;");
      expect(frame).toContain("14 - export const line14 = 14;");
      expect(frame).toContain("14 + export const line14 = 1400;");
      expect(frame).toContain("16 - export const line16 = 16;");
      expect(frame).toContain("16 + export const line16 = 1600;");
      expect(frame).not.toContain("2 - export const line2 = 2;");
      expect(frame).not.toContain("2 + export const line2 = 200;");
    } finally {
      await act(async () => {
        setup.renderer.destroy();
      });
    }
  });

  test("DiffPane keeps a selected wrapped hunk fully visible when it fits", async () => {
    const theme = resolveTheme("github-dark-default", null);
    const props = createDiffPaneProps(
      [createWrappedViewportSizedBottomHunkDiffFile("target", "target.ts")],
      theme,
      {
        diffContentWidth: 76,
        headerLabelWidth: 40,
        selectedFileId: "target",
        selectedHunkIndex: 1,
        separatorWidth: 72,
        showHunkHeaders: false,
        width: 80,
        wrapLines: true,
      },
    );
    const setup = await testRender(<DiffPane {...props} />, {
      width: 84,
      height: 16,
    });

    try {
      await settleDiffPane(setup);
      const frame = setup.captureCharFrame();

      expect(frame).toContain("11   export const line11 = 11;");
      expect(frame).toContain("14 + export const line14 = 'this is a");
      expect(frame).toContain("15 + export const line15 = 'this is a");
      expect(frame).toContain("18   export const line18 = 18;");
      expect(frame).not.toContain("2 - export const line2 = 2;");
      expect(frame).not.toContain("2 + export const line2 = 200;");
    } finally {
      await act(async () => {
        setup.renderer.destroy();
      });
    }
  });

  test("DiffPane keeps a distant selected hunk visible when row windowing narrows one file body", async () => {
    const theme = resolveTheme("github-dark-default", null);
    const props = createDiffPaneProps([createWideTwoHunkDiffFile("target", "target.ts")], theme, {
      diffContentWidth: 96,
      headerLabelWidth: 48,
      selectedFileId: "target",
      selectedHunkIndex: 1,
      separatorWidth: 92,
      width: 100,
    });
    const setup = await testRender(<DiffPane {...props} />, {
      width: 104,
      height: 12,
    });

    try {
      await settleDiffPane(setup);
      const frame = await waitForFrame(setup, (nextFrame) => nextFrame.includes("line60 = 5901"));

      expect(frame).toContain("line60 = 5901");
      expect(frame).not.toContain("line1 = 1001");
    } finally {
      await act(async () => {
        setup.renderer.destroy();
      });
    }
  });

  test("DiffPane keeps a selected hunk with inline notes fully visible when it fits", async () => {
    const theme = resolveTheme("github-dark-default", null);
    const file = createViewportSizedBottomHunkDiffFile("target", "target.ts");
    file.agent = {
      path: file.path,
      summary: "target note",
      annotations: [
        {
          newRange: [14, 16],
          summary: "Keep the selected hunk visible with its note.",
        },
      ],
    };
    const props = createDiffPaneProps([file], theme, {
      diffContentWidth: 96,
      headerLabelWidth: 48,
      selectedFileId: "target",
      selectedHunkIndex: 1,
      separatorWidth: 92,
      showAgentNotes: true,
      showHunkHeaders: false,
      width: 100,
    });
    const setup = await testRender(<DiffPane {...props} />, {
      width: 104,
      height: 20,
    });

    try {
      await settleDiffPane(setup);
      const frame = setup.captureCharFrame();

      expect(frame).toContain("Keep the selected hunk visible with its");
      expect(frame).toContain("note.");
      expect(frame).toContain("11   export const line11 = 11;");
      expect(frame).toContain("16 + export const line16 = 1600;");
      expect(frame).toContain("export const line19 = 19;");
      expect(frame).not.toContain("2 - export const line2 = 2;");
      expect(frame).not.toContain("2 + export const line2 = 200;");
    } finally {
      await act(async () => {
        setup.renderer.destroy();
      });
    }
  });

  test("DiffPane draws a jump or a new row style before it mounts the rows around the viewport", async () => {
    const lineAt = (index: number, version: string) => `const v${index} = "${version}";`;
    const file = createTestDiffFile(
      "long-file",
      "long-file.ts",
      lines(...Array.from({ length: 600 }, (_, index) => lineAt(index, "old"))),
      lines(...Array.from({ length: 600 }, (_, index) => lineAt(index, "new"))),
    );
    const viewportRows = 12;
    let jumpTo!: (edge: "top" | "bottom") => void;
    let hideLineNumbers!: () => void;

    /** Let the test jump to either end the way the g and G keys do, and restyle the rows. */
    function JumpingDiffPane() {
      const [request, setRequest] = useState<{ id: number; edge: "top" | "bottom" } | undefined>();
      const [showLineNumbers, setShowLineNumbers] = useState(true);
      jumpTo = (edge) => setRequest((last) => ({ id: (last?.id ?? 0) + 1, edge }));
      hideLineNumbers = () => setShowLineNumbers(false);
      return (
        <DiffPane
          {...createDiffPaneProps([file], undefined, { height: viewportRows + 2 })}
          scrollEdgeRequest={request}
          showLineNumbers={showLineNumbers}
        />
      );
    }

    const setup = await testRender(<JumpingDiffPane />, { width: 80, height: viewportRows + 2 });
    const frames: Array<{ mountedRows: number; text: string }> = [];
    const recordFrame = () =>
      frames.push({
        mountedRows: countTestRenderables(setup.renderer.root, ({ id }) =>
          id.startsWith("review-row:"),
        ),
        text: setup.captureCharFrame(),
      });

    /** Draw frames one act apart, because React holds updates back until their act ends. */
    const drawFrames = async (count = 6) => {
      for (let frame = 0; frame < count; frame += 1) {
        await act(async () => {
          await Bun.sleep(10);
          await setup.renderOnce();
        });
      }
    };

    try {
      setup.renderer.on(CliRenderEvents.FRAME, recordFrame);
      await drawFrames();
      const firstDrawn = frames.find(({ text }) => text.includes("v0 = "))!;
      expect(firstDrawn.mountedRows).toBeLessThanOrEqual(viewportRows + 2);
      expect(frames.at(-1)!.mountedRows).toBeGreaterThan(viewportRows * 2);

      frames.length = 0;
      await act(async () => jumpTo("bottom"));
      await drawFrames();
      const arrived = frames.find(({ text }) => text.includes("v599 = "))!;
      expect(arrived).toBe(frames[0]!);
      expect(arrived.text.match(/v\d+ = "new"/g)?.length).toBeGreaterThanOrEqual(viewportRows - 3);
      expect(arrived.mountedRows).toBeLessThanOrEqual(viewportRows + 2);
      expect(frames.at(-1)!.mountedRows).toBeGreaterThan(viewportRows * 2);

      // Jumps in quick succession, as from a held key, are not scrolling: each draws only its rows.
      for (const [edge, line] of [
        ["top", "v0 = "],
        ["bottom", "v599 = "],
        ["top", "v0 = "],
        ["bottom", "v599 = "],
      ] as const) {
        frames.length = 0;
        await act(async () => jumpTo(edge));
        await drawFrames(2);
        const landed = frames.find(({ text }) => text.includes(line))!;
        expect(landed.mountedRows).toBeLessThanOrEqual(viewportRows + 2);
      }
      await drawFrames();

      frames.length = 0;
      await act(async () => hideLineNumbers());
      await drawFrames();
      const lastRow = (text: string) => text.split("\n").find((line) => line.includes("v599 = "));
      expect(lastRow(arrived.text)).toContain("600");
      expect(lastRow(frames[0]!.text)).toBeDefined();
      expect(lastRow(frames[0]!.text)).not.toContain("600");
      expect(frames[0]!.mountedRows).toBeLessThanOrEqual(viewportRows + 2);
      expect(frames.at(-1)!.mountedRows).toBeGreaterThan(viewportRows * 2);
    } finally {
      await act(async () => setup.renderer.destroy());
    }
  });

  test.each([
    ["the layout changes with the width", { layout: "unified", width: 60, height: 14 }],
    ["the pane grows taller and wider", { layout: "split", width: 90, height: 26 }],
  ] as const)("DiffPane never draws a blank review when %s", async (_case, next) => {
    // Every other line changed, so a unified review is half as long again as a split one.
    const versionOf = (index: number, version: string) =>
      `const v${index} = "${index % 2 ? "same" : version}";`;
    const file = createTestDiffFile(
      "long-file",
      "long-file.ts",
      lines(...Array.from({ length: 400 }, (_, index) => versionOf(index, "old"))),
      lines(...Array.from({ length: 400 }, (_, index) => versionOf(index, "new"))),
    );
    const scrollRef = createRef<ScrollBoxRenderable>();
    let resize!: () => void;

    /** Let the test change the pane's shape in one render, as a sidebar or terminal resize does. */
    function ResizedDiffPane() {
      const [shape, setShape] = useState<{
        layout: "split" | "unified";
        width: number;
        height: number;
      }>({ layout: "split", width: 80, height: 14 });
      resize = () => setShape(next);
      return (
        <DiffPane
          {...createDiffPaneProps([file], undefined, { height: shape.height })}
          diffContentWidth={shape.width - 2}
          layout={shape.layout}
          scrollRef={scrollRef}
          width={shape.width}
        />
      );
    }

    const setup = await testRender(<ResizedDiffPane />, { width: 100, height: 26 });
    const drawFrames = async (count: number) => {
      for (let frame = 0; frame < count; frame += 1) {
        await act(async () => {
          await Bun.sleep(10);
          await setup.renderOnce();
        });
      }
    };
    const drawnRows: number[] = [];

    try {
      await drawFrames(6);
      await act(async () => scrollRef.current!.scrollTo(36));
      await drawFrames(6);

      setup.renderer.on(CliRenderEvents.FRAME, () =>
        drawnRows.push(
          setup
            .captureCharFrame()
            .split("\n")
            .filter((line) => /v\d+ = "/.test(line)).length,
        ),
      );
      await act(async () => resize());
      await drawFrames(8);
      // Everything below the menu and file header shows code, from the first frame on.
      expect(Math.min(...drawnRows)).toBe(next.height - 4);
    } finally {
      await act(async () => setup.renderer.destroy());
    }
  });

  test.each([
    ["a new width wraps the rows above an open draft again", { draft: true, scrollBy: 0 }],
    [
      "the review scrolls in the frame that lays its rows out again",
      { draft: false, scrollBy: 12 },
    ],
  ])("DiffPane never draws a blank review when %s", async (_case, { draft, scrollBy }) => {
    const versionOf = (index: number, version: string) =>
      `const v${index} = "${index % 2 ? "same" : version} ${"long words ".repeat(index % 5)}";`;
    const file = createTestDiffFile(
      "wrapped-file",
      "wrapped-file.ts",
      lines(...Array.from({ length: 300 }, (_, index) => versionOf(index, "old"))),
      lines(...Array.from({ length: 300 }, (_, index) => versionOf(index, "new"))),
    );
    const scrollRef = createRef<ScrollBoxRenderable>();
    let narrow!: () => void;

    function NarrowedDiffPane() {
      const [width, setWidth] = useState(80);
      narrow = () => setWidth(60);
      return (
        <DiffPane
          {...createDiffPaneProps([file], undefined, { height: 20 })}
          diffContentWidth={width - 2}
          draftNote={
            draft
              ? {
                  body: "a draft",
                  fileId: file.id,
                  filePath: file.path,
                  hunkIndex: 0,
                  id: "draft-1",
                  kind: "create",
                  line: 31,
                  newRange: [31, 31],
                  side: "new",
                }
              : null
          }
          scrollRef={scrollRef}
          width={width}
          wrapLines
        />
      );
    }

    const setup = await testRender(<NarrowedDiffPane />, { width: 100, height: 20 });
    const drawFrames = async (count: number) => {
      for (let frame = 0; frame < count; frame += 1) {
        await act(async () => {
          await Bun.sleep(10);
          await setup.renderOnce();
        });
      }
    };
    const blankRows: number[] = [];

    try {
      await drawFrames(8);
      await act(async () => scrollRef.current!.scrollTo(60));
      await drawFrames(8);

      setup.renderer.on(CliRenderEvents.FRAME, () =>
        blankRows.push(
          setup
            .captureCharFrame()
            .split("\n")
            .slice(0, 20)
            .filter((line) => line.trim() === "").length,
        ),
      );
      await act(async () => {
        if (scrollBy) scrollRef.current!.scrollTo(scrollRef.current!.scrollTop + scrollBy);
        narrow();
      });
      await drawFrames(10);
      expect(Math.max(...blankRows)).toBeLessThanOrEqual(2);
    } finally {
      await act(async () => setup.renderer.destroy());
    }
  });

  test("DiffPane never draws a blank review when two quick resizes rewrap above an open draft", async () => {
    const versionOf = (index: number, version: string) =>
      `const v${index} = "${index % 2 ? "same" : version} ${"long words ".repeat(index % 5)}";`;
    const file = createTestDiffFile(
      "wrapped-file",
      "wrapped-file.ts",
      lines(...Array.from({ length: 300 }, (_, index) => versionOf(index, "old"))),
      lines(...Array.from({ length: 300 }, (_, index) => versionOf(index, "new"))),
    );
    const scrollRef = createRef<ScrollBoxRenderable>();
    let resize!: (width: number) => void;

    function TwiceNarrowedDiffPane() {
      const [width, setWidth] = useState(80);
      resize = setWidth;
      return (
        <DiffPane
          {...createDiffPaneProps([file], undefined, { height: 20 })}
          diffContentWidth={width - 2}
          layout="unified"
          draftNote={{
            body: "a draft",
            fileId: file.id,
            filePath: file.path,
            hunkIndex: 0,
            id: "draft-1",
            kind: "create",
            line: 5,
            newRange: [5, 5],
            side: "new",
          }}
          scrollRef={scrollRef}
          width={width}
          wrapLines
        />
      );
    }

    const setup = await testRender(<TwiceNarrowedDiffPane />, { width: 120, height: 20 });
    const drawFrames = async (count: number) => {
      for (let frame = 0; frame < count; frame += 1) {
        await act(async () => {
          await Bun.sleep(10);
          await setup.renderOnce();
        });
      }
    };
    const blankRows: number[] = [];
    const realSetTimeout = globalThis.setTimeout;

    try {
      await drawFrames(8);
      await act(async () => scrollRef.current!.scrollTo(60));
      await drawFrames(8);

      setup.renderer.on(CliRenderEvents.FRAME, () =>
        blankRows.push(
          setup
            .captureCharFrame()
            .split("\n")
            .slice(0, 20)
            .filter((line) => line.trim() === "").length,
        ),
      );
      // The second resize has to land while the first is still settling, so keep that timer from
      // firing in between on a busy machine.
      globalThis.setTimeout = ((callback: () => void, delay = 0) =>
        realSetTimeout(callback, delay >= 100 ? 60_000 : delay)) as typeof setTimeout;
      await act(async () => resize(120));
      globalThis.setTimeout = realSetTimeout;
      await act(async () => resize(60));
      await drawFrames(10);
      expect(Math.max(...blankRows)).toBeLessThanOrEqual(2);
    } finally {
      globalThis.setTimeout = realSetTimeout;
      await act(async () => setup.renderer.destroy());
    }
  });

  test("DiffPane draws the visible rows in a new theme before the rows around them", async () => {
    const createFile = (id: string) =>
      createTestDiffFile(
        id,
        `${id}.ts`,
        lines(...Array.from({ length: 20 }, (_, index) => `const ${id}${index} = "old";`)),
        lines(...Array.from({ length: 20 }, (_, index) => `const ${id}${index} = "new";`)),
      );
    const files = [createFile("first"), createFile("second")];
    const viewportRows = 12;
    const darkTheme = resolveTheme("github-dark-default", null);
    const lightTheme = resolveTheme("github-light-default", null);
    let changeTheme!: () => void;

    /** Let the test preview another theme over an unchanged review. */
    function ThemedDiffPane() {
      const [theme, setTheme] = useState(darkTheme);
      changeTheme = () => setTheme(lightTheme);
      return <DiffPane {...createDiffPaneProps(files, theme, { height: viewportRows + 2 })} />;
    }

    const setup = await testRender(<ThemedDiffPane />, { width: 80, height: viewportRows + 2 });

    /** Report for every mounted row whether it still shows the dark theme's added background. */
    const readRows = () => {
      const rows = new Map<string, boolean>();
      const visit = (node: Renderable, rowId: string | undefined) => {
        const id = node.id.startsWith("review-row:") ? node.id : rowId;
        if (id && node instanceof TextRenderable) {
          const isDark = node.content.chunks.some(
            ({ bg }) => capturedTestColorToHex(bg) === darkTheme.addedBg,
          );
          rows.set(id, (rows.get(id) ?? false) || isDark);
        }
        for (const child of node.getChildren()) visit(child, id);
      };
      visit(setup.renderer.root, undefined);
      return [...rows];
    };

    /** Draw frames one act apart, because React holds updates back until their act ends. */
    const drawFrames = async () => {
      for (let frame = 0; frame < 6; frame += 1) {
        await act(async () => {
          await Bun.sleep(10);
          await setup.renderOnce();
        });
      }
    };

    try {
      await drawFrames();
      const mounted = readRows();
      const changedRow = (file: string, index: number) =>
        `review-row:diff-row:${file}:split:0:change:${index}:${index}`;
      expect(mounted).toContainEqual([changedRow("first", 0), true]);
      expect(mounted).toContainEqual([changedRow("second", 0), true]);

      const frames: Array<ReturnType<typeof readRows>> = [];
      setup.renderer.on(CliRenderEvents.FRAME, () => frames.push(readRows()));
      await act(async () => changeTheme());
      await drawFrames();

      const firstFrame = frames[0]!;
      expect(firstFrame.map(([id]) => id)).toEqual(mounted.map(([id]) => id));
      expect(firstFrame).toContainEqual([changedRow("first", 0), false]);
      expect(firstFrame).toContainEqual([changedRow("first", 19), true]);
      expect(firstFrame).toContainEqual([changedRow("second", 0), true]);
      expect(firstFrame.filter(([, isDark]) => !isDark).length).toBeLessThanOrEqual(viewportRows);

      const lastFrame = frames.at(-1)!;
      expect(lastFrame.map(([id]) => id)).toEqual(mounted.map(([id]) => id));
      expect(lastFrame.some(([, isDark]) => isDark)).toBe(false);
    } finally {
      await act(async () => setup.renderer.destroy());
    }
  });

  test("DiffPane mounts the rows around the viewport at once while scrolling goes on", async () => {
    const file = createTestDiffFile(
      "long-file",
      "long-file.ts",
      lines(...Array.from({ length: 400 }, (_, index) => `const v${index} = "old";`)),
      lines(...Array.from({ length: 400 }, (_, index) => `const v${index} = "new";`)),
    );
    const viewportRows = 12;
    const scrollRef = createRef<ScrollBoxRenderable>();
    const setup = await testRender(
      <DiffPane
        {...createDiffPaneProps([file], undefined, { height: viewportRows + 2 })}
        scrollRef={scrollRef}
      />,
      { width: 80, height: viewportRows + 2 },
    );
    const frames: Array<{ mountedRows: number; text: string }> = [];
    const recordFrame = () =>
      frames.push({
        mountedRows: countTestRenderables(setup.renderer.root, ({ id }) =>
          id.startsWith("review-row:"),
        ),
        text: setup.captureCharFrame(),
      });

    /** Draw frames one act apart, because React holds updates back until their act ends. */
    const drawFrames = async (count: number) => {
      for (let frame = 0; frame < count; frame += 1) {
        await act(async () => {
          await Bun.sleep(20);
          await setup.renderOnce();
        });
      }
    };

    /** Scroll like a held key or the wheel does, and count the rows mounted once the last show. */
    const mountedRowsAfterScroll = async (...tops: number[]) => {
      frames.length = 0;
      await act(async () => {
        for (const top of tops) {
          scrollRef.current!.scrollTo(top);
          await Bun.sleep(25);
        }
      });
      await drawFrames(3);
      return frames.find(({ text }) => text.includes(`v${tops.at(-1)! + 2} = "new"`))!.mountedRows;
    };

    try {
      setup.renderer.on(CliRenderEvents.FRAME, recordFrame);
      await drawFrames(6);
      expect(await mountedRowsAfterScroll(60)).toBeLessThanOrEqual(viewportRows + 2);

      await act(async () => Bun.sleep(RAPID_SCROLL_OVERSCAN_IDLE_MS + 40));
      await drawFrames(3);
      expect(await mountedRowsAfterScroll(180, 300)).toBeGreaterThan(viewportRows * 2);

      await act(async () => Bun.sleep(RAPID_SCROLL_OVERSCAN_IDLE_MS + 40));
      await drawFrames(3);
      expect(await mountedRowsAfterScroll(120)).toBeLessThanOrEqual(viewportRows + 2);
    } finally {
      await act(async () => setup.renderer.destroy());
    }
  });

  test("DiffPane scrollToNote positions the inline note near the viewport top instead of the hunk top", async () => {
    const theme = resolveTheme("github-dark-default", null);

    // Build a file with two distant hunks so the second hunk is far below the first when scrolled
    // to the hunk top. The annotation anchors on the second hunk.
    const beforeLines = Array.from(
      { length: 80 },
      (_, index) => `export const line${index + 1} = ${index + 1};`,
    );
    const afterLines = [...beforeLines];
    // Hunk 0: change at line 1
    afterLines[0] = "export const line1 = 100;";
    // Hunk 1: changes at lines 60-65 to make a multi-line hunk
    afterLines[59] = "export const line60 = 6000;";
    afterLines[60] = "export const line61 = 6100;";
    afterLines[61] = "export const line62 = 6200;";
    afterLines[62] = "export const line63 = 6300;";
    afterLines[63] = "export const line64 = 6400;";
    afterLines[64] = "export const line65 = 6500;";

    const file = createTestDiffFile(
      "deep-note",
      "deep-note.ts",
      lines(...beforeLines),
      lines(...afterLines),
    );
    file.agent = {
      path: file.path,
      summary: "file note",
      annotations: [
        {
          newRange: [63, 63],
          summary: "Note anchored on second hunk.",
        },
      ],
    };

    // Without scrollToNote: hunk top (context before line 60) is near viewport top,
    // but the note card (anchored at line 63) may be below the visible area.
    const propsWithoutFlag = createDiffPaneProps([file], theme, {
      diffContentWidth: 96,
      headerLabelWidth: 48,
      selectedFileId: "deep-note",
      selectedHunkIndex: 1,
      separatorWidth: 92,
      showAgentNotes: true,
      showHunkHeaders: true,
      width: 100,
    });
    const setupWithout = await testRender(<DiffPane {...propsWithoutFlag} />, {
      width: 104,
      height: 12,
    });

    try {
      await settleDiffPane(setupWithout);
      const frameWithout = setupWithout.captureCharFrame();

      // Hunk context (lines near 57-59) should be visible at the top.
      expect(frameWithout).toContain("line57");
      // Note card should NOT be visible — it's below the 12-row viewport.
      expect(frameWithout).not.toContain("Note anchored on second hunk.");
    } finally {
      await act(async () => {
        setupWithout.renderer.destroy();
      });
    }

    // With scrollToNote: note card should be near the viewport top.
    const propsWithFlag = createDiffPaneProps([file], theme, {
      diffContentWidth: 96,
      headerLabelWidth: 48,
      selectedFileId: "deep-note",
      selectedHunkIndex: 1,
      scrollToNote: true,
      separatorWidth: 92,
      showAgentNotes: true,
      showHunkHeaders: true,
      width: 100,
    });
    const setupWith = await testRender(<DiffPane {...propsWithFlag} />, {
      width: 104,
      height: 12,
    });

    try {
      await settleDiffPane(setupWith);
      const frameWith = setupWith.captureCharFrame();

      // Note should be visible.
      expect(frameWith).toContain("Note anchored on second hunk.");
    } finally {
      await act(async () => {
        setupWith.renderer.destroy();
      });
    }
  });

  test("DiffPane reveals the note the shared policy names, not the first one drawn in the hunk", async () => {
    const theme = resolveTheme("github-dark-default", null);

    // Two hunks far apart. Both notes hang from the second hunk and land on its first row:
    // one is anchored there, the other to a line the collapsed gap swallowed.
    const beforeLines = Array.from(
      { length: 80 },
      (_, index) => `export const line${index + 1} = ${index + 1};`,
    );
    const afterLines = [...beforeLines];
    afterLines[0] = "export const line1 = 100;";
    afterLines[59] = "export const line60 = 6000;";

    const file = createTestDiffFile(
      "policy-note",
      "policy-note.ts",
      lines(...beforeLines),
      lines(...afterLines),
    );
    const hunkFirstLine = file.metadata.hunks[1]!.additionStart;
    file.agent = {
      path: file.path,
      summary: "file note",
      annotations: [
        {
          newRange: [hunkFirstLine, hunkFirstLine],
          summary: "HUNK NOTE",
          // Tall enough that revealing the note below it pushes this one off the top.
          rationale: Array.from({ length: 6 }, (_, index) => `filler line ${index + 1}`).join(" "),
        },
        { newRange: [hunkFirstLine - 20, hunkFirstLine - 20], summary: "GAP NOTE" },
      ],
    };

    const props = createDiffPaneProps([file], theme, {
      diffContentWidth: 40,
      headerLabelWidth: 20,
      selectedFileId: file.id,
      selectedHunkIndex: 1,
      scrollToNote: true,
      separatorWidth: 44,
      showAgentNotes: true,
      showHunkHeaders: true,
      width: 48,
    });
    const setup = await testRender(<DiffPane {...props} />, { width: 52, height: 12 });

    try {
      await settleDiffPane(setup);
      const frame = setup.captureCharFrame();

      // Both notes sit on the same row, so the note drawn first is the one a scan of the
      // hunk's rows finds. The shared policy takes the earliest anchor instead.
      expect(frame).toContain("GAP NOTE");
      expect(frame).not.toContain("HUNK NOTE");
    } finally {
      await act(async () => {
        setup.renderer.destroy();
      });
    }
  });

  test("DiffPane reveal is not confused by an explicit note id that spells an index", async () => {
    const theme = resolveTheme("github-dark-default", null);

    // Same geometry as the policy test above, but the notes' identities collide under an
    // index-based id scheme: the policy's winner has no id and sits at index 0, while the
    // decoy's explicit id is the string "0". If synthesized and explicit ids share a
    // namespace, the reveal resolves the winner's id to the decoy's row.
    const beforeLines = Array.from(
      { length: 80 },
      (_, index) => `export const line${index + 1} = ${index + 1};`,
    );
    const afterLines = [...beforeLines];
    afterLines[0] = "export const line1 = 100;";
    afterLines[59] = "export const line60 = 6000;";

    const file = createTestDiffFile(
      "collide-note",
      "collide-note.ts",
      lines(...beforeLines),
      lines(...afterLines),
    );
    const hunkFirstLine = file.metadata.hunks[1]!.additionStart;
    file.agent = {
      path: file.path,
      summary: "file note",
      annotations: [
        // The reveal's rightful target: the only note in the selected hunk, with the
        // explicit id "1" — the string the decoy's index synthesizes.
        {
          id: "1",
          newRange: [hunkFirstLine, hunkFirstLine],
          summary: "COLLIDE TARGET",
        },
        // An id-less note at index 1, two viewports away in the first hunk. Under a shared
        // namespace its row registers last under the target's id, so the reveal scrolls here.
        { newRange: [1, 1], summary: "COLLIDE DECOY" },
      ],
    };

    const props = createDiffPaneProps([file], theme, {
      diffContentWidth: 40,
      headerLabelWidth: 20,
      selectedFileId: file.id,
      selectedHunkIndex: 1,
      scrollToNote: true,
      separatorWidth: 44,
      showAgentNotes: true,
      showHunkHeaders: true,
      width: 48,
    });
    const setup = await testRender(<DiffPane {...props} />, { width: 52, height: 12 });

    try {
      await settleDiffPane(setup);
      const frame = setup.captureCharFrame();

      // The shared policy names the earliest-anchored note; its id must resolve to its own
      // row even though another note's explicit id spells the winner's index.
      expect(frame).toContain("COLLIDE TARGET");
      expect(frame).not.toContain("COLLIDE DECOY");
    } finally {
      await act(async () => {
        setup.renderer.destroy();
      });
    }
  });

  test("AgentCard removes top and bottom padding while keeping the footer inside the frame", async () => {
    const theme = resolveTheme("github-dark-default", null);
    const frame = await captureFrame(
      <AgentCard
        locationLabel="alpha.ts +2"
        rationale="Why alpha.ts changed"
        summary="Annotation for alpha.ts"
        theme={theme}
        width={34}
        onClose={() => {}}
      />,
      40,
      12,
    );

    const lines = frame
      .split("\n")
      .slice(0, 8)
      .map((line) => line.trimEnd());
    expect(lines[0]).toBe("┌────────────────────────────────┐");
    expect(lines[1]).toContain("AI note");
    expect(lines[2]).toContain("Annotation for alpha.ts");
    expect(lines[4]).toContain("Why alpha.ts changed");
    expect(lines[6]).toContain("alpha.ts +2");
    expect(lines[7]).toBe("└────────────────────────────────┘");
  });

  test("AgentInlineNote renders a connected bordered panel without a blank connector row", async () => {
    const theme = resolveTheme("github-dark-default", null);
    const frame = await captureFrame(
      <AgentInlineNote
        annotation={{
          newRange: [2, 4],
          summary: "Summary line",
          rationale: "Rationale line.",
        }}
        anchorSide="new"
        layout="split"
        theme={theme}
        width={96}
        onClose={() => {}}
      />,
      100,
      5,
    );

    const lines = frame.split("\n");
    expect(lines[0]?.trimStart().startsWith("╭")).toBe(true);
    expect(lines[0]).toContain("Agent note - R2–R4");
    expect(lines[0]).toContain("[x]");
    expect(lines[1]).toContain("│                                              │");
    expect(lines[2]).toContain("Summary line");
    expect(lines[3]).toContain("Rationale line.");
    expect(lines[4]?.trimStart().startsWith("╰")).toBe(true);
  });

  test("AgentInlineNote connects threads and overlays actions on the hovered bottom border", async () => {
    const theme = resolveTheme("github-dark-default", null);
    const annotation = {
      source: "user" as const,
      newRange: [2, 2] as [number, number],
      summary: "Reviewer note",
    };
    const actions = { onEdit: () => {}, onReply: () => {}, onDelete: () => {} };
    const thread = {
      noteId: "child",
      parentId: "parent",
      depth: 2,
      hasNextSibling: true,
      ancestorHasNextSibling: [false, true],
    };
    const measured = measureAgentInlineNoteHeight({
      annotation,
      anchorSide: "new",
      layout: "unified",
      width: 60,
      actions,
      threadDepth: thread.depth,
    });
    const setup = await testRender(
      <AgentInlineNote
        annotation={annotation}
        anchorSide="new"
        layout="unified"
        theme={theme}
        width={60}
        actions={actions}
        actionKeyLabels={{ delete: "d", edit: "e", reply: "r" }}
        thread={thread}
      />,
      { width: 64, height: measured + 1 },
    );

    try {
      await act(async () => setup.renderOnce());
      const restingFrame = setup.captureCharFrame();
      const restingLines = restingFrame.split("\n");
      expect(restingLines[0]).toContain("│ ├─╭─ Your note");
      expect(restingLines[0]).toContain("R2");
      expect(restingFrame).not.toContain("r reply");
      expect(restingLines[measured - 1]).toContain("│ ╰");
      const topSpans = setup.captureSpans().lines[0]?.spans ?? [];
      expect(capturedTestColorToHex(topSpans.find((span) => span.text.includes("├─"))?.fg)).toBe(
        theme.muted.toLowerCase(),
      );
      expect(capturedTestColorToHex(topSpans.find((span) => span.text.includes("╭─"))?.fg)).toBe(
        theme.noteBorder.toLowerCase(),
      );

      await act(async () => {
        await setup.mockMouse.moveTo(63, measured);
        await setup.mockMouse.moveTo(63, 2);
      });
      await act(async () => {
        await Bun.sleep(0);
        await setup.renderOnce();
      });
      expect(setup.captureCharFrame()).not.toContain("r reply");

      await act(async () => {
        await setup.mockMouse.moveTo(20, 0);
      });
      await act(async () => {
        await Bun.sleep(0);
        await setup.renderOnce();
      });
      const hoveredFrame = setup.captureCharFrame();
      const hoveredLines = hoveredFrame.split("\n");
      expect(hoveredFrame).toContain("r reply e edit d delete");
      expect(hoveredLines[measured - 1]).toContain("╰");
      expect(hoveredLines[measured - 1]).toContain("╯");

      const replyColumn = hoveredLines[measured - 1]!.indexOf("reply") + 1;
      await act(async () => {
        await setup.mockMouse.moveTo(replyColumn, measured - 1);
      });
      await act(async () => {
        await Bun.sleep(0);
        await setup.renderOnce();
      });
      const actionSpans = setup.captureSpans().lines[measured - 1]?.spans ?? [];
      const replyBackground = capturedTestColorToHex(
        actionSpans.find((span) => span.text.includes("reply"))?.bg,
      );
      const editBackground = capturedTestColorToHex(
        actionSpans.find((span) => span.text.includes("edit"))?.bg,
      );
      expect(replyBackground).toBe(theme.accentMuted.toLowerCase());
      expect(editBackground).not.toBe(replyBackground);

      await act(async () => {
        await setup.mockMouse.moveTo(63, measured);
      });
      await act(async () => {
        await Bun.sleep(0);
        await setup.renderOnce();
      });
      expect(setup.captureCharFrame()).not.toContain("r reply");
    } finally {
      await act(async () => setup.renderer.destroy());
    }
  });

  test("AgentInlineNote keeps reply composers attached to their thread rails", async () => {
    const theme = resolveTheme("github-dark-default", null);
    const annotation = {
      source: "user-draft" as const,
      title: "Reply",
      newRange: [2, 2] as [number, number],
      summary: "Draft reply",
    };
    const thread = {
      noteId: "draft",
      parentId: "parent",
      depth: 2,
      hasNextSibling: false,
      ancestorHasNextSibling: [false, true],
    };
    const measured = measureAgentInlineNoteHeight({
      annotation,
      anchorSide: "new",
      layout: "unified",
      width: 60,
      threadDepth: thread.depth,
    });
    const frame = await captureFrame(
      <AgentInlineNote
        annotation={annotation}
        anchorSide="new"
        layout="unified"
        theme={theme}
        width={60}
        thread={thread}
        draft={{
          body: "Draft reply",
          focused: true,
          onCancel: () => {},
          onInput: () => {},
          onSave: () => {},
        }}
      />,
      64,
      measured + 1,
    );

    const cardLines = frame.split("\n").slice(0, measured);
    expect(cardLines[0]).toContain("│ ╰─╭─ Reply - R2");
    expect(cardLines.every((line) => line.includes("│"))).toBe(true);
  });

  test("AgentInlineNote highlights Save and Cancel independently on mouse hover", async () => {
    const theme = resolveTheme("github-dark-default", null);
    const annotation = {
      source: "user-draft" as const,
      newRange: [2, 2] as [number, number],
      summary: "Draft reply",
    };
    const measured = measureAgentInlineNoteHeight({
      annotation,
      anchorSide: "new",
      layout: "unified",
      width: 60,
    });
    const onSave = mock(() => {});
    const onCancel = mock(() => {});
    const setup = await testRender(
      <AgentInlineNote
        annotation={annotation}
        anchorSide="new"
        layout="unified"
        theme={theme}
        width={60}
        draft={{
          body: "Draft reply",
          focused: true,
          onCancel,
          onInput: () => {},
          onSave,
          saveKeyLabel: "Ctrl+S",
        }}
      />,
      { width: 64, height: measured + 1 },
    );

    try {
      await act(async () => setup.renderOnce());
      const restingLines = setup.captureCharFrame().split("\n");
      expect(restingLines[measured - 1]).toContain("Ctrl+S save Esc cancel");
      expect(restingLines[measured - 1]?.trimStart().startsWith("╰")).toBe(true);

      const saveColumn = restingLines[measured - 1]!.indexOf("save") + 1;
      await act(async () => {
        await setup.mockMouse.moveTo(saveColumn, measured - 1);
      });
      await act(async () => {
        await Bun.sleep(0);
        await setup.renderOnce();
      });
      const actionSpans = setup.captureSpans().lines[measured - 1]?.spans ?? [];
      const saveBackground = capturedTestColorToHex(
        actionSpans.find((span) => span.text.includes("save"))?.bg,
      );
      const cancelBackground = capturedTestColorToHex(
        actionSpans.find((span) => span.text.includes("cancel"))?.bg,
      );
      expect(saveBackground).toBe(theme.accentMuted.toLowerCase());
      expect(cancelBackground).not.toBe(saveBackground);

      await act(async () => setup.mockMouse.click(saveColumn, measured - 1));
      const cancelColumn = restingLines[measured - 1]!.indexOf("cancel") + 1;
      await act(async () => setup.mockMouse.click(cancelColumn, measured - 1));
      expect(onSave).toHaveBeenCalledTimes(1);
      expect(onCancel).toHaveBeenCalledTimes(1);
    } finally {
      await act(async () => setup.renderer.destroy());
    }
  });

  test("AgentInlineNote renders STML markup as the note body at its measured height", async () => {
    const theme = resolveTheme("github-dark-default", null);
    const annotation = {
      newRange: [2, 4] as [number, number],
      summary: "Plain fallback summary",
      markup:
        '<h2>Refactor</h2><list><item>keep <b>hot path</b> allocation-free</item></list><box border border-style="double">shape</box>',
    };
    const measured = measureAgentInlineNoteHeight({
      annotation,
      anchorSide: "new",
      layout: "unified",
      width: 60,
    });
    const frame = await captureFrame(
      <AgentInlineNote
        annotation={annotation}
        anchorSide="new"
        layout="unified"
        theme={theme}
        width={60}
        onClose={() => {}}
      />,
      64,
      measured + 2,
    );

    const lines = frame.split("\n").map((line) => line.trimEnd());
    expect(lines[0]).toContain("Agent note - R2–R4");
    expect(lines[2]).toContain("Refactor");
    expect(lines[3]).toContain("• keep hot path allocation-free");
    expect(lines[4]).toContain("╔");
    expect(lines[5]).toContain("║shape");
    expect(lines[6]).toContain("╚");
    // The markup body replaces the plain summary text entirely.
    expect(frame).not.toContain("Plain fallback summary");
    // The mounted card ends exactly where the planned measurement said it would.
    expect(lines[measured - 1]?.trimStart().startsWith("╰")).toBe(true);
    expect(lines.slice(measured).every((line) => line.trim() === "")).toBe(true);
  });

  test("AgentInlineNote falls back to the summary when markup renders to nothing", async () => {
    const theme = resolveTheme("github-dark-default", null);
    const annotation = {
      newRange: [2, 2] as [number, number],
      summary: "Fallback summary",
      markup: "<!-- only a comment -->",
    };
    const frame = await captureFrame(
      <AgentInlineNote
        annotation={annotation}
        anchorSide="new"
        layout="unified"
        theme={theme}
        width={60}
        onClose={() => {}}
      />,
      64,
      6,
    );

    expect(frame).toContain("Fallback summary");
  });

  test("AgentInlineNote renders draft notes as an editable composer", async () => {
    const theme = resolveTheme("github-dark-default", null);
    const file = createTestDiffFile(
      "draft",
      "src/core/cli.ts",
      "export const value = 1;\n",
      "export const value = 2;\n",
    );
    const frame = await captureFrame(
      <AgentInlineNote
        annotation={{
          newRange: [611, 611],
          source: "user-draft",
          summary: "Here's my comment. I think we should think",
        }}
        draft={{
          body: "Here's my comment. I think we should think",
          focused: true,
          onCancel: () => {},
          onInput: () => {},
          onSave: () => {},
          saveKeyLabel: "Ctrl+S",
        }}
        file={file}
        anchorSide="new"
        layout="split"
        theme={theme}
        width={96}
      />,
      100,
      12,
    );

    const lines = frame.split("\n");
    expect(lines[0]).toContain("╭─ Draft note - src/core/cli.ts R611 ");
    expect(lines[1]).toContain("│                                              │");
    expect(lines[2]).toContain("│ Here's my comment. I think we should think");
    expect(lines[3]).toContain("Ctrl+S save Esc cancel");
    const saveLine = lines.find(
      (line) => line.includes("Ctrl+S save") && line.includes("Esc cancel"),
    );
    expect(saveLine).toBeDefined();
    expect(saveLine!.indexOf("save")).toBeGreaterThan(lines[2]!.indexOf("Here's"));
    expect(saveLine?.trimStart().startsWith("╰")).toBe(true);
    expect(saveLine?.trimEnd().endsWith("╯")).toBe(true);
    expect(frame).not.toContain("┬");
    expect(frame).not.toContain("┴");
  });

  test("AgentInlineNote grows draft composer for soft-wrapped text", async () => {
    const theme = resolveTheme("github-dark-default", null);
    const file = createTestDiffFile(
      "draft-wrap",
      "src/core/cli.ts",
      "export const value = 1;\n",
      "export const value = 2;\n",
    );
    const body =
      "This draft note is long enough to soft wrap inside the composer without manually inserted newlines.";
    const frame = await captureFrame(
      <AgentInlineNote
        annotation={{ newRange: [611, 611], source: "user-draft", summary: body }}
        draft={{
          body,
          focused: true,
          onCancel: () => {},
          onInput: () => {},
          onSave: () => {},
          saveKeyLabel: "Ctrl+S",
        }}
        file={file}
        anchorSide="new"
        layout="unified"
        theme={theme}
        width={48}
      />,
      52,
      12,
    );

    const lines = frame.split("\n");
    const saveLineIndex = lines.findIndex(
      (line) => line.includes("Ctrl+S save") && line.includes("Esc cancel"),
    );
    expect(lines.some((line) => line.includes(body.slice(0, 10)))).toBe(true);
    expect(lines.some((line) => line.includes(body.slice(-10)))).toBe(true);
    expect(saveLineIndex).toBeGreaterThan(4);
  });

  test("AgentInlineNote keeps the filename and range visible in compact thread titles", async () => {
    const theme = resolveTheme("github-dark-default", null);
    const file = createTestDiffFile(
      "long-title",
      "src/a/very/long/review/path/that/must/be/truncated.ts",
      "export const value = 1;\n",
      "export const value = 2;\n",
    );
    const frame = await captureFrame(
      <AgentInlineNote
        annotation={{
          source: "user",
          newRange: [20, 24],
          summary: "Summary line",
        }}
        anchorSide="new"
        file={file}
        layout="unified"
        theme={theme}
        width={60}
        thread={{ noteId: "note", depth: 0 }}
      />,
      64,
      6,
    );

    const title = frame.split("\n")[0] ?? "";
    expect(title).toContain("Your note");
    expect(title).toContain("...");
    expect(title).toContain("truncated.ts");
    expect(title).toContain("R20–R24");
  });

  test("AgentInlineNote shows author name in title when author is set", async () => {
    const theme = resolveTheme("github-dark-default", null);
    const frame = await captureFrame(
      <AgentInlineNote
        annotation={{
          newRange: [2, 4],
          summary: "Summary line",
          author: "sonnet",
        }}
        anchorSide="new"
        layout="split"
        theme={theme}
        width={96}
        onClose={() => {}}
      />,
      100,
      5,
    );

    const lines = frame.split("\n");
    expect(lines[0]).toContain("sonnet");
    expect(lines[0]).not.toContain("AI note");
  });

  test("AgentInlineNote falls back to 'Agent note' when author is absent", async () => {
    const theme = resolveTheme("github-dark-default", null);
    const frame = await captureFrame(
      <AgentInlineNote
        annotation={{
          newRange: [2, 4],
          summary: "Summary line",
        }}
        anchorSide="new"
        layout="split"
        theme={theme}
        width={96}
        onClose={() => {}}
      />,
      100,
      5,
    );

    const lines = frame.split("\n");
    expect(lines[0]).toContain("Agent note");
  });

  test("AgentInlineNote includes index when multiple notes share a hunk", async () => {
    const theme = resolveTheme("github-dark-default", null);
    const frame = await captureFrame(
      <AgentInlineNote
        annotation={{
          newRange: [2, 4],
          summary: "Summary line",
          author: "sonnet",
        }}
        anchorSide="new"
        layout="split"
        noteCount={2}
        noteIndex={0}
        theme={theme}
        width={96}
        onClose={() => {}}
      />,
      100,
      5,
    );

    const lines = frame.split("\n");
    expect(lines[0]).toContain("sonnet");
    expect(lines[0]).toContain("1/2");
  });

  test("AgentInlineNote preserves special characters in author", async () => {
    const theme = resolveTheme("github-dark-default", null);
    const frame = await captureFrame(
      <AgentInlineNote
        annotation={{
          newRange: [2, 4],
          summary: "Summary line",
          author: "prism (arbiter)",
        }}
        anchorSide="new"
        layout="split"
        theme={theme}
        width={96}
        onClose={() => {}}
      />,
      100,
      5,
    );

    const lines = frame.split("\n");
    expect(lines[0]).toContain("prism (arbiter)");
  });

  test("AgentCard shows author in title when set", async () => {
    const theme = resolveTheme("github-dark-default", null);
    const frame = await captureFrame(
      <AgentCard
        locationLabel="alpha.ts +2"
        rationale="Why alpha.ts changed"
        summary="Annotation for alpha.ts"
        author="sonnet"
        theme={theme}
        width={34}
        onClose={() => {}}
      />,
      40,
      12,
    );

    const lines = frame
      .split("\n")
      .slice(0, 8)
      .map((line) => line.trimEnd());
    expect(lines[1]).toContain("sonnet");
    expect(lines[1]).not.toContain("AI note");
  });

  test("AgentCard falls back to 'AI note' when author absent", async () => {
    const theme = resolveTheme("github-dark-default", null);
    const frame = await captureFrame(
      <AgentCard
        locationLabel="alpha.ts +2"
        rationale="Why alpha.ts changed"
        summary="Annotation for alpha.ts"
        theme={theme}
        width={34}
        onClose={() => {}}
      />,
      40,
      12,
    );

    const lines = frame
      .split("\n")
      .slice(0, 8)
      .map((line) => line.trimEnd());
    expect(lines[1]).toContain("AI note");
  });

  test("DiffPane renders all visible hunk notes across the review stream", async () => {
    const bootstrap = createBootstrap();
    bootstrap.changeset.files[1]!.agent = {
      path: "beta.ts",
      summary: "beta.ts note",
      annotations: [
        {
          newRange: [1, 1],
          summary: "Annotation for beta.ts",
          rationale: "Why beta.ts changed",
          tags: ["review"],
          confidence: "high",
        },
      ],
    };

    const theme = resolveTheme("github-dark-default", null);
    const frame = await captureFrame(
      <DiffPane
        diffContentWidth={88}
        files={bootstrap.changeset.files}
        headerLabelWidth={48}
        headerStatsWidth={16}
        layout="split"
        scrollRef={createRef()}
        selectedFileId="alpha"
        selectedHunkIndex={0}
        separatorWidth={84}
        showAgentNotes={true}
        showLineNumbers={true}
        showHunkHeaders={true}
        wrapLines={false}
        wrapToggleScrollTop={null}
        theme={theme}
        width={92}
        onSelectFile={() => {}}
      />,
      96,
      28,
    );

    expect(frame).toContain("Agent note - alpha.ts R2");
    expect(frame).toContain("Annotation for alpha.ts");
    expect(frame).toContain("Why alpha.ts changed");
    expect(frame.indexOf("Agent note - alpha.ts R2")).toBeGreaterThan(
      frame.indexOf("2 + export const add = true;"),
    );
    expect(frame).toContain("Agent note - beta.ts R1");
    expect(frame).toContain("Annotation for beta.ts");
    expect(frame).toContain("Why beta.ts changed");
    expect(frame).not.toContain("alpha.ts note");
    expect(frame).not.toContain("review");
    expect(frame).not.toContain("confidence");
  });

  test("DiffPane lets reviewers delete stored agent notes but not parents with replies", () => {
    const onRemoveLiveNote = mock(() => {});
    const leafActions = storedReviewNoteActions({
      editable: false,
      hasReplies: false,
      noteId: "agent:leaf",
      onRemoveLiveNote,
      source: "agent",
    });

    expect(leafActions?.onEdit).toBeUndefined();
    leafActions?.onDelete?.();
    expect(onRemoveLiveNote).toHaveBeenCalledWith("agent:leaf");

    const parentActions = storedReviewNoteActions({
      editable: false,
      hasReplies: true,
      noteId: "agent:parent",
      onRemoveLiveNote,
      source: "agent",
    });
    expect(parentActions?.onDelete).toBeUndefined();
  });

  test("DiffPane split inline notes hand off directly from the anchored row without shifting it", async () => {
    const bootstrap = createBootstrap();
    const theme = resolveTheme("github-dark-default", null);
    const frame = await captureFrame(
      <DiffPane
        diffContentWidth={88}
        files={bootstrap.changeset.files}
        headerLabelWidth={48}
        headerStatsWidth={16}
        layout="split"
        scrollRef={createRef()}
        selectedFileId="alpha"
        selectedHunkIndex={0}
        separatorWidth={84}
        showAgentNotes={true}
        showLineNumbers={true}
        showHunkHeaders={true}
        wrapLines={false}
        wrapToggleScrollTop={null}
        theme={theme}
        width={92}
        onSelectFile={() => {}}
      />,
      96,
      16,
    );

    const lines = frame.split("\n");
    const noteTopIndex = lines.findIndex(
      (line) => line.includes("╭") && (line.includes("╮") || line.includes("┬")),
    );
    expect(noteTopIndex).toBeGreaterThan(0);
    expect(lines[noteTopIndex - 1]).toContain("export const add = true;");
    expect(lines[noteTopIndex - 1]?.trim()).not.toBe("│");

    const changedLine = lines.find((line) => line.includes("export const alpha = 2;"));
    const annotatedLine = lines.find((line) => line.includes("export const add = true;"));
    expect(changedLine).toBeDefined();
    expect(annotatedLine).toBeDefined();
    expect(changedLine?.indexOf("+ export const")).toBe(annotatedLine?.indexOf("+ export const"));
  });

  test("DiffPane shows all inline notes when a hunk has multiple notes", async () => {
    const bootstrap = createBootstrap();
    const theme = resolveTheme("github-dark-default", null);
    const file = bootstrap.changeset.files[0]!;
    file.agent = {
      ...file.agent!,
      annotations: [
        {
          newRange: [2, 2],
          summary: "First note",
          rationale: "First rationale.",
        },
        {
          newRange: [2, 2],
          summary: "Second note",
          rationale: "Second rationale.",
        },
      ],
    };

    const frame = await captureFrame(
      <DiffPane
        diffContentWidth={88}
        files={bootstrap.changeset.files}
        headerLabelWidth={48}
        headerStatsWidth={16}
        layout="split"
        scrollRef={createRef()}
        selectedFileId="alpha"
        selectedHunkIndex={0}
        separatorWidth={84}
        showAgentNotes={true}
        showLineNumbers={true}
        showHunkHeaders={true}
        wrapLines={false}
        wrapToggleScrollTop={null}
        theme={theme}
        width={92}
        onSelectFile={() => {}}
      />,
      96,
      24,
    );

    expect(frame).toContain("Agent note 1/2");
    expect(frame).toContain("Agent note 2/2");
    expect(frame).toContain("First note");
    expect(frame).toContain("First rationale.");
    expect(frame).toContain("Second note");
    expect(frame).toContain("Second rationale.");
  });

  test("MenuBar renders a responsive overflow for hidden top menus", async () => {
    const theme = resolveTheme("github-dark-default", null);
    const frame = await captureFrame(
      <MenuBar
        activeMenuId={null}
        menuSpecs={[
          { id: "file", left: 1, width: 6, label: "File" },
          { id: "view", left: 7, width: 6, label: "View" },
          { id: "navigate", left: 13, width: 10, label: "Navigate" },
          { id: "commit", left: 23, width: 8, label: "Commit" },
          { id: "help", left: 31, width: 6, label: "Help" },
        ]}
        terminalWidth={20}
        theme={theme}
        topTitle="history"
        onHoverMenu={() => {}}
        onToggleMenu={() => {}}
      />,
      20,
      2,
    );
    expect(frame).toContain("File");
    expect(frame).toContain("…");
    expect(frame).not.toContain("Navigate");
  });

  test("MenuBar overflow cycles through every hidden menu by mouse", async () => {
    const theme = resolveTheme("github-dark-default", null);
    const toggled: string[] = [];
    const clickOverflow = async (activeMenuId: MenuId | null) => {
      const setup = await testRender(
        <MenuBar
          activeMenuId={activeMenuId}
          menuSpecs={[
            { id: "file", left: 1, width: 6, label: "File" },
            { id: "view", left: 7, width: 6, label: "View" },
            { id: "navigate", left: 13, width: 10, label: "Navigate" },
            { id: "commit", left: 23, width: 8, label: "Commit" },
            { id: "help", left: 31, width: 6, label: "Help" },
          ]}
          terminalWidth={20}
          theme={theme}
          topTitle="history"
          onHoverMenu={() => {}}
          onToggleMenu={(id) => toggled.push(id)}
        />,
        { width: 20, height: 2 },
      );
      try {
        await act(async () => {
          await setup.renderOnce();
          await setup.mockMouse.click(14, 0);
        });
      } finally {
        setup.renderer.destroy();
      }
    };
    await clickOverflow(null);
    await clickOverflow("navigate");
    await clickOverflow("commit");
    expect(toggled).toEqual(["navigate", "commit", "help"]);
  });

  test("MenuDropdown renders checked items and key hints", async () => {
    const theme = resolveTheme("github-dark-default", null);
    const frame = await captureFrame(
      <MenuDropdown
        activeMenuId="view"
        activeMenuEntries={[
          { kind: "item", label: "Unified view", hint: "1", checked: false, action: () => {} },
          { kind: "item", label: "Split view", hint: "2", checked: true, action: () => {} },
          { kind: "item", label: "Line numbers", hint: "l", checked: true, action: () => {} },
          { kind: "item", label: "Line wrapping", hint: "w", checked: false, action: () => {} },
          { kind: "item", label: "Hunk metadata", hint: "m", checked: true, action: () => {} },
        ]}
        activeMenuItemIndex={0}
        activeMenuSpec={{ id: "view", left: 2, width: 6, label: "View" }}
        activeMenuWidth={24}
        terminalWidth={30}
        theme={theme}
        onHoverItem={() => {}}
        onSelectItem={() => {}}
      />,
      30,
      8,
    );

    expect(frame).toContain("[x] Split view");
    expect(frame).toContain("[ ] Unified view");
    expect(frame).toContain("[x] Line numbers");
    expect(frame).toContain("[ ] Line wrapping");
    expect(frame).toContain("[x] Hunk metadata");
    expect(frame).toContain("1");
    expect(frame).toContain("2");
    expect(frame).toContain("l");
    expect(frame).toContain("w");
    expect(frame).toContain("m");
  });

  test("MenuDropdown repositions wide menus to stay inside the terminal", async () => {
    const theme = resolveTheme("github-dark-default", null);
    const frame = await captureFrame(
      <MenuDropdown
        activeMenuId="agent"
        activeMenuEntries={[
          { kind: "item", label: "Next annotated file", action: () => {} },
          { kind: "item", label: "Previous annotated file", action: () => {} },
        ]}
        activeMenuItemIndex={0}
        activeMenuSpec={{ id: "agent", left: 22, width: 7, label: "Agent" }}
        activeMenuWidth={30}
        terminalWidth={34}
        theme={theme}
        onHoverItem={() => {}}
        onSelectItem={() => {}}
      />,
      34,
      6,
    );

    expect(frame).toContain("Next annotated file");
    expect(frame).toContain("Previous annotated file");
    expect(frame).toContain("┐");
    expect(frame).toContain("┘");
  });

  test("MenuDropdown windows the active item inside a narrow terminal", async () => {
    const theme = resolveTheme("github-dark-default", null);
    const entries = Array.from({ length: 8 }, (_, index) => ({
      kind: "item" as const,
      label: `Item ${index}`,
      action: () => {},
    }));
    const frame = await captureFrame(
      <MenuDropdown
        activeMenuId="view"
        activeMenuEntries={entries}
        activeMenuItemIndex={7}
        activeMenuSpec={{ id: "view", left: 15, width: 6, label: "View" }}
        activeMenuWidth={30}
        terminalHeight={6}
        terminalWidth={16}
        theme={theme}
        onHoverItem={() => {}}
        onSelectItem={() => {}}
      />,
      16,
      6,
    );
    expect(frame).toContain("Item 7");
    expect(frame.split("\n").every((line) => line.length <= 16)).toBe(true);
  });

  test("HelpDialog renders every documented control row without overlap", async () => {
    const theme = resolveTheme("github-dark-default", null);
    const frame = await captureFrame(
      <HelpDialog
        commands={builtinCommandMatchProbes()}
        terminalHeight={41}
        terminalWidth={76}
        theme={theme}
        onClose={() => {}}
      />,
      76,
      41,
    );

    const expectedRows = [
      "Controls help",
      "[Esc]",
      "Navigation",
      "Up / Down                move through lines and notes",
      "PageDown / Space / f     page down",
      "PageUp / b / Shift+Space page up",
      "d / u                    half page down / up",
      "[ / ]                    previous / next hunk",
      ", / .                    previous / next file",
      "{ / }                    annotated hunk / exact note",
      "< / >                    previous / next conversation",
      "Left / Right             scroll code sideways (Shift = faster)",
      "g / Home                 jump to start",
      "G / End                  jump to end",
      "Mouse",
      "Wheel                    scroll vertically",
      "Shift+Wheel              scroll code horizontally",
      "View",
      "1 / 2 / 0                unified / split / auto",
      "s / t                    sidebar / theme selector",
      "a                        toggle AI notes",
      "z                        toggle unchanged context",
      "l / w / m / M            lines / wrap / metadata / menu",
      "e                        open file in $EDITOR",
      "Review",
      "c                        create review note",
      "Ctrl+S                   save draft note",
      "Tab                      toggle files/filter focus",
      "F10                      open menus",
      "r                        reload the review",
      "q                        quit",
    ] as const;

    for (const expectedRow of expectedRows) {
      expect(frame).toContain(expectedRow);
    }

    const lines = frame.split("\n");
    const blankModalRow = /│\s+│/;
    const mouseHeaderIndex = lines.findIndex((line) => line.includes("│ Mouse"));
    const viewHeaderIndex = lines.findIndex((line) => line.includes("│ View"));
    const reviewHeaderIndex = lines.findIndex((line) => line.includes("│ Review"));

    expect(lines[mouseHeaderIndex - 1]).toMatch(blankModalRow);
    expect(lines[viewHeaderIndex - 1]).toMatch(blankModalRow);
    expect(lines[reviewHeaderIndex - 1]).toMatch(blankModalRow);
    expect(frame).not.toContain("linese/Awrapt/smetadata");
  });

  test("HelpDialog renders surface-supplied sections without review controls", async () => {
    const theme = resolveTheme("github-dark-default", null);
    const frame = await captureFrame(
      <HelpDialog
        sections={[{ title: "Commit", rows: [{ keys: "Enter", description: "open commit" }] }]}
        terminalHeight={16}
        terminalWidth={60}
        theme={theme}
        onClose={() => {}}
      />,
      60,
      16,
    );

    expect(frame).toContain("Commit");
    expect(frame).toContain("Enter");
    expect(frame).toContain("open commit");
    expect(frame).not.toContain("Review");
  });

  test("shared help and theme dialogs clamp into narrow terminals", async () => {
    const theme = resolveTheme("github-dark-default", null);
    const help = await captureFrame(
      <HelpDialog
        sections={[{ title: "Commit", rows: [{ keys: "Enter", description: "open commit" }] }]}
        terminalHeight={8}
        terminalWidth={20}
        theme={theme}
        onClose={() => {}}
      />,
      20,
      8,
    );
    const selector = await captureFrame(
      <ThemeSelectorDialog
        items={[{ id: "dark", label: "Dark", description: "Built-in", active: true }]}
        selectedIndex={0}
        terminalHeight={8}
        terminalWidth={20}
        theme={theme}
        onAcceptItem={() => {}}
        onClose={() => {}}
        onPreviewItem={() => {}}
      />,
      20,
      8,
    );
    expect(help).toContain("Commit");
    expect(selector).toContain("Dark");
    expect([...help.split("\n"), ...selector.split("\n")].every((line) => line.length <= 20)).toBe(
      true,
    );
  });

  test("HelpDialog shows the keys a remapped command actually answers to", async () => {
    const theme = resolveTheme("github-dark-default", null);
    const { keys } = resolveCommandKeys({
      defaults: builtinCommandKeyDefaults(),
      userBindings: { "hunk.app.quit": "ctrl+x" },
    });
    const frame = await captureFrame(
      <HelpDialog
        commands={builtinCommandMatchProbes(keys)}
        terminalHeight={41}
        terminalWidth={76}
        theme={theme}
        onClose={() => {}}
      />,
      76,
      41,
    );

    expect(frame).toContain("Ctrl+X");
    expect(frame).not.toMatch(/q\s+quit/);
  });

  test.each([
    [undefined, "No changes to review."],
    ["No files match the current filter.", "No files match the current filter."],
  ])(
    "DiffPane distinguishes empty reviews from filtered reviews (%s)",
    async (message, expected) => {
      const theme = resolveTheme("github-dark-default", null);
      const frame = await captureFrame(
        <DiffPane
          diffContentWidth={72}
          files={[]}
          emptyStateMessage={message}
          headerLabelWidth={40}
          headerStatsWidth={16}
          layout="split"
          scrollRef={createRef()}
          selectedFileId={undefined}
          selectedHunkIndex={0}
          separatorWidth={68}
          showAgentNotes={false}
          showLineNumbers={true}
          showHunkHeaders={true}
          wrapLines={false}
          wrapToggleScrollTop={null}
          theme={theme}
          width={76}
          onSelectFile={() => {}}
        />,
        80,
        10,
      );

      expect(frame).toContain(expected);
    },
  );

  test("DiffPane can hide line numbers while keeping diff signs visible", async () => {
    const bootstrap = createBootstrap();
    const theme = resolveTheme("github-dark-default", null);
    const frame = await captureFrame(
      <DiffPane
        diffContentWidth={72}
        files={bootstrap.changeset.files}
        headerLabelWidth={40}
        headerStatsWidth={16}
        layout="split"
        scrollRef={createRef()}
        selectedFileId="alpha"
        selectedHunkIndex={0}
        separatorWidth={68}
        showAgentNotes={false}
        showLineNumbers={false}
        showHunkHeaders={true}
        wrapLines={false}
        wrapToggleScrollTop={null}
        theme={theme}
        width={76}
        onSelectFile={() => {}}
      />,
      80,
      18,
    );

    expect(frame).not.toContain("1 - export const alpha = 1;");
    expect(frame).not.toContain("1 + export const alpha = 2;");
    expect(frame).toContain("- export const alpha = 1;");
    expect(frame).toContain("+ export const alpha = 2;");
  });

  test("DiffPane can wrap long diff lines onto continuation rows", async () => {
    const bootstrap = createWrapBootstrap();
    const theme = resolveTheme("github-dark-default", null);
    const frame = await captureFrame(
      <DiffPane
        diffContentWidth={48}
        files={bootstrap.changeset.files}
        headerLabelWidth={24}
        headerStatsWidth={12}
        layout="split"
        scrollRef={createRef()}
        selectedFileId="wrap"
        selectedHunkIndex={0}
        separatorWidth={44}
        showAgentNotes={false}
        showLineNumbers={true}
        showHunkHeaders={true}
        wrapLines={true}
        wrapToggleScrollTop={null}
        theme={theme}
        width={52}
        onSelectFile={() => {}}
      />,
      56,
      20,
    );

    expect(frame).toContain("1 + export const messag");
    expect(frame).toContain("e = 'this is a very");
    expect(frame).toContain("long wrapped line");
    expect(frame).toContain("coverage';");
  });

  test("DiffPane can hide hunk metadata rows without hiding code lines", async () => {
    const bootstrap = createBootstrap();
    const theme = resolveTheme("github-dark-default", null);
    const frame = await captureFrame(
      <DiffPane
        diffContentWidth={72}
        files={bootstrap.changeset.files}
        headerLabelWidth={40}
        headerStatsWidth={16}
        layout="split"
        scrollRef={createRef()}
        selectedFileId="alpha"
        selectedHunkIndex={0}
        separatorWidth={68}
        showAgentNotes={false}
        showLineNumbers={true}
        showHunkHeaders={false}
        wrapLines={false}
        wrapToggleScrollTop={null}
        theme={theme}
        width={76}
        onSelectFile={() => {}}
      />,
      80,
      18,
    );

    expect(frame).not.toContain("@@ -1,1 +1,2 @@");
    expect(frame).not.toContain("@@ -1,1 +1,1 @@");
    expect(frame).toContain("1 - export const alpha = 1;");
    expect(frame).toContain("1 + export const alpha = 2;");
  });

  test("DiffSectionBody renders unified-mode wrapped continuation rows", async () => {
    const file = createWrapBootstrap().changeset.files[0]!;
    const theme = resolveTheme("github-dark-default", null);
    const frame = await captureFrame(
      <DiffSectionBody
        file={file}
        layout="unified"
        theme={theme}
        width={48}
        selectedHunkIndex={0}
        wrapLines={true}
        scrollable={false}
      />,
      52,
      18,
    );

    const addedLines = frame
      .split("\n")
      .filter(
        (line) =>
          line.includes("export const message = 'this is a very") || /^▌\s{6,}\S/.test(line),
      );

    expect(frame).toContain("1   -  export const message = 'short';");
    expect(addedLines[0]).toContain("1 +  export const message = 'this is a very l");
    expect(addedLines.length).toBeGreaterThanOrEqual(3);
    expect(addedLines.slice(1).some((line) => line.includes("ong wrapped line"))).toBe(true);
    expect(addedLines.slice(1).some((line) => line.includes("age';"))).toBe(true);
  });

  test("DiffSectionBody can reveal offscreen code columns in nowrap mode", async () => {
    const file = createWrapBootstrap().changeset.files[0]!;
    const theme = resolveTheme("github-dark-default", null);

    const baseFrame = await captureFrame(
      <DiffSectionBody
        file={file}
        layout="unified"
        theme={theme}
        width={48}
        selectedHunkIndex={0}
        wrapLines={false}
        scrollable={false}
      />,
      52,
      12,
    );
    const shiftedFrame = await captureFrame(
      <DiffSectionBody
        file={file}
        layout="unified"
        theme={theme}
        width={48}
        selectedHunkIndex={0}
        wrapLines={false}
        codeHorizontalOffset={48}
        scrollable={false}
      />,
      52,
      12,
    );

    expect(baseFrame).toContain("this is a very");
    expect(baseFrame).not.toContain("diff rendering coverage';");
    expect(shiftedFrame).toContain("coverage';");
    expect(shiftedFrame).not.toContain("this is a very");
  });

  test("split view wraps the same long diff line across more rows than unified view at the same width", async () => {
    const file = createWrapBootstrap().changeset.files[0]!;
    const theme = resolveTheme("github-dark-default", null);
    const width = 64;

    const splitFrame = await captureFrame(
      <DiffSectionBody
        file={file}
        layout="split"
        theme={theme}
        width={width}
        selectedHunkIndex={0}
        wrapLines={true}
        scrollable={false}
      />,
      width + 4,
      18,
    );
    const unifiedFrame = await captureFrame(
      <DiffSectionBody
        file={file}
        layout="unified"
        theme={theme}
        width={width}
        selectedHunkIndex={0}
        wrapLines={true}
        scrollable={false}
      />,
      width + 4,
      18,
    );

    const splitContinuationRows = splitFrame.split("\n").filter((line) => /^▌\s+▌\s+\S/.test(line));
    const unifiedContinuationRows = unifiedFrame
      .split("\n")
      .filter((line) => /^▌\s{6,}\S/.test(line));

    expect(splitFrame).toContain("1 + export const message = 't");
    expect(unifiedFrame).toContain("1 +  export const message = 'this is a very long wrapped line");
    expect(splitContinuationRows.length).toBeGreaterThan(unifiedContinuationRows.length);
  });

  test("DiffSectionBody anchors range-less notes to the first visible row when hunk headers are hidden", async () => {
    const file = createTestDiffFile(
      "note-fallback",
      "note-fallback.ts",
      "export const value = 1;\n",
      "export const value = 2;\nexport const added = true;\n",
    );
    const theme = resolveTheme("github-dark-default", null);
    const frame = await captureFrame(
      <DiffSectionBody
        file={file}
        layout="split"
        theme={theme}
        width={88}
        selectedHunkIndex={0}
        visibleAgentNotes={[
          createVisibleAgentNote(file.metadata.hunks, {
            id: "note:ungrounded",
            annotation: {
              summary: "Ungrounded note",
              rationale: "Falls back to the first visible row.",
            },
          }),
        ]}
        showHunkHeaders={false}
        scrollable={false}
      />,
      92,
      18,
    );

    expect(frame).not.toContain("@@ -1,1 +1,2 @@");
    expect(frame).toContain("Agent note - note-fallback.ts hunk");
    expect(frame).toContain("Ungrounded note");
    expect(frame).toContain("Falls back to the first visible");
    expect(frame).toContain("row.");
    expect(frame.indexOf("Agent note - note-fallback.ts hunk")).toBeGreaterThan(
      frame.indexOf("1 - export const value = 1;"),
    );
  });

  test("DiffSectionBody shows contextual messages when there is no selected file or no textual hunks", async () => {
    const theme = resolveTheme("github-dark-default", null);

    const noFileFrame = await captureFrame(
      <DiffSectionBody
        file={undefined}
        layout="split"
        theme={theme}
        width={72}
        selectedHunkIndex={0}
        scrollable={false}
      />,
      76,
      6,
    );
    expect(noFileFrame).toContain("No file selected.");

    const renameOnlyFrame = await captureFrame(
      <DiffSectionBody
        file={createEmptyDiffFile("rename-pure")}
        layout="split"
        theme={theme}
        width={72}
        selectedHunkIndex={0}
        scrollable={false}
      />,
      76,
      6,
    );
    expect(renameOnlyFrame).toContain("This change only renames the file.");

    const newFileFrame = await captureFrame(
      <DiffSectionBody
        file={createEmptyDiffFile("new")}
        layout="split"
        theme={theme}
        width={72}
        selectedHunkIndex={0}
        scrollable={false}
      />,
      76,
      6,
    );
    expect(newFileFrame).toContain("The file is marked as new.");

    const deletedFileFrame = await captureFrame(
      <DiffSectionBody
        file={createEmptyDiffFile("deleted")}
        layout="split"
        theme={theme}
        width={72}
        selectedHunkIndex={0}
        scrollable={false}
      />,
      76,
      6,
    );
    expect(deletedFileFrame).toContain("The file is marked as deleted.");

    const binaryFileFrame = await captureFrame(
      <DiffSectionBody
        file={{
          ...createEmptyDiffFile("change"),
          id: "empty:binary",
          isBinary: true,
          path: "image.png",
        }}
        layout="split"
        theme={theme}
        width={72}
        selectedHunkIndex={0}
        scrollable={false}
      />,
      76,
      6,
    );
    expect(binaryFileFrame).toContain("Binary file skipped");
  });

  test("DiffSectionBody shows the expand chevron only when a source fetcher is attached", async () => {
    const { file: baseFile } = createExpandableContextDiffFile("expand-affordance", "expand.ts");
    const theme = resolveTheme("github-dark-default", null);

    const noFetcherFrame = await captureFrame(
      <DiffSectionBody
        file={baseFile}
        layout="split"
        theme={theme}
        width={120}
        selectedHunkIndex={0}
        scrollable={false}
      />,
      120,
      40,
    );
    expect(noFetcherFrame).toContain("unchanged lines");
    expect(noFetcherFrame).not.toContain("▸");

    const fileWithFetcher = {
      ...baseFile,
      sourceFetcher: createTestSourceFetcher(() => null),
    };

    const expandableFrame = await captureFrame(
      <DiffSectionBody
        file={fileWithFetcher}
        layout="split"
        theme={theme}
        width={120}
        selectedHunkIndex={0}
        scrollable={false}
        onToggleGap={() => {}}
      />,
      120,
      40,
    );
    expect(expandableFrame).toContain("▸");
  });

  test("DiffSectionBody hides add-note affordances on collapsed and hunk-header rows", async () => {
    const expandable = createExpandableContextDiffFile("meta-hover", "meta-hover.ts");
    const file = {
      ...expandable.file,
      sourceFetcher: createTestSourceFetcher(() => expandable.after),
    };
    const theme = resolveTheme("github-dark-default", null);
    const setup = await testRender(
      <DiffSectionBody
        file={file}
        layout="split"
        theme={theme}
        width={120}
        selectedHunkIndex={0}
        scrollable={false}
        onStartUserNoteAtHunk={() => {}}
        onToggleGap={() => {}}
      />,
      { width: 120, height: 40 },
    );

    try {
      await act(async () => {
        await setup.renderOnce();
      });

      const frame = setup.captureCharFrame();
      const frameLines = frame.split("\n");
      const collapsedY = frameLines.findIndex((line) => line.includes("unchanged lines"));
      const hunkHeaderY = frameLines.findIndex((line) => line.includes("@@"));
      const codeY = frameLines.findIndex((line) => line.includes("line 5 modified"));
      expect(collapsedY).toBeGreaterThanOrEqual(0);
      expect(hunkHeaderY).toBeGreaterThanOrEqual(0);
      expect(codeY).toBeGreaterThanOrEqual(0);

      await act(async () => {
        await setup.mockMouse.moveTo(4, collapsedY);
        await setup.renderOnce();
      });
      expect(setup.captureCharFrame()).not.toContain("[+]");

      await act(async () => {
        await setup.mockMouse.moveTo(4, hunkHeaderY);
        await setup.renderOnce();
      });
      expect(setup.captureCharFrame()).not.toContain("[+]");

      let codeHoverFrame = "";
      for (const y of [codeY, codeY + 1]) {
        for (const x of [4, 16, 48, 76]) {
          await act(async () => {
            await setup.mockMouse.moveTo(x, y);
            await setup.renderOnce();
          });
          codeHoverFrame = setup.captureCharFrame();
          if (codeHoverFrame.includes("[+]")) {
            break;
          }
        }
        if (codeHoverFrame.includes("[+]")) {
          break;
        }
      }
      expect(codeHoverFrame).toContain("[+]");
    } finally {
      await act(async () => {
        setup.renderer.destroy();
      });
    }
  });

  test("DiffSectionBody toggles a collapsed gap when clicked", async () => {
    const expandable = createExpandableContextDiffFile("expand-click", "expand-click.ts");
    const file = {
      ...expandable.file,
      sourceFetcher: createTestSourceFetcher(() => expandable.after),
    };
    const toggledGaps: string[] = [];
    const theme = resolveTheme("github-dark-default", null);
    const setup = await testRender(
      <DiffSectionBody
        file={file}
        layout="split"
        theme={theme}
        width={120}
        selectedHunkIndex={0}
        scrollable={false}
        onToggleGap={(gapKey) => {
          toggledGaps.push(gapKey);
        }}
      />,
      { width: 120, height: 40 },
    );

    try {
      await act(async () => {
        await setup.renderOnce();
      });

      const frame = setup.captureCharFrame();
      const gapLineIndex = frame.split("\n").findIndex((line) => line.includes("▸"));
      expect(gapLineIndex).toBeGreaterThanOrEqual(0);

      for (const y of [gapLineIndex, gapLineIndex + 1]) {
        for (const x of [2, 8, 24]) {
          await act(async () => {
            await setup.mockMouse.click(x, y);
          });
          if (toggledGaps.length > 0) {
            break;
          }
        }
        if (toggledGaps.length > 0) {
          break;
        }
      }

      expect(toggledGaps).toEqual(["before:0"]);
    } finally {
      await act(async () => {
        setup.renderer.destroy();
      });
    }
  });

  test("DiffSectionBody highlights expanded unchanged source rows", async () => {
    const beforeLines = Array.from({ length: 30 }, (_, index) =>
      index === 0
        ? "export const expandedMarker = 1;"
        : `export const line${index + 1} = ${index + 1};`,
    );
    const afterLines = [...beforeLines];
    afterLines[4] = "export const line5 = 999;";
    const after = lines(...afterLines);
    const file = buildTestDiffFile({
      after,
      before: lines(...beforeLines),
      context: 3,
      id: "expanded-highlight",
      path: "expanded-highlight.ts",
    });
    const theme = resolveTheme("github-dark-default", null);
    const setup = await testRender(
      <DiffSectionBody
        file={file}
        layout="split"
        theme={theme}
        width={140}
        selectedHunkIndex={0}
        expandedGapKeys={new Set(["before:0"])}
        sourceStatus={{ kind: "loaded", text: after }}
        scrollable={false}
      />,
      { width: 144, height: 20 },
    );

    try {
      let highlighted = false;
      for (let iteration = 0; iteration < 400; iteration += 1) {
        await act(async () => {
          await setup.renderOnce();
          await Bun.sleep(0);
          await setup.renderOnce();
          await Bun.sleep(0);
        });

        if (frameHasHighlightedMarker(setup.captureSpans(), "expandedMarker")) {
          highlighted = true;
          break;
        }
      }

      expect(highlighted).toBe(true);
    } finally {
      await act(async () => {
        setup.renderer.destroy();
      });
    }
  });

  test("DiffSectionBody renders word-diff spans with a visibly different background in split view", async () => {
    const file = createTestDiffFile(
      "word-diff",
      "word-diff.ts",
      "export const answer = 41;\nexport const stable = true;\n",
      "export const answer = 42;\nexport const stable = true;\n",
    );
    const theme = resolveTheme("github-dark-default", null);
    const setup = await testRender(
      <DiffSectionBody
        file={file}
        layout="split"
        theme={theme}
        width={120}
        selectedHunkIndex={0}
        scrollable={false}
      />,
      { width: 124, height: 10 },
    );

    try {
      let removedBackgroundDistance: number | null = null;
      let addedBackgroundDistance: number | null = null;

      for (let iteration = 0; iteration < 200; iteration += 1) {
        await act(async () => {
          await setup.renderOnce();
          await Bun.sleep(0);
          await setup.renderOnce();
          await Bun.sleep(0);
        });

        const frame = setup.captureSpans();
        removedBackgroundDistance = renderedWordDiffBackgroundDistance(frame, "41");
        addedBackgroundDistance = renderedWordDiffBackgroundDistance(frame, "42");

        if (
          removedBackgroundDistance !== null &&
          addedBackgroundDistance !== null &&
          removedBackgroundDistance > 0 &&
          addedBackgroundDistance > 0
        ) {
          break;
        }
      }

      expect(removedBackgroundDistance).toBeGreaterThanOrEqual(28);
      expect(addedBackgroundDistance).toBeGreaterThanOrEqual(28);
    } finally {
      await act(async () => {
        setup.renderer.destroy();
      });
    }
  });

  test("DiffSectionBody reuses highlighted rows after unmounting and remounting a file section", async () => {
    const file = createTestDiffFile(
      "cache",
      "cache.ts",
      "export const cacheMarker = 1;\nexport function cacheKeep(value: number) { return value + 1; }\n",
      "export const cacheMarker = 2;\nexport function cacheKeep(value: number) { return value * 2; }\n",
    );
    const theme = resolveTheme("github-dark-default", null);

    const firstSetup = await testRender(
      <DiffSectionBody
        file={file}
        layout="split"
        theme={theme}
        width={180}
        selectedHunkIndex={0}
        scrollable={false}
      />,
      { width: 184, height: 10 },
    );

    try {
      let ready = false;
      for (let iteration = 0; iteration < 400; iteration += 1) {
        await act(async () => {
          await firstSetup.renderOnce();
          await Bun.sleep(0);
          await firstSetup.renderOnce();
          await Bun.sleep(0);
        });

        if (frameHasHighlightedMarker(firstSetup.captureSpans(), "cacheMarker")) {
          ready = true;
          break;
        }
      }

      expect(ready).toBe(true);
    } finally {
      await act(async () => {
        firstSetup.renderer.destroy();
      });
    }

    const secondSetup = await testRender(
      <DiffSectionBody
        file={file}
        layout="split"
        theme={theme}
        width={180}
        selectedHunkIndex={0}
        shouldLoadHighlight={false}
        scrollable={false}
      />,
      { width: 184, height: 10 },
    );

    try {
      await act(async () => {
        await secondSetup.renderOnce();
      });

      expect(frameHasHighlightedMarker(secondSetup.captureSpans(), "cacheMarker")).toBe(true);
    } finally {
      await act(async () => {
        secondSetup.renderer.destroy();
      });
    }
  });

  test("DiffPane prefetches highlight data for files approaching the viewport before they mount", async () => {
    const files = createHighlightPrefetchWindowFiles();
    const theme = resolveTheme("github-dark-default", null);
    const setup = await testRender(
      <DiffPane
        {...createDiffPaneProps(files, theme, {
          diffContentWidth: 92,
          separatorWidth: 88,
          width: 96,
        })}
      />,
      { width: 100, height: 10 },
    );
    const thirdFileCheck = await testRender(
      <DiffSectionBody
        file={files[2]}
        layout="split"
        theme={theme}
        width={180}
        selectedHunkIndex={0}
        shouldLoadHighlight={false}
        scrollable={false}
      />,
      { width: 184, height: 10 },
    );

    try {
      await settleDiffPane(setup);

      const initialFrame = setup.captureCharFrame();
      expect(initialFrame).not.toContain("prefetch-3.ts");

      let prefetched = false;
      for (let iteration = 0; iteration < 400; iteration += 1) {
        await act(async () => {
          await setup.renderOnce();
          await thirdFileCheck.renderOnce();
          await Bun.sleep(0);
          await setup.renderOnce();
          await thirdFileCheck.renderOnce();
          await Bun.sleep(0);
        });

        if (frameHasHighlightedMarker(thirdFileCheck.captureSpans(), "prefetchMarker3")) {
          prefetched = true;
          break;
        }
      }

      expect(prefetched).toBe(true);
    } finally {
      await act(async () => {
        thirdFileCheck.renderer.destroy();
        setup.renderer.destroy();
      });
    }
  });

  test("App renders the menu bar and multi-file stream", async () => {
    const bootstrap = createBootstrap();
    const frame = await captureFrame(<AppHost bootstrap={bootstrap} />, 280, 24);

    expect(frame).toContain("File  View  Navigate  Agent  Help");
    expect(frame).toContain("alpha.ts");
    expect(frame).toContain("beta.ts");
    expect(frame).toContain("@@ -1,1 +1,2 @@");
    expect(frame).toContain("@@ -1,1 +1,1 @@");
    expect(frame).not.toContain("[AI]");
    expect(frame).not.toContain("Changeset summary");
  });
});

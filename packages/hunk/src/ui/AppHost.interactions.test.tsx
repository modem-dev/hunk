import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, mock, spyOn, test } from "bun:test";
import { testRender } from "@opentui/react/test-utils";
import { act } from "react";
import { SESSION_BROKER_REGISTRATION_VERSION } from "@hunk/session-broker-core";
import type { HunkSessionBrokerClient } from "../session/broker/brokerClient";
import { HUNK_DAEMON_CLIENT_NEWER_MESSAGE } from "../session/client/daemonSkew";
import type {
  HunkSessionRegistration,
  HunkSessionServerMessage,
  HunkSessionSnapshot,
} from "../session/types";
import { LEGACY_CUSTOM_SYNTAX_NOTICE } from "../core/process/startupNotice";
import type { AppBootstrap } from "../core/bootstrap";
import type { LayoutMode } from "../core/run/commandInputs";
import { createTestVcsAppBootstrap } from "../../../../test/helpers/app-bootstrap";
import { capturedTestColorToHex } from "../../../../test/helpers/test-color-helpers";
import {
  createTestDiffFile as buildTestDiffFile,
  lines,
} from "../../../../test/helpers/diff-helpers";
import { createEmptyExtensionLoadResult } from "../extensions/types";
import { AGENT_SKILL_COMMAND, AGENT_SKILL_PROMPT } from "./components/chrome/AgentSkillDialog";
import { App } from "./App";
import { ThemeController } from "./theme/controller";
import { orderThemesBySection } from "./hooks/useThemeSelectorController";
import { availableThemes, resolveTheme } from "./themes";

const { loadAppBootstrap } = await import("../core/changeset/loaders");
const { TestAppHost: AppHost } = await import("../../../../test/helpers/app-host");

const TEST_KEY_PAGE_UP = "\x1B[5~";
const TEST_KEY_PAGE_DOWN = "\x1B[6~";

const OSC52_CLIPBOARD = "\x1b]52;c;SGVsbG8=\x07";
const CSI_CLEAR_SCREEN = "\x1b[2J";
const DCS_PAYLOAD = "\x1bPqpayload\x1b\\";

function expectNoTerminalControls(text: string) {
  expect(text).not.toContain(OSC52_CLIPBOARD);
  expect(text).not.toContain(CSI_CLEAR_SCREEN);
  expect(text).not.toContain(DCS_PAYLOAD);
  expect(text).not.toContain("\x07");
  expect(text).not.toContain("\r");
  expect(text).not.toContain("\b");
  expect(text).not.toContain("\x1b");
}

function createTestDiffFile(
  id: string,
  path: string,
  before: string,
  after: string,
  withAgent = false,
) {
  return buildTestDiffFile({
    after,
    agent: withAgent,
    before,
    context: 3,
    id,
    path,
  });
}

function createNumberedAssignmentLines(start: number, count: number, valueOffset = 0) {
  return Array.from({ length: count }, (_, index) => {
    const lineNumber = start + index;
    return `export const line${String(lineNumber).padStart(2, "0")} = ${lineNumber + valueOffset};`;
  });
}

function firstNonEmptyLine(text: string) {
  return text.split("\n").find((line) => line.trim().length > 0) ?? "";
}

function createMockHostClient({
  cwd = process.cwd(),
  repoRoot = process.cwd(),
}: { cwd?: string; repoRoot?: string } = {}) {
  type Bridge = Parameters<HunkSessionBrokerClient["setBridge"]>[0];

  let bridge: Bridge = null;
  let noticeListener: ((notice: string | null) => void) | null = null;
  let latestSnapshot: HunkSessionSnapshot["state"] | null = null;
  let registration: HunkSessionRegistration = {
    registrationVersion: SESSION_BROKER_REGISTRATION_VERSION,
    sessionId: "session-1",
    pid: process.pid,
    cwd,
    repoRoot,
    launchedAt: "2026-03-24T00:00:00.000Z",
    info: {
      inputKind: "vcs",
      title: "repo working tree",
      sourceLabel: "repo",
      files: [],
    },
  };
  return {
    hostClient: {
      getRegistration: () => registration,
      replaceSession: (nextRegistration: HunkSessionRegistration) => {
        registration = nextRegistration;
      },
      subscribeConnectionNotice: (listener: (notice: string | null) => void) => {
        noticeListener = listener;
        listener(null);
        return () => {
          if (noticeListener === listener) noticeListener = null;
        };
      },
      setBridge: (nextBridge: Bridge) => {
        bridge = nextBridge;
      },
      updateSnapshot: (snapshot: HunkSessionSnapshot) => {
        latestSnapshot = snapshot.state;
      },
    } as unknown as HunkSessionBrokerClient,
    /** Emit one daemon link notice the way the broker client does after a refused hello. */
    publishConnectionNotice: (notice: string | null) => {
      if (!noticeListener) throw new Error("Expected App to subscribe to the daemon link notice.");
      noticeListener(notice);
    },
    dispatchCommand: async (message: HunkSessionServerMessage) => {
      if (!bridge) {
        throw new Error("Expected App to register a bridge before running the test command.");
      }

      return bridge.dispatchCommand(message);
    },
    getBridge: () => bridge,
    getLatestRegistration: () => registration,
    getLatestSnapshot: () => latestSnapshot,
    navigateToHunk: async (
      input: Extract<HunkSessionServerMessage, { command: "navigate_to_hunk" }>["input"],
    ) => {
      if (!bridge) {
        throw new Error("Expected App to register a bridge before running the test command.");
      }

      return bridge.dispatchCommand({
        type: "command",
        requestId: "test-request",
        command: "navigate_to_hunk",
        input,
      });
    },
  };
}

function createBootstrap(initialMode: LayoutMode = "split", pager = false): AppBootstrap {
  return createTestVcsAppBootstrap({
    changesetId: "changeset:app-interactions",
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
    initialMode,
    pager,
  });
}

function createNoReviewBootstrap(initialMode: LayoutMode = "split", pager = false): AppBootstrap {
  return createTestVcsAppBootstrap({
    changesetId: "changeset:app-no-review-work",
    files: [
      createTestDiffFile(
        "alpha",
        "alpha.ts",
        "export const alpha = 1;\n",
        "export const alpha = 2;\nexport const add = true;\n",
      ),
      createTestDiffFile(
        "beta",
        "beta.ts",
        "export const beta = 1;\n",
        "export const betaValue = 1;\n",
      ),
    ],
    initialMode,
    pager,
  });
}

function createAgentSidecarOnlyBootstrap(): AppBootstrap {
  return createTestVcsAppBootstrap({
    changesetId: "changeset:app-agent-sidecar-only",
    files: [
      createTestDiffFile(
        "alpha",
        "alpha.ts",
        "export const alpha = 1;\n",
        "export const alpha = 2;\nexport const add = true;\n",
        true,
      ),
    ],
  });
}

/** Build nested files that exercise the wide sidebar's directory projection. */
function createTreeSidebarBootstrap(): AppBootstrap {
  return createTestVcsAppBootstrap({
    changesetId: "changeset:tree-sidebar-interactions",
    files: [
      createTestDiffFile("alpha", "src/ui/alpha.ts", "a\n", "aa\n"),
      createTestDiffFile("beta", "src/core/beta.ts", "b\n", "bb\n"),
      createTestDiffFile("root", "README.md", "r\n", "rr\n"),
    ],
  });
}

function createSingleFileBootstrap(): AppBootstrap {
  return createTestVcsAppBootstrap({
    changesetId: "changeset:app-single-file",
    files: [
      createTestDiffFile(
        "alpha",
        "alpha.ts",
        "export const alpha = 1;\n",
        "export const alpha = 2;\nexport const add = true;\n",
        true,
      ),
    ],
  });
}

/** Build a single-file fixture with one long changed line for wrap toggle interaction tests. */
function createWrapBootstrap(pager = false): AppBootstrap {
  return createTestVcsAppBootstrap({
    changesetId: "changeset:app-wrap-interactions",
    files: [
      createTestDiffFile(
        "wrap",
        "wrap.ts",
        "export const message = 'short';\n",
        "export const message = 'this is a very long wrapped line for app interaction coverage';\n",
        true,
      ),
    ],
    pager,
  });
}

function createLineScrollBootstrap(pager = false, initialMode: LayoutMode = "split"): AppBootstrap {
  const before = lines(...createNumberedAssignmentLines(1, 18));
  const after = lines(...createNumberedAssignmentLines(1, 18, 100));

  return createTestVcsAppBootstrap({
    changesetId: "changeset:app-line-scroll",
    files: [createTestDiffFile("scroll", "scroll.ts", before, after, true)],
    initialMode,
    pager,
  });
}

/** Build files whose every line was replaced, so split and unified differ by hundreds of rows. */
function createReplacedFilesBootstrap(
  initialMode: LayoutMode,
  fileCount: number,
  wrapLines: boolean,
): AppBootstrap {
  const suffix = wrapLines ? ` // ${"long ".repeat(30)}` : "";
  const contents = (word: string) =>
    lines(...Array.from({ length: 400 }, (_, index) => `${word}${index + 1}();${suffix}`));
  return {
    ...createTestVcsAppBootstrap({
      changesetId: "changeset:replaced-files",
      files: Array.from({ length: fileCount }, (_, index) =>
        createTestDiffFile(
          `file${index + 1}`,
          `file${index + 1}.ts`,
          contents("before"),
          contents("after"),
        ),
      ),
      initialMode,
    }),
    initialWrapLines: wrapLines,
  };
}

/** Build a two-hunk fixture with a deep inline note for CLI comment-navigation scroll tests. */
function createDeepNoteBootstrap(): AppBootstrap {
  const beforeLines = Array.from(
    { length: 80 },
    (_, index) => `export const line${index + 1} = ${index + 1};`,
  );
  const afterLines = [...beforeLines];

  afterLines[0] = "export const line1 = 100;";
  afterLines[59] = "export const line60 = 6000;";
  afterLines[60] = "export const line61 = 6100;";
  afterLines[61] = "export const line62 = 6200;";
  afterLines[62] = "export const line63 = 6300;";
  afterLines[63] = "export const line64 = 6400;";
  afterLines[64] = "export const line65 = 6500;";

  const file = createTestDiffFile(
    "deep-note",
    "deep-note.ts",
    `${beforeLines.join("\n")}\n`,
    `${afterLines.join("\n")}\n`,
  );
  file.agent = {
    path: file.path,
    summary: "file note",
    annotations: [
      {
        newRange: [62, 62],
        summary: "Note anchored on second hunk.",
      },
    ],
  };

  return createTestVcsAppBootstrap({
    changesetId: "changeset:app-deep-note",
    files: [file],
    vcsOptions: { agentNotes: true },
    initialShowAgentNotes: true,
  });
}

/** Build a long-line fixture that is tall enough to verify viewport-anchor restoration. */
function createWrapScrollBootstrap(): AppBootstrap {
  const before = lines(...createNumberedAssignmentLines(1, 18));
  const after = lines(
    ...createNumberedAssignmentLines(1, 18, 100).map(
      (line) => `${line} // this is intentionally long wrap coverage for viewport anchoring`,
    ),
  );

  return createTestVcsAppBootstrap({
    changesetId: "changeset:app-wrap-scroll",
    files: [createTestDiffFile("wrap-scroll", "wrap-scroll.ts", before, after, true)],
  });
}

function createTwoFileHunkBootstrap(): AppBootstrap {
  const firstBeforeLines = createNumberedAssignmentLines(1, 16);
  const secondBeforeLines = createNumberedAssignmentLines(17, 16);

  return createTestVcsAppBootstrap({
    changesetId: "changeset:two-file-hunks",
    files: [
      createTestDiffFile(
        "first",
        "first.ts",
        lines(...firstBeforeLines),
        lines(...createNumberedAssignmentLines(1, 16, 100)),
        true,
      ),
      createTestDiffFile(
        "second",
        "second.ts",
        lines(...secondBeforeLines),
        lines(...createNumberedAssignmentLines(17, 16, 100)),
        true,
      ),
    ],
  });
}

/** Build the cross-file hunk-navigation shape that used to flash the previous pinned header. */
function createCrossFileHunkNavigationBootstrap(): AppBootstrap {
  const longBeforeLines = Array.from(
    { length: 342 },
    (_, index) => `line ${String(index + 1).padStart(3, "0")}`,
  );
  const longAfterLines = [...longBeforeLines];
  for (const lineNumber of [
    2, 21, 41, 61, 81, 101, 121, 141, 161, 181, 201, 221, 241, 261, 281, 301, 321, 341,
  ]) {
    longAfterLines[lineNumber - 1] = `line ${String(lineNumber).padStart(3, "0")} changed`;
  }

  const shortBeforeLines = [
    "// hunk 0 - at the very top of the file",
    "export const top = 1;",
    "",
    "",
    ...Array.from({ length: 25 }, (_, index) => `// filler ${index + 1}`),
    "// hunk 1 - mid-file",
    "export const mid = 3;",
  ];
  const shortAfterLines = [...shortBeforeLines];
  shortAfterLines[1] = "export const top = 2;";
  shortAfterLines[30] = "export const mid = 4;";

  return createTestVcsAppBootstrap({
    changesetId: "changeset:cross-file-hunk-navigation",
    files: [
      createTestDiffFile(
        "long-file",
        "long-file.txt",
        lines(...longBeforeLines),
        lines(...longAfterLines),
      ),
      createTestDiffFile(
        "short-file",
        "short-file.ts",
        lines(...shortBeforeLines),
        lines(...shortAfterLines),
      ),
    ],
  });
}

/** Build the issue #233 stress fixture: many files, separated hunks, and visible notes. */
function createRapidViewportLoopBootstrap(): AppBootstrap {
  const files = Array.from({ length: 10 }, (_, index) => {
    const fileIndex = index + 1;
    const start = fileIndex * 100 + 1;
    const beforeLines = createNumberedAssignmentLines(start, 90);
    const afterLines = [...beforeLines];

    afterLines[0] = `export const line${String(start).padStart(2, "0")} = ${start + 1000};`;
    afterLines[30] = `export const line${String(start + 30).padStart(2, "0")} = ${start + 3000};`;
    afterLines[60] = `export const line${String(start + 60).padStart(2, "0")} = ${start + 6000};`;

    const file = buildTestDiffFile({
      id: `rapid-${fileIndex}`,
      path: `rapid-${fileIndex}.ts`,
      before: lines(...beforeLines),
      after: lines(...afterLines),
      context: 3,
    });
    file.agent = {
      path: file.path,
      summary: `rapid ${fileIndex}`,
      annotations: [
        { newRange: [start, start], summary: `note start ${fileIndex}` },
        { newRange: [start + 30, start + 30], summary: `note middle ${fileIndex}` },
        { newRange: [start + 60, start + 60], summary: `note late ${fileIndex}` },
      ],
    };
    return file;
  });

  return createTestVcsAppBootstrap({
    changesetId: "changeset:rapid-viewport",
    files,
    vcsOptions: { mode: "unified", agentNotes: true },
    initialMode: "unified",
    initialShowAgentNotes: true,
  });
}

function createMouseScrollSelectionBootstrap(): AppBootstrap {
  const firstBeforeLines = createNumberedAssignmentLines(1, 12);
  const secondBeforeLines = Array.from(
    { length: 50 },
    (_, index) => `export const line${String(index + 13).padStart(2, "0")} = ${index + 13};`,
  );
  const secondAfterLines = [...secondBeforeLines];

  secondAfterLines[0] = "export const line13 = 1300;";
  secondAfterLines[29] = "export const line42 = 4200;";
  secondAfterLines[30] = "export const line43 = 4300;";
  secondAfterLines[31] = "export const line44 = 4400;";

  return createTestVcsAppBootstrap({
    changesetId: "changeset:mouse-scroll-selection",
    files: [
      createTestDiffFile(
        "first",
        "first.ts",
        lines(...firstBeforeLines),
        lines("export const line01 = 101;", ...createNumberedAssignmentLines(2, 11)),
        true,
      ),
      createTestDiffFile(
        "second",
        "second.ts",
        lines(...secondBeforeLines),
        lines(...secondAfterLines),
        true,
      ),
    ],
  });
}

function createCollapsedTopBootstrap(): AppBootstrap {
  const beforeLines = Array.from(
    { length: 400 },
    (_, index) => `export const line${String(index + 1).padStart(3, "0")} = ${index + 1};`,
  );
  const afterLines = [...beforeLines];
  afterLines[365] = "export const line366 = 9999;";

  return createTestVcsAppBootstrap({
    changesetId: "changeset:collapsed-top",
    files: [
      createTestDiffFile(
        "late",
        "src/ui/components/panes/DiffPane.tsx",
        lines(...beforeLines),
        lines(...afterLines),
      ),
      createTestDiffFile(
        "second",
        "other.ts",
        lines("export const other = 1;"),
        lines("export const other = 2;"),
      ),
    ],
  });
}

async function flush(setup: Awaited<ReturnType<typeof testRender>>) {
  await act(async () => {
    await setup.renderOnce();
    await Bun.sleep(0);
    await setup.renderOnce();
  });
}

/** Let initial viewport measurement enable row windowing before testing imperative scroll jumps. */
async function settleViewportMeasurement(setup: Awaited<ReturnType<typeof testRender>>) {
  await act(async () => {
    await Bun.sleep(32);
    await setup.renderOnce();
  });
}

/** Let wrap-toggle renders and follow-up layout retries settle before asserting on the frame. */
async function settleWrapToggle(setup: Awaited<ReturnType<typeof testRender>>) {
  await flush(setup);
  await act(async () => {
    await Bun.sleep(80);
    await setup.renderOnce();
  });
}

/** Poll rendered frames until a predicate matches, which keeps interaction tests resilient to async repaints. */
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
      await Bun.sleep(30);
      await setup.renderOnce();
    });
    frame = setup.captureCharFrame();
  }

  return frame;
}

/** Return whether rendered text has the expected inherited background color. */
function hasLineWithBackground(
  frame: ReturnType<Awaited<ReturnType<typeof testRender>>["captureSpans"]>,
  text: string,
  backgroundColor: string,
) {
  return frame.lines.some((line) => {
    const lineText = line.spans.map((span) => span.text).join("");
    const matchStart = lineText.indexOf(text);

    if (matchStart < 0) {
      return false;
    }

    const matchEnd = matchStart + text.length;
    let spanStart = 0;
    const matchingSpans = line.spans.filter((span) => {
      const spanEnd = spanStart + span.text.length;
      const overlapsMatch = spanStart < matchEnd && spanEnd > matchStart;
      spanStart = spanEnd;
      return overlapsMatch;
    });

    return (
      matchingSpans.length > 0 &&
      matchingSpans.every(
        (span) => capturedTestColorToHex(span.bg)?.toLowerCase() === backgroundColor.toLowerCase(),
      )
    );
  });
}

/** Open the theme selector modal through the View menu. */
async function openThemesModalFromViewMenu(setup: Awaited<ReturnType<typeof testRender>>) {
  await act(async () => {
    await setup.mockInput.pressKey("F10");
  });

  const openedFrame = await waitForFrame(
    setup,
    (frame) => frame.includes("Toggle files/filter focus"),
    12,
  );
  expect(openedFrame).toContain("Toggle files/filter focus");

  await act(async () => {
    await setup.mockInput.pressArrow("right");
  });
  await flush(setup);

  await act(async () => {
    await setup.mockInput.typeText("t");
  });

  return waitForFrame(setup, (frame) => frame.includes("Theme selector"), 12);
}

async function pressHunkNavigationKey(
  setup: Awaited<ReturnType<typeof testRender>>,
  key: "]" | "[",
  count: number,
) {
  for (let index = 0; index < count; index += 1) {
    await act(async () => {
      await setup.mockInput.typeText(key);
    });
    await flush(setup);
  }
}

function firstCrossFileHunkNavigationHeader(frame: string) {
  return (
    frame
      .split("\n")
      .map((line) => line.trim())
      .find((line) => line.startsWith("long-file.txt") || line.startsWith("short-file.ts")) ?? ""
  );
}

async function waitForSnapshot(
  setup: Awaited<ReturnType<typeof testRender>>,
  getSnapshot: () => HunkSessionSnapshot["state"] | null,
  predicate: (snapshot: HunkSessionSnapshot["state"]) => boolean,
  attempts = 8,
) {
  let snapshot = getSnapshot();

  for (let attempt = 0; attempt < attempts; attempt += 1) {
    if (snapshot && predicate(snapshot)) {
      return snapshot;
    }

    await act(async () => {
      await Bun.sleep(30);
      await setup.renderOnce();
    });
    snapshot = getSnapshot();
  }

  return snapshot;
}

function firstVisibleAddedLine(frame: string) {
  return frame.match(/line\d{2} = 1\d{2}/)?.[0] ?? null;
}

function firstVisibleSourceLineNumber(frame: string) {
  return frame.match(/line(\d{2}) =/)?.[1] ?? null;
}

function firstVisibleAddedLineNumber(frame: string) {
  return frame.match(/▌\s*(\d+)\s+\+/)?.[1] ?? null;
}

describe("App interactions", () => {
  test("dynamic review output does not pass terminal controls from paths, notes, or diff content", async () => {
    const payload = `${OSC52_CLIPBOARD}${CSI_CLEAR_SCREEN}${DCS_PAYLOAD}\x07\rspoof\bhidden\x1b`;
    const file = createTestDiffFile(
      "malicious",
      `evil${payload}.ts`,
      `export const value = "before${payload}";\n`,
      `export const value = "after${payload}";\n`,
    );
    const bootstrap = createTestVcsAppBootstrap({
      changesetId: "changeset:terminal-control-injection",
      files: [
        {
          ...file,
          agent: {
            path: file.path,
            summary: `summary${payload}`,
            annotations: [
              {
                newRange: [1, 1],
                summary: `annotation${payload}`,
                rationale: `rationale${payload}`,
              },
            ],
          },
        },
      ],
      initialMode: "unified",
    });

    const setup = await testRender(<AppHost bootstrap={bootstrap} />, { width: 240, height: 24 });

    try {
      await flush(setup);
      await act(async () => {
        await setup.mockInput.typeText("a");
      });
      await flush(setup);
      const frame = setup.captureCharFrame();

      expect(frame).toContain("evil");
      expect(frame).toContain("before");
      expect(frame).toContain("after");
      expectNoTerminalControls(frame);
    } finally {
      await act(async () => {
        setup.renderer.destroy();
      });
    }
  });

  test("rapid hunk navigation and wheel scrolling do not recurse through viewport updates", async () => {
    const updateDepthErrors: string[] = [];
    const originalError = console.error;
    console.error = (...args: unknown[]) => {
      if (args.some((arg) => String(arg).includes("Maximum update depth exceeded"))) {
        updateDepthErrors.push(args.map(String).join(" "));
      }
      originalError(...args);
    };

    const setup = await testRender(<AppHost bootstrap={createRapidViewportLoopBootstrap()} />, {
      width: 220,
      height: 12,
    });

    try {
      await flush(setup);
      await flush(setup);
      await flush(setup);
      await flush(setup);

      // Regression coverage for issue #233 / PR #242. This intentionally combines the inputs
      // that made the old React/OpenTUI feedback loop reproducible: unified layout, many hunks,
      // visible agent notes, repeated next-hunk jumps, and bursty wheel scrolling.
      for (let batch = 0; batch < 2; batch += 1) {
        await act(async () => {
          for (let index = 0; index < 6; index += 1) {
            await setup.mockInput.typeText("]");
          }
        });
        await flush(setup);
        await flush(setup);
      }

      for (let batch = 0; batch < 2; batch += 1) {
        await act(async () => {
          for (let index = 0; index < 4; index += 1) {
            await setup.mockMouse.scroll(120, 7, "down");
          }
        });
        await flush(setup);
        await flush(setup);
      }

      expect(updateDepthErrors).toEqual([]);
    } finally {
      console.error = originalError;
      await act(async () => {
        setup.renderer.destroy();
      });
    }
  }, 20_000);

  test("keyboard shortcuts toggle notes, line numbers, and hunk metadata", async () => {
    const setup = await testRender(<AppHost bootstrap={createSingleFileBootstrap()} />, {
      width: 240,
      height: 24,
    });

    try {
      await flush(setup);

      await act(async () => {
        await setup.mockInput.typeText("a");
      });
      await flush(setup);

      let frame = setup.captureCharFrame();
      expect(frame).toContain("Annotation for alpha.ts");
      expect(frame).toContain("Why alpha.ts changed");

      await act(async () => {
        await setup.mockInput.typeText("a");
      });
      await flush(setup);

      frame = setup.captureCharFrame();
      expect(frame).not.toContain("Annotation for alpha.ts");

      await act(async () => {
        await setup.mockInput.typeText("l");
      });
      await flush(setup);

      frame = setup.captureCharFrame();
      expect(frame).not.toContain("1 - export const alpha = 1;");
      expect(frame).toContain("- export const alpha = 1;");

      await act(async () => {
        await setup.mockInput.typeText("m");
      });
      await flush(setup);

      frame = setup.captureCharFrame();
      expect(frame).not.toContain("@@ -1,1 +1,2 @@");
      expect(frame).toContain("- export const alpha = 1;");
    } finally {
      await act(async () => {
        setup.renderer.destroy();
      });
    }
  });

  test("shows configured deprecation notices in the startup footer", async () => {
    const setup = await testRender(
      <AppHost
        bootstrap={{
          ...createSingleFileBootstrap(),
          startupNotices: [LEGACY_CUSTOM_SYNTAX_NOTICE],
        }}
      />,
      { width: 240, height: 24 },
    );

    try {
      await flush(setup);
      expect(setup.captureCharFrame()).toContain(LEGACY_CUSTOM_SYNTAX_NOTICE.message);
    } finally {
      await act(async () => {
        setup.renderer.destroy();
      });
    }
  });

  test("menu bar summarizes changed files, additions, and deletions", async () => {
    const setup = await testRender(<AppHost bootstrap={createBootstrap()} />, {
      width: 240,
      height: 24,
    });

    try {
      await flush(setup);
      expect(setup.captureCharFrame()).toContain("repo working tree  2 files  +3  -2");
    } finally {
      await act(async () => {
        setup.renderer.destroy();
      });
    }
  });

  test("Shift-M hides the menu bar without disabling F10 menus", async () => {
    const setup = await testRender(<AppHost bootstrap={createSingleFileBootstrap()} />, {
      width: 240,
      height: 24,
    });

    try {
      await flush(setup);

      let frame = setup.captureCharFrame();
      expect(frame).toContain("File  View  Navigate  Agent  Help");

      await act(async () => {
        await setup.mockInput.pressKey("m", { shift: true });
      });
      await flush(setup);

      frame = setup.captureCharFrame();
      expect(frame).not.toContain("File  View  Navigate  Agent  Help");
      expect(firstNonEmptyLine(frame)).not.toContain("─");

      await act(async () => {
        await setup.mockInput.pressKey("F10");
      });
      frame = await waitForFrame(setup, (nextFrame) =>
        nextFrame.includes("Toggle files/filter focus"),
      );
      expect(frame).toContain("Toggle files/filter focus");
      expect(frame).not.toContain("File  View  Navigate  Agent  Help");
    } finally {
      await act(async () => {
        setup.renderer.destroy();
      });
    }
  });

  test("configured hidden menu bar starts hidden while menus remain keyboard-accessible", async () => {
    const setup = await testRender(
      <AppHost bootstrap={{ ...createSingleFileBootstrap(), initialShowMenuBar: false }} />,
      {
        width: 240,
        height: 24,
      },
    );

    try {
      await flush(setup);

      let frame = setup.captureCharFrame();
      expect(frame).not.toContain("File  View  Navigate  Agent  Help");
      expect(firstNonEmptyLine(frame)).not.toContain("─");

      await act(async () => {
        await setup.mockInput.pressKey("F10");
      });
      frame = await waitForFrame(setup, (nextFrame) =>
        nextFrame.includes("Toggle files/filter focus"),
      );
      expect(frame).toContain("Toggle files/filter focus");
      expect(frame).not.toContain("File  View  Navigate  Agent  Help");
    } finally {
      await act(async () => {
        setup.renderer.destroy();
      });
    }
  });

  test("theme shortcut opens a selector, j/k move it, and Enter applies the highlighted theme", async () => {
    const setup = await testRender(<AppHost bootstrap={createSingleFileBootstrap()} />, {
      width: 240,
      height: 24,
    });

    try {
      await flush(setup);

      await act(async () => {
        await setup.mockInput.typeText("t");
      });
      let frame = await waitForFrame(setup, (nextFrame) => nextFrame.includes("Theme selector"));
      expect(frame).toContain("›  github-dark-default");
      expect(frame).toContain("active");

      await act(async () => {
        await setup.mockInput.typeText("j");
      });
      frame = await waitForFrame(setup, (nextFrame) => nextFrame.includes("›  github-dark-dimmed"));
      expect(frame).not.toContain("UI");
      expect(frame).not.toContain("Syntax");

      await act(async () => {
        await setup.mockInput.typeText("k");
      });
      await waitForFrame(setup, (nextFrame) => nextFrame.includes("›  github-dark-default"));

      await act(async () => {
        await setup.mockInput.typeText("j");
      });
      await waitForFrame(setup, (nextFrame) => nextFrame.includes("›  github-dark-dimmed"));

      await act(async () => {
        await setup.mockInput.pressEnter();
      });
      frame = await waitForFrame(setup, (nextFrame) =>
        nextFrame.includes("Theme: github-dark-dimmed"),
      );
      expect(frame).toContain("Theme: github-dark-dimmed");
      expect(frame).not.toContain("Theme selector");
    } finally {
      await act(async () => {
        setup.renderer.destroy();
      });
    }
  });

  test("theme selector waits for mouse hover to settle before previewing", async () => {
    const setup = await testRender(<AppHost bootstrap={createSingleFileBootstrap()} />, {
      width: 240,
      height: 24,
    });

    try {
      await flush(setup);

      await act(async () => {
        await setup.mockInput.typeText("t");
      });
      let frame = await waitForFrame(setup, (nextFrame) => nextFrame.includes("Theme selector"));
      expect(frame).toContain("›  github-dark-default");

      const lines = frame.split("\n");
      const dimmedY = lines.findIndex((line) => line.includes("github-dark-dimmed"));
      const highContrastY = lines.findIndex((line) => line.includes("github-dark-high-contrast"));
      expect(dimmedY).toBeGreaterThanOrEqual(0);
      expect(highContrastY).toBeGreaterThanOrEqual(0);
      const targetX = Math.max(0, lines[dimmedY]!.indexOf("github-dark-dimmed"));

      await act(async () => {
        await setup.mockMouse.moveTo(targetX, dimmedY);
        await setup.mockMouse.moveTo(targetX, highContrastY);
      });
      await flush(setup);
      frame = setup.captureCharFrame();
      expect(frame).toContain("›  github-dark-default");
      expect(frame).not.toContain("›  github-dark-dimmed");
      expect(frame).not.toContain("›  github-dark-high-contrast");

      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 250));
      });
      frame = await waitForFrame(setup, (nextFrame) =>
        nextFrame.includes("›  github-dark-high-contrast"),
      );
      expect(frame).toContain("Theme selector");
      expect(frame).not.toContain("›  github-dark-default");

      await act(async () => {
        await setup.mockMouse.click(targetX, highContrastY);
      });
      frame = await waitForFrame(setup, (nextFrame) =>
        nextFrame.includes("Theme: github-dark-high-contrast"),
      );
      expect(frame).not.toContain("Theme selector");
    } finally {
      await act(async () => {
        setup.renderer.destroy();
      });
    }
  });

  test("theme selector mouse wheel scrolls the window without changing the preview", async () => {
    const setup = await testRender(<AppHost bootstrap={createSingleFileBootstrap()} />, {
      width: 240,
      height: 24,
    });

    try {
      await flush(setup);

      await act(async () => {
        await setup.mockInput.typeText("t");
      });
      const frame = await waitForFrame(setup, (nextFrame) =>
        nextFrame.includes("›  github-dark-default"),
      );
      expect(frame).not.toContain("houston");
      const selectedY = frame.split("\n").findIndex((line) => line.includes("github-dark-default"));
      expect(selectedY).toBeGreaterThanOrEqual(0);

      await act(async () => {
        await setup.mockMouse.scroll(120, selectedY, "down");
      });
      await waitForFrame(
        setup,
        (nextFrame) =>
          nextFrame.includes("houston") &&
          nextFrame.includes("›  github-dark-default") &&
          !nextFrame.includes("›  github-dark-dimmed"),
      );
    } finally {
      await act(async () => {
        setup.renderer.destroy();
      });
    }
  });

  test("theme selector lists dark and light themes apart and jumps between them", async () => {
    const setup = await testRender(<AppHost bootstrap={createSingleFileBootstrap()} />, {
      width: 240,
      height: 24,
    });
    const themes = orderThemesBySection(availableThemes());
    const firstDark = themes.find(
      (theme) => theme.id !== "terminal" && theme.appearance === "dark",
    )!;
    const firstLight = themes.find((theme) => theme.appearance === "light")!;
    const lastDarkIndex = themes.findLastIndex((theme) => theme.appearance === "dark");

    try {
      await flush(setup);
      // Every dark theme comes before every light one, so browsing one section never flashes the other.
      expect(themes.slice(lastDarkIndex + 1).every((theme) => theme.appearance === "light")).toBe(
        true,
      );

      await act(async () => {
        await setup.mockInput.typeText("t");
      });
      await waitForFrame(setup, (frame) => frame.includes("›  github-dark-default"));

      await act(async () => {
        await setup.mockInput.pressArrow("right");
      });
      const lightFrame = await waitForFrame(setup, (frame) =>
        frame.includes(`›  ${firstLight.label}`),
      );
      const lightRows = lightFrame.split("\n");
      const lightTitleY = lightRows.findIndex((line) => /│ Light\s+│/.test(line));
      expect(lightTitleY).toBeGreaterThanOrEqual(0);
      expect(lightRows[lightTitleY + 1]).toContain(`›  ${firstLight.label}`);

      await act(async () => {
        await setup.mockInput.pressArrow("left");
      });
      const darkFrame = await waitForFrame(setup, (frame) =>
        frame.includes(`›  ${firstDark.label}`),
      );
      expect(darkFrame).toMatch(/│ Dark\s+│/);
    } finally {
      await act(async () => {
        setup.renderer.destroy();
      });
    }
  });

  test("theme selector keeps the selected theme visible in a one-row window", async () => {
    const setup = await testRender(<AppHost bootstrap={createSingleFileBootstrap()} />, {
      width: 100,
      height: 8,
    });

    try {
      await flush(setup);
      await act(async () => {
        await setup.mockInput.typeText("t");
      });
      await waitForFrame(setup, (frame) => frame.includes("Theme selector"));

      // With room for one row, a section title must not take the place of the selected theme.
      for (const key of ["right", "down", "up", "left"] as const) {
        await act(async () => {
          await setup.mockInput.pressArrow(key);
        });
        await flush(setup);
        expect(setup.captureCharFrame()).toContain("› ");
      }
    } finally {
      await act(async () => {
        setup.renderer.destroy();
      });
    }
  });

  test("theme selector reopens on the active theme", async () => {
    const bootstrap = createTestVcsAppBootstrap({
      files: [
        createTestDiffFile(
          "alpha",
          "alpha.ts",
          "export const alpha = 1;\n",
          "export const alpha = 2;\n",
        ),
      ],
      initialTheme: "dracula",
    });
    const setup = await testRender(<AppHost bootstrap={bootstrap} />, {
      width: 240,
      height: 24,
    });

    try {
      await flush(setup);

      await act(async () => {
        await setup.mockInput.typeText("t");
      });
      let frame = await waitForFrame(setup, (nextFrame) => nextFrame.includes("Theme selector"));
      expect(frame).toContain("›  dracula");
      expect(frame).toContain("active");

      await act(async () => {
        await setup.mockInput.pressTab();
      });
      frame = await waitForFrame(setup, (nextFrame) => nextFrame.includes("›  dracula-soft"));
      expect(frame).toContain("›  dracula-soft");

      await act(async () => {
        await setup.mockInput.pressEnter();
      });
      frame = await waitForFrame(setup, (nextFrame) => nextFrame.includes("Theme: dracula-soft"));
      expect(frame).not.toContain("Theme selector");

      await act(async () => {
        await setup.mockInput.typeText("t");
      });
      frame = await waitForFrame(setup, (nextFrame) => nextFrame.includes("›  dracula-soft"));
      expect(frame).toContain("active");
    } finally {
      await act(async () => {
        setup.renderer.destroy();
      });
    }
  });

  test("theme selector Escape reverts previews", async () => {
    const bootstrap = createTestVcsAppBootstrap({
      files: [
        createTestDiffFile(
          "alpha",
          "alpha.ts",
          "export const alpha = 1;\n",
          "export const alpha = 2;\n",
        ),
      ],
      initialTheme: "github-dark-default",
    });
    const setup = await testRender(<AppHost bootstrap={bootstrap} />, {
      width: 240,
      height: 24,
    });

    try {
      await flush(setup);

      await act(async () => {
        await setup.mockInput.typeText("t");
      });
      await waitForFrame(setup, (nextFrame) => nextFrame.includes("›  github-dark-default"));

      await act(async () => {
        await setup.mockInput.pressArrow("down");
        await setup.mockInput.pressArrow("down");
      });
      await waitForFrame(setup, (nextFrame) => nextFrame.includes("›  github-dark-high-contrast"));

      await act(async () => {
        await setup.mockInput.pressEscape();
      });
      await waitForFrame(setup, (nextFrame) => !nextFrame.includes("Theme selector"));

      await act(async () => {
        await setup.mockInput.typeText("t");
      });
      const frame = await waitForFrame(setup, (nextFrame) =>
        nextFrame.includes("›  github-dark-default"),
      );
      expect(frame).toContain("active");
    } finally {
      await act(async () => {
        setup.renderer.destroy();
      });
    }
  });

  test("theme events report only explicit acceptance, not previews or catalog projection", async () => {
    const custom = {
      id: "session-custom",
      label: "Session custom",
      base: "github-dark-default",
      accent: "#8877cc",
    };
    const bootstrap = createSingleFileBootstrap();
    const extensions = createEmptyExtensionLoadResult(process.cwd());
    const themeEvents: string[] = [];
    extensions.registry.eventHandlers.theme_changed.push({
      extensionId: "theme-probe",
      handler: ({ themeId }) => {
        themeEvents.push(themeId);
      },
    });
    bootstrap.initialTheme = custom.id;
    bootstrap.customThemes = [custom];
    bootstrap.extensions = extensions;
    const themeController = new ThemeController({
      initialTheme: custom.id,
      customThemes: [custom],
    });
    let replaceCustomThemes!: (themes: AppBootstrap["customThemes"]) => void;

    function ThemeEventProbe() {
      replaceCustomThemes = (themes) => themeController.replaceCustomThemes(themes ?? []);
      return (
        <App
          bootstrap={bootstrap}
          onRegisterWorkspaceRefreshRequest={() => () => {}}
          onReloadSession={async () => {
            throw new Error("Theme event test does not reload the session.");
          }}
          onRequestExtensionReviewReload={async () => ({
            ok: false,
            reason: "unavailable",
            detail: "The test host does not reload reviews.",
          })}
          onWorkspaceWriteCompleted={() => {}}
          runWorkspaceWrite={async (write) => {
            await write();
            return true;
          }}
          themeController={themeController}
        />
      );
    }

    const setup = await testRender(<ThemeEventProbe />, { width: 240, height: 24 });
    try {
      await flush(setup);
      expect(themeEvents).toEqual([]);

      await act(async () => {
        await setup.mockInput.typeText("t");
      });
      await waitForFrame(setup, (frame) => frame.includes("Theme selector"));
      await act(async () => {
        await setup.mockInput.pressArrow("down");
      });
      await flush(setup);
      expect(themeEvents).toEqual([]);

      await act(async () => {
        await setup.mockInput.pressEscape();
      });
      await waitForFrame(setup, (frame) => !frame.includes("Theme selector"));
      expect(themeEvents).toEqual([]);

      await act(async () => replaceCustomThemes([]));
      await flush(setup);
      expect(themeEvents).toEqual([]);

      await act(async () => replaceCustomThemes([custom]));
      await flush(setup);
      expect(themeEvents).toEqual([]);

      await act(async () => {
        await setup.mockInput.typeText("t");
      });
      await waitForFrame(setup, (frame) => frame.includes("Theme selector"));
      await act(async () => {
        await setup.mockInput.pressArrow("down");
        await setup.mockInput.pressEnter();
      });
      await flush(setup);

      // The selector orders themes by section, so Down accepts the theme after the custom one.
      const selectorThemes = orderThemesBySection(availableThemes([custom]));
      const customIndex = selectorThemes.findIndex((theme) => theme.id === custom.id);
      const nextTheme = selectorThemes[(customIndex + 1) % selectorThemes.length]!;
      expect(themeEvents).toEqual([nextTheme.id]);
    } finally {
      await act(async () => {
        setup.renderer.destroy();
      });
    }
  });

  test("keyboard shortcut can wrap long lines in the app", async () => {
    const setup = await testRender(<AppHost bootstrap={createWrapBootstrap()} />, {
      width: 140,
      height: 20,
    });

    try {
      await flush(setup);

      let frame = setup.captureCharFrame();
      expect(frame).not.toContain("interaction coverage");

      await act(async () => {
        await setup.mockInput.typeText("w");
      });
      await flush(setup);

      frame = setup.captureCharFrame();
      expect(frame).toContain("this is a very");
      expect(frame).toContain("long wrapped line");
      expect(frame).toContain("coverage");
    } finally {
      await act(async () => {
        setup.renderer.destroy();
      });
    }
  });

  test("pager mode keyboard shortcut can wrap long lines", async () => {
    const setup = await testRender(<AppHost bootstrap={createWrapBootstrap(true)} />, {
      width: 140,
      height: 20,
    });

    try {
      await flush(setup);

      let frame = setup.captureCharFrame();
      expect(frame).not.toContain("interaction coverage");

      await act(async () => {
        await setup.mockInput.typeText("w");
      });
      await flush(setup);

      frame = setup.captureCharFrame();
      expect(frame).toContain("this is a very");
      expect(frame).toContain("long wrapped line");
      expect(frame).toContain("coverage");
    } finally {
      await act(async () => {
        setup.renderer.destroy();
      });
    }
  });

  test("keyboard shortcut can toggle line wrapping on, off, and on again", async () => {
    const setup = await testRender(<AppHost bootstrap={createWrapBootstrap()} />, {
      width: 102,
      height: 24,
    });

    try {
      await flush(setup);

      let frame = setup.captureCharFrame();
      expect(frame).not.toContain("coverage';");

      await act(async () => {
        await setup.mockInput.typeText("w");
      });
      await settleWrapToggle(setup);

      frame = await waitForFrame(setup, (nextFrame) => nextFrame.includes("age';"));
      // Assert on suffix fragments that only appear once the long line has actually wrapped;
      // wrapped rows reserve the add-note column, so exact word boundaries can vary by width.
      expect(frame).toContain("wrapped line");
      expect(frame).toContain("age';");

      await act(async () => {
        await setup.mockInput.typeText("w");
      });
      await settleWrapToggle(setup);

      frame = await waitForFrame(setup, (nextFrame) => !nextFrame.includes("coverage';"));
      expect(frame).not.toContain("coverage';");

      await act(async () => {
        await setup.mockInput.typeText("w");
      });
      await settleWrapToggle(setup);

      frame = await waitForFrame(setup, (nextFrame) => nextFrame.includes("age';"));
      expect(frame).toContain("wrapped line");
      expect(frame).toContain("age';");
    } finally {
      await act(async () => {
        setup.renderer.destroy();
      });
    }
  });

  test("left and right arrows can reveal offscreen code columns in nowrap mode", async () => {
    const setup = await testRender(<AppHost bootstrap={createWrapBootstrap()} />, {
      width: 92,
      height: 20,
    });

    try {
      await flush(setup);

      let frame = setup.captureCharFrame();
      expect(frame).toContain("this is a very");
      expect(frame).not.toContain("interaction coverage");

      for (let index = 0; index < 64; index += 1) {
        await act(async () => {
          await setup.mockInput.pressArrow("right");
        });
        await flush(setup);
        frame = setup.captureCharFrame();
      }

      expect(frame).toContain("interaction coverage");
      expect(frame).not.toContain("this is a very");

      for (let index = 0; index < 64; index += 1) {
        await act(async () => {
          await setup.mockInput.pressArrow("left");
        });
        await flush(setup);
        frame = setup.captureCharFrame();
      }

      expect(frame).toContain("this is a very");
    } finally {
      await act(async () => {
        setup.renderer.destroy();
      });
    }
  });

  test("shift plus left and right arrows scroll code horizontally faster", async () => {
    const setup = await testRender(<AppHost bootstrap={createWrapBootstrap()} />, {
      width: 92,
      height: 20,
    });

    try {
      await flush(setup);

      let frame = setup.captureCharFrame();
      expect(frame).toContain("this is a very");
      expect(frame).not.toContain("interaction coverage");

      for (let index = 0; index < 8; index += 1) {
        await act(async () => {
          await setup.mockInput.pressArrow("right", { shift: true });
        });
        await flush(setup);
        frame = setup.captureCharFrame();
        if (frame.includes("interaction coverage")) {
          break;
        }
      }

      expect(frame).toContain("interaction coverage");
      expect(frame).not.toContain("this is a very");

      for (let index = 0; index < 8; index += 1) {
        await act(async () => {
          await setup.mockInput.pressArrow("left", { shift: true });
        });
        await flush(setup);
        frame = setup.captureCharFrame();
        if (frame.includes("this is a very")) {
          break;
        }
      }

      expect(frame).toContain("this is a very");
      expect(frame).not.toContain("interaction coverage");
    } finally {
      await act(async () => {
        setup.renderer.destroy();
      });
    }
  });

  test("shift plus mouse wheel scrolls code horizontally", async () => {
    const setup = await testRender(<AppHost bootstrap={createWrapBootstrap()} />, {
      width: 92,
      height: 20,
    });

    try {
      await flush(setup);

      let frame = setup.captureCharFrame();
      expect(frame).toContain("this is a very");
      expect(frame).not.toContain("interaction coverage");

      for (let index = 0; index < 8; index += 1) {
        await act(async () => {
          await setup.mockMouse.scroll(60, 10, "down", { modifiers: { shift: true } });
        });
        await flush(setup);
        frame = setup.captureCharFrame();
        if (frame.includes("interaction coverage")) {
          break;
        }
      }

      expect(frame).toContain("interaction coverage");
      expect(frame).not.toContain("this is a very");

      for (let index = 0; index < 8; index += 1) {
        await act(async () => {
          await setup.mockMouse.scroll(60, 10, "up", { modifiers: { shift: true } });
        });
        await flush(setup);
        frame = setup.captureCharFrame();
        if (frame.includes("this is a very")) {
          break;
        }
      }

      expect(frame).toContain("this is a very");
      expect(frame).not.toContain("interaction coverage");
    } finally {
      await act(async () => {
        setup.renderer.destroy();
      });
    }
  });

  test("shift plus mouse wheel does not move the vertical review position", async () => {
    const setup = await testRender(<AppHost bootstrap={createWrapScrollBootstrap()} />, {
      width: 92,
      height: 20,
    });

    try {
      await flush(setup);

      let frame = setup.captureCharFrame();
      const initialTopLine = firstVisibleAddedLineNumber(frame);
      expect(initialTopLine).toBeTruthy();
      expect(frame).not.toContain("viewport anchoring");

      for (let index = 0; index < 8; index += 1) {
        await act(async () => {
          await setup.mockMouse.scroll(60, 10, "down", { modifiers: { shift: true } });
        });
        await flush(setup);
        frame = setup.captureCharFrame();
        if (frame.includes("viewport anchoring")) {
          break;
        }
      }

      expect(frame).toContain("viewport anchoring");
      expect(firstVisibleAddedLineNumber(frame)).toBe(initialTopLine);
    } finally {
      await act(async () => {
        setup.renderer.destroy();
      });
    }
  });

  test("shift plus native horizontal wheel events do not move the vertical review position", async () => {
    const setup = await testRender(<AppHost bootstrap={createWrapScrollBootstrap()} />, {
      width: 92,
      height: 20,
    });

    try {
      await flush(setup);

      let frame = setup.captureCharFrame();
      const initialTopLine = firstVisibleAddedLineNumber(frame);
      expect(initialTopLine).toBeTruthy();
      expect(frame).not.toContain("viewport anchoring");

      for (let index = 0; index < 8; index += 1) {
        await act(async () => {
          await setup.mockMouse.scroll(60, 10, "right", { modifiers: { shift: true } });
        });
        await flush(setup);
        frame = setup.captureCharFrame();
        if (frame.includes("viewport anchoring")) {
          break;
        }
      }

      expect(frame).toContain("viewport anchoring");
      expect(firstVisibleAddedLineNumber(frame)).toBe(initialTopLine);
    } finally {
      await act(async () => {
        setup.renderer.destroy();
      });
    }
  });

  test("wrap toggles reset the horizontal code offset", async () => {
    const setup = await testRender(<AppHost bootstrap={createWrapBootstrap()} />, {
      width: 92,
      height: 20,
    });

    try {
      await flush(setup);

      let frame = setup.captureCharFrame();
      expect(frame).toContain("this is a very");

      for (let index = 0; index < 8; index += 1) {
        await act(async () => {
          await setup.mockInput.pressArrow("right", { shift: true });
        });
        await flush(setup);
        frame = setup.captureCharFrame();
        if (frame.includes("interaction coverage")) {
          break;
        }
      }

      expect(frame).toContain("interaction coverage");
      expect(frame).not.toContain("this is a very");

      await act(async () => {
        await setup.mockInput.typeText("w");
      });
      await settleWrapToggle(setup);

      frame = await waitForFrame(setup, (nextFrame) => nextFrame.includes("overage';"));
      expect(frame).toContain("this is a ve");
      expect(frame).toContain("ry long wrapped line");
      expect(frame).toContain("overage';");

      await act(async () => {
        await setup.mockInput.typeText("w");
      });
      await settleWrapToggle(setup);

      frame = await waitForFrame(
        setup,
        (nextFrame) =>
          nextFrame.includes("this is a very") && !nextFrame.includes("interaction coverage"),
      );
      expect(frame).toContain("this is a very");
      expect(frame).not.toContain("interaction coverage");
    } finally {
      await act(async () => {
        setup.renderer.destroy();
      });
    }
  });

  test("bootstrap preferences initialize the visible view state", async () => {
    const setup = await testRender(
      <AppHost
        bootstrap={{
          reloadContext: { cwd: process.cwd() },
          input: {
            kind: "vcs",
            staged: false,
            options: {
              mode: "split",
            },
          },
          changeset: {
            id: "changeset:bootstrap-prefs",
            sourceLabel: "repo",
            title: "repo working tree",
            files: [
              createTestDiffFile(
                "prefs",
                "prefs.ts",
                "export const message = 'short';\n",
                "export const message = 'this is a very long wrapped line for bootstrap preference coverage';\nexport const added = true;\n",
                true,
              ),
            ],
          },
          initialMode: "split",
          initialTheme: "github-light-default",
          initialShowLineNumbers: false,
          initialWrapLines: true,
          initialShowHunkHeaders: false,
          initialShowAgentNotes: true,
        }}
      />,
      { width: 140, height: 20 },
    );

    try {
      await flush(setup);

      const frame = setup.captureCharFrame();
      expect(frame).toContain("Agent note - prefs.ts R2");
      expect(frame).toContain("Annotation for prefs.ts");
      expect(frame).toContain("Why prefs.ts changed");
      expect(frame).not.toContain("@@ -1,1 +1,2 @@");
      expect(frame).not.toContain("1 - export const message");
      expect(frame.indexOf("Agent note - prefs.ts R2")).toBeGreaterThan(
        frame.indexOf("export const added = true;"),
      );
    } finally {
      await act(async () => {
        setup.renderer.destroy();
      });
    }
  });

  test("menu navigation can switch layouts and activate view actions", async () => {
    const setup = await testRender(<AppHost bootstrap={createBootstrap()} />, {
      width: 220,
      height: 24,
    });

    try {
      await flush(setup);

      await act(async () => {
        await setup.mockInput.pressKey("F10");
      });
      let frame = await waitForFrame(setup, (currentFrame) =>
        currentFrame.includes("Toggle files/filter focus"),
      );
      if (!frame.includes("Toggle files/filter focus")) {
        await act(async () => {
          await setup.mockInput.pressKey("F10");
        });
        frame = await waitForFrame(setup, (currentFrame) =>
          currentFrame.includes("Toggle files/filter focus"),
        );
      }

      expect(frame).toContain("Toggle files/filter focus");
      expect(frame).toContain("Reload");
      expect(frame).toContain("Quit");

      await act(async () => {
        await setup.mockInput.pressArrow("right");
      });
      await flush(setup);
      await act(async () => {
        await setup.mockInput.pressEnter();
      });
      await flush(setup);

      frame = setup.captureCharFrame();
      expect(frame).not.toContain("Split view");
      expect(frame).toContain("1   -  export const alpha = 1;");
    } finally {
      await act(async () => {
        setup.renderer.destroy();
      });
    }
  });

  test("reload shortcut refreshes direct files launched outside a repository", async () => {
    const dir = mkdtempSync(join(tmpdir(), "hunk-reload-"));
    const left = join(dir, "before.ts");
    const right = join(dir, "after.ts");

    writeFileSync(left, "export const answer = 41;\n");
    writeFileSync(right, "export const answer = 42;\n");

    const bootstrap = await loadAppBootstrap({
      kind: "diff",
      left,
      right,
      options: {
        mode: "split",
      },
    });

    const setup = await testRender(<AppHost bootstrap={bootstrap} />, {
      width: 220,
      height: 20,
    });

    try {
      await flush(setup);

      let frame = setup.captureCharFrame();
      expect(frame).not.toContain("export const added = true;");

      writeFileSync(right, "export const answer = 42;\nexport const added = true;\n");

      await act(async () => {
        await setup.mockInput.typeText("r");
      });

      let refreshed = false;
      for (let attempt = 0; attempt < 20; attempt += 1) {
        await flush(setup);
        frame = setup.captureCharFrame();
        if (frame.includes("export const added = true;")) {
          refreshed = true;
          break;
        }
        await Bun.sleep(25);
      }

      expect(refreshed).toBe(true);
    } finally {
      await act(async () => {
        setup.renderer.destroy();
      });
      rmSync(dir, { force: true, recursive: true });
    }
  });

  test("session reload preserves live comments while refreshing the file diff", async () => {
    const dir = mkdtempSync(join(process.cwd(), ".hunk-session-reload-"));
    const left = join(dir, "before.ts");
    const right = join(dir, "after.ts");
    const reviewNote = "Keep this daemon review note";

    writeFileSync(left, "export const answer = 41;\n");
    writeFileSync(right, "export const answer = 42;\n");

    const bootstrap = await loadAppBootstrap({
      kind: "diff",
      left,
      right,
      options: {
        mode: "split",
      },
    });
    const { dispatchCommand, hostClient } = createMockHostClient();

    const setup = await testRender(<AppHost bootstrap={bootstrap} hostClient={hostClient} />, {
      width: 220,
      height: 20,
    });

    try {
      await flush(setup);

      await act(async () => {
        await dispatchCommand({
          type: "command",
          requestId: "comment-1",
          command: "comment",
          input: {
            sessionId: "session-1",
            filePath: "after.ts",
            side: "new",
            line: 1,
            summary: reviewNote,
            reveal: true,
          },
        });
      });

      let frame = await waitForFrame(setup, (currentFrame) => currentFrame.includes(reviewNote));
      expect(frame).toContain(reviewNote);

      writeFileSync(right, "export const answer = 42;\nexport const added = true;\n");

      await act(async () => {
        await dispatchCommand({
          type: "command",
          requestId: "reload-1",
          command: "reload_session",
          input: {
            sessionId: "session-1",
            nextInput: {
              kind: "diff",
              left,
              right,
              options: {
                mode: "split",
              },
            },
          },
        });
      });

      frame = await waitForFrame(
        setup,
        (currentFrame) => currentFrame.includes("export const added = true;"),
        20,
      );

      expect(frame).toContain("export const added = true;");
      expect(frame).toContain(reviewNote);
    } finally {
      await act(async () => {
        setup.renderer.destroy();
      });
      rmSync(dir, { force: true, recursive: true });
    }
  });

  test("live agent reply keeps an open reply draft accepting input", async () => {
    const dir = mkdtempSync(join(process.cwd(), ".hunk-session-live-reply-"));
    const left = join(dir, "before.ts");
    const right = join(dir, "after.ts");
    writeFileSync(left, "export const answer = 41;\n");
    writeFileSync(right, "export const answer = 42;\n");

    const bootstrap = await loadAppBootstrap({
      kind: "diff",
      left,
      right,
      options: { mode: "unified" },
    });
    const { dispatchCommand, hostClient } = createMockHostClient();
    const setup = await testRender(<AppHost bootstrap={bootstrap} hostClient={hostClient} />, {
      width: 160,
      height: 30,
    });

    try {
      await flush(setup);

      let rootId = "";
      await act(async () => {
        const result = (await dispatchCommand({
          type: "command",
          requestId: "comment-root",
          command: "comment",
          input: {
            sessionId: "session-1",
            filePath: "after.ts",
            side: "new",
            line: 1,
            summary: "ROOT1196",
            reveal: true,
          },
        })) as { commentId: string };
        rootId = result.commentId;
      });
      const rootFrame = await waitForFrame(setup, (frame) => frame.includes("ROOT1196"));
      const rootLines = rootFrame.split("\n");
      const rootY = rootLines.findIndex((line) => line.includes("ROOT1196"));

      await act(async () => {
        await setup.mockMouse.click(rootLines[rootY]!.indexOf("ROOT1196"), rootY);
      });
      await flush(setup);
      await act(async () => {
        await setup.mockInput.typeText("R");
      });
      await flush(setup);
      await act(async () => {
        await setup.mockInput.typeText("DRAFT");
      });
      await waitForFrame(setup, (frame) => frame.includes("DRAFT"));

      // The live reply lands ahead of the open draft in the same thread.
      await act(async () => {
        await dispatchCommand({
          type: "command",
          requestId: "comment-reply",
          command: "comment",
          input: { sessionId: "session-1", replyTo: rootId, summary: "LIVE1196", reveal: false },
        });
      });
      await waitForFrame(setup, (frame) => frame.includes("LIVE1196"));

      await act(async () => {
        await setup.mockInput.typeText("AFTER");
      });
      const frame = await waitForFrame(setup, (current) => current.includes("DRAFTAFTER"));
      expect(frame).toContain("DRAFTAFTER");
    } finally {
      await act(async () => {
        setup.renderer.destroy();
      });
      rmSync(dir, { force: true, recursive: true });
    }
  });

  // Issue #1367: the reply pushed the draft below the viewport while it kept the keyboard, so the
  // review looked frozen. The longer reply also outruns the rows mounted around the viewport.
  for (const words of [600, 6000]) {
    test(`a ${words}-word live reply above an open draft keeps the draft on screen`, async () => {
      const dir = mkdtempSync(join(process.cwd(), ".hunk-session-long-reply-"));
      const left = join(dir, "before.ts");
      const right = join(dir, "after.ts");
      writeFileSync(left, "export const answer = 41;\n");
      writeFileSync(right, "export const answer = 42;\n");

      const bootstrap = await loadAppBootstrap({
        kind: "diff",
        left,
        right,
        options: { mode: "unified", agentNotes: true },
      });
      const { dispatchCommand, getLatestSnapshot, hostClient } = createMockHostClient();
      const setup = await testRender(<AppHost bootstrap={bootstrap} hostClient={hostClient} />, {
        width: 160,
        height: 30,
      });

      /** Type into whichever surface owns the keyboard and let the frame settle. */
      const typeText = async (text: string) => {
        await act(async () => {
          await setup.mockInput.typeText(text);
        });
        await flush(setup);
      };

      let timer: ReturnType<typeof spyOn<typeof globalThis, "setTimeout">> | undefined;
      let heldRetry: (() => void) | undefined;
      try {
        await flush(setup);

        await typeText("c");
        await typeText("FIRST1367");
        await act(async () => {
          setup.mockInput.pressKey("s", { ctrl: true });
        });
        await flush(setup);
        const firstNote = getLatestSnapshot()?.reviewNotes?.find(
          (note) => note.body === "FIRST1367",
        );
        expect(firstNote).toBeDefined();

        // A second, separate note on the same line.
        await typeText("c");
        await typeText("DRAFT");
        expect(await waitForFrame(setup, (frame) => frame.includes("DRAFT"))).toContain("DRAFT");

        if (words === 600) {
          // Hold the final retry so it cannot run until after the wheel moves the viewport.
          const setTimer = globalThis.setTimeout;
          timer = spyOn(globalThis, "setTimeout").mockImplementation(
            new Proxy(setTimer, {
              apply(target, receiver, args) {
                const [callback, delay] = args;
                if (
                  typeof callback === "function" &&
                  callback.name === "revealDraft" &&
                  delay === 48
                ) {
                  heldRetry = () => callback();
                  return setTimer(() => {}, delay);
                }
                return Reflect.apply(target, receiver, args);
              },
            }),
          );
        }

        await act(async () => {
          await dispatchCommand({
            type: "command",
            requestId: "comment-long-reply",
            command: "comment",
            input: {
              sessionId: "session-1",
              replyTo: firstNote!.noteId,
              summary: "word ".repeat(words).trim(),
              reveal: false,
            },
          });
        });
        await flush(setup);

        await typeText("AFTER");
        const frame = await waitForFrame(setup, (current) => current.includes("DRAFTAFTER"));
        expect(frame).toContain("DRAFTAFTER");
        expect(frame).toContain("Esc cancel");
        if (words === 600) {
          expect(heldRetry).toBeDefined();
          for (let i = 0; i < 40 && !setup.captureCharFrame().includes("FIRST1367"); i++) {
            await act(async () => {
              await setup.mockMouse.scroll(100, 8, "up");
            });
            await flush(setup);
          }
          expect(setup.captureCharFrame()).toContain("FIRST1367");
          expect(setup.captureCharFrame()).not.toContain("DRAFTAFTER");
          await act(async () => {
            heldRetry?.();
          });
          await flush(setup);
          const afterRetry = await waitForFrame(setup, (frame) => frame.includes("DRAFTAFTER"), 4);
          expect(afterRetry).toContain("FIRST1367");
          expect(afterRetry).not.toContain("DRAFTAFTER");
        }
      } finally {
        timer?.mockRestore();
        await act(async () => {
          setup.renderer.destroy();
        });
        rmSync(dir, { force: true, recursive: true });
      }
    });
  }

  // PR #1292 review: a terminal save into a full review threw `too-many-notes` out of the key
  // handler. The composer now keeps the draft open with its text and explains the refusal in
  // the shared catalog's words.
  test("a refused draft save keeps the draft open and shows the catalog wording", async () => {
    const dir = mkdtempSync(join(process.cwd(), ".hunk-session-full-review-"));
    const left = join(dir, "before.ts");
    const right = join(dir, "after.ts");
    writeFileSync(left, "export const answer = 41;\n");
    writeFileSync(right, "export const answer = 42;\n");

    const bootstrap = await loadAppBootstrap({
      kind: "diff",
      left,
      right,
      options: { mode: "unified" },
    });
    const { dispatchCommand, hostClient } = createMockHostClient();
    const setup = await testRender(<AppHost bootstrap={bootstrap} hostClient={hostClient} />, {
      width: 160,
      height: 30,
      useKittyKeyboard: null,
    });

    try {
      await flush(setup);

      // Fill the stored-note byte budget from the agent side: large comments until one is
      // refused, then halve, until even a one-byte comment no longer fits.
      let size = 250 * 1024;
      let index = 0;
      while (size > 0) {
        index += 1;
        let refused = false;
        await act(async () => {
          try {
            await dispatchCommand({
              type: "command",
              requestId: `fill-${index}`,
              command: "comment",
              input: {
                sessionId: "session-1",
                filePath: "after.ts",
                side: "new",
                line: 1,
                summary: "f".repeat(size),
                reveal: false,
              },
            });
          } catch (error) {
            expect(error).toMatchObject({ code: "too-many-notes" });
            refused = true;
          }
        });
        if (refused) size = Math.floor(size / 2);
      }
      await flush(setup);

      await act(async () => {
        await setup.mockInput.typeText("c");
      });
      await flush(setup);
      const draftText = `Kept after refusal ${"k".repeat(400)}`;
      await act(async () => {
        await setup.mockInput.typeText(draftText);
      });
      await flush(setup);

      await act(async () => {
        await setup.mockInput.pressKeys(["\u001b[115;5u"]);
      });
      const frame = await waitForFrame(setup, (current) =>
        current.includes("as many notes as Hunk can store"),
      );
      expect(frame).toContain("This review already holds as many notes as Hunk can store");
      expect(frame).toContain("Draft note");
      expect(frame).toContain("Kept after refusal");

      // The draft still owns the keyboard and accepts more input.
      await act(async () => {
        await setup.mockInput.typeText("MORE");
      });
      await waitForFrame(setup, (current) => current.includes("MORE"));
    } finally {
      await act(async () => {
        setup.renderer.destroy();
      });
      rmSync(dir, { force: true, recursive: true });
    }
  });

  test("session reload cannot opt a normal launch into experimental STML", async () => {
    const dir = mkdtempSync(join(process.cwd(), ".hunk-session-experimental-reload-"));
    const left = join(dir, "before.ts");
    const right = join(dir, "after.ts");
    writeFileSync(left, "export const answer = 41;\n");
    writeFileSync(right, "export const answer = 42;\n");

    const bootstrap = await loadAppBootstrap({
      kind: "diff",
      left,
      right,
      options: { mode: "split" },
    });
    const { dispatchCommand, getLatestRegistration, hostClient } = createMockHostClient();
    const setup = await testRender(<AppHost bootstrap={bootstrap} hostClient={hostClient} />, {
      width: 220,
      height: 20,
    });

    try {
      await flush(setup);

      await act(async () => {
        await dispatchCommand({
          type: "command",
          requestId: "reload-experimental",
          command: "reload_session",
          input: {
            sessionId: "session-1",
            nextInput: {
              kind: "diff",
              left,
              right,
              options: { mode: "split", experimental: true },
            },
          },
        });
      });
      await flush(setup);

      expect(getLatestRegistration().info.experimentalFeatures).toEqual([]);
      await expect(
        dispatchCommand({
          type: "command",
          requestId: "comment-experimental",
          command: "comment",
          input: {
            sessionId: "session-1",
            filePath: "after.ts",
            side: "new",
            line: 1,
            summary: "Plain fallback",
            markup: "<badge>disabled</badge>",
          },
        }),
      ).rejects.toThrow("Relaunch Hunk with --experimental");
    } finally {
      await act(async () => {
        setup.renderer.destroy();
      });
      rmSync(dir, { force: true, recursive: true });
    }
  });

  test("session reload rejects file reads outside the initial repo root", async () => {
    const repo = mkdtempSync(join(tmpdir(), "hunk-session-reload-root-"));
    const outside = mkdtempSync(join(tmpdir(), "hunk-session-reload-outside-"));
    const left = join(outside, "before.ts");
    const right = join(outside, "after.ts");

    writeFileSync(left, "export const secret = 1;\n");
    writeFileSync(right, "export const secret = 2;\n");

    const baseBootstrap = createBootstrap();
    const bootstrap = {
      ...baseBootstrap,
      changeset: {
        ...baseBootstrap.changeset,
        sourceLabel: repo,
      },
    };
    const { dispatchCommand, hostClient } = createMockHostClient({ cwd: repo, repoRoot: repo });

    const setup = await testRender(<AppHost bootstrap={bootstrap} hostClient={hostClient} />, {
      width: 220,
      height: 20,
    });

    try {
      await flush(setup);

      await expect(
        dispatchCommand({
          type: "command",
          requestId: "reload-outside-root",
          command: "reload_session",
          input: {
            sessionId: "session-1",
            nextInput: {
              kind: "diff",
              left,
              right,
              options: {
                mode: "split",
              },
            },
            sourcePath: outside,
          },
        }),
      ).rejects.toThrow("outside the initial Hunk root");
    } finally {
      await act(async () => {
        setup.renderer.destroy();
      });
      rmSync(repo, { force: true, recursive: true });
      rmSync(outside, { force: true, recursive: true });
    }
  });

  test("custom theme stays active in the theme selector when bootstrap provides a custom palette", async () => {
    const bootstrap = createBootstrap();
    bootstrap.initialTheme = "custom";
    bootstrap.customThemes = [
      {
        id: "custom",
        base: "github-light-default",
        label: "My Theme",
        accent: "#7755aa",
      },
    ];

    const setup = await testRender(<AppHost bootstrap={bootstrap} />, {
      width: 220,
      height: 20,
    });

    try {
      await flush(setup);

      const menuFrame = await openThemesModalFromViewMenu(setup);
      expect(menuFrame).toContain("›  My Theme");
      expect(menuFrame).toContain("active");
    } finally {
      await act(async () => {
        setup.renderer.destroy();
      });
    }
  });

  test("Agent menu opens copyable agent skill guidance", async () => {
    const bootstrap = createBootstrap();
    const setup = await testRender(<AppHost bootstrap={bootstrap} />, {
      width: 120,
      height: 24,
    });

    try {
      await flush(setup);

      await act(async () => {
        await setup.mockInput.pressKey("F10");
      });
      await waitForFrame(setup, (frame) => frame.includes("Toggle files/filter focus"), 12);

      for (let index = 0; index < 3; index += 1) {
        await act(async () => {
          await setup.mockInput.pressArrow("right");
        });
        await flush(setup);
      }

      let frame = await waitForFrame(
        setup,
        (currentFrame) =>
          currentFrame.includes("Agent skill") && currentFrame.includes("Next annotated file"),
        12,
      );
      expect(frame).toContain("Agent skill");
      expect(frame).toContain("Next annotated file");

      await act(async () => {
        await setup.mockInput.pressArrow("down");
      });
      await flush(setup);
      await act(async () => {
        await setup.mockInput.pressEnter();
      });

      frame = await waitForFrame(
        setup,
        (currentFrame) => currentFrame.includes("Teach your agent"),
        12,
      );
      expect(frame).toContain("Load the Hunk skill and use it for this review");
      expect(AGENT_SKILL_PROMPT).toContain(AGENT_SKILL_COMMAND);
      expect(frame).toContain(AGENT_SKILL_COMMAND);
      expect(frame).toContain("Copy");

      await act(async () => {
        await setup.mockInput.pressEscape();
      });
    } finally {
      await act(async () => {
        setup.renderer.destroy();
      });
    }
  });

  test("a shows notes that are visible in the current review viewport", async () => {
    const bootstrap = createBootstrap();
    bootstrap.changeset.files[1]!.agent = {
      path: "beta.ts",
      summary: "beta.ts note",
      annotations: [
        {
          newRange: [1, 1],
          summary: "Annotation for beta.ts",
          rationale: "Why beta.ts changed",
        },
      ],
    };

    const setup = await testRender(<AppHost bootstrap={bootstrap} />, { width: 240, height: 32 });

    try {
      await flush(setup);

      await act(async () => {
        await setup.mockInput.typeText("a");
      });
      await flush(setup);

      const frame = setup.captureCharFrame();
      expect(frame).toContain("Annotation for alpha.ts");
      expect(frame).toContain("Why alpha.ts changed");
      expect(frame).toContain("Annotation for beta.ts");
      expect(frame).toContain("Why beta.ts changed");
    } finally {
      await act(async () => {
        setup.renderer.destroy();
      });
    }
  });

  test("arrow keys scroll the review pane line by line", async () => {
    const setup = await testRender(<AppHost bootstrap={createLineScrollBootstrap()} />, {
      width: 220,
      height: 12,
    });

    try {
      await flush(setup);

      const initialFrame = setup.captureCharFrame();
      expect(initialFrame).toContain("line01");
      expect(initialFrame).not.toContain("line08");

      let frame = initialFrame;
      for (let index = 0; index < 48; index += 1) {
        await act(async () => {
          await setup.mockInput.pressArrow("down");
        });
        await flush(setup);
        frame = setup.captureCharFrame();
        if (frame.includes("line08") && !frame.includes("line01")) {
          break;
        }
      }

      expect(frame).toContain("line08");
      expect(frame).not.toContain("line01");

      for (let index = 0; index < 32; index += 1) {
        await act(async () => {
          await setup.mockInput.pressArrow("up");
        });
        await flush(setup);
        frame = setup.captureCharFrame();
        if (frame.includes("line01")) {
          break;
        }
      }

      expect(frame).toContain("line01");
    } finally {
      await act(async () => {
        setup.renderer.destroy();
      });
    }
  });

  test("the first down-arrow step still advances content under the always-pinned file header above a collapsed gap", async () => {
    const setup = await testRender(
      <AppHost bootstrap={{ ...createCollapsedTopBootstrap(), initialCursorLine: "off" }} />,
      {
        width: 220,
        height: 10,
      },
    );

    try {
      await flush(setup);
      await act(async () => {
        await Bun.sleep(80);
        await setup.renderOnce();
      });

      let frame = setup.captureCharFrame();
      expect(frame).toContain("DiffPane.tsx");
      expect(frame).toContain("··· 362 unchanged lines ···");
      expect(frame).not.toContain("366 - export const line366 = 366;");

      await act(async () => {
        await setup.mockInput.pressArrow("down");
      });
      await flush(setup);
      await act(async () => {
        await Bun.sleep(80);
        await setup.renderOnce();
      });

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

  test("one-line down then up at the top restores the collapsed-gap view beneath the pinned file header", async () => {
    const setup = await testRender(<AppHost bootstrap={createCollapsedTopBootstrap()} />, {
      width: 220,
      height: 10,
    });

    try {
      await flush(setup);
      await act(async () => {
        await Bun.sleep(80);
        await setup.renderOnce();
      });

      const initialFrame = setup.captureCharFrame();
      const initialHeaderCount = (initialFrame.match(/DiffPane\.tsx/g) ?? []).length;

      await act(async () => {
        await setup.mockInput.pressArrow("down");
      });
      await flush(setup);
      await act(async () => {
        await Bun.sleep(80);
        await setup.renderOnce();
      });

      let frame = await waitForFrame(setup, (nextFrame) =>
        nextFrame.includes("366 - export const line366 = 366;"),
      );

      await act(async () => {
        await setup.mockInput.pressArrow("up");
      });
      await flush(setup);
      await act(async () => {
        await Bun.sleep(80);
        await setup.renderOnce();
      });

      frame = await waitForFrame(
        setup,
        (nextFrame) =>
          nextFrame.includes("··· 362 unchanged lines ···") &&
          (nextFrame.match(/DiffPane\.tsx/g) ?? []).length === initialHeaderCount,
      );
      expect(frame).toContain("··· 362 unchanged lines ···");
      expect(frame).not.toContain("366 - export const line366 = 366;");
      expect((frame.match(/DiffPane\.tsx/g) ?? []).length).toBe(initialHeaderCount);
    } finally {
      await act(async () => {
        setup.renderer.destroy();
      });
    }
  });

  test("pager mode arrow keys also scroll line by line", async () => {
    const setup = await testRender(<AppHost bootstrap={createLineScrollBootstrap(true)} />, {
      width: 220,
      height: 8,
    });

    try {
      await flush(setup);

      const initialFrame = setup.captureCharFrame();
      expect(initialFrame).toContain("line01");
      expect(initialFrame).not.toContain("line08");

      let frame = initialFrame;
      for (let index = 0; index < 32; index += 1) {
        await act(async () => {
          await setup.mockInput.pressArrow("down");
        });
        await flush(setup);
        frame = setup.captureCharFrame();
        if (frame.includes("line08")) {
          break;
        }
      }

      expect(frame).toContain("line08");
      expect(frame).not.toContain("line01");

      for (let index = 0; index < 32; index += 1) {
        await act(async () => {
          await setup.mockInput.pressArrow("up");
        });
        await flush(setup);
        frame = setup.captureCharFrame();
        if (frame.includes("line01")) {
          break;
        }
      }

      expect(frame).toContain("line01");
    } finally {
      await act(async () => {
        setup.renderer.destroy();
      });
    }
  });

  test("toggling wrap preserves the current viewport anchor instead of snapping to the top", async () => {
    const setup = await testRender(<AppHost bootstrap={createWrapScrollBootstrap()} />, {
      width: 102,
      height: 12,
    });

    try {
      await flush(setup);

      let frame = setup.captureCharFrame();
      expect(frame).toContain("line01 = 101");
      expect(frame).not.toContain("line08 = 108");

      for (let index = 0; index < 24; index += 1) {
        await act(async () => {
          await setup.mockInput.pressArrow("down");
        });
        await flush(setup);
        frame = setup.captureCharFrame();
        if (frame.includes("line08 = 108") && !frame.includes("line01 = 101")) {
          break;
        }
      }

      expect(frame).toContain("line08 = 108");
      expect(frame).not.toContain("line01 = 101");
      const anchoredLine = firstVisibleAddedLine(frame);
      expect(anchoredLine).not.toBeNull();

      await act(async () => {
        await setup.mockInput.typeText("w");
      });
      await flush(setup);
      await act(async () => {
        await Bun.sleep(80);
        await setup.renderOnce();
      });

      frame = setup.captureCharFrame();
      expect(frame).toContain(anchoredLine!);
      expect(firstVisibleAddedLine(frame)).toBe(anchoredLine);

      await act(async () => {
        await setup.mockInput.typeText("w");
      });
      await flush(setup);
      await act(async () => {
        await Bun.sleep(80);
        await setup.renderOnce();
      });

      frame = setup.captureCharFrame();
      expect(frame).toContain(anchoredLine!);
      expect(firstVisibleAddedLine(frame)).toBe(anchoredLine);
    } finally {
      await act(async () => {
        setup.renderer.destroy();
      });
    }
  });

  test("layout toggles preserve the current viewport anchor across split and unified", async () => {
    const setup = await testRender(<AppHost bootstrap={createLineScrollBootstrap()} />, {
      width: 220,
      height: 12,
    });

    try {
      await flush(setup);

      let frame = setup.captureCharFrame();
      expect(frame).toContain("line01 = 101");
      expect(frame).not.toContain("line08 = 108");

      for (let index = 0; index < 24; index += 1) {
        await act(async () => {
          await setup.mockInput.pressArrow("down");
        });
        await flush(setup);
        frame = setup.captureCharFrame();
        if (frame.includes("line08 = 108") && !frame.includes("line01 = 101")) {
          break;
        }
      }

      expect(frame).toContain("line08 = 108");
      expect(frame).not.toContain("line01 = 101");
      const anchoredLineNumber = firstVisibleSourceLineNumber(frame);
      expect(anchoredLineNumber).not.toBeNull();

      await act(async () => {
        await setup.mockInput.typeText("1");
      });
      await flush(setup);
      await act(async () => {
        await Bun.sleep(80);
        await setup.renderOnce();
      });

      frame = setup.captureCharFrame();
      expect(frame).toContain(`line${anchoredLineNumber} =`);
      expect(firstVisibleSourceLineNumber(frame)).toBe(anchoredLineNumber);

      await act(async () => {
        await setup.mockInput.typeText("2");
      });
      await flush(setup);
      await act(async () => {
        await Bun.sleep(80);
        await setup.renderOnce();
      });

      frame = setup.captureCharFrame();
      expect(frame).toContain(`line${anchoredLineNumber} =`);
      expect(firstVisibleSourceLineNumber(frame)).toBe(anchoredLineNumber);
    } finally {
      await act(async () => {
        setup.renderer.destroy();
      });
    }
  });

  test("Space scrolls down by viewport", async () => {
    // Create a file with many lines so Space has room to scroll
    const before =
      Array.from(
        { length: 50 },
        (_, index) => `export const line${String(index + 1).padStart(2, "0")} = ${index + 1};`,
      ).join("\n") + "\n";
    const after =
      Array.from(
        { length: 50 },
        (_, index) => `export const line${String(index + 1).padStart(2, "0")} = ${index + 1001};`,
      ).join("\n") + "\n";

    const bootstrap: AppBootstrap = {
      reloadContext: { cwd: process.cwd() },
      input: {
        kind: "vcs",
        staged: false,
        options: {
          mode: "split",
        },
      },
      changeset: {
        id: "changeset:space-scroll",
        sourceLabel: "repo",
        title: "repo working tree",
        files: [createTestDiffFile("space", "space.ts", before, after)],
      },
      initialMode: "split",
      initialTheme: "github-dark-default",
    };

    const setup = await testRender(<AppHost bootstrap={bootstrap} />, {
      width: 220,
      height: 12,
    });

    try {
      await flush(setup);
      setup.captureCharFrame();

      await act(async () => {
        await setup.mockInput.pressKey(" ");
      });
      await flush(setup);

      const frame = setup.captureCharFrame();
      expect(frame).toContain("export const line");
    } finally {
      await act(async () => {
        setup.renderer.destroy();
      });
    }
  });

  test("PageUp scrolls up by viewport", async () => {
    const before =
      Array.from(
        { length: 50 },
        (_, index) => `export const line${String(index + 1).padStart(2, "0")} = ${index + 1};`,
      ).join("\n") + "\n";
    const after =
      Array.from(
        { length: 50 },
        (_, index) => `export const line${String(index + 1).padStart(2, "0")} = ${index + 1001};`,
      ).join("\n") + "\n";

    const bootstrap: AppBootstrap = {
      reloadContext: { cwd: process.cwd() },
      input: {
        kind: "vcs",
        staged: false,
        options: {
          mode: "split",
        },
      },
      changeset: {
        id: "changeset:pageup-scroll",
        sourceLabel: "repo",
        title: "repo working tree",
        files: [createTestDiffFile("pageup", "pageup.ts", before, after)],
      },
      initialMode: "split",
      initialTheme: "github-dark-default",
    };

    const setup = await testRender(<AppHost bootstrap={bootstrap} />, {
      width: 220,
      height: 12,
    });

    try {
      await flush(setup);

      await act(async () => {
        await setup.mockInput.pressKey(" ");
      });
      await flush(setup);
      setup.captureCharFrame();

      await act(async () => {
        await setup.mockInput.pressKey(TEST_KEY_PAGE_UP);
      });
      await flush(setup);

      const frame = setup.captureCharFrame();
      expect(frame).toContain("export const line");
    } finally {
      await act(async () => {
        setup.renderer.destroy();
      });
    }
  });

  test("new shortcuts d, u, f, and Shift+Space are accepted without errors", async () => {
    const before =
      Array.from(
        { length: 50 },
        (_, index) => `export const line${String(index + 1).padStart(2, "0")} = ${index + 1};`,
      ).join("\n") + "\n";
    const after =
      Array.from(
        { length: 50 },
        (_, index) => `export const line${String(index + 1).padStart(2, "0")} = ${index + 1001};`,
      ).join("\n") + "\n";

    const bootstrap: AppBootstrap = {
      reloadContext: { cwd: process.cwd() },
      input: {
        kind: "vcs",
        staged: false,
        options: {
          mode: "split",
        },
      },
      changeset: {
        id: "changeset:half-scroll",
        sourceLabel: "repo",
        title: "repo working tree",
        files: [createTestDiffFile("half", "half.ts", before, after)],
      },
      initialMode: "split",
      initialTheme: "github-dark-default",
    };

    const setup = await testRender(<AppHost bootstrap={bootstrap} />, {
      width: 220,
      height: 12,
      otherModifiersMode: true,
    });

    try {
      await flush(setup);

      await act(async () => {
        await setup.mockInput.pressKey("d");
      });
      await flush(setup);
      let frame = setup.captureCharFrame();
      expect(frame).toContain("export const line");

      await act(async () => {
        await setup.mockInput.pressKey("u");
      });
      await flush(setup);
      frame = setup.captureCharFrame();
      expect(frame).toContain("export const line");

      await act(async () => {
        await setup.mockInput.pressKey("f");
      });
      await flush(setup);
      frame = setup.captureCharFrame();
      expect(frame).toContain("export const line");

      await act(async () => {
        await setup.mockInput.pressKey(" ", { shift: true });
      });
      await flush(setup);
      frame = setup.captureCharFrame();
      expect(frame).toContain("export const line");
    } finally {
      await act(async () => {
        setup.renderer.destroy();
      });
    }
  });

  test("G jumps to the bottom and g jumps back to the top", async () => {
    const before =
      Array.from(
        { length: 120 },
        (_, index) => `export const line${String(index + 1).padStart(2, "0")} = ${index + 1};`,
      ).join("\n") + "\n";
    const after =
      Array.from(
        { length: 120 },
        (_, index) => `export const line${String(index + 1).padStart(2, "0")} = ${index + 1001};`,
      ).join("\n") + "\n";

    const bootstrap: AppBootstrap = {
      reloadContext: { cwd: process.cwd() },
      input: {
        kind: "vcs",
        staged: false,
        options: {
          mode: "split",
        },
      },
      changeset: {
        id: "changeset:g-capital-g",
        sourceLabel: "repo",
        title: "repo working tree",
        files: [createTestDiffFile("g", "g.ts", before, after)],
      },
      initialMode: "split",
      initialTheme: "github-dark-default",
    };

    const setup = await testRender(<AppHost bootstrap={bootstrap} />, {
      width: 220,
      height: 12,
      otherModifiersMode: true,
    });

    try {
      await flush(setup);
      await settleViewportMeasurement(setup);
      let frame = setup.captureCharFrame();
      expect(frame).toContain("line01 = 1001");

      await act(async () => {
        await setup.mockInput.pressKey("g", { shift: true });
      });
      await flush(setup);
      frame = setup.captureCharFrame();
      expect(frame).toContain("line120 = 1120");

      await act(async () => {
        await setup.mockInput.pressKey("g");
      });
      await flush(setup);
      frame = setup.captureCharFrame();
      expect(frame).toContain("line01 = 1001");
    } finally {
      await act(async () => {
        setup.renderer.destroy();
      });
    }
  });

  test("G supersedes a pending selected-hunk reveal", async () => {
    const setup = await testRender(
      <AppHost bootstrap={createCrossFileHunkNavigationBootstrap()} />,
      {
        width: 120,
        height: 16,
      },
    );

    try {
      await flush(setup);
      await settleViewportMeasurement(setup);
      await pressHunkNavigationKey(setup, "]", 1);

      await act(async () => {
        await setup.mockInput.pressKey("g", { shift: true });
      });
      await flush(setup);
      await act(async () => {
        await Bun.sleep(160);
        await setup.renderOnce();
      });

      const frame = setup.captureCharFrame();
      expect(frame).toContain("export const mid = 4;");
      expect(frame).not.toContain("line 021 changed");
    } finally {
      await act(async () => {
        setup.renderer.destroy();
      });
    }
  });

  test("pager mode also supports G and g top/bottom jumps", async () => {
    const before =
      Array.from(
        { length: 120 },
        (_, index) => `export const line${String(index + 1).padStart(2, "0")} = ${index + 1};`,
      ).join("\n") + "\n";
    const after =
      Array.from(
        { length: 120 },
        (_, index) => `export const line${String(index + 1).padStart(2, "0")} = ${index + 1001};`,
      ).join("\n") + "\n";

    const bootstrap: AppBootstrap = {
      reloadContext: { cwd: process.cwd() },
      input: {
        kind: "vcs",
        staged: false,
        options: {
          mode: "split",
          pager: true,
        },
      },
      changeset: {
        id: "changeset:pager-g-capital-g",
        sourceLabel: "repo",
        title: "repo working tree",
        files: [createTestDiffFile("pager-g", "pager-g.ts", before, after)],
      },
      initialMode: "split",
      initialTheme: "github-dark-default",
    };

    const setup = await testRender(<AppHost bootstrap={bootstrap} />, {
      width: 220,
      height: 12,
      otherModifiersMode: true,
    });

    try {
      await flush(setup);
      await settleViewportMeasurement(setup);
      let frame = setup.captureCharFrame();
      expect(frame).toContain("line01 = 1001");

      await act(async () => {
        await setup.mockInput.pressKey("g", { shift: true });
      });
      await flush(setup);
      frame = setup.captureCharFrame();
      expect(frame).toContain("line120 = 1120");

      await act(async () => {
        await setup.mockInput.pressKey("g");
      });
      await flush(setup);
      frame = setup.captureCharFrame();
      expect(frame).toContain("line01 = 1001");
    } finally {
      await act(async () => {
        setup.renderer.destroy();
      });
    }
  });

  test("an empty loaded review does not claim that a filter hid its files", async () => {
    const bootstrap = createBootstrap();
    bootstrap.changeset = { ...bootstrap.changeset, files: [] };
    const setup = await testRender(<AppHost bootstrap={bootstrap} />, {
      width: 120,
      height: 24,
    });

    try {
      await flush(setup);
      expect(setup.captureCharFrame()).toContain("No changes to review.");
      expect(setup.captureCharFrame()).not.toContain("current filter");
    } finally {
      await act(async () => {
        setup.renderer.destroy();
      });
    }
  });

  test("filter focus accepts typed input and narrows the visible file set", async () => {
    const setup = await testRender(<AppHost bootstrap={createBootstrap()} />, {
      width: 240,
      height: 24,
    });

    try {
      await flush(setup);

      await act(async () => {
        await setup.mockInput.pressTab();
      });
      await flush(setup);
      await act(async () => {
        await setup.mockInput.typeText("zzz");
      });
      await flush(setup);

      const frame = setup.captureCharFrame();
      expect(frame).toContain("filter:");
      expect(frame).toContain("zzz");
      expect(frame).toContain("No files match the current filter.");
    } finally {
      await act(async () => {
        setup.renderer.destroy();
      });
    }
  });

  test("typing in the same input chunk as Tab fills the filter instead of running shortcuts", async () => {
    const setup = await testRender(<AppHost bootstrap={createBootstrap()} />, {
      width: 240,
      height: 24,
    });

    try {
      await flush(setup);

      // Tab and the text arrive together, before any render can mount the filter input;
      // `t` would otherwise open the theme selector.
      await act(async () => {
        await setup.mockInput.typeText("\ttzz");
      });
      await flush(setup);

      const frame = setup.captureCharFrame();
      expect(frame).toContain("filter: tzz");
      expect(frame).toContain("No files match the current filter.");
      expect(frame).not.toContain("Theme");

      // Once mounted, the input continues after the held text.
      await act(async () => {
        await setup.mockInput.typeText("x");
      });
      await flush(setup);
      expect(setup.captureCharFrame()).toContain("filter: tzzx");
    } finally {
      await act(async () => {
        setup.renderer.destroy();
      });
    }
  });

  test("filtering away the selected file reselects the first visible match", async () => {
    const setup = await testRender(<AppHost bootstrap={createBootstrap()} />, {
      width: 240,
      height: 24,
    });

    try {
      await flush(setup);

      await act(async () => {
        await setup.mockInput.pressTab();
      });
      await flush(setup);
      await act(async () => {
        await setup.mockInput.typeText("beta");
      });
      await flush(setup);

      let frame = setup.captureCharFrame();
      expect(frame).toContain("filter:");
      expect(frame).toContain("beta");
      expect((frame.match(/beta\.ts/g) ?? []).length).toBeGreaterThanOrEqual(1);
      expect(frame).not.toContain("Annotation for alpha.ts");

      await act(async () => {
        await setup.mockInput.pressTab();
      });
      await flush(setup);

      frame = setup.captureCharFrame();
      expect(frame).toContain("filter=beta");
      expect(frame).toContain("beta.ts");
    } finally {
      await act(async () => {
        setup.renderer.destroy();
      });
    }
  });

  test("CLI comment navigation respects the active file filter", async () => {
    const { hostClient, navigateToHunk } = createMockHostClient();
    const setup = await testRender(
      <AppHost bootstrap={createBootstrap()} hostClient={hostClient} />,
      {
        width: 240,
        height: 24,
      },
    );

    try {
      await flush(setup);

      await act(async () => {
        await setup.mockInput.pressTab();
      });
      await flush(setup);
      await act(async () => {
        await setup.mockInput.typeText("beta");
      });
      await flush(setup);

      let frame = setup.captureCharFrame();
      expect(frame).toContain("filter:");
      expect(frame).toContain("beta");
      expect(frame).toContain("betaValue");
      expect(frame).not.toContain("add = true");

      let navigationError: unknown;
      await act(async () => {
        try {
          await navigateToHunk({ commentDirection: "next" });
        } catch (error) {
          navigationError = error;
        }
      });

      expect(navigationError).toBeInstanceOf(Error);
      expect((navigationError as Error).message).toContain(
        "No annotated hunks found in the current review.",
      );

      await flush(setup);
      frame = setup.captureCharFrame();
      expect(frame).toContain("betaValue");
      expect(frame).not.toContain("add = true");
    } finally {
      await act(async () => {
        setup.renderer.destroy();
      });
    }
  });

  test("CLI comment navigation scrolls the inline note into view", async () => {
    const { hostClient, navigateToHunk } = createMockHostClient();
    const setup = await testRender(
      <AppHost bootstrap={createDeepNoteBootstrap()} hostClient={hostClient} />,
      {
        width: 104,
        height: 18,
      },
    );

    try {
      await flush(setup);

      let frame = setup.captureCharFrame();
      expect(frame).not.toContain("Note anchored on second hunk.");

      let result: Awaited<ReturnType<typeof navigateToHunk>> | undefined;
      await act(async () => {
        result = await navigateToHunk({ commentDirection: "next" });
      });

      expect(result).toMatchObject({
        filePath: "deep-note.ts",
        hunkIndex: 1,
      });

      frame = await waitForFrame(setup, (currentFrame) =>
        currentFrame.includes("Note anchored on second hunk."),
      );
      expect(frame).toContain("Note anchored on second hunk.");
    } finally {
      await act(async () => {
        setup.renderer.destroy();
      });
    }
  });

  test("menu navigation wraps across the first and last top-level menus", async () => {
    const setup = await testRender(<AppHost bootstrap={createBootstrap()} />, {
      width: 220,
      height: 24,
    });

    try {
      await flush(setup);

      await act(async () => {
        await setup.mockInput.pressKey("F10");
      });
      await flush(setup);

      let frame = setup.captureCharFrame();
      expect(frame).toContain("Toggle files/filter focus");
      expect(frame).not.toContain("Controls help");

      await act(async () => {
        await setup.mockInput.pressArrow("left");
      });
      await flush(setup);

      frame = setup.captureCharFrame();
      expect(frame).toContain("Controls help");
      expect(frame).not.toContain("Toggle files/filter focus");

      await act(async () => {
        await setup.mockInput.pressArrow("right");
      });
      await flush(setup);

      frame = setup.captureCharFrame();
      expect(frame).toContain("Toggle files/filter focus");
      expect(frame).not.toContain("Controls help");
    } finally {
      await act(async () => {
        setup.renderer.destroy();
      });
    }
  });

  test("transparent background keeps menus and help dialog opaque", async () => {
    const bootstrap = createBootstrap();
    bootstrap.input.options.transparentBackground = true;
    const theme = resolveTheme(bootstrap.initialTheme, null);
    const setup = await testRender(<AppHost bootstrap={bootstrap} />, {
      width: 220,
      height: 24,
    });

    try {
      await flush(setup);

      await act(async () => {
        await setup.mockInput.pressKey("F10");
      });
      const menuFrame = await waitForFrame(
        setup,
        (frame) => frame.includes("Toggle files/filter focus"),
        12,
      );
      expect(menuFrame).toContain("Toggle files/filter focus");
      expect(menuFrame).toContain("Focus filter");
      expect(hasLineWithBackground(setup.captureSpans(), "Focus filter", theme.panel)).toBe(true);

      await act(async () => {
        await setup.mockInput.pressArrow("left");
      });
      await flush(setup);
      await act(async () => {
        await setup.mockInput.pressEnter();
      });
      const helpFrame = await waitForFrame(setup, (frame) => frame.includes("Navigation"), 12);
      expect(helpFrame).toContain("Controls help");
      expect(hasLineWithBackground(setup.captureSpans(), "Navigation", theme.panel)).toBe(true);
    } finally {
      await act(async () => {
        setup.renderer.destroy();
      });
    }
  });

  test("transparent background keeps added and removed diff row tints", async () => {
    const bootstrap = createBootstrap();
    bootstrap.input.options.transparentBackground = true;
    const theme = resolveTheme(bootstrap.initialTheme, null);
    const setup = await testRender(<AppHost bootstrap={bootstrap} />, {
      width: 220,
      height: 60,
    });

    try {
      await flush(setup);

      const frame = setup.captureSpans();
      const lineIncludesBackground = (text: string, backgroundColor: string) =>
        frame.lines.some((line) => {
          const lineText = line.spans.map((span) => span.text).join("");
          return (
            lineText.includes(text) &&
            line.spans.some(
              (span) =>
                capturedTestColorToHex(span.bg)?.toLowerCase() === backgroundColor.toLowerCase(),
            )
          );
        });

      expect(lineIncludesBackground("betaValue", theme.addedBg)).toBe(true);
      expect(lineIncludesBackground("beta = 1", theme.removedBg)).toBe(true);
    } finally {
      await act(async () => {
        setup.renderer.destroy();
      });
    }
  });

  test("coalesced line movement opens a draft at the latest cursor without moving its row", async () => {
    const setup = await testRender(
      <AppHost bootstrap={createLineScrollBootstrap(false, "unified")} />,
      { width: 120, height: 26 },
    );

    try {
      await flush(setup);
      await act(async () => {
        await Bun.sleep(60);
        await setup.renderOnce();
      });

      const initial = setup.captureCharFrame();
      const initialActiveRow = initial
        .split("\n")
        .findIndex((line) => line.includes("export const line01 = 1;"));
      const followingRowBefore = initial
        .split("\n")
        .findIndex((line) => line.includes("export const line10 = 10;"));

      await act(async () => {
        await setup.mockInput.pressKeys([...Array(8).fill("\x1b[B"), "c"]);
      });
      await flush(setup);
      await act(async () => {
        await Bun.sleep(80);
        await setup.renderOnce();
      });

      const withDraft = setup.captureCharFrame();
      const activeRow = withDraft
        .split("\n")
        .findIndex((line) => line.includes("export const line09 = 9;"));
      const draftRow = withDraft.split("\n").findIndex((line) => line.includes("Draft note"));
      const followingRow = withDraft
        .split("\n")
        .findIndex((line) => line.includes("export const line10 = 10;"));

      expect(withDraft).toMatch(/Draft note.*L9/);
      expect(activeRow).toBe(initialActiveRow + 8);
      expect(draftRow).toBe(activeRow + 1);
      expect(followingRow).toBeGreaterThan(followingRowBefore);
    } finally {
      await act(async () => {
        setup.renderer.destroy();
      });
    }
  });

  test("stepping the cursor retires a stale hover before the next draft opens", async () => {
    const setup = await testRender(
      <AppHost bootstrap={createLineScrollBootstrap(false, "unified")} />,
      {
        width: 120,
        height: 26,
      },
    );

    try {
      await flush(setup);
      await act(async () => {
        await Bun.sleep(60);
        await setup.renderOnce();
      });

      // Hover the row showing line02 so its add-note affordance arms.
      const frame = setup.captureCharFrame();
      const hover = frame
        .split("\n")
        .map((line, index) => [index, line] as const)
        .find(([, line]) => line.includes("export const line02 = 2;"));
      expect(hover).toBeDefined();
      await act(async () => {
        await setup.mockMouse.moveTo(10, hover![0]);
        await setup.renderOnce();
      });
      await waitForFrame(setup, (next) => next.includes("[+]"));

      // Step the cursor down several lines; the pointer stays where it was.
      await act(async () => {
        await setup.mockInput.pressKeys(["\x1b[B", "\x1b[B", "\x1b[B"]);
      });
      await flush(setup);
      await act(async () => {
        await Bun.sleep(60);
        await setup.renderOnce();
      });

      // The draft must anchor at the stepped cursor, not the stale hover row.
      await act(async () => {
        await setup.mockInput.pressKey("c");
      });
      await flush(setup);
      await act(async () => {
        await Bun.sleep(60);
        await setup.renderOnce();
      });

      const withDraft = setup.captureCharFrame();
      expect(withDraft).toMatch(/Draft note.*L4/);
    } finally {
      await act(async () => {
        setup.renderer.destroy();
      });
    }
  });

  test("draft note focus suppresses app shortcuts while accepting typed shortcut keys", async () => {
    const setup = await testRender(<AppHost bootstrap={createBootstrap()} />, {
      width: 240,
      height: 24,
    });

    try {
      await flush(setup);

      await act(async () => {
        await setup.mockInput.typeText("c");
      });
      await flush(setup);

      let frame = setup.captureCharFrame();
      expect(frame).toContain("Draft note");
      const betaCountWithSidebar = (frame.match(/beta\.ts/g) ?? []).length;
      expect(betaCountWithSidebar).toBeGreaterThan(1);

      await act(async () => {
        await setup.mockInput.typeText("s");
      });
      await flush(setup);

      frame = setup.captureCharFrame();
      expect(frame).toContain("Draft note");
      expect(frame).toContain("s");
      expect((frame.match(/beta\.ts/g) ?? []).length).toBe(betaCountWithSidebar);
    } finally {
      await act(async () => {
        setup.renderer.destroy();
      });
    }
  });

  test("draft note wraps long CJK input instead of scrolling it out of view", async () => {
    const setup = await testRender(<AppHost bootstrap={createBootstrap()} />, {
      width: 160,
      height: 40,
    });

    try {
      await flush(setup);

      await act(async () => {
        await setup.mockInput.typeText("c");
      });
      await flush(setup);

      const body =
        "这个包主要是为了在普通的chatmodel外面包一层,在外层把toolcallid统一转换,方便后续处理";
      for (const chunk of body.match(/.{1,12}/g) ?? []) {
        await act(async () => {
          await setup.mockInput.typeText(chunk);
        });
        await flush(setup);
      }

      const frame = setup.captureCharFrame();
      expect(frame).toContain("Draft note");
      expect(frame).toContain(body.slice(0, 10));
      expect(frame).toContain(body.slice(-4));
    } finally {
      await act(async () => {
        setup.renderer.destroy();
      });
    }
  });

  test("draft note survives a large burst of input in one chunk", async () => {
    const setup = await testRender(<AppHost bootstrap={createBootstrap()} />, {
      width: 160,
      height: 40,
    });

    try {
      await flush(setup);

      await act(async () => {
        await setup.mockInput.typeText("c");
      });
      await flush(setup);

      // One synchronous burst, the shape chunked pastes and key repeats take.
      const text = "the quick brown fox jumps over the lazy dog 0123456789".repeat(3);
      await act(async () => {
        await setup.mockInput.typeText(text);
      });
      await flush(setup);

      const frame = setup.captureCharFrame();
      expect(frame).toContain("Draft note");
      expect(frame).toContain(text.slice(0, 10));
      expect(frame).toContain(text.slice(-6));
    } finally {
      await act(async () => {
        setup.renderer.destroy();
      });
    }
  });

  for (const { name, mode, width } of [
    { name: "the width changes within one layout", mode: "split", width: 200 },
    { name: "auto layout flips from split to unified", mode: "auto", width: 120 },
  ] as const) {
    test(`draft note keeps its text, cursor, and focus when ${name}`, async () => {
      const setup = await testRender(<AppHost bootstrap={createBootstrap(mode)} />, {
        width: 240,
        height: 40,
      });

      try {
        await flush(setup);
        await act(async () => {
          await setup.mockInput.typeText("c");
        });
        await flush(setup);
        await act(async () => {
          await setup.mockInput.typeText("before after");
        });
        await flush(setup);
        // Leave the cursor mid-body, so an editor rebuilt from the saved text cannot pass.
        await act(async () => {
          for (let index = 0; index < "after".length; index += 1) {
            setup.mockInput.pressArrow("left");
          }
        });
        await flush(setup);

        await act(async () => setup.resize(width, 40));
        await flush(setup);
        await act(async () => {
          await setup.mockInput.typeText("resize ");
        });
        await flush(setup);

        const frame = setup.captureCharFrame();
        expect(frame).toContain("Draft note");
        expect(frame).toContain("before resize after");
      } finally {
        await act(async () => {
          setup.renderer.destroy();
        });
      }
    });
  }

  // Each resize moves the draft hundreds of rows, far past the rows mounted around the viewport.
  for (const { name, mode, files, wrap, from, to, kind } of [
    {
      name: "up in its file",
      mode: "auto",
      files: 1,
      wrap: false,
      from: 120,
      to: [240],
      kind: "new",
    },
    {
      name: "down in its file",
      mode: "auto",
      files: 1,
      wrap: false,
      from: 240,
      to: [120],
      kind: "new",
    },
    {
      name: "up in a later file",
      mode: "auto",
      files: 4,
      wrap: false,
      from: 120,
      to: [240],
      kind: "new",
    },
    {
      name: "down in a later file",
      mode: "auto",
      files: 4,
      wrap: false,
      from: 240,
      to: [120],
      kind: "new",
    },
    {
      name: "down as wrapped lines grow",
      mode: "split",
      files: 1,
      wrap: true,
      from: 240,
      to: [120],
      kind: "new",
    },
    {
      name: "through a burst of widths",
      mode: "auto",
      files: 4,
      wrap: false,
      from: 120,
      to: [150, 240, 130, 200, 240],
      kind: "new",
    },
    {
      name: "up while editing a saved note",
      mode: "auto",
      files: 4,
      wrap: false,
      from: 120,
      to: [240],
      kind: "edit",
    },
    {
      name: "down while editing a saved note",
      mode: "auto",
      files: 4,
      wrap: false,
      from: 240,
      to: [120],
      kind: "edit",
    },
    {
      name: "up while replying",
      mode: "auto",
      files: 4,
      wrap: false,
      from: 120,
      to: [240],
      kind: "reply",
    },
  ] as const) {
    test(`draft note keeps its cursor and focus when a resize moves it ${name}`, async () => {
      const setup = await testRender(
        <AppHost bootstrap={createReplacedFilesBootstrap(mode, files, wrap)} />,
        { width: from, height: 30 },
      );

      try {
        await flush(setup);
        await act(async () => {
          await setup.mockInput.typeText("G");
        });
        await flush(setup);
        await act(async () => {
          await setup.mockInput.typeText("c");
        });
        await flush(setup);
        if (kind !== "new") {
          await act(async () => {
            await setup.mockInput.typeText("saved");
          });
          await flush(setup);
          await act(async () => {
            setup.mockInput.pressKey("s", { ctrl: true });
          });
          await flush(setup);
          await act(async () => {
            await setup.mockInput.typeText(kind === "edit" ? "E" : "R");
          });
          await flush(setup);
          expect(setup.captureCharFrame()).toContain(kind === "edit" ? "Edit note" : "Reply -");
        }
        await act(async () => {
          await setup.mockInput.typeText("before after");
        });
        await flush(setup);
        expect(setup.captureCharFrame()).toContain("before after");
        await act(async () => {
          for (let index = 0; index < "after".length; index += 1) {
            setup.mockInput.pressArrow("left");
          }
        });
        await flush(setup);

        for (const width of to) {
          await act(async () => setup.resize(width, 30));
        }
        await flush(setup);
        await act(async () => {
          await setup.mockInput.typeText("resize ");
        });
        await flush(setup);
        // Saving shows the text wherever the resize left the viewport.
        await act(async () => {
          setup.mockInput.pressKey("s", { ctrl: true });
        });
        await flush(setup);

        const frame = await waitForFrame(setup, (text) => text.includes("Your note"));
        expect(frame).toContain("before resize after");
      } finally {
        await act(async () => {
          setup.renderer.destroy();
        });
      }
    });
  }

  test("draft note saves Ctrl-S when tmux sends CSI-u input", async () => {
    const setup = await testRender(<AppHost bootstrap={createBootstrap()} />, {
      width: 240,
      height: 24,
      useKittyKeyboard: null,
    });

    try {
      await flush(setup);

      await act(async () => {
        await setup.mockInput.typeText("c");
      });
      await flush(setup);

      await act(async () => {
        await setup.mockInput.typeText("Save from tmux CSI-u.");
      });
      await flush(setup);

      await act(async () => {
        await setup.mockInput.pressKeys(["\u001b[115;5u"]);
      });
      await flush(setup);

      const frame = setup.captureCharFrame();
      expect(frame).toContain("Your note");
      expect(frame).toContain("Save from tmux CSI-u.");
      expect(frame).not.toContain("Draft note");
    } finally {
      await act(async () => {
        setup.renderer.destroy();
      });
    }
  });

  test("draft note blur restores app shortcuts without discarding the draft", async () => {
    const setup = await testRender(<AppHost bootstrap={createBootstrap()} />, {
      width: 240,
      height: 24,
    });

    try {
      await flush(setup);

      await act(async () => {
        await setup.mockInput.typeText("c");
      });
      await flush(setup);

      let frame = setup.captureCharFrame();
      expect(frame).toContain("Draft note");
      const betaCountWithSidebar = (frame.match(/beta\.ts/g) ?? []).length;
      expect(betaCountWithSidebar).toBeGreaterThan(1);

      await act(async () => {
        await setup.mockMouse.click(6, 4);
      });
      await flush(setup);

      frame = setup.captureCharFrame();
      expect(frame).toContain("Draft note");

      await act(async () => {
        await setup.mockInput.typeText("s");
      });
      await flush(setup);

      frame = setup.captureCharFrame();
      expect(frame).toContain("Draft note");
      expect((frame.match(/beta\.ts/g) ?? []).length).toBeLessThan(betaCountWithSidebar);
    } finally {
      await act(async () => {
        setup.renderer.destroy();
      });
    }
  });

  test("sidebar visibility can toggle off and back on", async () => {
    const setup = await testRender(<AppHost bootstrap={createBootstrap()} />, {
      width: 240,
      height: 24,
    });

    try {
      await flush(setup);

      let frame = setup.captureCharFrame();
      expect((frame.match(/alpha\.ts/g) ?? []).length).toBe(2);

      await act(async () => {
        await setup.mockInput.typeText("s");
      });
      await flush(setup);

      frame = setup.captureCharFrame();
      expect((frame.match(/alpha\.ts/g) ?? []).length).toBe(1);

      await act(async () => {
        await setup.mockInput.typeText("s");
      });
      await flush(setup);

      frame = setup.captureCharFrame();
      expect((frame.match(/alpha\.ts/g) ?? []).length).toBe(2);
    } finally {
      await act(async () => {
        setup.renderer.destroy();
      });
    }
  });

  test("pager mode can toggle the sidebar file tree", async () => {
    const setup = await testRender(<AppHost bootstrap={createBootstrap("auto", true)} />, {
      width: 220,
      height: 24,
    });

    try {
      await flush(setup);

      let frame = setup.captureCharFrame();
      expect(frame).not.toContain("File  View  Navigate  Agent  Help");
      expect((frame.match(/alpha\.ts/g) ?? []).length).toBe(1);

      await act(async () => {
        await setup.mockInput.typeText("s");
      });
      await flush(setup);

      frame = setup.captureCharFrame();
      expect(frame).not.toContain("File  View  Navigate  Agent  Help");
      expect((frame.match(/alpha\.ts/g) ?? []).length).toBe(2);

      await act(async () => {
        await setup.mockInput.typeText("s");
      });
      await flush(setup);

      frame = setup.captureCharFrame();
      expect((frame.match(/alpha\.ts/g) ?? []).length).toBe(1);
    } finally {
      await act(async () => {
        setup.renderer.destroy();
      });
    }
  });

  test("sidebar shortcut can force the sidebar open when responsive layout hides it", async () => {
    const setup = await testRender(<AppHost bootstrap={createBootstrap("auto")} />, {
      width: 159,
      height: 24,
    });

    try {
      await flush(setup);

      let frame = setup.captureCharFrame();
      expect((frame.match(/alpha\.ts/g) ?? []).length).toBe(1);

      await act(async () => {
        await setup.mockInput.typeText("s");
      });
      await flush(setup);

      frame = setup.captureCharFrame();
      expect((frame.match(/alpha\.ts/g) ?? []).length).toBe(2);

      await act(async () => {
        await setup.mockInput.typeText("s");
      });
      await flush(setup);

      frame = setup.captureCharFrame();
      expect((frame.match(/alpha\.ts/g) ?? []).length).toBe(1);
    } finally {
      await act(async () => {
        setup.renderer.destroy();
      });
    }
  });

  test("hunk navigation makes the destination file own the top of the review pane", async () => {
    const setup = await testRender(<AppHost bootstrap={createTwoFileHunkBootstrap()} />, {
      width: 220,
      height: 10,
    });

    try {
      await flush(setup);

      for (let index = 0; index < 10; index += 1) {
        await act(async () => {
          await setup.mockInput.pressArrow("down");
        });
        await flush(setup);
      }

      let frame = setup.captureCharFrame();
      expect(frame).toContain("first.ts");

      await act(async () => {
        await setup.mockInput.typeText("]");
      });
      await flush(setup);

      frame = await waitForFrame(
        setup,
        (nextFrame) =>
          nextFrame.includes("second.ts") && (nextFrame.match(/first\.ts/g) ?? []).length === 1,
        24,
      );
      expect(frame).toContain("second.ts");
      expect((frame.match(/first\.ts/g) ?? []).length).toBe(1);
    } finally {
      await act(async () => {
        setup.renderer.destroy();
      });
    }
  });

  test("file navigation shortcuts jump between visible files outside filter focus", async () => {
    const { getLatestSnapshot, hostClient } = createMockHostClient();
    const setup = await testRender(
      <AppHost bootstrap={createTwoFileHunkBootstrap()} hostClient={hostClient} />,
      {
        width: 220,
        height: 10,
      },
    );

    try {
      await flush(setup);

      for (let index = 0; index < 10; index += 1) {
        await act(async () => {
          await setup.mockInput.pressArrow("down");
        });
        await flush(setup);
      }

      await act(async () => {
        await setup.mockInput.typeText(".");
      });
      await flush(setup);

      let snapshot = await waitForSnapshot(
        setup,
        getLatestSnapshot,
        (nextSnapshot) => nextSnapshot.selectedFileId === "second",
        24,
      );
      expect(snapshot?.selectedFileId).toBe("second");
      expect(snapshot?.selectedHunkIndex).toBe(0);

      let frame = await waitForFrame(
        setup,
        (nextFrame) =>
          nextFrame.includes("second.ts") && (nextFrame.match(/first\.ts/g) ?? []).length === 1,
        24,
      );
      expect(frame).toContain("second.ts");

      await act(async () => {
        await setup.mockInput.typeText(",");
      });
      await flush(setup);

      snapshot = await waitForSnapshot(
        setup,
        getLatestSnapshot,
        (nextSnapshot) => nextSnapshot.selectedFileId === "first",
        24,
      );
      expect(snapshot?.selectedFileId).toBe("first");

      await act(async () => {
        await setup.mockInput.pressTab();
      });
      await flush(setup);
      await act(async () => {
        await setup.mockInput.typeText(".");
      });
      await flush(setup);

      frame = setup.captureCharFrame();
      expect(frame).toContain("filter:");
      expect(getLatestSnapshot()?.selectedFileId).toBe("first");
    } finally {
      await act(async () => {
        setup.renderer.destroy();
      });
    }
  });

  test("forward cross-file hunk navigation keeps the destination file owning the review pane", async () => {
    const setup = await testRender(
      <AppHost bootstrap={createCrossFileHunkNavigationBootstrap()} />,
      {
        width: 120,
        height: 16,
      },
    );

    try {
      await flush(setup);
      await pressHunkNavigationKey(setup, "]", 18);

      let frame = await waitForFrame(
        setup,
        (nextFrame) =>
          nextFrame.includes("short-file.ts") && nextFrame.includes("export const top = 2;"),
        24,
      );
      expect(firstCrossFileHunkNavigationHeader(frame)).toContain("short-file.ts");

      await pressHunkNavigationKey(setup, "]", 1);
      frame = await waitForFrame(
        setup,
        (nextFrame) => nextFrame.includes("export const mid = 4;"),
        24,
      );

      expect(firstCrossFileHunkNavigationHeader(frame)).toContain("short-file.ts");
      expect(frame).not.toContain("line 341 changed");
    } finally {
      await act(async () => {
        setup.renderer.destroy();
      });
    }
  });

  test("backward cross-file hunk navigation reveals the target hunk instead of the file top", async () => {
    const setup = await testRender(
      <AppHost bootstrap={createCrossFileHunkNavigationBootstrap()} />,
      {
        width: 120,
        height: 16,
      },
    );

    try {
      await flush(setup);
      await pressHunkNavigationKey(setup, "]", 19);
      await waitForFrame(setup, (nextFrame) => nextFrame.includes("export const mid = 4;"), 24);

      await pressHunkNavigationKey(setup, "[", 2);
      const frame = await waitForFrame(
        setup,
        (nextFrame) =>
          nextFrame.includes("line 341 changed") || nextFrame.includes("line 002 changed"),
        24,
      );

      expect(frame).toContain("line 341 changed");
      expect(frame).not.toContain("line 002 changed");
    } finally {
      await act(async () => {
        setup.renderer.destroy();
      });
    }
  });

  test("mouse wheel scrolling updates the active file and hunk to the viewport center", async () => {
    const { getLatestSnapshot, hostClient } = createMockHostClient();
    const setup = await testRender(
      <AppHost bootstrap={createMouseScrollSelectionBootstrap()} hostClient={hostClient} />,
      {
        width: 220,
        height: 12,
      },
    );

    try {
      await flush(setup);

      expect(getLatestSnapshot()).toMatchObject({
        selectedFilePath: "first.ts",
        selectedHunkIndex: 0,
      });

      let snapshot = getLatestSnapshot();
      for (let index = 0; index < 16; index += 1) {
        await act(async () => {
          await setup.mockMouse.scroll(120, 7, "down");
        });
        await flush(setup);

        snapshot = getLatestSnapshot();
        if (snapshot?.selectedFilePath === "second.ts" && snapshot.selectedHunkIndex === 1) {
          break;
        }
      }

      snapshot = await waitForSnapshot(
        setup,
        getLatestSnapshot,
        (currentSnapshot) =>
          currentSnapshot.selectedFilePath === "second.ts" &&
          currentSnapshot.selectedHunkIndex === 1,
        4,
      );
      expect(snapshot).toMatchObject({
        selectedFilePath: "second.ts",
        selectedHunkIndex: 1,
      });
    } finally {
      await act(async () => {
        setup.renderer.destroy();
      });
    }
  });

  test("PageDown and PageUp scrolling update the active file to match the viewport", async () => {
    const { getLatestSnapshot, hostClient } = createMockHostClient();
    const setup = await testRender(
      <AppHost bootstrap={createMouseScrollSelectionBootstrap()} hostClient={hostClient} />,
      {
        width: 220,
        height: 12,
      },
    );

    try {
      await flush(setup);

      expect(getLatestSnapshot()).toMatchObject({
        selectedFilePath: "first.ts",
        selectedHunkIndex: 0,
      });

      let snapshot = getLatestSnapshot();
      for (let index = 0; index < 8; index += 1) {
        await act(async () => {
          await setup.mockInput.pressKey(TEST_KEY_PAGE_DOWN);
        });
        await flush(setup);

        snapshot = getLatestSnapshot();
        if (snapshot?.selectedFilePath === "second.ts") {
          break;
        }
      }

      snapshot = await waitForSnapshot(
        setup,
        getLatestSnapshot,
        (currentSnapshot) => currentSnapshot.selectedFilePath === "second.ts",
        4,
      );

      // Page-sized scrolling should move selection ownership into the later file. The exact hunk
      // can vary with viewport handoff timing because the page jump may land near either visible
      // hunk in second.ts on slower CI machines.
      expect(snapshot).toMatchObject({
        selectedFilePath: "second.ts",
      });

      for (let index = 0; index < 8; index += 1) {
        await act(async () => {
          await setup.mockInput.pressKey(TEST_KEY_PAGE_UP);
        });
        await flush(setup);

        snapshot = getLatestSnapshot();
        if (snapshot?.selectedFilePath === "first.ts") {
          break;
        }
      }

      snapshot = await waitForSnapshot(
        setup,
        getLatestSnapshot,
        (currentSnapshot) => currentSnapshot.selectedFilePath === "first.ts",
        4,
      );
      expect(snapshot).toMatchObject({
        selectedFilePath: "first.ts",
        selectedHunkIndex: 0,
      });
    } finally {
      await act(async () => {
        setup.renderer.destroy();
      });
    }
  });

  test("down-arrow scrolling updates the active file and hunk to the viewport center", async () => {
    const { getLatestSnapshot, hostClient } = createMockHostClient();
    const setup = await testRender(
      <AppHost bootstrap={createMouseScrollSelectionBootstrap()} hostClient={hostClient} />,
      {
        width: 220,
        height: 12,
      },
    );

    try {
      await flush(setup);

      expect(getLatestSnapshot()).toMatchObject({
        selectedFilePath: "first.ts",
        selectedHunkIndex: 0,
      });

      let snapshot = getLatestSnapshot();
      for (let index = 0; index < 50; index += 1) {
        await act(async () => {
          await setup.mockInput.pressArrow("down");
        });
        await flush(setup);

        snapshot = getLatestSnapshot();
        if (snapshot?.selectedFilePath === "second.ts" && snapshot.selectedHunkIndex === 1) {
          break;
        }
      }

      snapshot = await waitForSnapshot(
        setup,
        getLatestSnapshot,
        (currentSnapshot) =>
          currentSnapshot.selectedFilePath === "second.ts" &&
          currentSnapshot.selectedHunkIndex === 1,
        4,
      );
      expect(snapshot).toMatchObject({
        selectedFilePath: "second.ts",
        selectedHunkIndex: 1,
      });
    } finally {
      await act(async () => {
        setup.renderer.destroy();
      });
    }
  });

  test("clicking a tree directory collapses and expands its file rows", async () => {
    const setup = await testRender(<AppHost bootstrap={createTreeSidebarBootstrap()} />, {
      width: 220,
      height: 14,
    });

    try {
      await flush(setup);

      let frame = setup.captureCharFrame();
      const directoryY = frame
        .split("\n")
        .findIndex((line) => line.split("│", 1)[0]?.includes("⌄ src/"));
      expect(directoryY).toBeGreaterThan(0);
      expect((frame.match(/alpha\.ts/g) ?? []).length).toBe(2);
      expect((frame.match(/beta\.ts/g) ?? []).length).toBe(2);

      await act(async () => {
        await setup.mockMouse.click(5, directoryY);
      });
      await flush(setup);

      frame = setup.captureCharFrame();
      expect(frame.split("\n")[directoryY]).toContain("› src/");
      expect(frame.split("\n")[directoryY]?.split("│", 1)[0]).toContain("2 files");
      expect((frame.match(/alpha\.ts/g) ?? []).length).toBe(1);
      expect((frame.match(/beta\.ts/g) ?? []).length).toBe(1);
      expect((frame.match(/README\.md/g) ?? []).length).toBe(2);

      await act(async () => {
        await setup.mockMouse.click(5, directoryY);
      });
      await flush(setup);

      frame = setup.captureCharFrame();
      expect(frame.split("\n")[directoryY]).toContain("⌄ src/");
      expect((frame.match(/alpha\.ts/g) ?? []).length).toBe(2);
      expect((frame.match(/beta\.ts/g) ?? []).length).toBe(2);
    } finally {
      await act(async () => {
        setup.renderer.destroy();
      });
    }
  });

  test("clicking a sidebar file makes that file own the top of the review pane", async () => {
    const setup = await testRender(<AppHost bootstrap={createTwoFileHunkBootstrap()} />, {
      width: 220,
      height: 10,
    });

    try {
      await flush(setup);

      // Move partway into the first file so ownership can visibly change on sidebar selection.
      for (let index = 0; index < 8; index += 1) {
        await act(async () => {
          await setup.mockInput.pressArrow("down");
        });
        await flush(setup);
      }

      const secondFileY = setup
        .captureCharFrame()
        .split("\n")
        .findIndex((line) => line.split("│", 1)[0]?.includes("second.ts"));
      expect(secondFileY).toBeGreaterThan(0);

      await act(async () => {
        // Target the rendered file row so flat and tree projections share this interaction proof.
        await setup.mockMouse.click(6, secondFileY);
      });
      await flush(setup);

      const frame = await waitForFrame(
        setup,
        (nextFrame) =>
          nextFrame.includes("second.ts") && (nextFrame.match(/first\.ts/g) ?? []).length === 1,
      );
      expect(frame).toContain("second.ts");
      expect((frame.match(/first\.ts/g) ?? []).length).toBe(1);
    } finally {
      await act(async () => {
        setup.renderer.destroy();
      });
    }
  });

  test("quit prompts to save changed view preferences", async () => {
    const configHome = mkdtempSync(join(tmpdir(), "hunk-save-view-config-"));
    const previousXdgConfigHome = process.env.XDG_CONFIG_HOME;
    process.env.XDG_CONFIG_HOME = configHome;
    const quit = mock(() => undefined);
    const setup = await testRender(
      <AppHost bootstrap={createSingleFileBootstrap()} onQuit={quit} />,
      {
        width: 240,
        height: 24,
      },
    );

    try {
      await flush(setup);
      await act(async () => {
        await setup.mockInput.typeText("t");
      });
      await waitForFrame(setup, (nextFrame) => nextFrame.includes("Theme selector"));

      await act(async () => {
        await setup.mockInput.pressArrow("down");
      });
      await waitForFrame(setup, (nextFrame) => nextFrame.includes("›  github-dark-dimmed"));
      await act(async () => {
        await setup.mockInput.pressEnter();
      });
      await waitForFrame(setup, (nextFrame) => nextFrame.includes("Theme: github-dark-dimmed"));

      await act(async () => {
        await setup.mockInput.typeText("q");
      });
      let frame = await waitForFrame(setup, (nextFrame) =>
        nextFrame.includes("Save view preferences?"),
      );
      expect(frame).toContain("You changed 1 view setting during this session.");
      expect(frame).toContain("q discard");
      expect(frame).toContain("n never ask");
      expect(frame).toContain('- theme = "github-dark-default"');
      expect(frame).toContain('+ theme = "github-dark-dimmed"');
      expect(frame).not.toContain("line_numbers =");
      expect(frame).not.toContain("wrap_lines =");
      expect(quit).toHaveBeenCalledTimes(0);

      // A second "q" quits and discards.
      await act(async () => {
        await setup.mockInput.typeText("q");
        await setup.renderOnce();
      });
      expect(quit).toHaveBeenCalledTimes(1);
    } finally {
      if (previousXdgConfigHome === undefined) {
        delete process.env.XDG_CONFIG_HOME;
      } else {
        process.env.XDG_CONFIG_HOME = previousXdgConfigHome;
      }
      rmSync(configHome, { recursive: true, force: true });
      await act(async () => {
        setup.renderer.destroy();
      });
    }
  });

  test("quit prompt saves changed view preferences", async () => {
    const configHome = mkdtempSync(join(tmpdir(), "hunk-save-view-config-"));
    const previousXdgConfigHome = process.env.XDG_CONFIG_HOME;
    process.env.XDG_CONFIG_HOME = configHome;
    const quit = mock(() => undefined);
    const setup = await testRender(
      <AppHost bootstrap={createSingleFileBootstrap()} onQuit={quit} />,
      {
        width: 240,
        height: 24,
      },
    );

    try {
      await flush(setup);
      await act(async () => {
        await setup.mockInput.typeText("t");
      });
      await waitForFrame(setup, (nextFrame) => nextFrame.includes("Theme selector"));

      await act(async () => {
        await setup.mockInput.pressArrow("down");
      });
      await waitForFrame(setup, (nextFrame) => nextFrame.includes("›  github-dark-dimmed"));
      await act(async () => {
        await setup.mockInput.pressEnter();
      });
      await waitForFrame(setup, (nextFrame) => nextFrame.includes("Theme: github-dark-dimmed"));

      await act(async () => {
        await setup.mockInput.typeText("q");
      });
      await waitForFrame(setup, (nextFrame) => nextFrame.includes("Save view preferences?"));
      await act(async () => {
        await setup.mockInput.pressEnter();
        await Bun.sleep(140);
      });
      await flush(setup);

      expect(quit).toHaveBeenCalledTimes(1);
      expect(readFileSync(join(configHome, "hunk", "config.toml"), "utf8")).toContain(
        'theme = "github-dark-dimmed"',
      );
    } finally {
      if (previousXdgConfigHome === undefined) {
        delete process.env.XDG_CONFIG_HOME;
      } else {
        process.env.XDG_CONFIG_HOME = previousXdgConfigHome;
      }
      rmSync(configHome, { recursive: true, force: true });
      await act(async () => {
        setup.renderer.destroy();
      });
    }
  });

  test("quit prompt can disable future view preference prompts", async () => {
    const configHome = mkdtempSync(join(tmpdir(), "hunk-save-view-config-"));
    const previousXdgConfigHome = process.env.XDG_CONFIG_HOME;
    process.env.XDG_CONFIG_HOME = configHome;
    const quit = mock(() => undefined);
    const setup = await testRender(
      <AppHost bootstrap={createSingleFileBootstrap()} onQuit={quit} />,
      {
        width: 240,
        height: 24,
      },
    );

    try {
      await flush(setup);
      await act(async () => {
        await setup.mockInput.typeText("t");
      });
      await waitForFrame(setup, (nextFrame) => nextFrame.includes("Theme selector"));

      await act(async () => {
        await setup.mockInput.pressArrow("down");
      });
      await waitForFrame(setup, (nextFrame) => nextFrame.includes("›  github-dark-dimmed"));
      await act(async () => {
        await setup.mockInput.pressEnter();
      });
      await waitForFrame(setup, (nextFrame) => nextFrame.includes("Theme: github-dark-dimmed"));

      await act(async () => {
        await setup.mockInput.typeText("q");
      });
      await waitForFrame(setup, (nextFrame) => nextFrame.includes("Save view preferences?"));
      await act(async () => {
        await setup.mockInput.typeText("n");
        await Bun.sleep(140);
      });
      await flush(setup);

      expect(quit).toHaveBeenCalledTimes(1);
      expect(readFileSync(join(configHome, "hunk", "config.toml"), "utf8")).toContain(
        "prompt_save_view_preferences = false",
      );
    } finally {
      if (previousXdgConfigHome === undefined) {
        delete process.env.XDG_CONFIG_HOME;
      } else {
        process.env.XDG_CONFIG_HOME = previousXdgConfigHome;
      }
      rmSync(configHome, { recursive: true, force: true });
      await act(async () => {
        setup.renderer.destroy();
      });
    }
  });

  test("quit prompt actions respond to mouse clicks", async () => {
    const configHome = mkdtempSync(join(tmpdir(), "hunk-save-view-config-"));
    const previousXdgConfigHome = process.env.XDG_CONFIG_HOME;
    process.env.XDG_CONFIG_HOME = configHome;
    const quit = mock(() => undefined);
    const setup = await testRender(
      <AppHost bootstrap={createSingleFileBootstrap()} onQuit={quit} />,
      {
        width: 240,
        height: 24,
      },
    );

    /** Click the first frame cell where the given footer label starts. */
    const clickLabel = async (label: string) => {
      const lines = setup.captureCharFrame().split("\n");
      const targetY = lines.findIndex((line) => line.includes(label));
      expect(targetY).toBeGreaterThanOrEqual(0);
      const targetX = lines[targetY]!.indexOf(label);
      await act(async () => {
        await setup.mockMouse.click(targetX, targetY);
      });
    };

    try {
      await flush(setup);
      await act(async () => {
        await setup.mockInput.typeText("t");
      });
      await waitForFrame(setup, (nextFrame) => nextFrame.includes("Theme selector"));

      await act(async () => {
        await setup.mockInput.pressArrow("down");
      });
      await waitForFrame(setup, (nextFrame) => nextFrame.includes("›  github-dark-dimmed"));
      await act(async () => {
        await setup.mockInput.pressEnter();
      });
      await waitForFrame(setup, (nextFrame) => nextFrame.includes("Theme: github-dark-dimmed"));

      await act(async () => {
        await setup.mockInput.typeText("q");
      });
      await waitForFrame(setup, (nextFrame) => nextFrame.includes("Save view preferences?"));

      await clickLabel("esc cancel");
      const cancelled = await waitForFrame(
        setup,
        (nextFrame) => !nextFrame.includes("Save view preferences?"),
      );
      expect(cancelled).not.toContain("Save view preferences?");
      expect(quit).toHaveBeenCalledTimes(0);

      await act(async () => {
        await setup.mockInput.typeText("q");
      });
      await waitForFrame(setup, (nextFrame) => nextFrame.includes("Save view preferences?"));

      await clickLabel("enter/s save");
      await act(async () => {
        await Bun.sleep(140);
      });
      await flush(setup);

      expect(quit).toHaveBeenCalledTimes(1);
      expect(readFileSync(join(configHome, "hunk", "config.toml"), "utf8")).toContain(
        'theme = "github-dark-dimmed"',
      );
    } finally {
      if (previousXdgConfigHome === undefined) {
        delete process.env.XDG_CONFIG_HOME;
      } else {
        process.env.XDG_CONFIG_HOME = previousXdgConfigHome;
      }
      rmSync(configHome, { recursive: true, force: true });
      await act(async () => {
        setup.renderer.destroy();
      });
    }
  });

  test("quit skips the save prompt when configured not to ask", async () => {
    const quit = mock(() => undefined);
    const bootstrap = createSingleFileBootstrap();
    bootstrap.input.options.promptSaveViewPreferences = false;
    const setup = await testRender(<AppHost bootstrap={bootstrap} onQuit={quit} />, {
      width: 240,
      height: 24,
    });

    try {
      await flush(setup);
      await act(async () => {
        await setup.mockInput.typeText("t");
      });
      await waitForFrame(setup, (nextFrame) => nextFrame.includes("Theme selector"));

      await act(async () => {
        await setup.mockInput.pressArrow("down");
      });
      await waitForFrame(setup, (nextFrame) => nextFrame.includes("›  github-dark-dimmed"));
      await act(async () => {
        await setup.mockInput.pressEnter();
      });
      await waitForFrame(setup, (nextFrame) => nextFrame.includes("Theme: github-dark-dimmed"));

      await act(async () => {
        await setup.mockInput.typeText("q");
      });
      await flush(setup);

      expect(quit).toHaveBeenCalledTimes(1);
      expect(setup.captureCharFrame()).not.toContain("Save view preferences?");
    } finally {
      await act(async () => {
        setup.renderer.destroy();
      });
    }
  });

  // Intent: a `[keybindings]` entry for a browser-page command is another surface's business
  // in the terminal. It raises no notice, binds nothing, and leaves the terminal command that
  // holds the same key by default answering to it.
  test("a keybinding for a browser page command changes nothing in the terminal", async () => {
    const quit = mock(() => undefined);
    const bootstrap = createSingleFileBootstrap();
    bootstrap.keybindings = { "hunk.web.toggleViewed": "q" };
    const setup = await testRender(<AppHost bootstrap={bootstrap} onQuit={quit} />, {
      width: 240,
      height: 24,
    });

    try {
      await flush(setup);
      expect(setup.captureCharFrame()).not.toContain("Keybinding");

      await act(async () => {
        await setup.mockInput.typeText("q");
      });
      await flush(setup);

      expect(quit).toHaveBeenCalledTimes(1);
    } finally {
      await act(async () => {
        setup.renderer.destroy();
      });
    }
  });

  test("the page's fixed Ctrl/Cmd shortcuts are reported as not remappable", async () => {
    const bootstrap = createSingleFileBootstrap();
    bootstrap.keybindings = { "hunk.web.commandPalette": "ctrl+j" };
    const setup = await testRender(<AppHost bootstrap={bootstrap} />, { width: 240, height: 24 });

    try {
      await flush(setup);
      expect(setup.captureCharFrame()).toContain(
        'Keybinding for "hunk.web.commandPalette" ignored • its shortcut is fixed',
      );
    } finally {
      await act(async () => {
        setup.renderer.destroy();
      });
    }
  });

  test("transient extension sessions never offer to save practice view preferences", async () => {
    const quit = mock(() => undefined);
    const bootstrap = createSingleFileBootstrap();
    const extensions = createEmptyExtensionLoadResult(process.cwd());
    extensions.registry.sessionOptions.push({
      extensionId: "trainer",
      options: { viewPreferences: "transient" },
    });
    bootstrap.extensions = extensions;
    const setup = await testRender(<AppHost bootstrap={bootstrap} onQuit={quit} />, {
      width: 180,
      height: 24,
    });

    try {
      await flush(setup);
      await act(async () => {
        await setup.mockInput.typeText("w");
        await setup.mockInput.typeText("q");
      });
      await flush(setup);

      expect(setup.captureCharFrame()).not.toContain("Save view preferences?");
      expect(quit).toHaveBeenCalledTimes(1);
    } finally {
      await act(async () => {
        setup.renderer.destroy();
      });
    }
  });

  test("pager mode quits on q even after changing a view preference", async () => {
    const quit = mock(() => undefined);
    const setup = await testRender(
      <AppHost bootstrap={createBootstrap("auto", true)} onQuit={quit} />,
      { width: 220, height: 24 },
    );

    try {
      await flush(setup);
      await act(async () => {
        await setup.mockInput.typeText("w");
      });
      await flush(setup);

      await act(async () => {
        await setup.mockInput.typeText("q");
      });
      await flush(setup);

      // A pager's q is an exit, not the start of a conversation about config.
      expect(setup.captureCharFrame()).not.toContain("Save view preferences?");
      expect(quit).toHaveBeenCalledTimes(1);
    } finally {
      await act(async () => {
        setup.renderer.destroy();
      });
    }
  });

  test("q routes through the provided onQuit handler in regular and pager modes", async () => {
    const regularQuit = mock(() => undefined);
    const regularSetup = await testRender(
      <AppHost bootstrap={createBootstrap()} onQuit={regularQuit} />,
      { width: 220, height: 24 },
    );

    try {
      await flush(regularSetup);
      await act(async () => {
        await regularSetup.mockInput.typeText("q");
      });
      await flush(regularSetup);

      expect(regularQuit).toHaveBeenCalledTimes(1);
    } finally {
      await act(async () => {
        regularSetup.renderer.destroy();
      });
    }

    const pagerQuit = mock(() => undefined);
    const pagerSetup = await testRender(
      <AppHost bootstrap={createBootstrap("auto", true)} onQuit={pagerQuit} />,
      { width: 180, height: 20 },
    );

    try {
      await flush(pagerSetup);
      await act(async () => {
        await pagerSetup.mockInput.typeText("q");
      });
      await flush(pagerSetup);

      expect(pagerQuit).toHaveBeenCalledTimes(1);
    } finally {
      await act(async () => {
        pagerSetup.renderer.destroy();
      });
    }
  });

  test("Escape does not quit in regular or pager modes", async () => {
    const regularQuit = mock(() => undefined);
    const regularSetup = await testRender(
      <AppHost bootstrap={createBootstrap()} onQuit={regularQuit} />,
      { width: 220, height: 24 },
    );

    try {
      await flush(regularSetup);
      await act(async () => {
        await regularSetup.mockInput.pressEscape();
      });
      await flush(regularSetup);

      expect(regularQuit).toHaveBeenCalledTimes(0);
    } finally {
      await act(async () => {
        regularSetup.renderer.destroy();
      });
    }

    const pagerQuit = mock(() => undefined);
    const pagerSetup = await testRender(
      <AppHost bootstrap={createBootstrap("auto", true)} onQuit={pagerQuit} />,
      { width: 180, height: 20 },
    );

    try {
      await flush(pagerSetup);
      await act(async () => {
        await pagerSetup.mockInput.pressEscape();
      });
      await flush(pagerSetup);

      expect(pagerQuit).toHaveBeenCalledTimes(0);
    } finally {
      await act(async () => {
        pagerSetup.renderer.destroy();
      });
    }
  });

  // Keep the daemon warning independent of timed notices, including when the status row overflows.
  test.each([80, 120, 220])(
    "keeps the daemon link notice on the %i-column status line until reconnect",
    async (width) => {
      const { hostClient, publishConnectionNotice } = createMockHostClient();
      const bootstrap = createBootstrap();
      bootstrap.keybindings = { "hunk.app.quti": "ctrl+x" };
      const setup = await testRender(<AppHost bootstrap={bootstrap} hostClient={hostClient} />, {
        width,
        height: 20,
      });
      const notice = HUNK_DAEMON_CLIENT_NEWER_MESSAGE;

      try {
        await flush(setup);
        expect(setup.captureCharFrame()).not.toContain(notice);
        expect(setup.captureCharFrame()).toContain(
          'Keybinding for unknown command "hunk.app.quti" ignored',
        );

        await act(async () => publishConnectionNotice(notice));
        await flush(setup);
        const statusRow = setup.captureCharFrame().trimEnd().split("\n").at(-1) ?? "";
        expect(statusRow).toContain(notice);
        if (width === 220) expect(statusRow).toContain("Keybinding for unknown command");
        else expect(statusRow).not.toContain("Keybinding for unknown command");

        // Expiring the ordinary notice must not clear the daemon's persistent condition.
        await act(async () => {
          await Bun.sleep(4_100);
        });
        await flush(setup);
        expect(setup.captureCharFrame()).not.toContain("Keybinding for unknown command");
        expect(setup.captureCharFrame().trimEnd().split("\n").at(-1)).toContain(notice);

        await act(async () => publishConnectionNotice(null));
        await flush(setup);
        expect(setup.captureCharFrame()).not.toContain(notice);
      } finally {
        await act(async () => {
          setup.renderer.destroy();
        });
      }
    },
  );

  test("quit shortcut ignores persisted agent sidecar annotations", async () => {
    const qQuit = mock(() => undefined);
    const qSetup = await testRender(
      <AppHost bootstrap={createAgentSidecarOnlyBootstrap()} onQuit={qQuit} />,
      { width: 220, height: 24 },
    );

    try {
      await flush(qSetup);

      await act(async () => {
        await qSetup.mockInput.typeText("q");
      });
      await flush(qSetup);

      expect(qQuit).toHaveBeenCalledTimes(1);
      expect(qSetup.captureCharFrame()).not.toContain("Quit review?");
    } finally {
      await act(async () => {
        qSetup.renderer.destroy();
      });
    }
  });

  test("quit confirmation protects saved user notes until confirmed", async () => {
    const onQuit = mock(() => undefined);
    const setup = await testRender(
      <AppHost bootstrap={createNoReviewBootstrap()} onQuit={onQuit} />,
      { width: 220, height: 24, useKittyKeyboard: null },
    );

    try {
      await flush(setup);

      await act(async () => {
        await setup.mockInput.typeText("c");
      });
      await flush(setup);

      await act(async () => {
        await setup.mockInput.typeText("Keep this note.");
      });
      await flush(setup);

      await act(async () => {
        await setup.mockInput.pressKeys(["\u001b[115;5u"]);
      });
      await flush(setup);

      await act(async () => {
        await setup.mockInput.typeText("q");
      });
      let frame = await waitForFrame(setup, (nextFrame) => nextFrame.includes("Quit review?"));

      expect(onQuit).toHaveBeenCalledTimes(0);
      expect(frame).toContain("comments or notes");

      await act(async () => {
        await setup.mockInput.typeText("t");
      });
      await flush(setup);

      frame = setup.captureCharFrame();
      expect(frame).toContain("Quit review?");
      expect(frame).not.toContain("Theme selector");

      await act(async () => {
        await setup.mockInput.typeText("n");
      });
      frame = await waitForFrame(setup, (nextFrame) => !nextFrame.includes("Quit review?"));

      expect(frame).not.toContain("Quit review?");
      expect(onQuit).toHaveBeenCalledTimes(0);

      await act(async () => {
        await setup.mockInput.typeText("q");
      });
      await waitForFrame(setup, (nextFrame) => nextFrame.includes("Quit review?"));

      await act(async () => {
        await setup.mockInput.typeText("y");
      });
      await flush(setup);

      expect(onQuit).toHaveBeenCalledTimes(1);
    } finally {
      await act(async () => {
        setup.renderer.destroy();
      });
    }
  });

  test("quit confirmation protects live comments until confirmed", async () => {
    const onQuit = mock(() => undefined);
    const { dispatchCommand, hostClient } = createMockHostClient();
    const setup = await testRender(
      <AppHost bootstrap={createNoReviewBootstrap()} hostClient={hostClient} onQuit={onQuit} />,
      { width: 220, height: 24 },
    );

    try {
      await flush(setup);

      await act(async () => {
        await dispatchCommand({
          type: "command",
          requestId: "quit-comment-1",
          command: "comment",
          input: {
            sessionId: "session-1",
            filePath: "alpha.ts",
            side: "new",
            line: 1,
            summary: "Do not lose this live comment.",
            reveal: true,
          },
        });
      });

      await waitForFrame(setup, (frame) => frame.includes("Do not lose this live comment."));

      await act(async () => {
        await setup.mockInput.typeText("q");
      });
      const frame = await waitForFrame(setup, (nextFrame) => nextFrame.includes("Quit review?"));

      expect(frame).toContain("Quit review?");
      expect(onQuit).toHaveBeenCalledTimes(0);

      await act(async () => {
        await setup.mockInput.pressEnter();
      });
      // Revealing the live comment turned agent notes on, so the quit continues
      // into the existing save-view-preferences prompt.
      await waitForFrame(setup, (nextFrame) => nextFrame.includes("Save view preferences?"));
      expect(onQuit).toHaveBeenCalledTimes(0);

      await act(async () => {
        await setup.mockInput.typeText("q");
      });
      await flush(setup);

      expect(onQuit).toHaveBeenCalledTimes(1);
    } finally {
      await act(async () => {
        setup.renderer.destroy();
      });
    }
  });

  test("quit confirmation protects draft notes and keeps the draft open on Escape", async () => {
    const onQuit = mock(() => undefined);
    const setup = await testRender(
      <AppHost bootstrap={createNoReviewBootstrap()} onQuit={onQuit} />,
      { width: 220, height: 24 },
    );

    try {
      await flush(setup);

      await act(async () => {
        await setup.mockInput.typeText("c");
      });
      await flush(setup);

      await act(async () => {
        await setup.mockMouse.click(6, 4);
      });
      await flush(setup);

      await act(async () => {
        await setup.mockInput.typeText("q");
      });
      let frame = await waitForFrame(setup, (nextFrame) => nextFrame.includes("Quit review?"));

      expect(frame).toContain("Quit review?");
      expect(onQuit).toHaveBeenCalledTimes(0);

      await act(async () => {
        await setup.mockInput.pressEscape();
      });
      frame = await waitForFrame(setup, (nextFrame) => !nextFrame.includes("Quit review?"));

      expect(frame).not.toContain("Quit review?");
      expect(frame).toContain("Draft note");
      expect(onQuit).toHaveBeenCalledTimes(0);

      await act(async () => {
        await setup.mockInput.typeText("q");
      });
      frame = await waitForFrame(setup, (nextFrame) => nextFrame.includes("Quit review?"));

      expect(frame).toContain("Quit review?");
      expect(onQuit).toHaveBeenCalledTimes(0);
    } finally {
      await act(async () => {
        setup.renderer.destroy();
      });
    }
  });
});

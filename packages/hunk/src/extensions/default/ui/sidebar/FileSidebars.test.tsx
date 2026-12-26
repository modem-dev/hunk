import { describe, expect, test } from "bun:test";
import { testRender } from "@opentui/react/test-utils";
import { act, forwardRef, useImperativeHandle, useState } from "react";
import { createTestDiffFile } from "../../../../../../../test/helpers/diff-helpers";
import { fileRowId } from "../../../../ui/lib/ids";
import { resolveTheme } from "../../../../ui/themes";
import { toReadOnlyFileViews } from "../../../events";
import { FlexFileSidebar } from "./FileSidebars";

const FILE_COUNT = 40;
const FRAME_ROWS = 8;

const fileId = (index: number) => `file-${String(index).padStart(2, "0")}`;

const files = toReadOnlyFileViews(
  Array.from({ length: FILE_COUNT }, (_, index) =>
    createTestDiffFile({
      id: fileId(index),
      path: `src/${fileId(index)}.ts`,
      before: "export const value = 1;\n",
      after: "export const value = 2;\n",
    }),
  ),
);

interface SidebarSelectionHandle {
  select(id: string): void;
  setWidth(width: number): void;
}

/** Host the bundled sidebar behind a selection setter so tests drive it like the review does. */
const SidebarSelectionHarness = forwardRef<
  SidebarSelectionHandle,
  { initialFileId: string; initialWidth?: number }
>(function SidebarSelectionHarness({ initialFileId, initialWidth = 30 }, ref) {
  const [selectedFileId, setSelectedFileId] = useState(initialFileId);
  const [width, setWidth] = useState(initialWidth);
  useImperativeHandle(ref, () => ({ select: setSelectedFileId, setWidth }), []);
  return (
    <FlexFileSidebar
      files={files}
      selectedFileId={selectedFileId}
      selectedHunkIndex={0}
      reviewGeneration="test-review"
      theme={resolveTheme("github-dark-default", null)}
      width={width}
      keybindings={{ matches: () => false, getKeys: () => [] }}
      actions={{
        copyText: () => false,
        selectFile: () => {},
        selectHunk: () => {},
        revealLine: () => {},
        notify: () => {},
        setPresentationScope: () => false,
        clearPresentationScope: () => {},
      }}
    />
  );
});

/** Return the sidebar row carrying the selected-file marker, if one is on screen. */
function selectedRow(frame: string) {
  return frame.split("\n").find((line) => line.includes("▌"));
}

/** Mount a sidebar with controllable selection, viewport and mouse input. */
async function renderSidebar(initialFileId: string, initialWidth = 30) {
  const handle: { current: SidebarSelectionHandle | null } = { current: null };
  const setup = await testRender(
    <SidebarSelectionHarness
      ref={(value) => {
        handle.current = value;
      }}
      initialFileId={initialFileId}
      initialWidth={initialWidth}
    />,
    { width: 36, height: FRAME_ROWS },
  );
  await act(async () => {
    await setup.renderOnce();
  });

  /** Change the selection without letting a frame lay the new row out first. */
  const selectWithoutFrame = async (id: string) => {
    await act(async () => {
      handle.current?.select(id);
    });
  };

  /** Change the selection and let one frame settle, the way an unhurried key press does. */
  const selectAndSettle = async (id: string) => {
    await selectWithoutFrame(id);
    await act(async () => {
      await setup.renderOnce();
    });
  };

  const frame = async () => {
    await act(async () => {
      await setup.renderOnce();
    });
    return setup.captureCharFrame();
  };

  /** Resize the measured viewport and let its layout notifications settle. */
  const resize = async (height: number) => {
    await act(async () => {
      setup.resize(36, height);
      await setup.renderOnce();
    });
  };

  /** Move the sidebar without changing the review selection. */
  const scrollUp = async () => {
    await act(async () => {
      await setup.mockMouse.scroll(4, 2, "up");
      await setup.renderOnce();
    });
  };

  /** Switch between compact and hierarchical projections without replacing the scrollbox. */
  const changeWidth = async (width: number) => {
    await act(async () => {
      handle.current?.setWidth(width);
      await setup.renderOnce();
    });
  };

  /** Collapse the directory at the top of the hierarchical projection with mouse input. */
  const collapseDirectory = async () => {
    await act(async () => {
      await setup.mockMouse.click(4, 0);
      await setup.renderOnce();
    });
  };

  const destroy = async () => {
    await act(async () => {
      setup.renderer.destroy();
    });
  };

  return {
    selectWithoutFrame,
    selectAndSettle,
    frame,
    resize,
    scrollUp,
    changeWidth,
    collapseDirectory,
    destroy,
  };
}

describe("FlexFileSidebar selected-row reveal", () => {
  test("does not dismantle initial overscan when layout measures a shorter pane", async () => {
    const setup = await testRender(
      <box height={6}>
        <SidebarSelectionHarness initialFileId={fileId(0)} />
      </box>,
      { width: 36, height: FRAME_ROWS },
    );
    try {
      const initialRow = setup.renderer.root.findDescendantById(fileRowId(fileId(10)));
      expect(initialRow).toBeDefined();
      await act(async () => {
        await setup.renderOnce();
        await setup.renderOnce();
      });

      expect(setup.renderer.root.findDescendantById(fileRowId(fileId(10)))).toBe(initialRow);
      expect(setup.renderer.root.findDescendantById(fileRowId(fileId(20)))).toBeUndefined();
      expect(selectedRow(setup.captureCharFrame())).toContain(`${fileId(0)}.ts`);
    } finally {
      await act(async () => {
        setup.renderer.destroy();
      });
    }
  });

  test("preserves directory collapse and expands it for held navigation across projections", async () => {
    const sidebar = await renderSidebar(fileId(0), 36);
    try {
      await sidebar.collapseDirectory();
      const collapsed = await sidebar.frame();
      expect(collapsed).toContain("40 files");
      expect(selectedRow(collapsed)).toBeUndefined();
      expect(selectedRow(await sidebar.frame())).toBeUndefined();

      for (let index = 1; index <= 25; index += 1) {
        await sidebar.selectWithoutFrame(fileId(index));
      }
      expect(selectedRow(await sidebar.frame())).toContain(`${fileId(25)}.ts`);
      await sidebar.changeWidth(30);
      expect(selectedRow(await sidebar.frame())).toContain(`${fileId(25)}.ts`);
      await sidebar.changeWidth(36);
      expect(selectedRow(await sidebar.frame())).toContain(`${fileId(25)}.ts`);
    } finally {
      await sidebar.destroy();
    }
  });

  test("follows an unhurried walk down the list", async () => {
    const sidebar = await renderSidebar(fileId(0));
    try {
      for (let index = 1; index <= 12; index += 1) {
        await sidebar.selectAndSettle(fileId(index));
      }
      const frame = await sidebar.frame();
      expect(selectedRow(frame)).toContain(`${fileId(12)}.ts`);
      expect(frame).not.toContain(`${fileId(0)}.ts`);
    } finally {
      await sidebar.destroy();
    }
  });

  test("keeps following when selection outruns the laid-out rows", async () => {
    // Held-down file navigation lands several commits between two frames. Rows the render
    // window mounts for those commits have no layout yet, so a reveal that reads their
    // geometry either scrolls back to the top or does nothing.
    const sidebar = await renderSidebar(fileId(0));
    try {
      for (let index = 1; index <= 12; index += 1) {
        await sidebar.selectWithoutFrame(fileId(index));
      }
      const frame = await sidebar.frame();
      expect(selectedRow(frame)).toContain(`${fileId(12)}.ts`);
      expect(frame).not.toContain(`${fileId(0)}.ts`);
    } finally {
      await sidebar.destroy();
    }
  });

  test("does not scroll back to the top when a far row mounts fresh", async () => {
    const sidebar = await renderSidebar(fileId(0));
    try {
      for (let index = 1; index <= 20; index += 1) {
        await sidebar.selectAndSettle(fileId(index));
      }
      expect(selectedRow(await sidebar.frame())).toContain(`${fileId(20)}.ts`);

      await sidebar.selectWithoutFrame(fileId(30));
      const frame = await sidebar.frame();
      expect(selectedRow(frame)).toContain(`${fileId(30)}.ts`);
      expect(frame).not.toContain(`${fileId(0)}.ts`);

      // Stepping onward from the stuck state must keep revealing too.
      await sidebar.selectWithoutFrame(fileId(31));
      expect(selectedRow(await sidebar.frame())).toContain(`${fileId(31)}.ts`);
    } finally {
      await sidebar.destroy();
    }
  });

  test("reveals a selection that starts outside the first viewport", async () => {
    const sidebar = await renderSidebar(fileId(25));
    try {
      const frame = await sidebar.frame();
      expect(selectedRow(frame)).toContain(`${fileId(25)}.ts`);
    } finally {
      await sidebar.destroy();
    }
  });

  test("draws the rows around a selection it scrolled to while mounting", async () => {
    // Reopening the sidebar mounts it with the review already far down the list.
    const sidebar = await renderSidebar(fileId(FILE_COUNT - 1));
    try {
      const rows = (await sidebar.frame()).split("\n").slice(0, FRAME_ROWS);

      expect(rows.filter((row) => row.trim() === "")).toEqual([]);
      expect(rows.join("\n")).toContain(fileId(FILE_COUNT - FRAME_ROWS));
    } finally {
      await sidebar.destroy();
    }
  });

  test("keeps the selection visible after expanding and shrinking the viewport", async () => {
    const sidebar = await renderSidebar(fileId(25));
    try {
      expect(selectedRow(await sidebar.frame())).toContain(`${fileId(25)}.ts`);
      await sidebar.resize(16);
      expect(selectedRow(await sidebar.frame())).toContain(`${fileId(25)}.ts`);
      await sidebar.resize(6);
      expect(selectedRow(await sidebar.frame())).toContain(`${fileId(25)}.ts`);
      await sidebar.resize(FRAME_ROWS);
      expect(selectedRow(await sidebar.frame())).toContain(`${fileId(25)}.ts`);
    } finally {
      await sidebar.destroy();
    }
  });

  test("allows manual scrolling away from the selection until the viewport resizes", async () => {
    const sidebar = await renderSidebar(fileId(25));
    try {
      expect(selectedRow(await sidebar.frame())).toContain(`${fileId(25)}.ts`);
      for (let index = 0; index < 12; index += 1) {
        await sidebar.scrollUp();
      }
      expect(selectedRow(await sidebar.frame())).toBeUndefined();
      expect(selectedRow(await sidebar.frame())).toBeUndefined();
      await sidebar.resize(6);
      expect(selectedRow(await sidebar.frame())).toContain(`${fileId(25)}.ts`);
    } finally {
      await sidebar.destroy();
    }
  });

  test("walks back up after the list has scrolled", async () => {
    const sidebar = await renderSidebar(fileId(0));
    try {
      for (let index = 1; index <= 20; index += 1) {
        await sidebar.selectAndSettle(fileId(index));
      }
      for (let index = 19; index >= 5; index -= 1) {
        await sidebar.selectWithoutFrame(fileId(index));
      }
      const frame = await sidebar.frame();
      expect(selectedRow(frame)).toContain(`${fileId(5)}.ts`);
    } finally {
      await sidebar.destroy();
    }
  });
});

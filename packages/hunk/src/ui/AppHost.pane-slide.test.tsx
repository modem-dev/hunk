import { afterEach, beforeEach, expect, test } from "bun:test";
import { CliRenderEvents } from "@opentui/core";
import { testRender } from "@opentui/react/test-utils";
import { act } from "react";
import { createTestVcsAppBootstrap } from "../../../../test/helpers/app-bootstrap";
import { createTestDiffFile, lines } from "../../../../test/helpers/diff-helpers";
import { holdTestFrameClock, TEST_FRAME_MS } from "../../../../test/helpers/frame-clock";
import { PANE_SLIDE_DURATION_MS } from "./lib/paneSlide";

const { TestAppHost: AppHost } = await import("../../../../test/helpers/app-host");

const originalNodeEnv = process.env.NODE_ENV;

// Hunk skips the motion wherever NODE_ENV is "test".
beforeEach(() => {
  process.env.NODE_ENV = "development";
});

afterEach(() => {
  process.env.NODE_ENV = originalNodeEnv;
});

test("hiding and showing the files pane slides the review beside it", async () => {
  const setup = await testRender(
    <AppHost
      bootstrap={createTestVcsAppBootstrap({
        changesetId: "pane-slide",
        files: [
          createTestDiffFile({
            id: "alpha",
            path: "alpha.ts",
            before: lines("const reviewed = 1;"),
            after: lines("const reviewed = 2;"),
          }),
        ],
      })}
    />,
    { width: 200, height: 24 },
  );
  const columns: number[] = [];

  /** Record each new screen column the review's first code row is drawn at. */
  const recordColumn = () => {
    const column = Math.max(
      ...setup
        .captureCharFrame()
        .split("\n")
        .map((row) => row.indexOf("const reviewed")),
    );
    if (column >= 0 && columns.at(-1) !== column) columns.push(column);
  };

  const drawFrames = async (count: number, beforeFrame?: () => void) => {
    for (let frame = 0; frame < count; frame += 1) {
      beforeFrame?.();
      await act(async () => {
        await Bun.sleep(5);
        await setup.renderOnce();
      });
    }
  };

  /** Toggle the files pane, wait out the slide, and return the columns it passed through. */
  const columnsAfterToggle = async () => {
    columns.length = 0;
    recordColumn();
    const clock = holdTestFrameClock();
    try {
      await act(async () => {
        await setup.mockInput.typeText("s");
        await setup.renderOnce();
      });
      await drawFrames(Math.ceil(PANE_SLIDE_DURATION_MS / TEST_FRAME_MS) + 4, clock.advance);
    } finally {
      clock.release();
    }
    return [...columns];
  };

  try {
    await drawFrames(20);
    setup.renderer.on(CliRenderEvents.FRAME, recordColumn);

    const hiding = await columnsAfterToggle();
    expect(hiding.length).toBeGreaterThan(2);
    expect(hiding).toEqual([...hiding].sort((left, right) => right - left));

    const showing = await columnsAfterToggle();
    expect(showing.length).toBeGreaterThan(2);
    expect(showing).toEqual([...showing].sort((left, right) => left - right));
    expect(showing.at(-1)).toBe(hiding[0]!);
  } finally {
    await act(async () => setup.renderer.destroy());
  }
}, 20_000);

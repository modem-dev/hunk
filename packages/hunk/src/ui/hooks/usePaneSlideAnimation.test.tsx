import { afterEach, describe, expect, test } from "bun:test";
import { testRender } from "@opentui/react/test-utils";
import { act, useState } from "react";
import { holdTestFrameClock } from "../../../../../test/helpers/frame-clock";
import type { ExtensionPane } from "../../extension-api/types";
import { buildSessionPanes, planExtensionPanes } from "../lib/extensionPanes";
import { usePaneSlideAnimation } from "./usePaneSlideAnimation";

const [filesPane] = buildSessionPanes(undefined);
const originalNodeEnv = process.env.NODE_ENV;

afterEach(() => {
  process.env.NODE_ENV = originalNodeEnv;
});

/** Let panes slide in one test; Hunk skips the motion wherever NODE_ENV is "test". */
function enableTestPaneMotion() {
  process.env.NODE_ENV = "development";
}

/** Plan the bundled files pane beside a review of the given body width. */
function planTestLayout(bodyWidth: number, open: boolean) {
  const pane = {
    ...filesPane!,
    placement: "left" as const,
    registered: {
      ...filesPane!.registered,
      pane: { ...filesPane!.registered.pane, placement: "left" } as ExtensionPane,
    },
  };
  return planExtensionPanes({
    panes: [pane],
    openKeys: open ? [pane.key] : [],
    sizes: { [pane.key]: 30 },
    bodyWidth,
    bodyHeight: 20,
    minReviewWidth: 20,
    minReviewHeight: 5,
  });
}

/** Mount the hook over one mutable body width and pane choice, recording each render's result. */
async function renderSlide() {
  let update!: (next: { bodyWidth: number; open: boolean }) => void;
  let askPanes!: (round: object) => void;
  const presented: Array<{ animating: boolean; reviewWidth: number }> = [];
  const plans = new Map<string, ReturnType<typeof planTestLayout>>();

  function Slide() {
    const [{ bodyWidth, open }, setInputs] = useState({ bodyWidth: 100, open: true });
    const [paneAvailabilityRound, setPaneAvailabilityRound] = useState<object>({});
    update = setInputs;
    askPanes = setPaneAvailabilityRound;
    const planKey = `${bodyWidth}:${open}`;
    const paneLayout = plans.get(planKey) ?? planTestLayout(bodyWidth, open);
    plans.set(planKey, paneLayout);
    const { animating, layout } = usePaneSlideAnimation({
      bodyHeight: 20,
      bodyWidth,
      enabled: true,
      paneAvailabilityRound,
      paneLayout,
      paneLayoutSettled: true,
      resizing: false,
    });
    presented.push({ animating, reviewWidth: layout.reviewBounds.width });
    return <text>{String(layout.reviewBounds.width)}</text>;
  }

  const setup = await testRender(<Slide />, { width: 40, height: 1 });
  await act(async () => setup.renderOnce());
  const clock = holdTestFrameClock();
  return {
    presented,
    update: (next: { bodyWidth: number; open: boolean }) => act(async () => update(next)),
    /** Ask the panes again whether they are available, without changing their plan. */
    askPanes: () => act(async () => askPanes({})),
    /** Draw frames until one presents the given review width at rest. */
    settleAt: async (reviewWidth: number) => {
      const settled = () =>
        !presented.at(-1)?.animating && presented.at(-1)?.reviewWidth === reviewWidth;
      for (let frame = 0; !settled() && frame < 60; frame += 1) {
        clock.advance();
        // One act per frame: React holds updates back until the act that made them ends.
        await act(async () => setup.renderOnce());
      }
    },
    destroy: async () => {
      clock.release();
      await act(async () => setup.renderer.destroy());
    },
  };
}

describe("usePaneSlideAnimation", () => {
  test("a terminal resize presents the new width in the render that receives it", async () => {
    enableTestPaneMotion();
    const slide = await renderSlide();
    try {
      slide.presented.length = 0;
      await slide.update({ bodyWidth: 80, open: true });

      const { width } = planTestLayout(80, true).reviewBounds;
      expect(slide.presented).toEqual([{ animating: false, reviewWidth: width }]);
    } finally {
      await slide.destroy();
    }
  });

  test("closing a pane starts from the open layout and ends on the closed one", async () => {
    enableTestPaneMotion();
    const slide = await renderSlide();
    try {
      const openWidth = planTestLayout(100, true).reviewBounds.width;
      const closedWidth = planTestLayout(100, false).reviewBounds.width;
      slide.presented.length = 0;
      await slide.update({ bodyWidth: 100, open: false });
      expect(slide.presented[0]?.reviewWidth).toBe(openWidth);

      await slide.settleAt(closedWidth);
      expect(slide.presented.at(-1)).toEqual({ animating: false, reviewWidth: closedWidth });
      expect(
        slide.presented.some(
          ({ reviewWidth }) => reviewWidth > openWidth && reviewWidth < closedWidth,
        ),
      ).toBeTrue();
    } finally {
      await slide.destroy();
    }
  });

  test("asking the panes again ends a slide on the plan it was heading for", async () => {
    enableTestPaneMotion();
    const slide = await renderSlide();
    try {
      await slide.update({ bodyWidth: 100, open: false });
      expect(slide.presented.at(-1)?.reviewWidth).toBe(
        planTestLayout(100, true).reviewBounds.width,
      );
      await slide.askPanes();
      expect(slide.presented.at(-1)).toEqual({
        animating: false,
        reviewWidth: planTestLayout(100, false).reviewBounds.width,
      });
    } finally {
      await slide.destroy();
    }
  });

  test("a resize during a slide drops the slide and snaps to the new plan", async () => {
    enableTestPaneMotion();
    const slide = await renderSlide();
    try {
      await slide.update({ bodyWidth: 100, open: false });
      slide.presented.length = 0;
      await slide.update({ bodyWidth: 80, open: false });

      const { width } = planTestLayout(80, false).reviewBounds;
      expect(new Set(slide.presented.map(({ reviewWidth }) => reviewWidth))).toEqual(
        new Set([width]),
      );
      expect(slide.presented.at(-1)?.animating).toBeFalse();
    } finally {
      await slide.destroy();
    }
  });
});

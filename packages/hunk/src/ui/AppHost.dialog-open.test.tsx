import { describe, expect, test } from "bun:test";
import { testRender } from "@opentui/react/test-utils";
import { act } from "react";
import { createTestVcsAppBootstrap } from "../../../../test/helpers/app-bootstrap";
import { TestAppHost as AppHost } from "../../../../test/helpers/app-host";
import { createTestDiffFile } from "../../../../test/helpers/diff-helpers";

/** Mount a review with every dialog bound to a key of its own. */
async function renderTestDialogReview() {
  const bootstrap = {
    ...createTestVcsAppBootstrap({
      files: [
        createTestDiffFile({
          id: "alpha",
          path: "alpha.ts",
          before: "export const alpha = 1;\n",
          after: "export const alpha = 2;\n",
        }),
      ],
    }),
    keybindings: { "hunk.app.openAgentSkill": "ctrl+k", "hunk.app.openFeedback": "ctrl+y" },
  };
  const setup = await testRender(<AppHost bootstrap={bootstrap} />, { width: 120, height: 44 });
  await act(async () => {
    await setup.renderOnce();
    await Bun.sleep(0);
    await setup.renderOnce();
  });
  return setup;
}

describe("AppHost dialog opening", () => {
  // Each case opens its dialog for the first time in this process, and commits synchronously so a
  // dialog that waits on a lazy import, and then on React's retry throttle, is still missing.
  test.each([
    ["theme selector", "t", false, "Theme selector"],
    ["agent skill", "k", true, "Load the Hunk skill"],
    ["feedback form", "y", true, "Send feedback"],
  ])("draws the %s in the first frame after its key", async (_name, key, ctrl, text) => {
    const setup = await renderTestDialogReview();

    try {
      act(() => {
        setup.mockInput.pressKey(key, { ctrl });
      });
      await setup.renderOnce();

      expect(setup.captureCharFrame()).toContain(text);
    } finally {
      await act(async () => {
        setup.renderer.destroy();
      });
    }
  });
});

import { describe, expect, test } from "bun:test";
import { testRender } from "@opentui/react/test-utils";
import { act } from "react";
import type { ReviewResumeState } from "../app/review/reviewResumeState";
import { ReviewSessionHost } from "../app/review/reviewSessionHost";
import type { ReviewResumeBinding } from "../app/session/programResumeSession";
import type { AppBootstrap } from "../core/bootstrap";
import type { CliInput } from "../core/run/commandInputs";
import type { PersistedViewPreferences } from "../core/run/config";
import { createTestVcsAppBootstrap } from "../../../../test/helpers/app-bootstrap";
import { createTestDiffFile, lines } from "../../../../test/helpers/diff-helpers";

const { TestAppHost: AppHost } = await import("../../../../test/helpers/app-host");

// These tests mount the real review surface with a resume binding, because what a terminal
// restart brings back is only real once it is on screen: the saved note in the diff flow, the
// saved hunk in the viewport, and the live state reported for the next restart.

type Harness = Awaited<ReturnType<typeof testRender>>;

/** Build one file whose single changed line sits in the middle of forty numbered lines. */
function createTestNumberedFile(id: string) {
  const before = Array.from({ length: 40 }, (_unused, index) => `${id} line ${index + 1}`);
  const after = [...before];
  after[19] = `${id} line 20 changed`;

  return createTestDiffFile({
    id,
    path: `${id}.ts`,
    before: lines(...before),
    after: lines(...after),
    context: 3,
  });
}

/** Build a review long enough that its last file starts below the first screen. */
function createTestBootstrap(): AppBootstrap {
  return createTestVcsAppBootstrap({
    changesetId: "changeset:program-resume",
    files: ["alpha", "beta", "gamma", "delta", "omega"].map(createTestNumberedFile),
    initialMode: "unified",
  });
}

/** Capture the state a previous process would have saved for this review. */
function createTestSavedReview(bootstrap: AppBootstrap): ReviewResumeState {
  const previous = new ReviewSessionHost({
    files: bootstrap.changeset.files,
    sourceLabel: bootstrap.changeset.sourceLabel,
  });
  previous.addLiveComment(
    { filePath: "omega.ts", side: "new", line: 20, summary: "Restored agent note" },
    "mcp:before-restart",
  );
  previous.setShowAgentNotes(true);
  previous.selectHunk("omega", 0);

  // Through JSON, as the state file carries it between the two processes.
  return JSON.parse(JSON.stringify(previous.captureResumeState()));
}

/** Create a binding that records what the mounted surface reports. */
function createTestBinding(restored?: ReviewResumeState) {
  const inputs: CliInput[] = [];
  const cwds: string[] = [];
  const preferences: PersistedViewPreferences[] = [];
  let capture: (() => ReviewResumeState) | undefined;
  let restoredReview = restored;
  const binding: ReviewResumeBinding = {
    takeRestoredReview: () => {
      const review = restoredReview;
      restoredReview = undefined;
      return review;
    },
    recordInput: (input, cwd) => {
      inputs.push(input);
      cwds.push(cwd);
    },
    recordViewPreferences: (next) => preferences.push(next),
    recordReview: (next) => {
      capture = next;
    },
  };

  return { binding, inputs, cwds, preferences, review: () => capture?.() };
}

/** Settle pending renders so a frame reflects the latest state. */
async function flush(setup: Harness) {
  await act(async () => {
    await setup.renderOnce();
    await Bun.sleep(0);
    await setup.renderOnce();
  });
}

/** Poll rendered frames until `predicate` matches, resilient to async repaints. */
async function waitForFrame(setup: Harness, predicate: (frame: string) => boolean, what: string) {
  let frame = setup.captureCharFrame();
  for (let attempt = 0; attempt < 20; attempt += 1) {
    if (predicate(frame)) return frame;
    await act(async () => {
      await Bun.sleep(20);
      await setup.renderOnce();
    });
    frame = setup.captureCharFrame();
  }
  throw new Error(`Timed out waiting for ${what}. Last frame:\n${frame}`);
}

/** Mount the review with a resume binding and settle its first frames. */
async function renderResumableApp(bootstrap: AppBootstrap, binding: ReviewResumeBinding) {
  const setup = await testRender(<AppHost bootstrap={bootstrap} resume={binding} />, {
    width: 100,
    height: 24,
  });
  try {
    await flush(setup);
  } catch (error) {
    await act(async () => setup.renderer.destroy());
    throw error;
  }
  return setup;
}

describe("AppHost program resume", () => {
  test("a resumed review shows the saved note at the saved hunk", async () => {
    const bootstrap = createTestBootstrap();
    const { binding, review } = createTestBinding(createTestSavedReview(bootstrap));
    const setup = await renderResumableApp(bootstrap, binding);

    try {
      // The saved hunk is in the last file, far below the first screen of a fresh launch.
      const frame = await waitForFrame(
        setup,
        (text) => text.includes("Restored agent note") && text.includes("omega line 20 changed"),
        "the restored note beside its hunk",
      );
      expect(frame).not.toContain("alpha line 20 changed");

      // The restored state is what the next restart would restore, ids included.
      expect(review()?.liveNotes.map((entry) => entry.note.id)).toEqual(["mcp:before-restart"]);
      expect(review()?.selection).toMatchObject({ filePath: "omega.ts", hunkIndex: 0 });
      expect(review()?.showAgentNotes).toBe(true);
    } finally {
      await act(async () => setup.renderer.destroy());
    }
  });

  test("a fresh launch starts at the top and reports its input, preferences, and review", async () => {
    const bootstrap = createTestBootstrap();
    const { binding, inputs, cwds, preferences, review } = createTestBinding();
    const setup = await renderResumableApp(bootstrap, binding);

    try {
      const frame = await waitForFrame(
        setup,
        (text) => text.includes("alpha line 20 changed"),
        "the first file",
      );
      expect(frame).not.toContain("omega line 20 changed");

      expect(inputs).toEqual([bootstrap.input]);
      expect(cwds).toEqual([bootstrap.reloadContext.cwd]);
      expect(preferences.at(-1)).toMatchObject({ mode: "unified", showLineNumbers: true });
      expect(review()).toMatchObject({
        selection: { filePath: "alpha.ts", hunkIndex: 0 },
        liveNotes: [],
        userNotes: [],
      });
    } finally {
      await act(async () => setup.renderer.destroy());
    }
  });

  test("a view toggle and a hunk move are reported for the next restart", async () => {
    const bootstrap = createTestBootstrap();
    const { binding, preferences, review } = createTestBinding();
    const setup = await renderResumableApp(bootstrap, binding);

    try {
      await act(async () => setup.mockInput.typeText("l"));
      await flush(setup);
      await act(async () => setup.mockInput.typeText("]"));
      await flush(setup);

      expect(preferences.at(-1)?.showLineNumbers).toBe(false);
      expect(review()?.selection).toMatchObject({ filePath: "beta.ts", hunkIndex: 0 });
    } finally {
      await act(async () => setup.renderer.destroy());
    }
  });
});

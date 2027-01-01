import { describe, expect, test } from "bun:test";
import { testRender } from "@opentui/react/test-utils";
import { act } from "react";
import type { AppBootstrap } from "../core/bootstrap";
import { createTestVcsAppBootstrap } from "../../../../test/helpers/app-bootstrap";
import {
  createTestDiffFile as buildTestDiffFile,
  lines,
} from "../../../../test/helpers/diff-helpers";

const { TestAppHost: AppHost } = await import("../../../../test/helpers/app-host");

/** Wide and tall enough for the top review info pane to render above the diff. */
const SIZE = { width: 160, height: 30 };

/** Build a one-file review whose review descriptor decides which bundled info pane is available. */
function createReviewInfoBootstrap(
  review: AppBootstrap["review"],
  initialReviewInfo?: boolean,
): AppBootstrap {
  return {
    ...createTestVcsAppBootstrap({
      changesetId: "changeset:review-info",
      initialMode: "split",
      files: [
        buildTestDiffFile({
          after: lines("export const a = 10;"),
          agent: false,
          before: lines("export const a = 1;"),
          context: 3,
          id: "alpha",
          path: "src/ui/alpha.ts",
        }),
      ],
    }),
    review,
    initialReviewInfo,
  };
}

/** Single-commit-style review that the fixed review info pane renders. */
const CHANGE_REQUEST_REVIEW = Object.freeze({
  kind: "change-request",
  provider: "GitHub",
  title: "Fixed review info fixture",
  id: "#1366",
  repository: "modem-dev/hunk",
  author: "octocat",
  base: "main",
  head: "feature/review-info",
  state: "open",
}) as AppBootstrap["review"];

/** Multi-commit comparison that the responsive review info pane renders. */
const COMPARISON_REVIEW = Object.freeze({
  kind: "comparison",
  provider: "Git",
  title: "Comparison review info fixture",
  base: "main",
  head: "feature/review-info",
  commitCount: 1,
  commits: [
    {
      title: "Comparison commit subject",
      author: "Ada",
      authoredAt: "2026-01-01T00:00:00Z",
      revision: "abc1234",
      displayRevision: "abc1234",
    },
  ],
}) as AppBootstrap["review"];

/** Drive render passes so pane open state and review metadata commit before assertions. */
async function flush(setup: Awaited<ReturnType<typeof testRender>>) {
  await act(async () => {
    await setup.renderOnce();
    await Bun.sleep(0);
    await setup.renderOnce();
  });
}

describe("AppHost review info preference", () => {
  test("review_info = false starts the fixed review info pane closed", async () => {
    const setup = await testRender(
      <AppHost bootstrap={createReviewInfoBootstrap(CHANGE_REQUEST_REVIEW, false)} />,
      SIZE,
    );
    try {
      await flush(setup);

      expect(setup.captureCharFrame()).not.toContain("#1366");
    } finally {
      setup.renderer.destroy();
    }
  });

  test("the fixed review info pane shows its metadata by default", async () => {
    const setup = await testRender(
      <AppHost bootstrap={createReviewInfoBootstrap(CHANGE_REQUEST_REVIEW)} />,
      SIZE,
    );
    try {
      await flush(setup);

      expect(setup.captureCharFrame()).toContain("#1366");
    } finally {
      setup.renderer.destroy();
    }
  });

  test("review_info = false starts the multi-commit review info pane closed", async () => {
    const setup = await testRender(
      <AppHost bootstrap={createReviewInfoBootstrap(COMPARISON_REVIEW, false)} />,
      SIZE,
    );
    try {
      await flush(setup);

      expect(setup.captureCharFrame()).not.toContain("Comparison commit subject");
    } finally {
      setup.renderer.destroy();
    }
  });

  test("the multi-commit review info pane lists its commits by default", async () => {
    const setup = await testRender(
      <AppHost bootstrap={createReviewInfoBootstrap(COMPARISON_REVIEW)} />,
      SIZE,
    );
    try {
      await flush(setup);

      expect(setup.captureCharFrame()).toContain("Comparison commit subject");
    } finally {
      setup.renderer.destroy();
    }
  });
});

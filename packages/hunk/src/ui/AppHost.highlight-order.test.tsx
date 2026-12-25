import { afterEach, describe, expect, test } from "bun:test";
import { testRender } from "@opentui/react/test-utils";
import { act } from "react";
import { createTestVcsAppBootstrap } from "../../../../test/helpers/app-bootstrap";
import { TestAppHost as AppHost } from "../../../../test/helpers/app-host";
import { createTestDiffFile } from "../../../../test/helpers/diff-helpers";
import { speculateHighlightedDiff, waitForHighlightedDiffIdle } from "./diff/useHighlightedDiff";
import { disposeHighlightWorker, registerHighlightWorker } from "./diff/worker";
import { HighlightWorkerCache } from "./diff/worker/highlightWorkerCache";
import type { HighlightWorkerRequest } from "./diff/worker/highlightWorkerProtocol";
import { processHighlightWorkerRequest } from "./diff/worker/highlightWorkerRuntime";
import { availableThemes, resolveTheme } from "./themes";

const THEME = "github-dark-default";

/**
 * Answer worker requests in this process and record the order in which they were taken.
 *
 * A held worker keeps its first request until released, so later ones pile up behind it.
 */
function registerRecordingTestHighlightWorker(held: Promise<void> = Promise.resolve()) {
  const taken: { path: string; theme: string }[] = [];
  const cache = new HighlightWorkerCache();
  const worker = {
    onmessage: null as ((event: MessageEvent) => void) | null,
    onerror: null as ((event: ErrorEvent) => void) | null,
    postMessage(request: HighlightWorkerRequest) {
      if (request.kind === "diff")
        taken.push({ path: request.metadata.name, theme: request.theme });
      void held
        .then(() => processHighlightWorkerRequest(request, cache))
        .then((data) => this.onmessage?.({ data } as MessageEvent));
    },
    terminate: () => Promise.resolve(0),
    unref() {},
  };
  registerHighlightWorker(worker as unknown as Worker);
  return taken;
}

/** Build a review of added files with a fixed number of lines each. */
function createTestHighlightReview(name: string, count: number, linesPerFile: number) {
  return Array.from({ length: count }, (_, index) =>
    createTestDiffFile({
      id: `${name}-${index}`,
      path: `${name}-${index}.ts`,
      before: "",
      after: Array.from(
        { length: linesPerFile },
        (_, line) => `export const ${name}${index}_${line} = ${line};\n`,
      ).join(""),
    }),
  );
}

/** Mount one review and let its first round of highlighting finish. */
async function renderTestHighlightReview(
  name: string,
  count: number,
  files = createTestHighlightReview(name, count, 30),
) {
  const setup = await testRender(
    <AppHost
      bootstrap={createTestVcsAppBootstrap({
        files,
        initialTheme: THEME,
      })}
    />,
    { width: 160, height: 24 },
  );
  await settleTestHighlights(setup);
  return setup;
}

/** Render until no highlight, including one started by a finished highlight, is in flight. */
async function settleTestHighlights(setup: Awaited<ReturnType<typeof testRender>>) {
  for (let pass = 0; pass < 6; pass += 1) {
    await act(async () => {
      await setup.renderOnce();
      await waitForHighlightedDiffIdle();
      await Bun.sleep(5);
    });
  }
}

afterEach(() => {
  disposeHighlightWorker();
});

describe("AppHost highlight order", () => {
  test("colors the last screen while idle so a jump to the bottom paints it once", async () => {
    const taken = registerRecordingTestHighlightWorker();
    const setup = await renderTestHighlightReview("jump", 20);

    try {
      const paths = taken.map(({ path }) => path);
      expect(paths[0]).toBe("jump-0.ts");
      expect(paths).toContain("jump-19.ts");
      // Files between the two ends are left alone until the viewport comes near them.
      expect(paths).not.toContain("jump-10.ts");
    } finally {
      await act(async () => setup.renderer.destroy());
    }
  });

  test("leaves a large last file alone until it is shown", async () => {
    // The worker cannot stop a job it has started, so guessing at this one would hold up colors for
    // wherever the reader goes instead.
    const taken = registerRecordingTestHighlightWorker();
    const setup = await renderTestHighlightReview("large", 21, [
      ...createTestHighlightReview("small", 20, 30),
      ...createTestHighlightReview("large", 1, 1_500),
    ]);

    try {
      expect(taken.map(({ path }) => path)).not.toContain("large-0.ts");

      await act(async () => setup.mockInput.pressKey("G", { shift: true }));
      await settleTestHighlights(setup);
      expect(taken.map(({ path }) => path)).toContain("large-0.ts");
    } finally {
      await act(async () => setup.renderer.destroy());
    }
  });

  test("drops a guess that stopped being useful while its file was measured", async () => {
    const taken = registerRecordingTestHighlightWorker();
    const theme = resolveTheme(THEME, null);
    const [stale, current] = createTestHighlightReview("guess", 2, 6);

    await speculateHighlightedDiff({ file: stale!, theme, isCurrent: () => false });
    await speculateHighlightedDiff({ file: current!, theme, isCurrent: () => true });

    expect(taken.map(({ path }) => path)).toEqual(["guess-1.ts"]);
  });

  test("colors the screen jumped to before files still waiting from the previous one", async () => {
    const { promise: held, resolve: release } = Promise.withResolvers<void>();
    const taken = registerRecordingTestHighlightWorker(held);
    const setup = await testRender(
      <AppHost
        bootstrap={createTestVcsAppBootstrap({
          files: createTestHighlightReview("leave", 20, 6),
          initialTheme: THEME,
        })}
      />,
      { width: 160, height: 24 },
    );

    try {
      const renderTwice = async () => {
        for (let pass = 0; pass < 2; pass += 1) {
          await act(async () => {
            await setup.renderOnce();
            await Bun.sleep(20);
          });
        }
      };
      await renderTwice();
      await act(async () => setup.mockInput.pressKey("G", { shift: true }));
      await renderTwice();
      expect(taken.map(({ path }) => path)).toEqual(["leave-0.ts"]);

      release();
      await settleTestHighlights(setup);

      const paths = taken.map(({ path }) => path);
      expect(paths.slice(1, 4).sort()).toEqual(["leave-17.ts", "leave-18.ts", "leave-19.ts"]);
      expect(paths).toContain("leave-1.ts");
    } finally {
      release();
      await act(async () => setup.renderer.destroy());
    }
  });

  test("prepares the themes on both sides of the selected one while the selector is open", async () => {
    const taken = registerRecordingTestHighlightWorker();
    const setup = await renderTestHighlightReview("theme", 3);

    try {
      expect(new Set(taken.map(({ theme }) => theme))).toEqual(new Set([THEME]));

      taken.length = 0;
      await act(async () => setup.mockInput.pressKey("t"));
      await settleTestHighlights(setup);

      const themes = availableThemes([], null);
      const selected = themes.findIndex((theme) => theme.id === THEME);
      expect(new Set(taken.map(({ theme }) => theme))).toEqual(
        new Set([themes.at(selected + 1)!.syntaxTheme!, themes.at(selected - 1)!.syntaxTheme!]),
      );

      // The next theme's colors are ready, so previewing it asks for no file on screen again.
      taken.length = 0;
      await act(async () => setup.mockInput.pressArrow("down"));
      await settleTestHighlights(setup);
      expect(taken).not.toContainEqual({
        path: "theme-0.ts",
        theme: themes.at(selected + 1)!.syntaxTheme!,
      });
    } finally {
      await act(async () => setup.renderer.destroy());
    }
  });
});

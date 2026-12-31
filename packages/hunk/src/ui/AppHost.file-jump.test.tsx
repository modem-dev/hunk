import { expect, test } from "bun:test";
import { CliRenderEvents } from "@opentui/core";
import { testRender } from "@opentui/react/test-utils";
import { act } from "react";
import { createTestVcsAppBootstrap } from "../../../../test/helpers/app-bootstrap";
import { createTestDiffFile, lines } from "../../../../test/helpers/diff-helpers";

const { TestAppHost: AppHost } = await import("../../../../test/helpers/app-host");

const FILE_ROWS = 70;

/** Build one file longer than several screens, so its neighbors are never mounted beside it. */
function createTestLongFile(id: string) {
  const version = (value: string) =>
    lines(...Array.from({ length: FILE_ROWS }, (_, index) => `const ${id}_${index} = "${value}";`));
  return createTestDiffFile({
    id,
    path: `${id}.ts`,
    before: version("old"),
    after: version("new"),
    context: 3,
  });
}

test("a file jump draws its destination in the first frame that leaves the old file", async () => {
  const ids = Array.from({ length: 8 }, (_, index) => `file${index}`);
  const setup = await testRender(
    <AppHost
      bootstrap={createTestVcsAppBootstrap({
        changesetId: "file-jump",
        files: ids.map(createTestLongFile),
      })}
    />,
    { width: 100, height: 30 },
  );
  let frames: string[][] = [];

  /** Draw frames one act apart, because React holds updates back until their act ends. */
  const drawFrames = async (count: number) => {
    for (let frame = 0; frame < count; frame += 1) {
      await act(async () => {
        await Bun.sleep(20);
        await setup.renderOnce();
      });
    }
  };
  const blankRows = (rows: string[]) => rows.filter((row) => row.trim() === "").length;

  try {
    await drawFrames(10);
    setup.renderer.on(CliRenderEvents.FRAME, () =>
      frames.push(setup.captureCharFrame().split("\n")),
    );

    for (const [key, destination] of [
      [".", "file1"],
      [".", "file2"],
      [".", "file3"],
      [",", "file2"],
      [",", "file1"],
    ] as const) {
      frames = [];
      await act(async () => setup.mockInput.pressKey(key));
      await drawFrames(8);

      const settled = frames.at(-1)!;
      expect(settled.some((row) => row.includes(`const ${destination}_0 = `))).toBeTrue();
      expect(Math.max(...frames.map(blankRows))).toBeLessThanOrEqual(blankRows(settled) + 2);
    }
  } finally {
    await act(async () => setup.renderer.destroy());
  }
}, 20_000);

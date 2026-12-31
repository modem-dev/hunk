import { expect, test } from "bun:test";
import { CliRenderEvents } from "@opentui/core";
import { testRender } from "@opentui/react/test-utils";
import { act } from "react";
import { createTestVcsAppBootstrap } from "../../../../test/helpers/app-bootstrap";
import { createTestDiffFile, lines } from "../../../../test/helpers/diff-helpers";

const { TestAppHost: AppHost } = await import("../../../../test/helpers/app-host");

const FILE_IDS = ["alpha", "bravo", "carol", "delta"];
/** First screen column right of the sidebar, whose rows also name files. */
const REVIEW_COLUMN = 27;

/** Build one file whose rows all carry its id, with two distant hunks. */
function createTestOwnedFile(id: string) {
  const before = Array.from({ length: 80 }, (_, index) => `const ${id}_${index} = 0;`);
  const after = before.map((line, index) => (index % 40 < 12 ? line.replace("0;", "1;") : line));
  return createTestDiffFile({
    id,
    path: `${id}.ts`,
    before: lines(...before),
    after: lines(...after),
    context: 3,
  });
}

test("the pinned header names the file under it in every frame of a hunk jump", async () => {
  const setup = await testRender(
    <AppHost
      bootstrap={createTestVcsAppBootstrap({
        changesetId: "header-frame",
        files: FILE_IDS.map(createTestOwnedFile),
      })}
    />,
    { width: 160, height: 24 },
  );
  const headersSeen = new Set<string>();
  const mismatches: string[] = [];
  let jump = 0;

  /** Compare the first header on screen with the owner of the first code row below it. */
  const checkFrame = () => {
    const rows = setup
      .captureCharFrame()
      .split("\n")
      .map((row) => row.slice(REVIEW_COLUMN));
    const headerRow = rows.findIndex((row) => /(alpha|bravo|carol|delta)\.ts/.test(row));
    const header = /(\w+)\.ts/.exec(rows[headerRow] ?? "")?.[1];
    if (!header) return;

    headersSeen.add(header);
    for (const row of rows.slice(headerRow + 1)) {
      if (/\w\.ts/.test(row)) return;
      const owner = /const (\w+?)_\d/.exec(row)?.[1];
      if (!owner) continue;
      if (owner !== header) mismatches.push(`jump ${jump}: ${header} above ${owner}`);
      return;
    }
  };

  const drawFrames = async (count: number) => {
    for (let frame = 0; frame < count; frame += 1) {
      await act(async () => {
        await Bun.sleep(8);
        await setup.renderOnce();
      });
    }
  };

  try {
    await drawFrames(20);
    setup.renderer.on(CliRenderEvents.FRAME, checkFrame);

    for (jump = 1; jump <= 7; jump += 1) {
      await act(async () => {
        await setup.mockInput.typeText("]");
        await setup.renderOnce();
      });
      await drawFrames(25);
    }

    expect([...headersSeen]).toEqual(FILE_IDS);
    expect(mismatches).toEqual([]);
  } finally {
    await act(async () => setup.renderer.destroy());
  }
}, 20_000);

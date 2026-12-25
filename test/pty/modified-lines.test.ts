import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createPtyHarness, rowCellBackgrounds } from "./harness";

const harness = createPtyHarness();
const COLORS = {
  addedBg: "#294436",
  removedBg: "#484a4a",
  modifiedBg: "#25323e",
  modifiedContentBg: "#385570",
};

setDefaultTimeout(20_000);

afterEach(() => {
  harness.cleanup();
});

/** Build a repo whose one hunk pairs a long edited line with one extra added line. */
function createModifiedLinesTestRepo() {
  const filler = "unchanged words ".repeat(6);
  const fixture = harness.createGitRepoFixture([
    {
      path: "notes.txt",
      before: `context line\nEDITED ${filler}100 END\ncontext tail\ndropped line\n`,
      after: `context line\nEDITED ${filler}200 END\nextra line\ncontext tail\n`,
    },
  ]);
  mkdirSync(join(fixture.dir, ".hunk"));
  writeFileSync(join(fixture.dir, ".git", "info", "exclude"), ".hunk/\n");
  writeFileSync(
    join(fixture.dir, ".hunk", "config.toml"),
    [
      'theme = "edits"',
      "cursor_line = false",
      "[themes.edits]",
      ...Object.entries(COLORS).map(([key, value]) => `${key} = "${value}"`),
      "",
    ].join("\n"),
  );
  return fixture;
}

/** Find the terminal row showing a text, in the coordinates `rowCellBackgrounds` reads. */
function terminalRowOf(session: Awaited<ReturnType<typeof harness.launchHunk>>, text: string) {
  return session.getTerminalData().lines.findIndex((line) =>
    line.spans
      .map((span) => span.text)
      .join("")
      .includes(text),
  );
}

/**
 * Modified-line tinting is asserted on screen, like moved-line tinting, because wrapped and
 * nowrap rows reach the palette through different cell builders.
 */
describe("PTY modified-line coloring", () => {
  for (const wrap of ["--wrap", "--no-wrap"] as const) {
    test(`fills both sides of a split replacement with ${wrap}`, async () => {
      const { dir } = createModifiedLinesTestRepo();
      const session = await harness.launchHunk({
        args: ["diff", "--mode", "split", wrap, "--no-extensions"],
        cwd: dir,
        cols: 140,
        rows: 24,
      });

      try {
        await session.waitForText(/extra line/, { timeout: 15_000 });
        await session.waitIdle({ timeout: 300 });
        const editedRow = terminalRowOf(session, "EDITED");
        const extraRow = terminalRowOf(session, "extra line");
        const droppedRow = terminalRowOf(session, "dropped line");
        expect(extraRow - editedRow > 1).toBe(wrap === "--wrap");

        // Gutter, code, and trailing padding all carry the tint, on wrapped rows too.
        for (let row = editedRow; row < extraRow; row += 1) {
          const backgrounds = rowCellBackgrounds(session, row);
          const tinted = backgrounds.filter(
            (background) =>
              background === COLORS.modifiedBg || background === COLORS.modifiedContentBg,
          );
          expect(backgrounds).not.toContain(COLORS.addedBg);
          expect(backgrounds).not.toContain(COLORS.removedBg);
          // Only the pane edges, both rails, and the two add-note columns stay outside the tint.
          expect(tinted.length).toBe(backgrounds.length - 6);
        }

        expect(rowCellBackgrounds(session, extraRow)).toContain(COLORS.addedBg);
        expect(rowCellBackgrounds(session, extraRow)).not.toContain(COLORS.modifiedBg);
        expect(rowCellBackgrounds(session, droppedRow)).toContain(COLORS.removedBg);
        expect(rowCellBackgrounds(session, droppedRow)).not.toContain(COLORS.modifiedBg);
      } finally {
        session.close();
      }
    });
  }

  test("keeps added and removed colors in unified view", async () => {
    const { dir } = createModifiedLinesTestRepo();
    const session = await harness.launchHunk({
      args: ["diff", "--mode", "unified", "--no-wrap", "--no-extensions"],
      cwd: dir,
      cols: 160,
      rows: 24,
    });

    try {
      await session.waitForText(/extra line/, { timeout: 15_000 });
      await session.waitIdle({ timeout: 300 });
      const removedRow = terminalRowOf(session, "EDITED");
      expect(rowCellBackgrounds(session, removedRow)).toContain(COLORS.removedBg);
      expect(rowCellBackgrounds(session, removedRow + 1)).toContain(COLORS.addedBg);
      for (const row of [removedRow, removedRow + 1]) {
        expect(rowCellBackgrounds(session, row)).not.toContain(COLORS.modifiedBg);
      }
    } finally {
      session.close();
    }
  });
});

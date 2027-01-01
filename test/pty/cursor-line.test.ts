import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  createPtyHarness,
  dragMouse,
  lineIndexOf,
  measureKeyScroll,
  pressKeyRepeat,
  rowCellBackgrounds,
  sleep,
} from "./harness";

const harness = createPtyHarness();
const CURRENT_LINE_LENS_EXTENSION = resolve(
  fileURLToPath(new URL("./fixtures/current-line-lens", import.meta.url)),
);

/** Give PTY-backed startup and redraws enough headroom for slower CI machines. */
setDefaultTimeout(20_000);

afterEach(() => {
  harness.cleanup();
});

/** Wait for both lens content rows: its heading can render before the content mounts. */
function waitForLensRows(
  session: Parameters<typeof harness.waitForSnapshot>[0],
  oldText: string,
  newText: string,
  timeoutMs: number,
) {
  return harness.waitForSnapshot(
    session,
    (text) => {
      const lines = text.split("\n");
      const heading = lines.findIndex((line) =>
        line.includes("Current line · old above, new below"),
      );
      if (heading < 0) return false;

      // Readiness doesn't depend on the order: the test asserts old above new.
      const rows = lines.slice(heading + 1, heading + 3);
      return (
        rows.some((line) => line.includes(oldText)) && rows.some((line) => line.includes(newText))
      );
    },
    timeoutMs,
  );
}

describe("PTY current line", () => {
  test("stepping moves the current line before it moves the viewport", async () => {
    const fixture = harness.createPinnedHeaderRepoFixture();
    const session = await harness.launchHunk({
      args: ["show", "HEAD", "--mode", "unified"],
      cwd: fixture.dir,
      cols: 120,
      rows: 24,
    });

    try {
      await session.waitForText(/View\s+Navigate\s+Agent\s+Help/, { timeout: 15_000 });
      await session.waitIdle({ timeout: 300 });

      expect(await measureKeyScroll(session, "j", 12)).toBe(0);

      let stepsBeforeScrolling = 1;
      let firstScroll = 0;
      for (let step = 0; step < 40 && firstScroll === 0; step += 1) {
        firstScroll = await measureKeyScroll(session, "j", 12);
        stepsBeforeScrolling += 1;
      }

      expect(stepsBeforeScrolling).toBeGreaterThan(5);
      expect(firstScroll).toBeGreaterThan(0);

      // The commit-info pane makes the first pinned file-header handoff span several rows.
      expect(await measureKeyScroll(session, "j", 12)).toBeGreaterThan(0);
      expect(await measureKeyScroll(session, "j", 12)).toBe(1);
      expect(await measureKeyScroll(session, "k", 12)).toBe(0);
    } finally {
      session.close();
    }
  });

  test("scroll-off starts scrolling before the current line reaches the viewport edge", async () => {
    const fixture = harness.createPinnedHeaderRepoFixture();

    /** Step down until the viewport starts moving and report how many steps that took. */
    async function stepsBeforeScrolling(scrollOffArgs: string[]) {
      const session = await harness.launchHunk({
        args: ["show", "HEAD", "--mode", "unified", ...scrollOffArgs],
        cwd: fixture.dir,
        cols: 120,
        rows: 24,
      });

      try {
        await session.waitForText(/View\s+Navigate\s+Agent\s+Help/, { timeout: 15_000 });
        await session.waitIdle({ timeout: 300 });

        let steps = 0;
        let scrolled = 0;
        for (let step = 0; step < 40 && scrolled === 0; step += 1) {
          scrolled = await measureKeyScroll(session, "j", 12);
          steps += 1;
        }
        return steps;
      } finally {
        session.close();
      }
    }

    const baselineSteps = await stepsBeforeScrolling(["--scroll-off", "0"]);
    const defaultSteps = await stepsBeforeScrolling([]);
    const marginSteps = await stepsBeforeScrolling(["--scroll-off", "5"]);

    expect(baselineSteps - defaultSteps).toBe(5);
    expect(defaultSteps).toBe(marginSteps);
  });

  test("one-cell mouse jitter still selects the exact clicked line", async () => {
    const fixture = harness.createScrollableFilePair();
    const session = await harness.launchHunk({
      args: [
        "diff",
        "--files",
        fixture.before,
        fixture.after,
        "--mode",
        "split",
        "--extension",
        CURRENT_LINE_LENS_EXTENSION,
      ],
      cols: 120,
      rows: 16,
    });

    try {
      const beforeClick = await waitForLensRows(session, "line01 = 1;", "line01 = 101;", 15_000);
      const clickedRow = lineIndexOf(beforeClick, "export const line05 = 5;") - 1;
      expect(clickedRow).toBeGreaterThan(0);

      await dragMouse(session, 30, clickedRow, 31, clickedRow);
      const clicked = await harness.waitForSnapshot(session, (text) =>
        (text.split("Current line").at(-1) ?? "").includes("export const line05 = 5;"),
      );
      const clickedLens = clicked.split("Current line").at(-1) ?? "";
      expect(clickedLens).toContain("export const line05 = 5;");
      expect(clicked).not.toContain("Copied selection to clipboard");

      // The old-side cursor steps to the same row's new side before advancing to line 6.
      await session.press("down");
      const stepped = await session.text({ immediate: true });
      const steppedLens = stepped.split("Current line").at(-1) ?? "";
      expect(steppedLens).toContain("export const line05 = 5;");

      const scrolled = await harness.pressAndWaitForSnapshot(
        session,
        "pagedown",
        (text) =>
          !text.includes("export const line01 = 1;") && text.includes("export const line12 = 12;"),
      );
      expect(scrolled).not.toContain("export const line01 = 1;");
      const scrolledRow = lineIndexOf(scrolled, "export const line12 = 12;") - 1;
      expect(scrolledRow).toBeGreaterThan(0);

      await dragMouse(session, 30, scrolledRow, 30, scrolledRow);
      const scrolledClick = await harness.waitForSnapshot(session, (text) =>
        (text.split("Current line").at(-1) ?? "").includes("export const line12 = 12;"),
      );
      const scrolledLens = scrolledClick.split("Current line").at(-1) ?? "";
      expect(scrolledLens).toContain("export const line12 = 12;");
    } finally {
      session.close();
    }
  });

  test("multi-row copy drag keeps extending after highlighted rows repaint", async () => {
    const fixture = harness.createScrollableFilePair();
    const session = await harness.launchHunk({
      args: ["diff", "--files", fixture.before, fixture.after, "--mode", "split"],
      cols: 120,
      rows: 20,
    });

    try {
      const initial = await session.waitForText(/export const line06 = 6;/, { timeout: 15_000 });
      await session.waitIdle({ timeout: 300 });
      const startRow = lineIndexOf(initial, "export const line02 = 2;") - 1;
      const endRow = lineIndexOf(initial, "export const line06 = 6;") - 1;
      expect(startRow).toBeGreaterThan(0);
      expect(endRow).toBeGreaterThan(startRow + 2);
      const rows = Array.from({ length: endRow - startRow + 1 }, (_, index) => startRow + index);
      const before = rows.map((row) => rowCellBackgrounds(session, row));

      session.writeRaw(`\x1b[<0;31;${startRow + 1}M`);
      await sleep(20);
      for (const row of rows.slice(1)) {
        session.writeRaw(`\x1b[<32;31;${row + 1}M`);
        await sleep(20);
      }
      await session.waitIdle();

      const selected = rows.map((row) => rowCellBackgrounds(session, row));
      for (let index = 0; index < rows.length; index += 1) {
        expect(selected[index]).not.toEqual(before[index]);
      }

      session.writeRaw(`\x1b[<0;31;${endRow + 1}m`);
      await harness.pressAndWaitForText(session, "y", /Copied selection to clipboard/, {
        timeout: 5_000,
      });
    } finally {
      session.close();
    }
  });

  test("a current-line pane pins old above new and hides in unified mode", async () => {
    const fixture = harness.createLongWrapFilePair();
    const session = await harness.launchHunk({
      args: [
        "diff",
        "--files",
        fixture.before,
        fixture.after,
        "--mode",
        "split",
        "--extension",
        CURRENT_LINE_LENS_EXTENSION,
      ],
      cols: 140,
      rows: 18,
    });

    try {
      const split = await waitForLensRows(
        session,
        "export const message = 'short';",
        "this is a very long wrapped line",
        15_000,
      );
      const splitLines = split.split("\n");
      const lensIndex = lineIndexOf(split, "Current line");
      expect(splitLines[lensIndex + 1]).toContain("export const message = 'short';");
      expect(splitLines[lensIndex + 2]).toContain("this is a very long wrapped line");

      await harness.pressAndWaitForSnapshot(
        session,
        "1",
        (text) => !text.includes("Current line"),
        5_000,
      );

      await session.press("2");
      await waitForLensRows(
        session,
        "export const message = 'short';",
        "this is a very long wrapped line",
        5_000,
      );
    } finally {
      session.close();
    }
  });

  test("stepping updates lens content without moving its fixed rectangle", async () => {
    const fixture = harness.createWideCharacterFilePair();
    const session = await harness.launchHunk({
      args: [
        "diff",
        "--files",
        fixture.before,
        fixture.after,
        "--mode",
        "split",
        "--extension",
        CURRENT_LINE_LENS_EXTENSION,
      ],
      cols: 140,
      rows: 18,
    });

    try {
      const initial = await waitForLensRows(session, "日本語", "한국어", 15_000);
      const lensRow = lineIndexOf(initial, "Current line");
      expect(initial.split("\n")[lensRow + 1]).toContain("日本語");
      expect(initial.split("\n")[lensRow + 2]).toContain("한국어");

      await harness.ensureKeyboardIsLive(session);
      for (let step = 0; step < 4; step += 1) await session.press("j");
      const moved = await waitForLensRows(session, "plain = 'before'", "plain = 'after'", 5_000);
      expect(lineIndexOf(moved, "Current line")).toBe(lensRow);
      expect(moved.split("\n")[lensRow + 1]).toContain("plain = 'before'");
      expect(moved.split("\n")[lensRow + 2]).toContain("plain = 'after'");
    } finally {
      session.close();
    }
  });

  test("a held step key advances one line per press", async () => {
    const fixture = harness.createPinnedHeaderRepoFixture();
    const session = await harness.launchHunk({
      args: ["show", "HEAD", "--mode", "unified"],
      cwd: fixture.dir,
      cols: 120,
      rows: 24,
    });

    try {
      await session.waitForText(/View\s+Navigate\s+Agent\s+Help/, { timeout: 15_000 });
      await session.waitIdle({ timeout: 300 });

      let scrolled = 0;
      for (let step = 0; step < 40 && scrolled === 0; step += 1) {
        scrolled = await measureKeyScroll(session, "j", 12);
      }
      expect(scrolled).toBeGreaterThan(0);
      // The five-row margin starts scrolling before the pinned header hands off. Move past
      // that transition so the burst measures line steps rather than header geometry changes.
      for (let step = 0; step < 6; step += 1) {
        expect(await measureKeyScroll(session, "j", 12)).toBeGreaterThan(0);
      }
      expect(await measureKeyScroll(session, "j", 12)).toBe(1);

      const before = (await session.text({ immediate: true })).split("\n");
      const anchorIndex = before.findLastIndex((line) => /line\d+ = \d+;/.test(line));
      const anchor = before[anchorIndex]?.trim() ?? "";
      expect(anchor.length).toBeGreaterThan(0);

      // A held key arrives as one chunk and drains synchronously, so every press in the burst
      // has to see the move the press before it made.
      await session.writeRaw("jjjjj");
      await session.waitIdle({ timeout: 800 });

      const after = (await session.text({ immediate: true })).split("\n");
      expect(anchorIndex - after.findIndex((line) => line.trim() === anchor)).toBe(5);
    } finally {
      session.close();
    }
  });

  test("a step right after hunk navigation moves from the hunk it landed on", async () => {
    const fixture = harness.createMultiHunkFilePair();
    const session = await harness.launchHunk({
      args: ["diff", "--files", fixture.before, fixture.after, "--mode", "split"],
      cols: 104,
      rows: 12,
    });

    try {
      await session.waitForText(/View\s+Navigate\s+Agent\s+Help/, { timeout: 15_000 });
      await session.waitIdle({ timeout: 300 });

      // One chunk drains both presses before React commits the hunk move.
      await session.writeRaw("]j");
      await session.waitIdle({ timeout: 800 });

      const after = await session.text({ immediate: true });
      expect(after).toContain("line60 = 6000");
      expect(after).not.toContain("line1 = 100");
    } finally {
      session.close();
    }
  });

  test("a clamped hunk jump and step keep their current line after a resize", async () => {
    const fixture = harness.createScrollableFilePair();
    const session = await harness.launchHunk({
      args: [
        "diff",
        "--files",
        fixture.before,
        fixture.after,
        "--mode",
        "split",
        "--extension",
        CURRENT_LINE_LENS_EXTENSION,
      ],
      cols: 120,
      rows: 18,
    });

    try {
      const initial = await waitForLensRows(session, "line01 = 1;", "line01 = 101;", 15_000);
      const clickedRow = lineIndexOf(initial, "export const line05 = 5;") - 1;
      expect(clickedRow).toBeGreaterThan(0);
      await dragMouse(session, 30, clickedRow, 30, clickedRow);
      session.resize({ cols: 112, rows: 18 });
      await harness.waitForSnapshot(
        session,
        (text) => text.split("Current line").at(-1)?.includes("line05 = 5;") === true,
      );

      // There is only one hunk: the jump clamps to its current address, and two split-side
      // steps should advance to line 6 rather than moving from the first row of the hunk.
      await session.writeRaw("]jj");
      await session.waitIdle({ timeout: 800 });
      const lens = (await session.text({ immediate: true })).split("Current line").at(-1);
      expect(lens).toContain("line06 = 6;");
    } finally {
      session.close();
    }
  });

  test("stepping reaches the lines an expanded gap reveals", async () => {
    const fixture = harness.createExpandableContextFilePair();
    const session = await harness.launchHunk({
      args: ["diff", "--files", fixture.before, fixture.after, "--mode", "unified"],
      cols: 140,
      rows: 16,
    });

    try {
      await session.waitForText(/View\s+Navigate\s+Agent\s+Help/, { timeout: 15_000 });
      await harness.pressAndWaitForSnapshot(
        session,
        "z",
        (text) => text.includes("hiddenLine01"),
        5_000,
      );
      // The revealed rows reach navigation one commit after they reach the screen.
      await session.waitIdle({ timeout: 500 });

      await session.press("k");
      await session.waitIdle({ timeout: 200 });
      const draft = await harness.pressAndWaitForText(session, "c", /Draft note/, {
        timeout: 5_000,
      });

      expect(lineIndexOf(draft, "Draft note")).toBe(lineIndexOf(draft, "hiddenLine01") + 1);
    } finally {
      session.close();
    }
  });

  test("expanding a gap moves the current line into it and collapsing puts it back", async () => {
    const fixture = harness.createExpandableContextFilePair();
    const session = await harness.launchHunk({
      args: ["diff", "--files", fixture.before, fixture.after, "--mode", "unified"],
      cols: 140,
      rows: 16,
    });

    try {
      await session.waitForText(/View\s+Navigate\s+Agent\s+Help/, { timeout: 15_000 });
      await session.waitIdle({ timeout: 300 });
      const beforeExpand = await harness.pressAndWaitForText(session, "c", /Draft note/, {
        timeout: 5_000,
      });
      const startRow = /Draft note[^R]*R(\d+)/.exec(beforeExpand)?.[1];
      expect(startRow).toBeDefined();
      await harness.pressAndWaitForSnapshot(
        session,
        "escape",
        (text) => !text.includes("Draft note"),
        5_000,
      );

      await harness.pressAndWaitForSnapshot(
        session,
        "z",
        (text) => text.includes("hiddenLine01"),
        5_000,
      );
      await session.waitIdle({ timeout: 500 });
      const expanded = await harness.pressAndWaitForText(session, "c", /Draft note/, {
        timeout: 5_000,
      });

      expect(expanded).toContain("R1 ");
      expect(lineIndexOf(expanded, "Draft note")).toBe(lineIndexOf(expanded, "hiddenLine01") + 1);
      await harness.pressAndWaitForSnapshot(
        session,
        "escape",
        (text) => !text.includes("Draft note"),
        5_000,
      );

      await harness.pressAndWaitForSnapshot(
        session,
        "z",
        (text) => !text.includes("hiddenLine01"),
        5_000,
      );
      await session.waitIdle({ timeout: 500 });
      const collapsed = await harness.pressAndWaitForText(session, "c", /Draft note/, {
        timeout: 5_000,
      });

      expect(collapsed).toContain(`R${startRow} `);
    } finally {
      session.close();
    }
  });

  test("paging leaves the current line on screen", async () => {
    const fixture = harness.createPinnedHeaderRepoFixture();
    const session = await harness.launchHunk({
      args: ["show", "HEAD", "--mode", "unified"],
      cwd: fixture.dir,
      cols: 120,
      rows: 24,
    });

    try {
      await session.waitForText(/View\s+Navigate\s+Agent\s+Help/, { timeout: 15_000 });
      await session.waitIdle({ timeout: 300 });

      await session.press("space");
      await session.waitIdle({ timeout: 400 });

      expect(await measureKeyScroll(session, "j", 12)).toBeLessThanOrEqual(1);
    } finally {
      session.close();
    }
  });

  test("a note after paging opens where the reviewer is looking", async () => {
    const fixture = harness.createPinnedHeaderRepoFixture();
    const session = await harness.launchHunk({
      args: ["show", "HEAD", "--mode", "unified"],
      cwd: fixture.dir,
      cols: 120,
      rows: 24,
    });

    try {
      await session.waitForText(/View\s+Navigate\s+Agent\s+Help/, { timeout: 15_000 });
      await session.waitIdle({ timeout: 300 });

      await session.press("space");
      await session.waitIdle({ timeout: 400 });
      const paged = (await session.text({ immediate: true })).split("\n");
      const anchor = paged[12]?.trim() ?? "";
      expect(anchor.length).toBeGreaterThan(0);

      const draft = await harness.pressAndWaitForText(session, "c", /Draft note/, {
        timeout: 5_000,
      });

      expect(draft).toContain(anchor);
    } finally {
      session.close();
    }
  });

  test("g, G, u, and d move the current line and the view follows", async () => {
    // Two 60-line files, every line changed, so each source line is one rendered split row.
    const lines = (name: string, value: number) =>
      Array.from({ length: 60 }, (_, index) => `const ${name}${index + 1} = ${value};\n`).join("");
    const fixture = harness.createGitRepoFixture(
      ["alpha", "omega"].map((name) => ({
        path: `${name}.ts`,
        before: lines(name, 1),
        after: lines(name, 2),
      })),
    );
    const session = await harness.launchHunk({
      args: ["diff", "--mode", "split", "--extension", CURRENT_LINE_LENS_EXTENSION],
      cwd: fixture.dir,
      cols: 120,
      rows: 26,
    });

    /** Read which source line is current and where the review stream shows it. */
    const readCurrentLine = async () => {
      const [stream = "", lens = ""] = (await session.text({ immediate: true })).split(
        "Current line",
      );
      const name = /(?:alpha|omega)\d+/.exec(lens)?.[0] ?? "";
      const rows = stream.split("\n").filter((line) => /const \w+\d+ = /.test(line));
      return { name, row: rows.findIndex((line) => line.includes(`const ${name} =`)), rows };
    };
    /** Press one key and read the current line after the view settles. */
    const press = async (key: "g" | "u" | "d" | "G" | "j" | "k") => {
      await session.press(key === "G" ? ["shift", "g"] : key);
      // Let the marker follow the view too, which is what used to drag it to the edge.
      await session.waitIdle({ timeout: 400 });
      return readCurrentLine();
    };

    try {
      await session.waitForText(/Current line · old above/, { timeout: 15_000 });
      await session.waitIdle({ timeout: 300 });
      expect(await readCurrentLine()).toMatchObject({ name: "alpha1", row: 0 });

      // Half pages keep context on both sides of the line.
      const visited = ["alpha1"];
      for (let count = 0; count < 4; count += 1) {
        const current = await press("d");
        expect(current.row).toBeGreaterThan(2);
        expect(current.row).toBeLessThan(current.rows.length - 3);
        visited.push(current.name);
      }
      const numbers = visited.map((name) => Number(name.slice("alpha".length)));
      const steps = numbers.slice(1).map((number, index) => number - numbers[index]!);
      expect(new Set(steps)).toEqual(new Set([steps[0]!]));
      expect(steps[0]).toBeGreaterThan(5);

      // Reversing returns to every line in turn.
      for (const name of visited.slice(0, -1).reverse()) {
        expect((await press("u")).name).toBe(name);
      }

      const bottom = await press("G");
      expect(bottom.name).toBe("omega60");
      expect(bottom.row).toBe(bottom.rows.length - 1);

      // Already at the end: neither key moves anything, and `u` still goes up by half a page.
      expect(await press("d")).toEqual(bottom);
      expect(await press("G")).toEqual(bottom);
      expect((await press("u")).name).toBe(`omega${60 - steps[0]!}`);

      // A jump cut short by the end is undone only while no other key has moved the line.
      await press("j");
      expect((await press("d")).name).toBe("omega60");
      await press("k");
      await press("j");
      expect((await press("u")).name).toBe(`omega${60 - steps[0]!}`);

      // The view already shows the end here, so only the line has to move.
      expect(await press("G")).toEqual(bottom);

      const top = await press("g");
      expect(top).toMatchObject({ name: "alpha1", row: 0 });
      expect(await press("u")).toEqual(top);

      // Page keys still scroll first and leave the line at the edge they pushed it to.
      await session.press("space");
      await session.waitIdle({ timeout: 400 });
      const paged = await readCurrentLine();
      expect(paged.name).not.toBe("alpha1");
      expect(paged.row).toBe(0);
    } finally {
      session.close();
    }
  });

  test("a note anchors at the current line instead of the top of the hunk", async () => {
    const fixture = harness.createPinnedHeaderRepoFixture();
    const session = await harness.launchHunk({
      args: ["show", "HEAD", "--mode", "unified"],
      cwd: fixture.dir,
      cols: 120,
      rows: 24,
    });

    try {
      await session.waitForText(/View\s+Navigate\s+Agent\s+Help/, { timeout: 15_000 });
      await session.waitIdle({ timeout: 300 });

      const draftAtTop = await harness.pressAndWaitForText(session, "c", /Draft note/, {
        timeout: 5_000,
      });
      const draftRowAtTop = lineIndexOf(draftAtTop, "Draft note");
      expect(draftRowAtTop).toBeGreaterThan(0);

      await harness.pressAndWaitForSnapshot(
        session,
        "escape",
        (text) => !text.includes("Draft note"),
        5_000,
      );

      await pressKeyRepeat(session, "j", 4);

      const draftAtCursor = await harness.pressAndWaitForText(session, "c", /Draft note/, {
        timeout: 5_000,
      });

      expect(lineIndexOf(draftAtCursor, "Draft note")).toBeGreaterThan(draftRowAtTop);
    } finally {
      session.close();
    }
  });
});

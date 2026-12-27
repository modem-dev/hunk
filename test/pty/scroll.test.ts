import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import {
  createPtyHarness,
  dragMouse,
  measureKeyScroll,
  measureMouseWheelScroll,
  pressKeyRepeat,
} from "./harness";

const harness = createPtyHarness();

/** Give PTY-backed startup and redraws enough headroom for slower CI machines. */
setDefaultTimeout(20_000);

afterEach(() => {
  harness.cleanup();
});

describe("PTY scrolling", () => {
  test("a short last file does not trap upward scrolling at the bottom edge", async () => {
    const fixture = harness.createBottomClampedRepoFixture();
    const session = await harness.launchHunk({
      args: ["diff", "--mode", "split", "--cursor-line", "off"],
      cwd: fixture.dir,
      cols: 220,
      rows: 10,
    });

    try {
      await session.waitForText(/View\s+Navigate\s+Agent\s+Help/, {
        timeout: 15_000,
      });

      const bottomAligned = await harness.pressAndWaitForSnapshot(
        session,
        "]",
        (text) => text.includes("shortLine1 = 10;"),
        5_000,
      );

      expect(bottomAligned).not.toContain("line30 = 130");

      await pressKeyRepeat(session, "up", 4);

      const movedUp = await harness.waitForSnapshot(
        session,
        (text) => text.includes("line30 = 130"),
        5_000,
      );

      expect(movedUp).toContain("line30 = 130");
    } finally {
      session.close();
    }
  });

  test("step keys move one row in pager mode, where the scroll box holds focus", async () => {
    const fixture = harness.createPagerPatchFixture(60);
    const session = await harness.launchHunkWithFileBackedStdin({
      stdinFile: fixture.patchFile,
      args: ["pager", "--cursor-line", "off"],
      cols: 140,
      rows: 24,
    });

    try {
      await session.waitForText(/scroll\.ts/, { timeout: 15_000 });
      await session.waitIdle({ timeout: 300 });

      expect(await measureKeyScroll(session, "j", 12)).toBe(1);
      expect(await measureKeyScroll(session, "j", 12)).toBe(1);
      expect(await measureKeyScroll(session, "k", 12)).toBe(-1);
    } finally {
      session.close();
    }
  });

  test("a fixed wheel-scroll setting moves exactly that many rows per event", async () => {
    const fixture = harness.createPagerPatchFixture(60);
    const session = await harness.launchHunkWithFileBackedStdin({
      stdinFile: fixture.patchFile,
      args: ["pager", "--cursor-line", "off", "--wheel-scroll-lines", "3"],
      cols: 140,
      rows: 24,
    });

    try {
      await session.waitForText(/scroll\.ts/, { timeout: 15_000 });
      await session.waitIdle({ timeout: 300 });

      expect(await measureMouseWheelScroll(session, "down", 12)).toBe(3);
      expect(await measureMouseWheelScroll(session, "up", 9)).toBe(-3);
    } finally {
      session.close();
    }
  });

  test("step keys still move one row after a click in the review stream", async () => {
    const fixture = harness.createPinnedHeaderRepoFixture();
    const session = await harness.launchHunk({
      args: ["show", "HEAD", "--cursor-line", "off"],
      cwd: fixture.dir,
      cols: 120,
      rows: 24,
    });

    try {
      const initial = await session.waitForText(/View\s+Navigate\s+Agent\s+Help/, {
        timeout: 15_000,
      });
      await session.waitIdle({ timeout: 300 });

      expect(await measureKeyScroll(session, "j", 12)).toBe(1);
      expect(await measureKeyScroll(session, "k", 12)).toBe(-1);

      const codeRow = initial.split("\n").findIndex((line) => /line\d+ = \d+;/.test(line));
      expect(codeRow).toBeGreaterThan(0);
      await session.clickAt(60, codeRow);
      await session.waitIdle({ timeout: 400 });

      expect(await measureKeyScroll(session, "j", 12)).toBe(1);
      expect(await measureKeyScroll(session, "j", 12)).toBe(1);
      expect(await measureKeyScroll(session, "k", 12)).toBe(-1);
    } finally {
      session.close();
    }
  });

  test("clicking and dragging the live scrollbar scrolls the review pane", async () => {
    const fixture = harness.createScrollableFilePair();
    const session = await harness.launchHunk({
      args: ["diff", "--files", fixture.before, fixture.after, "--mode", "split"],
      cols: 120,
      rows: 10,
    });

    try {
      const initial = await session.waitForText(/View\s+Navigate\s+Agent\s+Help/, {
        timeout: 15_000,
      });

      expect(initial).toContain("line01 = 101");
      expect(initial).not.toContain("line12 = 112");

      await session.scrollDown(5, 60, 6);
      await harness.waitForSnapshot(
        session,
        (text) => text.includes("line08 = 108") || text.includes("line09 = 109"),
        5_000,
      );

      let scrollbarX: number | null = null;
      let trackClicked = "";
      for (const x of [119, 118, 117, 116]) {
        await session.clickAt(x, 8);
        try {
          trackClicked = await harness.waitForSnapshot(
            session,
            (text) => text.includes("line12 = 112") || text.includes("line13 = 113"),
            1_000,
          );
          scrollbarX = x;
          break;
        } catch {
          // Try the next near-edge column; PTY backends differ by one cell at pane edges.
        }
      }

      expect(scrollbarX).not.toBeNull();
      expect(trackClicked).toContain("line1");
      expect(trackClicked).not.toContain("line01 = 101");

      await dragMouse(session, scrollbarX ?? 118, 5, scrollbarX ?? 118, 8);
      const thumbDragged = await harness.waitForSnapshot(
        session,
        (text) => text.includes("line15 = 115") || text.includes("line16 = 116"),
        5_000,
      );

      expect(thumbDragged).toContain("line1");
      expect(thumbDragged).not.toContain("line01 = 101");
    } finally {
      session.close();
    }
  });

  test("mouse wheel scrolling preserves the divider and header handoff in a real PTY", async () => {
    const fixture = harness.createPinnedHeaderRepoFixture();
    // The default wheel accelerates with event spacing, so a slow machine could skip the rows
    // checked here. Fixed one-row events visit every one of them.
    const session = await harness.launchHunk({
      args: ["diff", "--mode", "split", "--wheel-scroll-lines", "1"],
      cwd: fixture.dir,
      cols: 220,
      rows: 10,
    });

    /** Wheel down row by row until the screen matches, and return that screen. */
    const wheelUntil = async (label: string, matches: (text: string) => boolean) => {
      let text = await session.text({ immediate: true });
      for (let row = 0; row < 40 && !matches(text); row += 1) {
        const before = text;
        await session.scrollDown(1);
        text = await harness.waitForSnapshot(session, (next) => next !== before, 5_000);
      }
      if (!matches(text)) throw new Error(`Never reached ${label}. Last snapshot:\n${text}`);
      return text;
    };

    try {
      const initial = await session.waitForText(/View\s+Navigate\s+Agent\s+Help/, {
        timeout: 15_000,
      });

      expect(initial).toContain("first.ts");
      expect(initial).toContain("second.ts");

      // The menu and sidebar draw before the diff does; a wheel event sent then has nothing to move.
      await session.waitForText(/line01 = 101/, { timeout: 5_000 });

      // The first file's header stays pinned while the second file's own header scrolls in.
      const boundary = await wheelUntil(
        "the second file under the first file's pinned header",
        (text) => text.includes("line17 = 117"),
      );
      expect(harness.countMatches(boundary, /first\.ts/g)).toBe(2);
      expect(harness.countMatches(boundary, /second\.ts/g)).toBe(2);
      expect(boundary).toContain("@@ -1,16 +1,16 @@");

      const nextHeader = await wheelUntil("the second file's next row", (text) =>
        text.includes("line18 = 118"),
      );
      expect(harness.countMatches(nextHeader, /first\.ts/g)).toBe(2);
      expect(harness.countMatches(nextHeader, /second\.ts/g)).toBe(2);

      // The second file then takes over the pinned header, leaving one copy of the first's name.
      const handedOff = await wheelUntil(
        "the second file's pinned header",
        (text) =>
          harness.countMatches(text, /first\.ts/g) === 1 && !text.includes("@@ -1,16 +1,16 @@"),
      );
      expect(harness.countMatches(handedOff, /second\.ts/g)).toBe(2);
    } finally {
      session.close();
    }
  });

  test("mouse wheel scrolling moves the review pane", async () => {
    const fixture = harness.createScrollableFilePair();
    const session = await harness.launchHunk({
      args: ["diff", "--files", fixture.before, fixture.after, "--mode", "split"],
      cols: 220,
      rows: 12,
    });

    try {
      const initial = await session.waitForText(/View\s+Navigate\s+Agent\s+Help/, {
        timeout: 15_000,
      });

      expect(initial).toContain("line01 = 101");
      expect(initial).not.toContain("line08 = 108");

      // Give slower CI PTYs one extra settle point so the first wheel event is not dropped.
      await session.waitIdle({ timeout: 200 });
      await session.scrollDown(12);
      const scrolled = await harness.waitForSnapshot(
        session,
        (text) =>
          !text.includes("line01 = 101") &&
          (text.includes("line11 = 111") || text.includes("line12 = 112")),
        5_000,
      );

      expect(scrolled).not.toContain("line01 = 101");
      expect(scrolled.includes("line11 = 111") || scrolled.includes("line12 = 112")).toBe(true);

      await session.scrollUp(12);
      const restored = await harness.waitForSnapshot(
        session,
        (text) => text.includes("line01 = 101"),
        5_000,
      );

      expect(restored).toContain("line01 = 101");
    } finally {
      session.close();
    }
  });

  test("repeated mouse-wheel input remains stable at the end of the review stream", async () => {
    const fixture = harness.createScrollableFilePair();
    const session = await harness.launchHunk({
      args: ["diff", "--files", fixture.before, fixture.after, "--mode", "split"],
      cols: 220,
      rows: 12,
    });

    try {
      await session.waitForText(/View\s+Navigate\s+Agent\s+Help/, {
        timeout: 15_000,
      });

      await session.scrollDown(30);
      const bottom = await harness.waitForSnapshot(
        session,
        (text) => text.includes("line18 = 118"),
        5_000,
      );
      expect(bottom).not.toContain("line01 = 101");

      // Keep sending wheel events after the scrollbox has clamped at EOF. This exercises the
      // culling/unmount path that previously crashed OpenTUI's Windows native renderer.
      await session.scrollDown(12);
      const overscrolled = await harness.waitForSnapshot(
        session,
        (text) => text.includes("line18 = 118"),
        5_000,
      );
      expect(overscrolled).toContain("line18 = 118");

      await session.scrollUp(30);
      const restored = await harness.waitForSnapshot(
        session,
        (text) => text.includes("line01 = 101"),
        5_000,
      );
      expect(restored).toContain("line01 = 101");
    } finally {
      session.close();
    }
  });

  test("the first mouse-wheel step still advances content under the always-pinned file header above a collapsed gap", async () => {
    const fixture = harness.createCollapsedTopRepoFixture();
    const session = await harness.launchHunk({
      args: ["diff", "--mode", "split"],
      cwd: fixture.dir,
      cols: 220,
      rows: 10,
    });

    try {
      const initial = await session.waitForText(/View\s+Navigate\s+Agent\s+Help/, {
        timeout: 15_000,
      });

      expect(initial).toContain("aaa-collapsed.ts");
      expect(initial).toContain("▸ 362 unchanged lines");
      expect(initial).not.toContain("366 - export const line366 = 366;");

      await session.scrollDown(1);
      const advanced = await harness.waitForSnapshot(
        session,
        (text) => text.includes("366 - export const line366 = 366;"),
        5_000,
      );

      expect(advanced).toContain("366 - export const line366 = 366;");
    } finally {
      session.close();
    }
  });

  test("one mouse-wheel step down then up restores the collapsed-gap view beneath the pinned file header", async () => {
    const fixture = harness.createCollapsedTopRepoFixture();
    const session = await harness.launchHunk({
      args: ["diff", "--mode", "split"],
      cwd: fixture.dir,
      cols: 220,
      rows: 10,
    });

    try {
      const initial = await session.waitForText(/View\s+Navigate\s+Agent\s+Help/, {
        timeout: 15_000,
      });
      const initialHeaderCount = harness.countMatches(initial, /aaa-collapsed\.ts/g);

      await session.scrollDown(1);
      await harness.waitForSnapshot(
        session,
        (text) => text.includes("366 - export const line366 = 366;"),
        5_000,
      );

      await session.scrollUp(1);
      const restored = await harness.waitForSnapshot(
        session,
        (text) =>
          text.includes("▸ 362 unchanged lines") &&
          harness.countMatches(text, /aaa-collapsed\.ts/g) === initialHeaderCount,
        5_000,
      );

      expect(restored).toContain("▸ 362 unchanged lines");
      expect(restored).not.toContain("366 - export const line366 = 366;");
      expect(harness.countMatches(restored, /aaa-collapsed\.ts/g)).toBe(initialHeaderCount);
    } finally {
      session.close();
    }
  });
});

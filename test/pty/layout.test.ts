import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import stringWidth from "string-width";
import { createPtyHarness, dragMouse, lineIndexOf, rightmostColumnOf, sleep } from "./harness";

const harness = createPtyHarness();

/** Give PTY-backed startup and redraws enough headroom for slower CI machines. */
setDefaultTimeout(20_000);

afterEach(() => {
  harness.cleanup();
});

const horizontalRepeatBatchSize = 8;

/** Build one bounded burst matching repeated horizontal input from a held key. */
function horizontalKeyRepeat(key: "left" | "right") {
  return Array.from({ length: horizontalRepeatBatchSize }, () => key);
}

/** Locate the left pane divider from a rendered terminal frame. */
function sidebarDividerColumn(frame: string) {
  const columns = frame
    .split("\n")
    .map((line) => line.search(/[│┃]/))
    .filter((column) => column >= 0);
  return columns.length === 0 ? -1 : Math.min(...columns);
}

/** Return the rendered columns owned by the left sidebar. */
function sidebarFrame(frame: string) {
  const divider = sidebarDividerColumn(frame);
  return frame
    .split("\n")
    .map((line) => line.slice(0, divider))
    .join("\n");
}

describe("PTY layout", () => {
  test("the first frame fills the viewport bottom with the next file section", async () => {
    // The first review frame must fill the whole viewport: when the leading file overflows just
    // enough, the start of the next file has to render at the bottom without any scroll input.
    // Locks in the user-visible contract — a multi-file first paint fills to the bottom edge.
    const fixture = harness.createPinnedHeaderRepoFixture();
    const session = await harness.launchHunk({
      args: ["diff", "--mode", "split"],
      cwd: fixture.dir,
      cols: 120,
      rows: 28,
    });

    try {
      await session.waitForText(/View\s+Navigate\s+Agent\s+Help/, {
        timeout: 15_000,
      });

      // first.ts overflows just enough that second.ts must peek at the bottom of the first frame.
      const firstFrame = await harness.waitForSnapshot(
        session,
        (text) => text.includes("second.ts") && text.includes("line17 = 117"),
        8_000,
      );

      expect(firstFrame).toContain("second.ts");
      expect(firstFrame).toContain("line17 = 117");
    } finally {
      session.close();
    }
  });

  test("the first nowrap frame fills a tall viewport past the first-file overscan neighbor", async () => {
    // File windowing with a still-unmeasured (0) viewport only mounts the leading file plus one
    // overscan neighbor. A tall first paint must use the estimated height so later short files
    // appear without any scroll input.
    const fixture = harness.createManyShortFileRepoFixture();
    const session = await harness.launchHunk({
      args: ["diff", "--mode", "unified", "--no-sidebar"],
      cwd: fixture.dir,
      cols: 100,
      rows: 40,
    });

    try {
      await session.waitForText(/View\s+Navigate\s+Agent\s+Help/, {
        timeout: 15_000,
      });

      const firstFrame = await harness.waitForSnapshot(
        session,
        (text) => text.includes("short-3.ts") && text.includes("short3 = 13"),
        8_000,
      );

      expect(firstFrame).toContain("short-3.ts");
      expect(firstFrame).toContain("short3 = 13");
    } finally {
      session.close();
    }
  });

  test("a review with many mounted files does not print a max-listener warning", async () => {
    const fixture = harness.createManyShortFileRepoFixture(14);
    const session = await harness.launchHunk({
      args: ["diff", "--mode", "unified", "--no-sidebar"],
      cwd: fixture.dir,
      cols: 100,
      rows: 120,
    });
    let output = "";
    const unsubscribe = session.subscribe((data) => {
      output += data;
    });

    try {
      await harness.waitForSnapshot(session, (text) => text.includes("short-13.ts"), 15_000);
      session.resize({ cols: 90, rows: 120 });
      await harness.waitForSnapshot(session, (text) => text.includes("short-13.ts"), 5_000);
      await sleep(300);

      expect(output).toContain("short-0.ts");
      expect(output).not.toContain("MaxListenersExceededWarning");
    } finally {
      unsubscribe();
      session.close();
    }
  });

  test("the deprecated stack CLI value renders the canonical unified layout", async () => {
    const fixture = harness.createTwoFileRepoFixture();
    const session = await harness.launchHunk({
      args: ["diff", "--mode", "stack", "--no-sidebar"],
      cwd: fixture.dir,
      cols: 100,
      rows: 24,
    });

    try {
      const snapshot = await harness.waitForSnapshot(
        session,
        (text) => text.includes("alpha.ts") && text.includes("1   -  export const alpha = 1;"),
        8_000,
      );

      expect(snapshot).not.toMatch(/▌.*▌/);
      expect(snapshot).toContain("1   -  export const alpha = 1;");
    } finally {
      session.close();
    }
  });

  test("a larger file gap inserts blank rows before the next file header", async () => {
    const fixture = harness.createTwoFileRepoFixture();
    const session = await harness.launchHunk({
      args: ["diff", "--mode", "unified", "--no-sidebar", "--file-gap", "3"],
      cwd: fixture.dir,
      cols: 100,
      rows: 24,
    });

    try {
      await session.waitForText(/View\s+Navigate\s+Agent\s+Help/, {
        timeout: 15_000,
      });
      const snapshot = await harness.waitForSnapshot(
        session,
        (text) => text.includes("alpha.ts") && text.includes("beta.ts"),
        8_000,
      );
      const lines = snapshot.split("\n");
      const betaIndex = lines.findIndex((line) => line.includes("beta.ts"));
      expect(betaIndex).toBeGreaterThan(2);
      const preceding = lines.slice(betaIndex - 3, betaIndex);
      expect(preceding).toHaveLength(3);
      expect(preceding[0]?.trim()).toBe("");
      expect(preceding[1]?.trim()).toBe("");
      expect(preceding[2]).toContain("─");
    } finally {
      session.close();
    }
  });

  test("a hunk gap inserts blank rows before the next hunk header", async () => {
    const fixture = harness.createMultiHunkFilePair();
    const session = await harness.launchHunk({
      args: [
        "diff",
        "--files",
        fixture.before,
        fixture.after,
        "--mode",
        "unified",
        "--no-sidebar",
        "--hunk-gap",
        "2",
      ],
      cols: 100,
      rows: 32,
    });

    try {
      await session.waitForText(/View\s+Navigate\s+Agent\s+Help/, {
        timeout: 15_000,
      });
      const snapshot = await harness.waitForSnapshot(
        session,
        (text) => (text.match(/@@/g) ?? []).length >= 2,
        8_000,
      );
      const lines = snapshot.split("\n");
      const headerIndexes = lines.flatMap((line, index) => (line.includes("@@") ? [index] : []));
      expect(headerIndexes.length).toBeGreaterThanOrEqual(2);
      const secondHeader = headerIndexes[1]!;
      expect(lines[secondHeader - 2]?.trim()).toBe("");
      expect(lines[secondHeader - 1]?.trim()).toBe("");
    } finally {
      session.close();
    }
  });

  test("split rows keep the center separator aligned after wide characters", async () => {
    const fixture = harness.createWideCharacterFilePair();
    const session = await harness.launchHunk({
      args: ["diff", "--files", fixture.before, fixture.after, "--mode", "split"],
      cols: 140,
      rows: 16,
    });

    try {
      await session.waitForText(/View\s+Navigate\s+Agent\s+Help/, {
        timeout: 15_000,
      });
      const snapshot = await harness.waitForSnapshot(
        session,
        (text) => text.includes("日本語") && text.includes("plain"),
        5_000,
      );
      const lines = snapshot.split("\n");
      const wideLine = lines.find((line) => line.includes("日本語"));
      const plainLine = lines.find((line) => line.includes("plain"));

      expect(wideLine).toBeDefined();
      expect(plainLine).toBeDefined();
      if (!wideLine || !plainLine) {
        throw new Error(`Expected wide and plain split rows in snapshot:\n${snapshot}`);
      }

      const wideSeparatorIndex = wideLine.indexOf("▌", 1);
      const plainSeparatorIndex = plainLine.indexOf("▌", 1);

      expect(wideSeparatorIndex).toBeGreaterThan(0);
      expect(plainSeparatorIndex).toBeGreaterThan(0);
      expect(stringWidth(wideLine.slice(0, wideSeparatorIndex))).toBe(
        stringWidth(plainLine.slice(0, plainSeparatorIndex)),
      );
    } finally {
      session.close();
    }
  });

  test.each([
    ["counts graphemes", {}],
    // OpenTUI counts code points in Terminal.app, so each sound mark takes a cell of its own.
    ["counts code points", { TERM_PROGRAM: "Apple_Terminal" }],
  ])("halfwidth sound marks keep the split separator aligned when OpenTUI %s", async (_, env) => {
    const fixture = harness.createHalfwidthSoundMarkFilePair();
    const session = await harness.launchHunk({
      args: ["diff", "--files", fixture.before, fixture.after, "--mode", "split"],
      cols: 100,
      rows: 16,
      env,
    });

    /** List the emulator columns of both diff rails on the row that contains `text`. */
    const railColumns = (text: string) => {
      const line = session.getTerminalData().lines.find(({ spans }) =>
        spans
          .map((span) => span.text)
          .join("")
          .includes(text),
      );
      const columns: number[] = [];
      let column = 0;
      for (const span of line?.spans ?? []) {
        if (span.text.startsWith("▌")) columns.push(column);
        column += span.width;
      }
      return columns;
    };

    try {
      const snapshot = await harness.waitForSnapshot(
        session,
        (text) => text.includes("plain after"),
        15_000,
      );

      expect(snapshot).toContain("marks ｶﾞｷﾞﾊﾟ before");
      expect(railColumns("plain")).toHaveLength(2);
      expect(railColumns("marks")).toEqual(railColumns("plain"));
    } finally {
      session.close();
    }
  });

  test("renamed CJK and emoji paths render as Unicode in the sidebar and file header", async () => {
    const fixture = harness.createUnicodePathRepoFixture();
    const session = await harness.launchHunk({
      args: ["diff", "--staged", "--mode", "split"],
      cwd: fixture.dir,
      cols: 220,
      rows: 16,
    });

    try {
      const snapshot = await session.waitForText(/한국어-🧪\.txt/, {
        timeout: 15_000,
      });

      expect(snapshot).toContain("国際化/");
      expect(snapshot).toContain("日本語.txt");
      expect(snapshot).toContain("한국어-🧪.txt");
      expect(snapshot).not.toContain("\\345\\233\\275");
    } finally {
      session.close();
    }
  });

  test.each([
    ["an emoji modifier changes", ["old 👍🏻|", "new 👍🏽|"], 0, ["old 👍🏻|", "new 👍🏽|"]],
    ["a joined emoji changes", ["old 👩‍💻|", "new 👩‍🔬|"], 0, ["old 👩‍💻|", "new 👩‍🔬|"]],
    [
      "a wide glyph crosses the right edge",
      [`old ${"漢".repeat(60)}|a`, `new ${"漢".repeat(60)}|b`],
      0,
      [`old ${"漢".repeat(14)}`, `new ${"漢".repeat(15)}`],
    ],
    [
      "wide glyphs cross both edges",
      [`old ${"漢".repeat(60)}|a`, `new ${"漢".repeat(60)}|b`],
      5,
      ["漢".repeat(16), "漢".repeat(16)],
    ],
  ] as const)(
    "nowrap split panes keep their columns when %s",
    async (_name, [before, after], scrolls, visible) => {
      const fixture = harness.createTextFilePair(`same\n${before}\n`, `same\n${after}\n`);
      const session = await harness.launchHunk({
        args: ["diff", "--files", fixture.before, fixture.after, "--mode", "split"],
        cols: 81,
        rows: 12,
      });
      const panes = (text: string, prefix: string) => {
        const line = text.split("\n").find((candidate) => candidate.includes(prefix)) ?? "";
        const rail = line.lastIndexOf("▌");
        return {
          railColumn: stringWidth(line.slice(0, rail)),
          code: [line.slice(0, rail), line.slice(rail)].map((pane) => pane.slice(5).trim()),
        };
      };

      try {
        // Word diff paints after the first frame; it has arrived once the changed word is a span.
        await harness.waitForSnapshot(
          session,
          () =>
            session
              .getTerminalData()
              .lines.some(({ spans }) => spans.some(({ text }) => text === "old")),
          15_000,
        );
        for (let offset = 1; offset <= scrolls; offset += 1) {
          const leftmost = before[offset - 1];
          await harness.pressAndWaitForSnapshot(
            session,
            "right",
            (text) => !text.includes(`▌2 - ${leftmost}`),
          );
        }

        const frame = await session.text({ immediate: true });
        expect(panes(frame, "▌2 -").code).toEqual([...visible]);
        expect(panes(frame, "▌2 -").railColumn).toBe(panes(frame, "▌1  ").railColumn);
      } finally {
        session.close();
      }
    },
  );

  test("the CLI tab width reaches interactive app rendering", async () => {
    const fixture = harness.createTabbedFilePair();
    const session = await harness.launchHunk({
      args: ["diff", "--files", fixture.before, fixture.after, "--mode", "unified", "-x8"],
      cols: 100,
      rows: 12,
    });

    try {
      await session.waitForText(/View\s+Navigate\s+Agent\s+Help/, {
        timeout: 15_000,
      });
      const snapshot = await harness.waitForSnapshot(
        session,
        (text) => /a {7}after/.test(text),
        5_000,
      );
      const addedLine = snapshot.split("\n").find((line) => /a {7}after/.test(line));

      expect(addedLine).toMatch(/a {7}after/);
    } finally {
      session.close();
    }
  });

  test("real PTY sessions can toggle wrapped lines on and off", async () => {
    const fixture = harness.createLongWrapFilePair();
    const session = await harness.launchHunk({
      args: ["diff", "--files", fixture.before, fixture.after, "--mode", "split"],
      cols: 102,
      rows: 20,
    });

    try {
      const initial = await session.waitForText(/View\s+Navigate\s+Agent\s+Help/, {
        timeout: 15_000,
      });

      expect(initial).toContain("before.ts");
      expect(initial).toContain("after.ts");
      expect(initial).toContain("this is a very long");
      expect(initial).not.toContain("ge';");

      const wrapped = await harness.pressAndWaitForSnapshot(
        session,
        "w",
        (text) => text.includes("ge';"),
        5_000,
      );

      expect(wrapped).toContain("ge';");

      const unwrapped = await harness.pressAndWaitForSnapshot(
        session,
        "w",
        (text) => !text.includes("ge';"),
        5_000,
      );

      expect(unwrapped).not.toContain("ge';");
    } finally {
      session.close();
    }
  });

  test("real PTY sessions can expand and collapse unchanged context", async () => {
    const fixture = harness.createExpandableContextFilePair();
    const session = await harness.launchHunk({
      args: ["diff", "--files", fixture.before, fixture.after, "--mode", "split"],
      cols: 140,
      rows: 16,
    });

    try {
      const initial = await session.waitForText(/View\s+Navigate\s+Agent\s+Help/, {
        timeout: 15_000,
      });

      expect(initial).toContain("▸ 1 unchanged line");
      expect(initial).not.toContain("hiddenLine01");

      const expanded = await harness.pressAndWaitForSnapshot(
        session,
        "z",
        (text) => text.includes("▾ Hide 1 unchanged line") && text.includes("hiddenLine01"),
        5_000,
      );

      expect(expanded).toContain("hiddenLine01");

      const collapsed = await harness.pressAndWaitForSnapshot(
        session,
        "z",
        (text) => text.includes("▸ 1 unchanged line") && !text.includes("hiddenLine01"),
        5_000,
      );

      expect(collapsed).not.toContain("hiddenLine01");
    } finally {
      session.close();
    }
  });

  // Intent: a configured step (#802) reveals the lines beside the hunk first, the collapsed row
  // counts what is left, and a used-up gap collapses back to the original row.
  test("expand_step reveals a gap a few lines at a time from the hunk's edge", async () => {
    const before = Array.from({ length: 40 }, (_, i) => `export const line${i + 1} = ${i + 1};\n`);
    const fixture = harness.createGitRepoFixture([
      {
        path: "alpha.ts",
        before: before.join(""),
        after: before.with(19, "export const line20 = 2000;\n").join(""),
      },
    ]);
    const configHome = harness.createIsolatedConfigHome();
    mkdirSync(join(configHome, "hunk"), { recursive: true });
    writeFileSync(join(configHome, "hunk", "config.toml"), "expand_step = 10\n");

    const session = await harness.launchHunk({
      args: ["diff", "--mode", "split"],
      cwd: fixture.dir,
      cols: 140,
      rows: 60,
      env: { XDG_CONFIG_HOME: configHome },
    });

    try {
      await harness.ensureKeyboardIsLive(session);
      await session.waitForText(/▸ 16 unchanged lines/, { timeout: 15_000 });

      const stepped = await harness.pressAndWaitForSnapshot(session, "z", (text) =>
        text.includes("▸ 6 unchanged lines"),
      );
      expect(stepped).toContain("line7 = 7;");
      expect(stepped).not.toContain("line6 = 6;");
      expect(lineIndexOf(stepped, "▸ 6 unchanged")).toBe(lineIndexOf(stepped, "line7 = 7;") - 1);

      const whole = await harness.pressAndWaitForSnapshot(session, "z", (text) =>
        text.includes("▾ Hide 16 unchanged lines"),
      );
      expect(whole).toContain("line1 = 1;");

      const collapsed = await harness.pressAndWaitForSnapshot(session, "z", (text) =>
        text.includes("▸ 16 unchanged lines"),
      );
      expect(collapsed).not.toContain("line15 = 15;");

      // The rest of the file grows downwards, so its row stays below the revealed lines.
      const trailing = await harness.clickAndWaitForSnapshot(
        session,
        /17 unchanged|rest of file/,
        (text) => text.includes("▸ 7 unchanged lines"),
      );
      expect(lineIndexOf(trailing, "▸ 7 unchanged")).toBe(
        lineIndexOf(trailing, "line33 = 33;") + 1,
      );

      session.sendKey(["shift", "z"]);
      await session.waitForText(/▾ Hide 16 unchanged lines/, { timeout: 5_000 });
    } finally {
      session.close();
    }
  });

  // Intent: a Git diff does not say where the file ends (#1154), so the row after the last hunk
  // names no count, holds its place in the stream, and is measured once its source is read.
  test("the rest of a Git file expands after its last hunk without a guessed count", async () => {
    const before = Array.from({ length: 30 }, (_, i) => `export const line${i + 1} = ${i + 1};\n`);
    const fixture = harness.createGitRepoFixture([
      {
        path: "alpha.ts",
        before: before.join(""),
        after: before.toSpliced(9, 0, "export const inserted = true;\n").join(""),
      },
      {
        path: "beta.ts",
        before: "export const beta = 0;\nexport const beta1 = 1;\nexport const beta2 = 2;\n",
        after: "export const beta = 0;\nexport const beta1 = 1;\nexport const beta2 = 3;\n",
      },
    ]);

    for (const mode of ["split", "unified"] as const) {
      const session = await harness.launchHunk({
        args: ["diff", "--mode", mode],
        cwd: fixture.dir,
        cols: 140,
        rows: 40,
      });

      try {
        await harness.ensureKeyboardIsLive(session);
        const initial = await session.waitForText(/▸ rest of file/, { timeout: 15_000 });
        expect(initial).toContain("▸ 6 unchanged lines");
        expect(initial).not.toContain("line13 =");
        // beta.ts ends at its change, which the missing context shows, so it offers nothing more.
        expect(harness.countMatches(initial, /rest of file/g)).toBe(1);

        const expanded = await harness.clickAndWaitForSnapshot(
          session,
          /rest of file/,
          (text) => text.includes("▾ Hide 18 unchanged lines"),
          { timeout: 10_000 },
        );
        // Old line 13 is new line 14: the inserted line is above both.
        expect(expanded).toMatch(/13 .*line13 = 13;/);
        expect(expanded).toMatch(/30 .*31 .*line30 = 30;/);
        // The row took the unmeasured one's place, so nothing above it moved.
        const toggleRow = lineIndexOf(expanded, "Hide 18 unchanged lines");
        expect(toggleRow).toBe(lineIndexOf(initial, "rest of file"));

        const collapsed = await harness.clickAndWaitForSnapshot(
          session,
          /Hide 18 unchanged lines/,
          (text) => text.includes("▸ 18 unchanged lines"),
          { timeout: 10_000 },
        );
        expect(collapsed).not.toContain("line13 =");
      } finally {
        session.close();
      }
    }
  });

  // Intent: with no context configured, a first-line edit gives no hint of the file's length. The
  // rest stays reachable, and the row goes away for a file that turns out to end there.
  test("a first-line Git edit without context still offers the rest of the file", async () => {
    const rest = Array.from({ length: 12 }, (_, i) => `export const rest${i + 2} = ${i + 2};\n`);
    const fixture = harness.createGitRepoFixture([
      {
        path: "alpha.ts",
        before: `export const first = 1;\n${rest.join("")}`,
        after: `export const first = 2;\n${rest.join("")}`,
      },
      { path: "beta.ts", before: "export const beta = 1;\n", after: "export const beta = 2;\n" },
    ]);
    execFileSync("git", ["config", "diff.context", "0"], { cwd: fixture.dir });
    const session = await harness.launchHunk({
      args: ["diff", "--mode", "split"],
      cwd: fixture.dir,
      cols: 140,
      rows: 40,
    });

    try {
      await harness.ensureKeyboardIsLive(session);
      const initial = await session.waitForText(/▸ rest of file/, { timeout: 15_000 });
      expect(harness.countMatches(initial, /rest of file/g)).toBe(2);

      const first = await harness.clickAndWaitForSnapshot(
        session,
        /rest of file/,
        (text) => text.includes("▾ Hide 12 unchanged lines"),
        { first: true, timeout: 10_000 },
      );
      expect(first).toContain("rest13 = 13;");
      await harness.clickAndWaitForSnapshot(
        session,
        /rest of file/,
        (text) => text.includes("beta = 2") && !text.includes("rest of file"),
        { timeout: 10_000 },
      );
    } finally {
      session.close();
    }
  });

  test("narrow terminals preserve stats and use three dots for truncated file paths", async () => {
    const fixture = harness.createNarrowHeaderTestRepoFixture();
    const session = await harness.launchHunk({
      args: ["diff", "--mode", "auto"],
      cwd: fixture.dir,
      cols: 40,
      rows: 12,
    });

    try {
      await session.waitForText(/View\s+Nav\s+Agent\s+\?/, {
        timeout: 15_000,
      });
      const snapshot = await harness.waitForSnapshot(
        session,
        (text) => text.includes("packages/visual-studio-cod... +1 -1"),
        5_000,
      );

      expect(snapshot).not.toContain("packages/visual-studio-code-.");
    } finally {
      session.close();
    }
  });

  test("auto layout responds to live terminal resize in a real PTY", async () => {
    const fixture = harness.createNestedSidebarRepoFixture();
    const session = await harness.launchHunk({
      args: ["diff", "--mode", "auto"],
      cwd: fixture.dir,
      cols: 220,
      rows: 24,
    });

    try {
      const wide = await session.waitForText(/View\s+Navigate\s+Agent\s+Help/, {
        timeout: 15_000,
      });

      expect(harness.countMatches(wide, /alpha\.ts/g)).toBeGreaterThanOrEqual(2);
      expect(sidebarFrame(wide)).not.toContain("src/ui/");
      expect(wide).toMatch(/▌.*▌/);
      expect(wide).toMatch(/alpha = 1;.*alpha = 2;/);

      session.resize({ cols: 180, rows: 24 });
      const medium = await harness.waitForSnapshot(
        session,
        (text) => sidebarFrame(text).includes("src/ui/"),
        5_000,
      );
      expect(harness.countMatches(medium, /alpha\.ts/g)).toBeGreaterThanOrEqual(2);
      // The visible sidebar leaves fewer than 160 available diff columns.
      expect(medium).not.toMatch(/alpha = 1;.*alpha = 2;/);

      session.resize({ cols: 150, rows: 24 });
      const narrow = await harness.waitForSnapshot(
        session,
        (text) => harness.countMatches(text, /alpha\.ts/g) === 1,
        5_000,
      );
      expect(narrow).not.toMatch(/▌.*▌/);

      session.resize({ cols: 200, rows: 24 });
      const threshold = await harness.waitForSnapshot(
        session,
        (text) => /alpha = 1;.*alpha = 2;/.test(text),
        5_000,
      );
      expect(sidebarFrame(threshold)).toContain("src/ui/");
    } finally {
      session.close();
    }
  });

  test("--sidebar shows the sidebar below the automatic sidebar cutoff", async () => {
    const fixture = harness.createTwoFileRepoFixture();
    const session = await harness.launchHunk({
      args: ["diff", "--mode", "split", "--sidebar"],
      cwd: fixture.dir,
      cols: 150,
      rows: 18,
    });

    try {
      const frame = await session.waitForText(/View\s+Navigate\s+Agent\s+Help/, {
        timeout: 15_000,
      });

      expect(harness.countMatches(frame, /alpha\.ts/g)).toBeGreaterThanOrEqual(2);
    } finally {
      session.close();
    }
  });

  test("--no-sidebar opens the review with the sidebar closed", async () => {
    const fixture = harness.createTwoFileRepoFixture();
    const session = await harness.launchHunk({
      args: ["diff", "--mode", "split", "--no-sidebar"],
      cwd: fixture.dir,
      cols: 220,
      rows: 18,
    });

    try {
      const frame = await session.waitForText(/View\s+Navigate\s+Agent\s+Help/, {
        timeout: 15_000,
      });

      expect(harness.countMatches(frame, /alpha\.ts/g)).toBe(1);

      await session.type("s");
      const toggled = await harness.waitForSnapshot(
        session,
        (text) => harness.countMatches(text, /alpha\.ts/g) >= 2,
        5_000,
      );

      expect(harness.countMatches(toggled, /alpha\.ts/g)).toBeGreaterThanOrEqual(2);
    } finally {
      session.close();
    }
  });

  test("auto layout follows sidebar visibility at a fixed terminal width", async () => {
    const fixture = harness.createTwoFileRepoFixture();
    const session = await harness.launchHunk({
      args: ["diff", "--mode", "auto"],
      cwd: fixture.dir,
      cols: 180,
      rows: 18,
    });

    try {
      const initial = await session.waitForText(/View\s+Navigate\s+Agent\s+Help/, {
        timeout: 15_000,
      });
      expect(initial).not.toMatch(/alpha = 1;.*alpha = 2;/);
      expect(sidebarDividerColumn(initial)).toBeGreaterThan(0);

      await session.type("s");
      const closed = await harness.waitForSnapshot(
        session,
        (text) => /alpha = 1;.*alpha = 2;/.test(text),
        5_000,
      );
      expect(harness.countMatches(closed, /alpha\.ts/g)).toBe(1);

      await session.type("s");
      const reopened = await harness.waitForSnapshot(
        session,
        (text) => sidebarDividerColumn(text) > 0 && !/alpha = 1;.*alpha = 2;/.test(text),
        5_000,
      );
      expect(harness.countMatches(reopened, /alpha\.ts/g)).toBeGreaterThanOrEqual(2);
    } finally {
      session.close();
    }
  });

  test.each(["auto", "split", "unified"])(
    "%s layout follows its policy while dragging a sidebar across the split cutoff",
    async (mode) => {
      const fixture = harness.createTwoFileRepoFixture();
      const session = await harness.launchHunk({
        args: ["diff", "--mode", mode],
        cwd: fixture.dir,
        cols: 210,
        rows: 18,
      });

      try {
        const initial = await session.waitForText(/View\s+Navigate\s+Agent\s+Help/, {
          timeout: 15_000,
        });
        const divider = sidebarDividerColumn(initial);
        expect(/alpha = 1;.*alpha = 2;/.test(initial)).toBe(mode !== "unified");

        await dragMouse(session, divider - 2, 6, divider + 18, 6);
        const widened = await harness.waitForSnapshot(
          session,
          (text) =>
            sidebarDividerColumn(text) >= divider + 15 &&
            /alpha = 1;.*alpha = 2;/.test(text) === (mode === "split"),
          5_000,
        );
        expect(/alpha = 1;.*alpha = 2;/.test(widened)).toBe(mode === "split");

        const wideDivider = sidebarDividerColumn(widened);
        await dragMouse(session, wideDivider - 2, 6, divider - 2, 6);
        const narrowed = await harness.waitForSnapshot(
          session,
          (text) =>
            sidebarDividerColumn(text) <= divider + 2 &&
            /alpha = 1;.*alpha = 2;/.test(text) === (mode !== "unified"),
          5_000,
        );
        expect(/alpha = 1;.*alpha = 2;/.test(narrowed)).toBe(mode !== "unified");
      } finally {
        session.close();
      }
    },
  );

  test("auto layout accounts for an extension pane beside the files sidebar", async () => {
    const fixture = harness.createTwoFileRepoFixture();
    const configHome = harness.createIsolatedConfigHome();
    const extensionPath = join(configHome, "auto-layout-pane.ts");
    writeFileSync(
      extensionPath,
      `import { createElement } from "react";
export default function (hunk) {
  hunk.registerPane({
    id: "width-probe", placement: "right", defaultOpen: true,
    width: { preferred: 40, min: 40, max: 40 },
    component: () => createElement("text", { content: "WIDTH PROBE" }),
  });
  hunk.registerCommand({ id: "toggle-probe", title: "Toggle probe", key: "X" }, (ctx) => {
    ctx.panes.toggle("width-probe");
  });
}
`,
    );
    const session = await harness.launchHunk({
      args: ["diff", "--mode", "auto", "--extension", extensionPath],
      cwd: fixture.dir,
      env: { XDG_CONFIG_HOME: configHome },
      cols: 220,
      rows: 18,
    });

    try {
      const initial = await session.waitForText("WIDTH PROBE", { timeout: 15_000 });
      expect(initial).not.toMatch(/alpha = 1;.*alpha = 2;/);
      expect(harness.countMatches(initial, /alpha\.ts/g)).toBeGreaterThanOrEqual(2);

      await session.type("X");
      const closed = await harness.waitForSnapshot(
        session,
        (text) =>
          !text.includes("WIDTH PROBE") &&
          /alpha = 1;.*alpha = 2;/.test(text) &&
          sidebarDividerColumn(text) > 0,
        5_000,
      );
      expect(sidebarDividerColumn(closed)).toBeGreaterThan(0);

      await session.type("X");
      await harness.waitForSnapshot(
        session,
        (text) => text.includes("WIDTH PROBE") && !/alpha = 1;.*alpha = 2;/.test(text),
        5_000,
      );
    } finally {
      session.close();
    }
  });

  test("dragging the sidebar divider resizes the review pane in a real PTY", async () => {
    const fixture = harness.createTwoFileRepoFixture();
    const session = await harness.launchHunk({
      args: ["diff", "--mode", "split"],
      cwd: fixture.dir,
      cols: 220,
      rows: 18,
    });

    try {
      const initial = await session.waitForText(/View\s+Navigate\s+Agent\s+Help/, {
        timeout: 15_000,
      });
      const initialMainColumn = rightmostColumnOf(initial, "alpha.ts");
      const initialDividerColumn = sidebarDividerColumn(initial);

      expect(initialDividerColumn).toBeGreaterThan(0);
      expect(initialMainColumn).toBeGreaterThan(initialDividerColumn);

      await dragMouse(session, initialDividerColumn - 2, 6, initialDividerColumn + 18, 6);
      const resized = await harness.waitForSnapshot(
        session,
        (text) => rightmostColumnOf(text, "alpha.ts") >= initialMainColumn + 3,
        5_000,
      );

      expect(rightmostColumnOf(resized, "alpha.ts")).toBeGreaterThan(initialMainColumn);
      expect(resized).toContain("beta.ts");
    } finally {
      session.close();
    }
  });

  test("retains a sidebar drag when its first motion switches the file projection", async () => {
    const fixture = harness.createNestedSidebarRepoFixture();
    const session = await harness.launchHunk({
      args: ["diff", "--mode", "split"],
      cwd: fixture.dir,
      cols: 220,
      rows: 18,
    });

    try {
      const initial = await session.waitForText(/View\s+Navigate\s+Agent\s+Help/, {
        timeout: 15_000,
      });
      const initialMainColumn = rightmostColumnOf(initial, "alpha.ts");
      const initialDividerColumn = sidebarDividerColumn(initial);
      const pressColumn = initialDividerColumn - 2;
      const projectionSwitchColumn = initialDividerColumn - 4;

      // Press the left edge of the five-cell hit target. The first motion crosses the tree
      // threshold and switches that row out before the second motion arrives.
      session.writeRaw(`\x1b[<0;${pressColumn + 1};7M`);
      await sleep(20);
      session.writeRaw(`\x1b[<32;${projectionSwitchColumn + 1};7M`);
      await harness.waitForSnapshot(
        session,
        (text) =>
          text
            .split("\n")
            .map((line) => line.slice(0, initialDividerColumn - 2))
            .join("\n")
            .includes("src/ui/"),
        5_000,
      );
      const finalColumn = initialDividerColumn - 16;
      session.writeRaw(`\x1b[<32;${finalColumn + 1};7M`);
      await sleep(20);
      session.writeRaw(`\x1b[<0;${finalColumn + 1};7m`);
      await session.waitIdle();

      const resized = await harness.waitForSnapshot(
        session,
        (text) => rightmostColumnOf(text, "alpha.ts") <= initialMainColumn - 8,
        5_000,
      );
      expect(rightmostColumnOf(resized, "alpha.ts")).toBeLessThanOrEqual(initialMainColumn - 8);
    } finally {
      session.close();
    }
  });

  test("dragging the sidebar through 31 content columns switches to compact paths", async () => {
    const fixture = harness.createNestedSidebarRepoFixture();
    const session = await harness.launchHunk({
      args: ["diff", "--mode", "split"],
      cwd: fixture.dir,
      cols: 220,
      rows: 18,
    });

    try {
      const initial = await session.waitForText(/View\s+Navigate\s+Agent\s+Help/, {
        timeout: 15_000,
      });
      const initialDividerColumn = sidebarDividerColumn(initial);
      const compactDividerColumn = initialDividerColumn - 2;
      const initialSidebar = initial
        .split("\n")
        .map((line) => line.slice(0, initialDividerColumn))
        .join("\n");

      expect(initialSidebar).not.toContain("src/ui/");
      expect(initialSidebar).toContain("⌄ src/");
      expect(initialSidebar).toContain("⌄ ui/");
      expect(
        initialSidebar
          .split("\n")
          .find((line) => line.includes("src/"))
          ?.indexOf("src/"),
      ).toBe(4);

      await dragMouse(session, initialDividerColumn - 2, 6, initialDividerColumn - 4, 6);
      const resized = await harness.waitForSnapshot(
        session,
        (text) =>
          text
            .split("\n")
            .map((line) => line.slice(0, compactDividerColumn))
            .join("\n")
            .includes("src/ui/"),
        5_000,
      );
      const resizedSidebar = resized
        .split("\n")
        .map((line) => line.slice(0, compactDividerColumn))
        .join("\n");

      expect(resizedSidebar).toContain("src/ui/");
      expect(
        resizedSidebar
          .split("\n")
          .find((line) => line.includes("src/ui/"))
          ?.indexOf("src/ui/"),
      ).toBe(2);
      expect(resizedSidebar).toContain("alpha.ts");
      expect(resizedSidebar).toContain("beta.ts");
    } finally {
      session.close();
    }
  });

  test("explicit split mode stays split after a live resize", async () => {
    const fixture = harness.createTwoFileRepoFixture();
    const session = await harness.launchHunk({
      args: ["diff", "--mode", "split"],
      cwd: fixture.dir,
      cols: 220,
      rows: 24,
    });

    try {
      const wide = await session.waitForText(/View\s+Navigate\s+Agent\s+Help/, {
        timeout: 15_000,
      });

      expect(harness.countMatches(wide, /alpha\.ts/g)).toBeGreaterThanOrEqual(2);
      expect(wide).toMatch(/▌.*▌/);

      session.resize({ cols: 140, rows: 24 });
      const tight = await harness.waitForSnapshot(
        session,
        (text) =>
          /▌.*▌/.test(text) &&
          harness.countMatches(text, /alpha\.ts/g) === 1 &&
          text.includes("betaValue = 1"),
        5_000,
      );

      expect(tight).toContain("betaValue = 1");
    } finally {
      session.close();
    }
  });

  test("explicit unified mode stays unified after a live resize", async () => {
    const fixture = harness.createTwoFileRepoFixture();
    const session = await harness.launchHunk({
      args: ["diff", "--mode", "unified"],
      cwd: fixture.dir,
      cols: 140,
      rows: 24,
    });

    try {
      const narrow = await session.waitForText(/View\s+Navigate\s+Agent\s+Help/, {
        timeout: 15_000,
      });

      expect(harness.countMatches(narrow, /alpha\.ts/g)).toBe(1);
      expect(narrow).not.toMatch(/▌.*▌/);

      session.resize({ cols: 220, rows: 24 });
      const wide = await harness.waitForSnapshot(
        session,
        (text) => !/▌.*▌/.test(text) && harness.countMatches(text, /alpha\.ts/g) >= 2,
        5_000,
      );

      expect(wide).toContain("1   -  export const alpha = 1;");
    } finally {
      session.close();
    }
  });

  test("direct layout hotkeys can switch between split, unified, and auto in a real PTY", async () => {
    const fixture = harness.createTwoFileRepoFixture();
    const session = await harness.launchHunk({
      args: ["diff", "--mode", "unified"],
      cwd: fixture.dir,
      cols: 220,
      rows: 24,
    });

    try {
      const initial = await session.waitForText(/View\s+Navigate\s+Agent\s+Help/, {
        timeout: 15_000,
      });

      expect(initial).not.toMatch(/▌.*▌/);
      expect(initial).toContain("1   -  export const alpha = 1;");

      const split = await harness.pressAndWaitForSnapshot(
        session,
        "2",
        (text) => /▌.*▌/.test(text) && harness.countMatches(text, /alpha\.ts/g) >= 2,
        5_000,
      );

      expect(split).toMatch(/▌.*▌/);

      const unified = await harness.pressAndWaitForSnapshot(
        session,
        "1",
        (text) => !/▌.*▌/.test(text) && text.includes("1   -  export const alpha = 1;"),
        5_000,
      );

      expect(unified).not.toMatch(/▌.*▌/);
      expect(unified).toContain("1   -  export const alpha = 1;");

      const auto = await harness.pressAndWaitForSnapshot(
        session,
        "0",
        (text) => /▌.*▌/.test(text) && harness.countMatches(text, /alpha\.ts/g) >= 2,
        5_000,
      );

      expect(auto).toMatch(/▌.*▌/);
    } finally {
      session.close();
    }
  });

  test("layout hotkeys preserve the current review position in a real PTY", async () => {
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

      let anchored = initial;
      for (let index = 0; index < 24; index += 1) {
        await session.press("down");
        await session.waitIdle({ timeout: 200 });
        anchored = await session.text({ immediate: true });
        if (anchored.includes("line08 = 108") && !anchored.includes("line01 = 101")) {
          break;
        }
      }

      const anchoredLineNumber = anchored.match(/line(\d{2}) =/)?.[1];

      expect(anchored).toContain("line08 = 108");
      expect(anchored).not.toContain("line01 = 101");
      expect(anchoredLineNumber).toBeDefined();

      const unified = await harness.pressAndWaitForSnapshot(
        session,
        "1",
        (text) => !/▌.*▌/.test(text) && text.includes(`line${anchoredLineNumber} =`),
        5_000,
      );

      expect(unified).toContain(`line${anchoredLineNumber} =`);

      const split = await harness.pressAndWaitForSnapshot(
        session,
        "2",
        (text) => /▌.*▌/.test(text) && text.includes(`line${anchoredLineNumber} =`),
        5_000,
      );

      expect(split).toContain(`line${anchoredLineNumber} =`);
    } finally {
      session.close();
    }
  });

  test("arrow-key horizontal scrolling reveals hidden code columns in a real PTY", async () => {
    const fixture = harness.createLongWrapFilePair();
    const session = await harness.launchHunk({
      args: ["diff", "--files", fixture.before, fixture.after, "--mode", "split"],
      cols: 102,
      rows: 20,
    });

    try {
      const initial = await session.waitForText(/View\s+Navigate\s+Agent\s+Help/, {
        timeout: 15_000,
      });

      expect(initial).toContain("this is a very long");
      expect(initial).not.toContain("ge';");

      let shifted = initial;
      for (let index = 0; index < 96; index += horizontalRepeatBatchSize) {
        await session.press(horizontalKeyRepeat("right"));
        // Held keys arrive in bursts. Settle each bounded burst and retry if its frame lags.
        shifted = await session.text({ immediate: true });
        if (shifted.includes("ge';")) {
          break;
        }
      }

      expect(shifted).toContain("ge';");
      expect(shifted).not.toContain("this is a very long");

      let restored = shifted;
      for (let index = 0; index < 96; index += horizontalRepeatBatchSize) {
        await session.press(horizontalKeyRepeat("left"));
        restored = await session.text({ immediate: true });
        if (restored.includes("this is a very long") && !restored.includes("ge';")) {
          break;
        }
      }

      expect(restored).toContain("this is a very long");
      expect(restored).not.toContain("ge';");
    } finally {
      session.close();
    }
  });

  test("shifted mouse-wheel input scrolls code horizontally in a real PTY", async () => {
    const fixture = harness.createLongWrapFilePair();
    const session = await harness.launchHunk({
      args: ["diff", "--files", fixture.before, fixture.after, "--mode", "split"],
      cols: 102,
      rows: 20,
    });

    try {
      const initial = await session.waitForText(/View\s+Navigate\s+Agent\s+Help/, {
        timeout: 15_000,
      });

      expect(initial).toContain("this is a very long");
      expect(initial).not.toContain("ge';");

      let shifted = initial;
      for (let index = 0; index < 96; index += horizontalRepeatBatchSize) {
        // SGR button 69 is a wheel-down event with the Shift modifier. Real wheel input arrives
        // in bursts, so settle the same bounded batch used for held horizontal arrow keys.
        session.writeRaw("\x1b[<69;61;11M".repeat(horizontalRepeatBatchSize));
        await session.waitIdle();
        shifted = await session.text({ immediate: true });
        if (shifted.includes("ge';")) {
          break;
        }
      }

      expect(shifted).toContain("ge';");
      expect(shifted).not.toContain("this is a very long");
    } finally {
      session.close();
    }
  });

  test("wrap toggles reset horizontal code scrolling in a real PTY", async () => {
    const fixture = harness.createLongWrapFilePair();
    const session = await harness.launchHunk({
      args: ["diff", "--files", fixture.before, fixture.after, "--mode", "split"],
      cols: 102,
      rows: 20,
    });

    try {
      const initial = await session.waitForText(/View\s+Navigate\s+Agent\s+Help/, {
        timeout: 15_000,
      });

      expect(initial).toContain("this is a very long");
      expect(initial).not.toContain("ge';");

      let shifted = initial;
      for (let index = 0; index < 96; index += horizontalRepeatBatchSize) {
        await session.press(horizontalKeyRepeat("right"));
        shifted = await session.text({ immediate: true });
        if (shifted.includes("ge';")) {
          break;
        }
      }

      expect(shifted).toContain("ge';");
      expect(shifted).not.toContain("this is a very long");

      await session.press("w");
      const wrapped = await harness.waitForSnapshot(
        session,
        (text) => text.includes("ge';"),
        5_000,
      );

      expect(wrapped).toContain("this is a very lo");
      expect(wrapped).toContain("wrapped line");
      expect(wrapped).toContain("ge';");

      const reset = await harness.pressAndWaitForSnapshot(
        session,
        "w",
        (text) => text.includes("this is a very long") && !text.includes("ge';"),
        5_000,
      );

      expect(reset).toContain("this is a very long");
      expect(reset).not.toContain("ge';");
    } finally {
      session.close();
    }
  });
});

import { afterEach, expect, test } from "bun:test";
import { join, resolve } from "node:path";
// Windows CI excludes the PTY test group, including this native screen parser.
import { PersistentTerminal } from "ghostty-opentui";
import { createPtyHarness } from "./harness";

const COLUMNS = 100;
const ROWS = 30;
/** Ends one synchronized update, so everything before it is on screen together. */
const FRAME_END = "\x1b[?2026l";

const root = resolve(import.meta.dir, "../..");
const harness = createPtyHarness();

afterEach(() => {
  harness.cleanup();
});

/** Return the rows of one drawn frame below the menu bar. */
function readReviewRows(screen: PersistentTerminal) {
  const rows = screen.getText().split("\n");
  return Array.from({ length: ROWS - 1 }, (_, index) => rows[index + 1] ?? "");
}

// The ordinary harness samples settled screens, so it cannot see a frame that was drawn blank and
// filled in by the next one. This replays the terminal output frame by frame instead.
test.skipIf(process.platform === "win32")(
  "jumps never draw a blank review on the way",
  async () => {
    const fixture = harness.createRapidThemePreviewTestRepoFixture();
    const screen = new PersistentTerminal({ cols: COLUMNS, rows: ROWS });
    const decoder = new TextDecoder();
    let undrawn = "";
    let frames: string[][] = [];
    const terminal = new Bun.Terminal({
      cols: COLUMNS,
      rows: ROWS,
      name: "xterm-truecolor",
      data(_pty, bytes) {
        undrawn += decoder.decode(bytes, { stream: true });
        for (let end = undrawn.indexOf(FRAME_END); end >= 0; end = undrawn.indexOf(FRAME_END)) {
          screen.feed(undrawn.slice(0, end + FRAME_END.length));
          undrawn = undrawn.slice(end + FRAME_END.length);
          frames.push(readReviewRows(screen));
        }
      },
    });
    const command = process.env.HUNK_TEST_EXECUTABLE
      ? [resolve(root, process.env.HUNK_TEST_EXECUTABLE)]
      : [process.execPath, join(root, "packages/hunk/src/main.tsx")];
    const child = Bun.spawn([...command, "diff", "--mode", "unified", "--no-extensions"], {
      cwd: fixture.dir,
      terminal,
      env: {
        ...process.env,
        XDG_CONFIG_HOME: harness.createIsolatedConfigHome(),
        HUNK_MCP_DISABLE: "1",
        HUNK_DISABLE_UPDATE_NOTICE: "1",
        TERM: "xterm-truecolor",
        NO_COLOR: undefined,
      },
    });

    /** Wait until the last drawn frame shows `text`. */
    const waitForRow = async (text: string) => {
      const deadline = performance.now() + 15_000;
      while (!frames.at(-1)?.some((row) => row.includes(text))) {
        if (performance.now() > deadline) {
          throw new Error(`Never drew ${text}. Last frame:\n${frames.at(-1)?.join("\n")}`);
        }
        await Bun.sleep(10);
      }
    };
    const blankRows = (rows: string[]) => rows.filter((row) => row.trim() === "").length;
    /** The first line of one fixture file, whose value no other file repeats. */
    const firstLine = (file: number) => `line01 = ${file * 1_000 + 1};`;

    try {
      await waitForRow(firstLine(0));
      // Send the first jump as soon as the code appears, without waiting for the measured
      // viewport to expand the initial row window. Later jumps exercise a settled review.

      for (const [key, destination] of [
        [".", firstLine(1)],
        ["g", firstLine(0)],
        [".", firstLine(1)],
        [".", firstLine(2)],
        ["G", `line150 = ${(7 + 8) * 1_000 + 150};`],
        ["g", firstLine(0)],
        [".", firstLine(1)],
      ] as const) {
        frames = [];
        terminal.write(key);
        await waitForRow(destination);
        await Bun.sleep(300);
        const settled = blankRows(frames.at(-1)!);
        expect(Math.max(...frames.map(blankRows))).toBeLessThanOrEqual(settled + 2);
      }
    } finally {
      child.kill("SIGKILL");
      await child.exited;
      terminal.close();
      screen.destroy();
    }
  },
  40_000,
);

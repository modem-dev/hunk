import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createPtyHarness } from "./harness";

const harness = createPtyHarness();

/** Give source loading and asynchronous Shiki highlighting enough headroom in CI. */
setDefaultTimeout(20_000);

/** Send one key and return how long the screen took to show `expected`, polling tightly. */
async function timeKeyAnswer(
  session: Awaited<ReturnType<ReturnType<typeof createPtyHarness>["launchHunk"]>>,
  key: "pagedown" | "pageup",
  expected: string,
) {
  const sent = performance.now();
  session.sendKey(key);
  while (performance.now() - sent < 2_000) {
    if ((await session.text({ immediate: true })).includes(expected)) {
      return performance.now() - sent;
    }
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error(`The ${key} key was not answered with ${JSON.stringify(expected)} in time.`);
}

afterEach(() => {
  harness.cleanup();
});

/** Create contiguous added TypeScript lines for main-thread or worker highlighting. */
function createHighlightTestFiles(lineCount: number) {
  const dir = mkdtempSync(join(tmpdir(), "hunk-highlight-worker-"));
  const before = join(dir, "before.ts");
  const after = join(dir, "after.ts");
  const contents = Array.from(
    { length: lineCount },
    (_, index) => `export const workerLine${index} = ${index};`,
  ).join("\n");
  writeFileSync(before, "");
  writeFileSync(after, `${contents}\n`);
  return { after, before, dir };
}

/** Return generated worker-line indexes visible in one PTY snapshot. */
function visibleWorkerLineIndexes(snapshot: string) {
  return Array.from(snapshot.matchAll(/workerLine(\d+)/g), (match) => Number(match[1]));
}

/** Wait for GitHub Dark Default's keyword color, not just the diff line tint. */
async function waitForTypeScriptKeyword(
  session: Awaited<ReturnType<typeof harness.launchHunk>>,
  keyword: string,
) {
  let keywords = "";
  for (let iteration = 0; iteration < 200; iteration += 1) {
    await session.waitIdle({ timeout: 50 });
    keywords = await session.text({ immediate: true, only: { foreground: "#ff7b72" } });
    if (keywords.includes(keyword)) break;
  }

  expect(keywords).toContain(keyword);
}

describe("PTY syntax highlighting", () => {
  test("highlights TypeScript syntax in a small diff", async () => {
    const fixture = createHighlightTestFiles(2);
    try {
      const session = await harness.launchHunk({
        args: [
          "diff",
          "--theme",
          "github-dark-default",
          "--files",
          fixture.before,
          fixture.after,
          "--mode",
          "unified",
        ],
        cwd: fixture.dir,
        cols: 100,
        rows: 24,
      });
      await session.waitForText("export const workerLine0 = 0;");
      await waitForTypeScriptKeyword(session, "export");
      session.close();
    } finally {
      rmSync(fixture.dir, { recursive: true, force: true });
    }
  });

  test("highlights TypeScript syntax in a commit shown with hunk show", async () => {
    const fixture = harness.createGitRepoFixture([
      {
        path: "value.ts",
        before: "export const value = 1;\n",
        after: "export const value = 2;\n",
      },
    ]);
    execFileSync("git", ["commit", "-qam", "update value"], { cwd: fixture.dir });
    const session = await harness.launchHunk({
      args: ["show", "--theme", "github-dark-default"],
      cwd: fixture.dir,
      cols: 110,
      rows: 25,
    });

    try {
      await session.waitForText("export const value = 2;");
      await waitForTypeScriptKeyword(session, "export");
    } finally {
      session.close();
    }
  });

  test("answers a key sent at first paint on a small multi-language review", async () => {
    const fixture = harness.createSmallMultiLanguageRepoFixture();
    const session = await harness.launchHunk({
      args: ["diff", "--theme", "github-dark-default", "--mode", "unified"],
      cwd: fixture.dir,
      cols: 120,
      rows: 24,
    });

    try {
      await session.waitForText(fixture.firstPaintText, { timeout: 15_000 });
      // Highlighting starts from an effect after the first paint; let it begin before the key.
      await new Promise((resolve) => setTimeout(resolve, 20));
      const atFirstPaint = await timeKeyAnswer(session, "pagedown", fixture.belowFoldText);

      await waitForTypeScriptKeyword(session, "return");

      // The settled answer calibrates the budget; inline compilation held the first 4-15x longer.
      const settled = await timeKeyAnswer(session, "pageup", fixture.firstPaintText);
      expect(atFirstPaint).toBeLessThan(Math.max(60, 4 * settled));
    } finally {
      session.close();
    }
  });

  test("keeps key input responsive while a large added file highlights", async () => {
    const fixture = createHighlightTestFiles(8_000);
    const session = await harness.launchHunk({
      args: [
        "diff",
        "--theme",
        "github-dark-default",
        "--files",
        fixture.before,
        fixture.after,
        "--mode",
        "unified",
      ],
      cwd: fixture.dir,
      cols: 120,
      rows: 24,
    });

    try {
      await session.waitForText(/View\s+Navigate\s+Agent\s+Help/, { timeout: 15_000 });
      const initial = await session.waitForText(/export const workerLine\d+ = \d+;/, {
        timeout: 15_000,
      });
      const lastInitialLineIndex = Math.max(...visibleWorkerLineIndexes(initial));
      expect(lastInitialLineIndex).toBeGreaterThanOrEqual(0);

      // Effects schedule highlighting after the first plain-text paint. Inject input as soon as
      // source rows make that paint observable, then require Hunk to process the navigation.
      // Tuistory's press() waits up to 500ms for idleness, so observe the viewport instead.
      session.sendKey("pagedown");
      await harness.waitForSnapshot(
        session,
        (snapshot) =>
          visibleWorkerLineIndexes(snapshot).some((index) => index > lastInitialLineIndex),
        1_000,
      );

      let colored = "";
      for (let iteration = 0; iteration < 200; iteration += 1) {
        await session.waitIdle({ timeout: 50 });
        colored = await session.text({ immediate: true, only: { foreground: "#ff7b72" } });
        if (colored.includes("export")) {
          break;
        }
      }
      expect(colored).toContain("export");
    } finally {
      session.close();
      rmSync(fixture.dir, { recursive: true, force: true });
    }
  });

  test("keeps code after a hidden Elixir heredoc opener out of the string token state", async () => {
    const fixture = harness.createElixirHeredocRepoFixture();
    const session = await harness.launchHunk({
      args: ["diff", "--theme", "github-dark-default", "--mode", "unified"],
      cwd: fixture.dir,
      cols: 100,
      rows: 24,
    });

    try {
      await session.waitForText(/Line five, edited/, { timeout: 15_000 });

      let keywords = "";
      let comments = "";
      for (let iteration = 0; iteration < 200; iteration += 1) {
        await session.waitIdle({ timeout: 50 });
        keywords = await session.text({ immediate: true, only: { foreground: "#ff7b72" } });
        comments = await session.text({ immediate: true, only: { foreground: "#8b949e" } });
        if (keywords.includes("def") && comments.includes("Line five, edited.")) {
          break;
        }
      }

      expect(keywords).toContain("def");
      expect(comments).toContain("Line five, edited.");
      expect(comments).toContain('"""');
      expect(
        await session.text({ immediate: true, only: { foreground: "#a5d6ff" } }),
      ).not.toContain("def hello");
    } finally {
      session.close();
    }
  });
});

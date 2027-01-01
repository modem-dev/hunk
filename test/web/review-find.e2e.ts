/**
 * Drives the find bar against real sessions: Ctrl/Cmd+F searches every file the page shows,
 * including the ones it has not mounted, and brings each match's line on screen.
 *
 * Covers the count and wrapping, the marks and which one is current, focus (kept in the field
 * while stepping, given back on close), the second Ctrl+F the browser keeps, the shared filter,
 * collapsed and rendered files, a reload, long lines, an ended session, and the bar's
 * accessibility and phone fit.
 */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import AxeBuilder from "@axe-core/playwright";
import type { Page, Request } from "@playwright/test";
import { expect, test } from "./webTest";
import {
  startTestWebReview,
  waitForTestCondition,
  watchTestPageProblems,
  type TestWebReview,
} from "./webTestHarness";

let review: TestWebReview | undefined;
let problems: string[] = [];
let directory: string | undefined;

test.use({ viewport: { width: 1440, height: 900 } });

test.afterEach(async () => {
  // Check the page before stopping (a stopped daemon cuts its event stream), but always stop.
  try {
    expect(problems).toEqual([]);
  } finally {
    await review?.stop();
    review = undefined;
    if (directory) rmSync(directory, { recursive: true, force: true });
    directory = undefined;
  }
});

/** Start one review and open the page in one layout, with every file loaded. */
async function openTestReview(page: Page, input = "--rich", layout = "unified") {
  review = await startTestWebReview(input);
  problems = await watchTestPageProblems(page);
  await page.addInitScript(
    (view) => window.localStorage.setItem("hunk.review.view", view),
    JSON.stringify({ layout, sidebarMode: "flat" }),
  );
  await page.goto(review.url);
  await expect(page.locator('.toolbar [data-state="connected"]')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId("load-progress")).toHaveCount(0, { timeout: 30_000 });
}

/** Write one patch for a test to review. */
function writeTestPatch(lines: readonly string[]) {
  directory = mkdtempSync(join(tmpdir(), "hunk-web-find-"));
  const path = join(directory, "find.patch");
  writeFileSync(path, `${lines.join("\n")}\n`);
  return path;
}

/**
 * Count the page's reads of review content, and return a wait for them to go quiet. Ending a
 * session fails the reads it still owes (a reloaded image's bytes), which is not under test.
 */
function trackTestReads(page: Page) {
  const open = new Set<Request>();
  let changedAt = Date.now();
  const isRead = (request: Request) => new URL(request.url()).pathname.includes("/resources/");
  page.on("request", (request) => {
    if (!isRead(request)) return;
    open.add(request);
    changedAt = Date.now();
  });
  for (const event of ["requestfinished", "requestfailed"] as const) {
    page.on(event as "requestfinished", (request) => {
      if (open.delete(request)) changedAt = Date.now();
    });
  }
  return () =>
    waitForTestCondition("the page's reads to go quiet", async () =>
      open.size === 0 && Date.now() - changedAt > 500 ? true : undefined,
    );
}

/** The stream section of one file. */
function section(page: Page, path: string) {
  return page.locator(`section.file-section[aria-label="${path}"]`);
}

/** Wait until exactly one current mark is drawn, inside the code area of one file. */
async function expectCurrentOnScreen(page: Page, path: string) {
  await waitForTestCondition(`the current match to be on screen in ${path}`, async () => {
    const place = await page.evaluate(() => {
      const marks = document.querySelectorAll<HTMLElement>('.agent-highlight[data-tone="current"]');
      const stream = document.querySelector<HTMLElement>(".review-stream")!;
      if (marks.length !== 1) return undefined;
      const mark = marks[0]!.getBoundingClientRect();
      const view = stream.getBoundingClientRect();
      const file = marks[0]!.closest("section")!;
      const header = file.querySelector(".file-header")!.getBoundingClientRect();
      return {
        path: file.getAttribute("aria-label"),
        visible:
          mark.width > 0 &&
          mark.top >= Math.min(header.bottom, view.bottom) - 1 &&
          mark.bottom <= view.bottom &&
          mark.left >= view.left &&
          mark.right <= view.right,
      };
    });
    return place?.visible && place.path === path ? true : undefined;
  });
}

test("finds a match in a file that is not mounted, counts, and wraps", async ({ page }) => {
  await openTestReview(page);
  await expect(section(page, "src/gen/module-39.ts").locator("diffs-container")).toHaveCount(0);

  await page.keyboard.press("Control+f");
  const bar = page.getByRole("search", { name: "Find in the diff" });
  const input = bar.getByTestId("find-input");
  await expect(input).toBeFocused();
  await page.keyboard.type("module 3");
  const count = bar.getByTestId("find-count");
  await expect(count).toHaveText("1 of 11");
  await expect(count).toHaveAttribute("aria-live", "polite");
  await expectCurrentOnScreen(page, "src/gen/module-03.ts");
  await expect(page.locator("section[data-selected]")).toHaveAttribute(
    "aria-label",
    "src/gen/module-03.ts",
  );

  // Shift+Enter wraps to the last match, Enter back to the first; focus never leaves the field.
  await page.keyboard.press("Shift+Enter");
  await expect(count).toHaveText("11 of 11");
  await expectCurrentOnScreen(page, "src/gen/module-39.ts");
  // The other matches on drawn lines carry the quieter tone.
  expect(await page.locator('.agent-highlight[data-tone="match"]').count()).toBeGreaterThan(0);
  await page.keyboard.press("Enter");
  await expect(count).toHaveText("1 of 11");
  await expectCurrentOnScreen(page, "src/gen/module-03.ts");
  await expect(input).toBeFocused();

  await bar.getByRole("button", { name: "Next match" }).click();
  await expect(count).toHaveText("2 of 11");
  await bar.getByRole("button", { name: "Previous match" }).click();
  await expect(count).toHaveText("1 of 11");

  // Smart case, and a query that matches nothing.
  await input.fill("Module 3");
  await expect(count).toHaveText("No matches");
  await expect(page.locator(".agent-highlight")).toHaveCount(0);
});

test("Escape returns focus and clears the marks; a second Ctrl+F is the browser's", async ({
  page,
}) => {
  await openTestReview(page);
  await page.evaluate(() => {
    const presses: boolean[] = [];
    (window as { __findPresses?: boolean[] }).__findPresses = presses;
    window.addEventListener("keydown", (event) => {
      if (event.key === "f" && event.ctrlKey) {
        queueMicrotask(() => presses.push(event.defaultPrevented));
      }
    });
  });
  const presses = () =>
    page.evaluate(() => (window as { __findPresses?: boolean[] }).__findPresses);
  const bar = page.getByTestId("find-bar");

  await page.getByTestId("refresh").focus();
  await page.keyboard.press("Control+f");
  await expect(page.getByTestId("find-input")).toBeFocused();
  await page.keyboard.type("threshold");
  await expect(page.getByTestId("find-count")).toHaveText("1 of 2");
  await page.keyboard.press("Control+f");
  expect(await presses()).toEqual([true, false]);

  await page.keyboard.press("Escape");
  await expect(bar).toHaveCount(0);
  await expect(page.locator(".agent-highlight")).toHaveCount(0);
  await expect(page.getByTestId("refresh")).toBeFocused();

  // Reopening offers the last query, selected, without moving; from a text field too.
  await page.keyboard.press("/");
  await page.keyboard.press("Control+f");
  await expect(page.getByTestId("find-input")).toHaveValue("threshold");
  await expect(page.getByTestId("find-count")).toHaveText("2 matches");
  await page.keyboard.type("describe");
  await expect(page.getByTestId("find-input")).toHaveValue("describe");
  await page.keyboard.press("Escape");
  await expect(bar).toHaveCount(0);

  // Over a modal dialog the whole text is mounted, so the browser's find is the useful one.
  await page.keyboard.press("Control+k");
  await expect(page.getByTestId("command-palette")).toBeVisible();
  await page.keyboard.press("Control+f");
  expect(await presses()).toEqual([true, false, true, false]);
  await page.keyboard.type("find in the diff");
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("find-input")).toBeFocused();
});

test("searches only the files the filter shows, and opens a collapsed file", async ({ page }) => {
  await openTestReview(page);
  await page.keyboard.press("/");
  await page.keyboard.type("module-3");
  await expect(page.locator("section.file-section")).toHaveCount(10);
  await page.keyboard.press("Control+f");
  await page.keyboard.type("label");
  // One deletion and one addition in each of the ten files.
  await expect(page.getByTestId("find-count")).toHaveText(/ of 20$/);

  // Dropping the filter brings the other thirty files into the same search.
  await page.keyboard.press("Escape");
  await page.keyboard.press("Control+a");
  await page.keyboard.press("Delete");
  await page.keyboard.press("Control+f");
  await expect(page.getByTestId("find-count")).toHaveText("80 matches");

  const first = section(page, "src/app/main.ts");
  await page.locator(".review-stream").evaluate((stream) => stream.scrollTo(0, 0));
  await first.locator(".viewed-toggle input").click();
  await expect(first.locator("diffs-container")).toHaveCount(0);
  await page.getByTestId("find-input").fill("threshold");
  await expectCurrentOnScreen(page, "src/app/main.ts");
});

test("keeps the search over a reload and after the session ends", async ({ page }) => {
  const readsQuiet = trackTestReads(page);
  await openTestReview(page);
  await page.keyboard.press("Control+f");
  await page.keyboard.type("threshold = 25");
  await expect(page.getByTestId("find-count")).toHaveText("No matches");

  await review!.reload();
  await expect(page.getByTestId("find-count")).toHaveText(/^(1 of 1|1 match)$/);
  await page.keyboard.press("Enter");
  await expectCurrentOnScreen(page, "src/app/main.ts");

  await readsQuiet();
  await review!.endSession();
  await expect(page.getByTestId("session-ended")).toBeVisible();
  await page.getByTestId("find-input").fill("module 39");
  await expect(page.getByTestId("find-count")).toHaveText("1 of 1");
  await expectCurrentOnScreen(page, "src/gen/module-39.ts");
});

test("returns rendered Markdown to its diff to show a match", async ({ page }) => {
  await openTestReview(page, "--previews");
  const guide = section(page, "docs/guide.md");
  await guide.scrollIntoViewIfNeeded();
  await guide.getByTestId("markdown-mode-rendered").click();
  await expect(guide.locator("diffs-container")).toHaveCount(0);

  await page.keyboard.press("Control+f");
  await page.keyboard.type("#");
  await expectCurrentOnScreen(page, "docs/guide.md");
});

test("counts an unchanged line once in split view, and scrolls a long line sideways", async ({
  page,
}) => {
  const long = `const far = "${"x".repeat(400)} needle";`;
  const patch = writeTestPatch([
    "diff --git a/wide.ts b/wide.ts",
    "--- a/wide.ts",
    "+++ b/wide.ts",
    "@@ -1,2 +1,2 @@",
    " const shared = 1;",
    "-const near = 1;",
    `+${long}`,
  ]);
  await openTestReview(page, patch, "split");
  await page.keyboard.press("Control+f");
  await page.keyboard.type("shared");
  await expect(page.getByTestId("find-count")).toHaveText("1 of 1");
  // Split view draws an unchanged line in both columns, so its one match is marked in both.
  await expect(page.locator('.agent-highlight[data-tone="current"]')).toHaveCount(2);

  await page.getByTestId("find-input").fill("needle");
  await expect(page.getByTestId("find-count")).toHaveText("1 of 1");
  await expectCurrentOnScreen(page, "wide.ts");
});

test("scrolls down a wrapped line taller than the window to its match", async ({ page }) => {
  const patch = writeTestPatch([
    "diff --git a/bundle.js b/bundle.js",
    "--- a/bundle.js",
    "+++ b/bundle.js",
    "@@ -1,1 +1,1 @@",
    "-const near = 1;",
    `+const start = "${"x ".repeat(6_000)} needle ${"x ".repeat(6_000)} needle";`,
  ]);
  await openTestReview(page, patch, "unified");
  await page.keyboard.press("w");
  await expect(page.locator(".pierre-host[data-wrap]")).toBeVisible();

  await page.keyboard.press("Control+f");
  await page.keyboard.type("needle");
  await expect(page.getByTestId("find-count")).toHaveText("1 of 2");
  await expectCurrentOnScreen(page, "bundle.js");
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("find-count")).toHaveText("2 of 2");
  await expectCurrentOnScreen(page, "bundle.js");
});

test("is accessible, and fits a phone without sideways overflow", async ({ page }) => {
  await openTestReview(page);
  await page.keyboard.press("Control+f");
  await page.keyboard.type("module");
  await expect(page.getByTestId("find-count")).toHaveText("1 of 40");
  const results = await new AxeBuilder({ page })
    .exclude("diffs-container")
    .exclude("file-tree-container")
    .analyze();
  expect(
    results.violations
      .filter((violation) => violation.impact === "serious" || violation.impact === "critical")
      .map((violation) => violation.id),
  ).toEqual([]);

  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByTestId("find-count")).toBeVisible();
  const fit = await page.evaluate(() => {
    const bar = document.querySelector<HTMLElement>(".find-bar")!;
    return {
      page: document.documentElement.scrollWidth - window.innerWidth,
      bar: bar.scrollWidth - bar.clientWidth,
      right: Math.max(
        ...Array.from(bar.querySelectorAll("button"), (b) => b.getBoundingClientRect().right),
      ),
    };
  });
  expect(fit.page).toBeLessThanOrEqual(0);
  expect(fit.bar).toBeLessThanOrEqual(0);
  expect(fit.right).toBeLessThanOrEqual(390);
});

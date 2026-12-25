/**
 * Checks that a note composer opens where the reader is looking and leaves them there.
 *
 * Covers `c` in a hunk far taller than the window writing on a line in view, in both layouts,
 * with typing and Escape leaving the viewport alone; `c` in a short hunk keeping its default
 * line; and a composer opened on the last line in view scrolling itself clear of the edge, then
 * giving the place back when canceled.
 */
import { writeFileSync } from "node:fs";
import type { Page, TestInfo } from "@playwright/test";
import { expect, test } from "./webTest";
import { startTestWebReview, watchTestPageProblems, type TestWebReview } from "./webTestHarness";

let review: TestWebReview | undefined;
let problems: string[] = [];

test.use({ viewport: { width: 1440, height: 900 } });

test.afterEach(async () => {
  try {
    expect(problems).toEqual([]);
  } finally {
    await review?.stop();
    review = undefined;
  }
});

/** Review a patch adding one 300-line file, after a one-line edit to a short one. */
async function openTestTallReview(page: Page, testInfo: TestInfo, layout: "split" | "unified") {
  const added = Array.from({ length: 300 }, (_unused, index) => `+const line${index + 1} = 1;`);
  const patch = testInfo.outputPath("tall.patch");
  writeFileSync(
    patch,
    [
      "diff --git a/short.ts b/short.ts",
      "--- a/short.ts",
      "+++ b/short.ts",
      "@@ -1,3 +1,3 @@",
      " const a = 1;",
      "-const b = 2;",
      "+const b = 3;",
      " const c = 4;",
      "diff --git a/tall.ts b/tall.ts",
      "new file mode 100644",
      "--- /dev/null",
      "+++ b/tall.ts",
      "@@ -0,0 +1,300 @@",
      ...added,
      "",
    ].join("\n"),
  );
  review = await startTestWebReview(patch);
  problems = await watchTestPageProblems(page);
  await page.addInitScript(
    (view) => window.localStorage.setItem("hunk.review.view", view),
    JSON.stringify({ layout, sidebarMode: "flat" }),
  );
  await page.goto(review.url);
  await expect(page.locator('.toolbar [data-state="connected"]')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId("load-progress")).toHaveCount(0, { timeout: 30_000 });
  // Paging keys pressed before the files are drawn have nothing to scroll.
  await expect(page.getByTestId("selected-hunk")).toBeVisible({ timeout: 15_000 });
}

/** The stream's scroll offset, once it has stopped moving. */
async function settledScrollTop(page: Page) {
  const read = () => page.getByTestId("review-stream").evaluate((element) => element.scrollTop);
  let last = await read();
  await expect
    .poll(async () => {
      const previous = last;
      await page.waitForTimeout(250);
      last = await read();
      return last === previous;
    })
    .toBe(true);
  return last;
}

/** Whether the whole composer shows between the sticky file header and the stream's end. */
function composerInView(page: Page) {
  return page.evaluate(() => {
    const stream = document.querySelector(".review-stream")!.getBoundingClientRect();
    const composer = document.querySelector(".note-composer")!.getBoundingClientRect();
    return composer.top >= stream.top + 34 && composer.bottom <= stream.bottom;
  });
}

/** The number cell of the last line wholly in view, whose composer opens below the window. */
function lastTestLineInView(page: Page) {
  return page.evaluate(() => {
    const bottom = document.querySelector(".review-stream")!.getBoundingClientRect().bottom;
    const section = document.querySelector('section[aria-label="tall.ts"]')!;
    const root = section.querySelector("diffs-container")!.shadowRoot!;
    const numbers = Array.from(root.querySelectorAll("[data-column-number]"));
    const last = numbers.filter((cell) => cell.getBoundingClientRect().bottom <= bottom).at(-1)!;
    const box = last.getBoundingClientRect();
    return { x: box.left + box.width / 2, y: box.top + box.height / 2 };
  });
}

for (const layout of ["unified", "split"] as const) {
  test(`opens \`c\` on a line in view of a tall hunk (${layout})`, async ({ page }, testInfo) => {
    await openTestTallReview(page, testInfo, layout);
    for (let press = 0; press < 4; press += 1) await page.keyboard.press("f");
    const before = await settledScrollTop(page);
    expect(before).toBeGreaterThan(1_000);

    await page.keyboard.press("c");
    const composer = page.locator(".note-composer");
    await expect(composer.locator("textarea")).toBeFocused();
    expect(await composerInView(page)).toBe(true);
    const line = Number(/line (\d+)/.exec((await composer.getAttribute("aria-label")) ?? "")?.[1]);
    expect(line).toBeGreaterThan(40);

    await page.keyboard.type("x");
    expect(Math.abs((await settledScrollTop(page)) - before)).toBeLessThanOrEqual(1);
    await page.keyboard.press("Backspace");
    await page.keyboard.press("Escape");
    await expect(composer).toHaveCount(0);
    expect(Math.abs((await settledScrollTop(page)) - before)).toBeLessThanOrEqual(1);
  });
}

test("keeps the default line of a hunk in view", async ({ page }, testInfo) => {
  await openTestTallReview(page, testInfo, "unified");
  await page.locator(".flat-file", { hasText: "short.ts" }).click();
  await page.keyboard.press("c");
  await expect(page.getByRole("form", { name: "New note at line 2" })).toBeVisible();
});

test("scrolls a composer clear of the edge and gives the place back on cancel", async ({
  page,
}, testInfo) => {
  await openTestTallReview(page, testInfo, "unified");
  for (let press = 0; press < 3; press += 1) await page.keyboard.press("f");
  const before = await settledScrollTop(page);
  const { x, y } = await lastTestLineInView(page);
  await page.mouse.click(x, y);

  const composer = page.locator(".note-composer");
  await expect(composer.locator("textarea")).toBeFocused();
  await expect.poll(() => composerInView(page)).toBe(true);
  expect(await settledScrollTop(page)).toBeGreaterThan(before);

  await page.keyboard.press("Escape");
  await expect(composer).toHaveCount(0);
  expect(Math.abs((await settledScrollTop(page)) - before)).toBeLessThanOrEqual(1);
});

// Intent: a save ends a composer too, so canceling a second edit of the same note leaves the
// reader where they are, not where the saved edit was opened.
test("does not return to a saved edit's place", async ({ page }, testInfo) => {
  await openTestTallReview(page, testInfo, "unified");
  for (let press = 0; press < 3; press += 1) await page.keyboard.press("f");
  await settledScrollTop(page);
  const { x, y } = await lastTestLineInView(page);
  await page.mouse.click(x, y);
  const composer = page.locator(".note-composer");
  const text = composer.locator("textarea");
  await text.fill("Saved.");
  await page.keyboard.press("ControlOrMeta+Enter");
  await expect(composer).toHaveCount(0);

  const card = page.locator(".note-card", { hasText: "Saved" });
  const edit = card.getByRole("button", { name: /^Edit/ });
  await edit.click();
  await text.fill("Saved again.");
  const opened = await settledScrollTop(page);
  await page.keyboard.press("ControlOrMeta+Enter");
  await expect(composer).toHaveCount(0);

  await edit.click();
  await expect(text).toBeFocused();
  // Nothing had to scroll this time, so there is nothing to give back.
  expect(await settledScrollTop(page)).toBe(opened);
  await text.fill("");
  await page.keyboard.press("Escape");
  await expect(composer).toHaveCount(0);
  expect(await settledScrollTop(page)).toBe(opened);
});

test("gives the place back after the same line is picked twice", async ({ page }, testInfo) => {
  await openTestTallReview(page, testInfo, "unified");
  for (let press = 0; press < 3; press += 1) await page.keyboard.press("f");
  const before = await settledScrollTop(page);
  const { x, y } = await lastTestLineInView(page);
  await page.mouse.click(x, y);
  const composer = page.locator(".note-composer");
  await expect(composer.locator("textarea")).toBeFocused();
  const scrolled = (await settledScrollTop(page)) - before;
  expect(scrolled).toBeGreaterThan(0);

  // The line moved up by as much as the stream scrolled.
  await page.mouse.click(x, y - scrolled);
  await expect(composer).toHaveCount(1);
  await composer.locator("textarea").focus();
  await page.keyboard.press("Escape");
  await expect(composer).toHaveCount(0);
  expect(Math.abs((await settledScrollTop(page)) - before)).toBeLessThanOrEqual(1);
});

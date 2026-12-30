/**
 * Checks what the review page still says when color cannot: changed lines carry `+` and `-` in
 * both layouts without changing what is copied or where rows fall, and every on, selected, and
 * connected state stays visible under forced colors (Windows High Contrast).
 */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Locator, Page } from "@playwright/test";
import { expect, test } from "./webTest";
import {
  openTestViewMenu,
  startTestWebReview,
  watchTestPageProblems,
  type TestWebReview,
} from "./webTestHarness";

/** One changed line among context, then a last line that loses and gains its newline. */
const SIGNS_PATCH = `diff --git a/signs.ts b/signs.ts
--- a/signs.ts
+++ b/signs.ts
@@ -1,4 +1,4 @@
 const before = 1;
-const total = 10;
+const total = 20;
 const after = 2;
-const last = 3;
\\ No newline at end of file
+const last = 4;
\\ No newline at end of file
`;

/** The height one row is reserved at (\`--diffs-line-height\`). */
const ROW_HEIGHT_PX = 20;

let review: TestWebReview | undefined;
let problems: string[] = [];
let patchDir = "";

test.use({ viewport: { width: 1280, height: 800 } });

test.beforeEach(async ({ page }) => {
  patchDir = mkdtempSync(join(tmpdir(), "hunk-contrast-"));
  const patch = join(patchDir, "signs.patch");
  writeFileSync(patch, SIGNS_PATCH);
  review = await startTestWebReview(patch);
  problems = await watchTestPageProblems(page);
});

test.afterEach(async () => {
  try {
    expect(problems).toEqual([]);
  } finally {
    await review?.stop();
    review = undefined;
    rmSync(patchDir, { recursive: true, force: true });
  }
});

/** Open the review in one layout and wait for its rows. */
async function openTestReview(page: Page, layout: "split" | "unified") {
  await page.goto(review!.url);
  await expect(page.locator('.toolbar [data-state="connected"]')).toBeVisible({ timeout: 30_000 });
  await page.getByTestId(`layout-${layout}`).click();
  await expect(page.locator("diffs-container [data-line]").first()).toBeVisible();
}

/** The sign and text of every drawn code row, column by column. */
function drawnRows(page: Page) {
  return page.evaluate(() => {
    const root = document.querySelector("diffs-container")!.shadowRoot!;
    return Array.from(root.querySelectorAll("[data-line], [data-no-newline]"), (row) => {
      const content = getComputedStyle(row, "::before").content;
      const sign = content === "none" || content === "normal" ? " " : content.replaceAll('"', "");
      return `${sign}${row.textContent?.trimEnd()}`;
    });
  });
}

/** One computed style property of a locator's element or pseudo-element. */
function styleOf(locator: Locator, property: string, pseudo?: string) {
  return locator.evaluate(
    (element, [name, part]) => getComputedStyle(element, part || null).getPropertyValue(name!),
    [property, pseudo ?? ""],
  );
}

// Intent: a reader who cannot tell the tints apart still reads which lines were added and
// removed, in either layout, as the terminal's gutter shows; the "no newline" row is not a change.
test("marks changed lines with signs in both layouts", async ({ page }) => {
  await openTestReview(page, "unified");
  await expect
    .poll(() => drawnRows(page))
    .toEqual([
      " const before = 1;",
      "-const total = 10;",
      "+const total = 20;",
      " const after = 2;",
      "-const last = 3;",
      " No newline at end of file",
      "+const last = 4;",
      " No newline at end of file",
    ]);

  await page.getByTestId("layout-split").click();
  await expect
    .poll(() => drawnRows(page))
    .toEqual([
      " const before = 1;",
      "-const total = 10;",
      " const after = 2;",
      "-const last = 3;",
      " No newline at end of file",
      " const before = 1;",
      "+const total = 20;",
      " const after = 2;",
      "+const last = 4;",
      " No newline at end of file",
    ]);
});

// Intent: signs are drawn, not written: copied code pastes clean, and every row keeps the
// height the stream reserves for it, wrapped or not.
test("keeps signs out of copied code and out of row heights", async ({ page }) => {
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  await openTestReview(page, "unified");
  const rows = page.locator("diffs-container [data-line]");
  const first = (await rows.nth(0).boundingBox())!;
  const last = (await rows.nth(3).boundingBox())!;
  // Just right of the sign's column, where the hovered line's gutter button does not reach.
  await page.mouse.move(first.x + 12, first.y + 10);
  await page.mouse.down();
  await page.mouse.move(last.x + 300, last.y + 10, { steps: 8 });
  await page.mouse.up();
  await page.keyboard.press("ControlOrMeta+c");
  const copied = await page.evaluate(() => navigator.clipboard.readText());
  expect(copied.split(/\r?\n/).filter(Boolean)).toEqual([
    "const before = 1;",
    "const total = 10;",
    "const total = 20;",
    "const after = 2;",
  ]);

  const heights = () =>
    rows.evaluateAll((elements) => [
      ...new Set(elements.map((element) => element.getBoundingClientRect().height)),
    ]);
  expect(await heights()).toEqual([ROW_HEIGHT_PX]);
  await page.keyboard.press("Escape");
  await page.keyboard.press("w");
  await expect(page.locator(".pierre-host[data-wrap]")).toBeVisible();
  await expect.poll(heights).toEqual([ROW_HEIGHT_PX]);
});

// Intent: forced colors drop backgrounds and shadows, and nothing the page says rests on them:
// switches, the chosen layout and sidebar, the connection, the selected hunk, and changed words.
test("keeps every state visible under forced colors", async ({ page }) => {
  await page.emulateMedia({ forcedColors: "active" });
  await openTestReview(page, "split");
  const canvas = await styleOf(page.locator("body"), "background-color");

  for (const group of [".toolbar-layout", ".sidebar-mode"]) {
    const checked = page.locator(`${group} [role="radio"][aria-checked="true"]`);
    const unchecked = page.locator(`${group} [role="radio"][aria-checked="false"]`).first();
    await expect
      .poll(() => styleOf(checked, "background-color"))
      .not.toBe(await styleOf(unchecked, "background-color"));
  }
  for (const mark of ['.toolbar [data-state="connected"]', ".hunk-rail"]) {
    expect(await styleOf(page.locator(mark).first(), "background-color")).not.toBe(canvas);
  }

  // Pointing at a pressed button does not make it look off.
  const pressed = page.getByTestId("toggle-sidebar");
  const pressedColor = await styleOf(pressed, "background-color");
  expect(pressedColor).not.toBe(canvas);
  await pressed.hover();
  expect(await styleOf(pressed, "background-color")).toBe(pressedColor);

  // The tree draws its selected row inside its own shadow root.
  await page.locator(".sidebar-mode").getByRole("radio", { name: /tree/i }).click();
  const selectedRow = page.locator('[data-type="item"][data-item-selected="true"]');
  expect(await styleOf(selectedRow, "background-color", "::after")).toBe(pressedColor);

  await openTestViewMenu(page);
  const on = page.locator('.menu-row[aria-checked="true"] .menu-switch').first();
  const off = page.locator('.menu-row[aria-checked="false"] .menu-switch').first();
  expect(await styleOf(on, "background-color")).not.toBe(await styleOf(off, "background-color"));
  expect(await styleOf(on, "left", "::after")).not.toBe(await styleOf(off, "left", "::after"));
  for (const control of [on, off]) {
    // The knob stands out from its own track.
    expect(await styleOf(control, "background-color", "::after")).not.toBe(
      await styleOf(control, "background-color"),
    );
  }
  await page.keyboard.press("Escape");

  expect(await drawnRows(page)).toContain("+const total = 20;");
  const word = page.locator("diffs-container [data-diff-span]").first();
  expect(await styleOf(word, "text-decoration-line")).toBe("underline");
});

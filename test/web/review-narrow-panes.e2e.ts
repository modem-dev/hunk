/**
 * Drives the files sidebar and the side panel in windows too narrow to dock them.
 *
 * They cover the stream one at a time, never on load, and leave it at full width. Choosing a file
 * or a note, Escape, and the scrim close them with focus somewhere useful; nothing about it is
 * stored, and widening the window brings back the docked panes this browser last chose. On a touch
 * screen, Copy path shows without hover and a tapped line's composer keeps the focus.
 */
import AxeBuilder from "@axe-core/playwright";
import type { Page } from "@playwright/test";
import { expect, test } from "./webTest";
import { startTestWebReview, watchTestPageProblems, type TestWebReview } from "./webTestHarness";

let review: TestWebReview | undefined;
let problems: string[] = [];

test.use({ viewport: { width: 390, height: 844 } });

test.afterEach(async () => {
  // Check the page before stopping (a stopped daemon cuts its event stream), but always stop.
  try {
    expect(problems).toEqual([]);
  } finally {
    await review?.stop();
    review = undefined;
  }
});

/** Open the rich review in a browser that keeps both panes open when docked. */
async function openTestReview(page: Page) {
  review = await startTestWebReview("--rich", {
    args: ["--agent-notes"],
    context: {
      "src/app/main.ts": { annotations: [{ newRange: [13, 13], summary: "Threshold raised." }] },
    },
  });
  problems = await watchTestPageProblems(page);
  await page.addInitScript(() => {
    if (window.localStorage.getItem("hunk.review.view") !== null) return;
    window.localStorage.setItem("hunk.review.view", '{"sidebarMode":"flat","sidebarOpen":true}');
    window.localStorage.setItem("hunk.review.panel", '{"open":true,"tab":"notes"}');
  });
  await page.goto(review.url);
  await expect(page.locator('.toolbar [data-state="connected"]')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId("load-progress")).toHaveCount(0, { timeout: 30_000 });
}

/** What this browser stored about its panes. */
const storedPanes = (page: Page) =>
  page.evaluate(() => ({
    sidebar: JSON.parse(localStorage.getItem("hunk.review.view")!).sidebarOpen,
    panel: JSON.parse(localStorage.getItem("hunk.review.panel")!).open,
  }));

const sidebar = (page: Page) => page.locator("#files-sidebar");

for (const width of [390, 320]) {
  test(`panes cover the stream one at a time at ${width}px, and choosing closes them`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 844 });
    await openTestReview(page);
    const panel = page.getByTestId("side-panel");
    const stream = page.locator(".review-stream");
    await expect(sidebar(page)).toHaveCount(0);
    await expect(panel).toHaveCount(0);
    expect((await stream.boundingBox())!.width).toBe(width);

    await page.getByTestId("toggle-sidebar").click();
    await expect(sidebar(page)).toBeFocused();
    expect((await stream.boundingBox())!.width).toBe(width);
    // Enough scrim stays beside the pane to tap.
    expect((await sidebar(page).boundingBox())!.width).toBeLessThanOrEqual(width - 48);
    await expect(page.locator(".review-column")).toHaveAttribute("inert", "");
    // Tab walks the pane, then the chrome around it, and never the covered code.
    for (let press = 0; press < 12; press += 1) {
      await page.keyboard.press("Shift+Tab");
      expect(
        await page.evaluate(() => document.activeElement?.closest(".review-column") === null),
      ).toBe(true);
    }

    const audit = await new AxeBuilder({ page }).exclude("diffs-container").analyze();
    const serious = audit.violations.filter(({ impact }) =>
      ["serious", "critical"].includes(impact ?? ""),
    );
    expect(serious.map(({ id }) => id)).toEqual([]);

    await sidebar(page)
      .getByRole("button", { name: /renamed-new\.ts/ })
      .first()
      .click();
    await expect(sidebar(page)).toHaveCount(0);
    await expect(stream).toBeFocused();
    await expect(page.locator('section[aria-label*="renamed-new.ts"]')).toBeInViewport();

    // The panel replaces the sidebar rather than joining it.
    await page.getByTestId("toggle-sidebar").click();
    await page.getByTestId("toggle-side-panel").click();
    await expect(sidebar(page)).toHaveCount(0);
    await expect(panel).toBeFocused();
    await panel.getByTestId("notes-row").filter({ hasText: "Threshold raised." }).click();
    await expect(panel).toHaveCount(0);
    await expect(stream).toBeFocused();
    await expect(page.locator(".note-card", { hasText: "Threshold raised." })).toBeInViewport();

    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
    expect(await storedPanes(page)).toEqual({ sidebar: true, panel: true });
  });
}

test("Escape, the scrim, and review keys close a pane with focus where it belongs", async ({
  page,
}) => {
  await openTestReview(page);
  const stream = page.locator(".review-stream");
  const toggle = page.getByTestId("toggle-sidebar");

  await toggle.click();
  await expect(sidebar(page)).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(sidebar(page)).toHaveCount(0);
  await expect(toggle).toBeFocused();

  await toggle.click();
  await page.getByTestId("pane-scrim").click({ position: { x: 385, y: 400 } });
  await expect(sidebar(page)).toHaveCount(0);
  await expect(toggle).toBeFocused();

  // The skip link uncovers the review it goes to.
  await toggle.click();
  await page.locator(".skip-link").focus();
  await page.keyboard.press("Enter");
  await expect(sidebar(page)).toHaveCount(0);
  await expect(stream).toBeFocused();

  // Opened by key from the stream, Escape goes back there.
  await stream.focus();
  await page.keyboard.press("s");
  await expect(sidebar(page)).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(stream).toBeFocused();

  // A search in the panel is cleared before Escape closes the panel.
  await page.keyboard.press("N");
  const search = page.getByRole("searchbox", { name: "Search notes" });
  await search.fill("nothing");
  await page.keyboard.press("Escape");
  await expect(search).toHaveValue("");
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("side-panel")).toHaveCount(0);

  // Firefox does not clear a search on Escape; there the press closes the panel instead.
  await page.keyboard.press("N");
  await search.fill("nothing");
  await search.evaluate((field: HTMLInputElement) =>
    field.addEventListener("keydown", (event) => {
      if (event.key !== "Escape") return;
      event.stopImmediatePropagation();
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", cancelable: true }));
      event.preventDefault();
    }),
  );
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("side-panel")).toHaveCount(0);

  // Scrolling keys leave a pane up and the hidden stream still; a command on the review shows it.
  await page.keyboard.press("s");
  const top = await stream.evaluate((element) => element.scrollTop);
  await page.keyboard.press("G");
  await expect(sidebar(page)).toBeVisible();
  expect(await stream.evaluate((element) => element.scrollTop)).toBe(top);
  await page.keyboard.press("c");
  await expect(sidebar(page)).toHaveCount(0);
  await expect(page.locator(".note-composer textarea")).toBeFocused();
  await page.keyboard.press("Escape");

  // The filter field is not under the pane, and keeps the focus its key gave it.
  await page.keyboard.press("s");
  await page.keyboard.press("/");
  await expect(sidebar(page)).toHaveCount(0);
  await expect(page.getByTestId("filter-input")).toBeFocused();

  // Escape in the field goes to the review, so a pane covering it closes.
  await toggle.click();
  await page.locator(".filter-field").click();
  await expect(page.getByTestId("filter-input")).toBeFocused();
  await expect(sidebar(page)).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(sidebar(page)).toHaveCount(0);
  await expect(stream).toBeFocused();
});

test("go to file closes an open pane", async ({ page }) => {
  await openTestReview(page);
  await page.getByTestId("toggle-sidebar").click();
  await page.keyboard.press("Control+p");
  await page.keyboard.type("renamed-new");
  await page.keyboard.press("Enter");
  await expect(sidebar(page)).toHaveCount(0);
  await expect(page.locator(".review-stream")).toBeFocused();
});

test("find uncovers the review it searches, by key and from the palette", async ({ page }) => {
  await openTestReview(page);
  const field = page.getByTestId("find-input");

  await page.getByTestId("toggle-sidebar").click();
  await page.keyboard.press("Control+f");
  await expect(sidebar(page)).toHaveCount(0);
  await expect(field).toBeFocused();

  // A pane opened over the bar that is already up gives it back too.
  await page.getByTestId("toggle-sidebar").click();
  await expect(sidebar(page)).toBeFocused();
  await page.keyboard.press("Control+f");
  await expect(sidebar(page)).toHaveCount(0);
  await expect(field).toBeFocused();
  await page.keyboard.type("threshold");
  await expect(page.locator('.agent-highlight[data-tone="current"]')).toBeInViewport();
  await page.keyboard.press("Escape");
  await expect(field).toHaveCount(0);

  await page.getByTestId("toggle-sidebar").click();
  await page.keyboard.press("Control+k");
  await page.keyboard.type("find in");
  await page.keyboard.press("Enter");
  await expect(sidebar(page)).toHaveCount(0);
  await expect(field).toBeFocused();
});

test("crossing the breakpoint restores the docked panes and strands no focus", async ({ page }) => {
  await openTestReview(page);
  const panel = page.getByTestId("side-panel");
  await page.getByTestId("toggle-sidebar").click();
  await page.setViewportSize({ width: 701, height: 844 });
  await expect(sidebar(page)).toBeVisible();
  await expect(panel).toBeVisible();
  await expect(page.getByTestId("pane-scrim")).toHaveCount(0);
  await expect(page.locator(".review-column")).not.toHaveAttribute("inert");
  await expect(page.getByTestId("side-panel-resizer")).toBeVisible();

  await panel.getByRole("searchbox").focus();
  await page.setViewportSize({ width: 700, height: 844 });
  await expect(sidebar(page)).toHaveCount(0);
  await expect(panel).toHaveCount(0);
  await expect(page.locator(".review-stream")).toBeFocused();
  expect(await storedPanes(page)).toEqual({ sidebar: true, panel: true });
});

test.describe("on a touch screen", () => {
  test.use({ hasTouch: true, isMobile: true });

  test("Copy path shows without hover", async ({ page }) => {
    await openTestReview(page);
    await expect(page.locator(".file-copy-path").first()).toHaveCSS("opacity", "1");
  });

  // Intent: the keyboard comes up for the note that was just opened, without a second tap.
  test("tapping a line number opens a composer with focus", async ({ page }) => {
    await openTestReview(page);
    await page.locator('diffs-container [data-column-number="14"]').first().tap();
    const field = page.locator(".note-composer textarea");
    await expect(field).toBeFocused();
    // The tap's own mouse events have all arrived by now.
    await page.waitForTimeout(300);
    await expect(field).toBeFocused();
  });
});

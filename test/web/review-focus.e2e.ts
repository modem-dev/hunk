/**
 * Uses the review page as a keyboard or screen-reader user does.
 *
 * Covers the skip link, the page's headings and landmarks, the sidebar's keyboard resizer, what
 * the live region says about navigation and notes, and where focus goes when the control that
 * held it is removed: composers, deleted notes, the sidebar, the side panel, the filter, and
 * Refresh.
 */
import type { Page } from "@playwright/test";
import { expect, test } from "./webTest";
import { startTestWebReview, watchTestPageProblems, type TestWebReview } from "./webTestHarness";

let review: TestWebReview | undefined;
let problems: string[] = [];

test.use({ viewport: { width: 1440, height: 900 } });

test.beforeEach(async ({ page }) => {
  review = await startTestWebReview("--rich");
  problems = await watchTestPageProblems(page);
  // Runs on every load, so a reload keeps what the test itself changed.
  await page.addInitScript(() => {
    if (window.localStorage.getItem("hunk.review.view")) return;
    window.localStorage.setItem("hunk.review.view", '{"layout":"unified","sidebarMode":"flat"}');
  });
  await page.goto(review.url);
  await expect(page.locator('.toolbar [data-state="connected"]')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId("load-progress")).toHaveCount(0, { timeout: 30_000 });
  await expect(page.getByTestId("selected-hunk")).toBeVisible({ timeout: 15_000 });
});

test.afterEach(async () => {
  // Check the page before stopping (a stopped daemon cuts its event stream), but always stop.
  try {
    expect(problems).toEqual([]);
  } finally {
    await review?.stop();
    review = undefined;
  }
});

/** The scrolling review stream, where the page's review keys work. */
function stream(page: Page) {
  return page.locator(".review-stream");
}

/** The hidden region screen readers hear. */
function announcements(page: Page) {
  return page.getByTestId("announcements");
}

/** Write and save one note on the selected hunk with the keyboard. */
async function saveTestNote(page: Page, body: string) {
  await stream(page).focus();
  await page.keyboard.press("c");
  await page.locator(".note-composer textarea").fill(body);
  await page.keyboard.press("Control+Enter");
  await expect(page.locator(".note-composer")).toHaveCount(0);
}

test("skips to the review and names the page's structure", async ({ page }) => {
  const address = page.url();
  await page.keyboard.press("Tab");
  const skip = page.getByRole("link", { name: "Skip to review" });
  await expect(skip).toBeFocused();
  await expect(skip).toBeInViewport();
  await page.keyboard.press("Enter");
  await expect(stream(page)).toBeFocused();
  expect(page.url()).toBe(address);

  const main = page.getByRole("main");
  await expect(main.locator(".review-stream")).toHaveCount(1);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("review-repo staged changes");
  const file = main.locator("section[data-file-key]").first();
  await expect(file.getByRole("heading", { level: 2 })).toHaveText("src/app/main.ts");
  await expect(file.getByRole("img", { name: "Modified" })).toHaveText("M");
});

test("resizes the sidebar from the keyboard and remembers it", async ({ page }) => {
  const edge = page.getByRole("separator", { name: "Resize files sidebar" });
  const width = () => page.locator(".sidebar").evaluate((element) => element.clientWidth);
  const before = await width();
  await expect(edge).toHaveAttribute("aria-valuenow", "300");
  await edge.focus();
  await page.keyboard.press("ArrowRight");
  await expect(edge).toHaveAttribute("aria-valuenow", "316");
  await expect.poll(width).toBe(before + 16);
  await page.keyboard.press("Home");
  await expect(edge).toHaveAttribute("aria-valuenow", "180");
  await page.keyboard.press("End");
  await expect(edge).toHaveAttribute("aria-valuenow", "640");

  await page.reload();
  await expect(edge).toHaveAttribute("aria-valuenow", "640");
});

// Intent: a held key speaks once, where it stopped, and scrolling, which also moves the
// selection, stays silent.
test("announces where navigation lands without chattering", async ({ page }) => {
  await page.evaluate(() => {
    const region = document.querySelector('[data-testid="announcements"]')!;
    const heard: string[] = [];
    (window as unknown as { heard: string[] }).heard = heard;
    new MutationObserver(() => heard.push(region.textContent ?? "")).observe(region, {
      childList: true,
      subtree: true,
    });
  });
  const heard = () => page.evaluate(() => (window as unknown as { heard: string[] }).heard);

  await stream(page).focus();
  await page.keyboard.press("]");
  await expect(announcements(page)).toHaveText("src/app/main.ts, hunk 2 of 2");

  for (let press = 0; press < 5; press += 1) await page.keyboard.down("]");
  await page.keyboard.up("]");
  await expect(announcements(page)).not.toHaveText("src/app/main.ts, hunk 2 of 2");
  expect(await heard()).toHaveLength(2);
  const place = await announcements(page).textContent();
  expect(place).toContain(await page.locator("section[data-selected]").getAttribute("aria-label"));

  await stream(page).hover();
  await page.mouse.wheel(0, 3_000);
  await expect(page.locator("section[data-selected]")).not.toHaveAttribute(
    "aria-label",
    place!.split(", hunk")[0]!,
  );
  // Longer than the pause navigation waits for, so a late announcement would have arrived.
  await page.waitForTimeout(800);
  expect(await heard()).toHaveLength(2);
});

test("returns focus and speaks as notes are cancelled, saved, edited, and deleted", async ({
  page,
}) => {
  await stream(page).focus();
  await page.keyboard.press("c");
  await expect(page.locator(".note-composer textarea")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(page.locator(".note-composer")).toHaveCount(0);
  await expect(stream(page)).toBeFocused();

  await saveTestNote(page, "First words.");
  const card = page.locator("article.note-card", { hasText: "First words." });
  await expect(announcements(page)).toHaveText("Note saved");
  await expect(card).toBeFocused();

  await card.getByRole("button", { name: /^Edit/ }).click();
  await expect(page.locator(".note-composer textarea")).toBeFocused();
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Discard", exact: true }).click();
  await expect(page.locator(".note-composer")).toHaveCount(0);
  await expect(card).toBeFocused();

  // The reader who is somewhere else when the note goes keeps their place.
  await card.getByRole("button", { name: /^Delete/ }).focus();
  await page.keyboard.press("Enter");
  await expect(card).toHaveCount(0);
  await expect(announcements(page)).toHaveText("Note deleted");
  await expect(stream(page)).toBeFocused();
});

// Intent: focus and the active note move together, so `D` right after a save deletes that note and
// not the one that was active before it.
test("points the note keys at the note just saved", async ({ page }) => {
  await saveTestNote(page, "Older note.");
  const older = page.locator("article.note-card", { hasText: "Older note." });
  await expect(older).toBeFocused();
  await saveTestNote(page, "Newer note.");
  const newer = page.locator("article.note-card", { hasText: "Newer note." });
  await expect(newer).toBeFocused();

  await page.keyboard.press("D");
  await expect(newer).toHaveCount(0);
  await expect(older).toHaveCount(1);
});

test("scrolling a focused note out of view returns selection to the viewport", async ({ page }) => {
  await saveTestNote(page, "Note before scrolling.");
  const card = page.locator("article.note-card", { hasText: "Note before scrolling." });
  await expect(card).toBeFocused();
  await expect(card).toHaveAttribute("data-active", "");

  await stream(page).hover();
  await page.mouse.wheel(0, 2_400);
  await expect(page.locator("section[data-selected] .file-path")).toContainText("src/gen/");
  await expect(page.locator("article.note-card[data-active]")).toHaveCount(0);
});

test("keeps focus in the composer when the session refuses a save", async ({ page }) => {
  await stream(page).focus();
  await page.keyboard.press("c");
  const text = page.locator(".note-composer textarea");
  await text.fill("Kept.");
  await page.route("**/actions", (route) => route.abort());
  await page.keyboard.press("Control+Enter");
  await expect(page.locator(".note-composer [role=alert]")).toBeVisible();
  await expect(text).toBeFocused();
  problems = problems.filter((problem) => !problem.includes("ERR_FAILED"));
});

test("returns focus from the panes, the filter, and Refresh", async ({ page }) => {
  await page.locator(".flat-file").first().focus();
  await page.keyboard.press("s");
  await expect(page.locator(".sidebar")).toHaveCount(0);
  await expect(page.getByTestId("toggle-sidebar")).toBeFocused();
  await page.keyboard.press("s");
  await page.getByTestId("sidebar-resizer").focus();
  await page.keyboard.press("s");
  await expect(page.getByTestId("toggle-sidebar")).toBeFocused();

  await page.keyboard.press("O");
  await page.getByRole("button", { name: "Close side panel" }).focus();
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("side-panel")).toHaveCount(0);
  await expect(page.getByTestId("toggle-side-panel")).toBeFocused();

  // Closing a pane from elsewhere leaves focus alone.
  await page.keyboard.press("O");
  await expect(page.getByTestId("side-panel")).toBeVisible();
  await stream(page).focus();
  await page.keyboard.press("p");
  await expect(page.getByTestId("side-panel")).toHaveCount(0);
  await expect(stream(page)).toBeFocused();

  await page.keyboard.press("/");
  await expect(page.getByTestId("filter-input")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(stream(page)).toBeFocused();

  const refresh = page.getByTestId("refresh");
  await refresh.focus();
  const answered = page.waitForResponse((response) => response.url().endsWith("/refresh"));
  await page.keyboard.press("Enter");
  await answered;
  await expect(refresh).toHaveAttribute("aria-busy", "false");
  await expect(refresh).toBeFocused();
});

/**
 * Covers the header above the summary strip that says what a review is of: a commit's title,
 * author, age, and copyable revision; a comparison's refs and commits; its absence when the
 * review describes nothing; and its fit on a phone. `review-github.e2e.ts` covers a pull
 * request's header.
 */
import AxeBuilder from "@axe-core/playwright";
import type { Page } from "@playwright/test";
import { expect, test } from "./webTest";
import { HISTORY_REVIEW_COMMITS } from "./fixtures/history-review";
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

const newestCommit = HISTORY_REVIEW_COMMITS.at(-1)!;

/** Start one scenario and open its page once every file has loaded. */
async function openTestReview(page: Page, input: string) {
  review = await startTestWebReview(input);
  problems = await watchTestPageProblems(page);
  await page.goto(review.url);
  await expect(page.locator('.toolbar [data-state="connected"]')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId("load-progress")).toHaveCount(0, { timeout: 30_000 });
  return page.getByRole("region", { name: "About this review" });
}

/** Whether the page or the header scrolls sideways at the current width. */
async function overflowsSideways(page: Page) {
  return page.evaluate(() => {
    const header = document.querySelector(".review-info")!;
    return (
      document.documentElement.scrollWidth > window.innerWidth ||
      header.scrollWidth > header.clientWidth
    );
  });
}

test("shows a commit, copies its revision, and follows a reload to another review", async ({
  context,
  page,
}) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  const header = await openTestReview(page, "--history=show");
  await expect(header.getByRole("heading", { name: newestCommit.title })).toBeVisible();
  await expect(header).toContainText("ada.lovelace");
  await expect(header.locator("time")).toHaveText("8 hours ago");

  await header.getByRole("button", { name: /Copy revision/ }).click();
  await expect(header.getByRole("button", { name: /Copied/ })).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toMatch(/^[0-9a-f]{40}$/);
  const axe = await new AxeBuilder({ page }).include(".review-info").analyze();
  expect(axe.violations.map((violation) => violation.id)).toEqual([]);

  await review!.hunk(["session", "reload", review!.sessionId, "--", "show", "HEAD~1"]);
  await expect(header.getByRole("heading")).toHaveText(HISTORY_REVIEW_COMMITS[1].title);
  // A working tree describes nothing, so the header and its room go.
  await review!.hunk(["session", "reload", review!.sessionId, "--", "diff"]);
  await expect(header).toHaveCount(0);
});

test("keeps a comparison's commits behind a button, and fits a phone", async ({ page }) => {
  const header = await openTestReview(page, "--history=compare");
  await expect(header.getByRole("heading", { name: "3 commits" })).toBeVisible();
  await expect(header.locator(".review-info-refs code")).toHaveText([/^\w{8}$/, /^\w{8}$/]);
  await expect(header.getByRole("list")).toHaveCount(0);

  await header.getByRole("button", { name: "Show commits" }).press("Enter");
  const commits = header.getByRole("list", { name: "Commits, newest first" });
  await expect(commits.locator(".review-info-commit-title")).toHaveText(
    [...HISTORY_REVIEW_COMMITS].reverse().map((commit) => commit.title),
  );
  const axe = await new AxeBuilder({ page }).include(".review-info").analyze();
  expect(axe.violations.map((violation) => violation.id)).toEqual([]);

  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 844 });
    await expect(commits).toBeVisible();
    expect({ width, overflows: await overflowsSideways(page) }).toEqual({
      width,
      overflows: false,
    });
  }
  await header.getByRole("button", { name: "Hide commits" }).click();
  await expect(commits).toHaveCount(0);
});

test("gives up no room when the review describes nothing", async ({ page }) => {
  const header = await openTestReview(page, "--rich");
  await expect(page.getByTestId("summary-strip")).toBeVisible();
  await expect(header).toHaveCount(0);
});

/**
 * Opens one complete file as `hunk open <file> --web` does: every line is shown without a change
 * count, and an agent can annotate a line that no diff would contain.
 */
import { expect, test } from "@playwright/test";
import {
  startTestWebReview,
  waitForTestCondition,
  watchTestPageProblems,
  type TestWebReview,
} from "./webTestHarness";

let review: TestWebReview | undefined;

test.afterEach(async () => {
  await review?.stop();
  review = undefined;
});

test("starts at the line the command names", async ({ page }) => {
  review = await startTestWebReview("--open=packages/hunk/src/app/cli.ts", {
    args: ["--line", "2000"],
  });
  expect(review.url).toContain("&at=");
  await page.goto(review.url);

  // The line sits far below the first screen, so it is only drawn there once the page went to it.
  const line = page.locator("section[data-file-key] diffs-container [data-line='2000']").first();
  await expect(line).toBeInViewport({ timeout: 30_000 });
});

test("shows a complete file and takes notes on its lines", async ({ page }) => {
  review = await startTestWebReview("--open=test/web/globalSetup.ts", { args: [] });
  const problems = await watchTestPageProblems(page);
  await page.goto(review.url);

  await expect(page.locator("section[data-file-key] .file-path").first()).toHaveText(
    "test/web/globalSetup.ts",
  );
  await waitForTestCondition("the file's first and last lines", () =>
    page.evaluate(() => {
      const root = document.querySelector("section[data-file-key] diffs-container")?.shadowRoot;
      const text = root?.textContent ?? "";
      return text.includes("export default") ? true : undefined;
    }),
  );

  await review.hunk([
    "session",
    "comment",
    "add",
    review.sessionId,
    "--file",
    "test/web/globalSetup.ts",
    "--new-line",
    "1",
    "--summary",
    "A note on an unchanged line",
    "--focus",
  ]);
  await expect(page.getByText("A note on an unchanged line").first()).toBeVisible();
  expect(problems).toEqual([]);
});

test("shows an image once and does not call it added", async ({ page }) => {
  review = await startTestWebReview("--open=website/scripts/assets/pointer.png");
  await page.goto(review.url);

  const preview = page.getByTestId("image-preview");
  await expect(preview.locator("img")).toHaveCount(1);
  await expect(preview.locator("figcaption")).toHaveText(/^\d+ × \d+ · /);
  await expect(
    page.locator("section[data-file-key]").getByText("new", { exact: false }),
  ).toHaveCount(0);
});

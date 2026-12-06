/**
 * Checks that the config options the host publishes as view defaults reach a fresh browser:
 * `tab_width` sets the tab stops Pierre draws code with, `auto_split_min_width` moves the
 * width at which `auto` layout switches between split and unified, and `sidebar` decides
 * whether the files sidebar starts open. A fresh browser context has no stored choice, so the
 * session's values are what apply. Every step passes without a CSP violation or console error.
 */
import { expect, test, type Page } from "@playwright/test";
import {
  PATCH_FIXTURE,
  startTestWebReview,
  waitForTestCondition,
  watchTestPageProblems,
  type TestWebReview,
} from "./webTestHarness";

let review: TestWebReview | undefined;
let problems: string[] = [];

test.afterEach(async () => {
  try {
    expect(problems).toEqual([]);
  } finally {
    await review?.stop();
    review = undefined;
  }
});

/** Open the patch review with one user config and wait until its diffs have rendered. */
async function openTestConfiguredReview(page: Page, config: string, args: string[] = []) {
  review = await startTestWebReview(PATCH_FIXTURE, { config, args });
  problems = await watchTestPageProblems(page);
  await page.goto(review.url);
  await expect(page.locator('.toolbar [data-state="connected"]')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId("file-count")).toHaveText("2 files");
}

/** The computed `tab-size` of the first file's code column, inside Pierre's shadow root. */
function codeTabSize(page: Page) {
  return waitForTestCondition(
    "Pierre to render the first diff's code column",
    () =>
      page.evaluate(() => {
        const container = document.querySelector("section[data-file-key] diffs-container");
        const code = container?.shadowRoot?.querySelector("[data-code]");
        return code ? getComputedStyle(code).tabSize : undefined;
      }),
    30_000,
  );
}

test("applies tab width, the auto-split width, and a closed sidebar from config", async ({
  page,
}) => {
  // 1440px is wide enough for the page to open the sidebar by itself, so a closed one is the
  // config's doing.
  await page.setViewportSize({ width: 1440, height: 900 });
  await openTestConfiguredReview(
    page,
    ['mode = "auto"', "tab_width = 8", "auto_split_min_width = 100", "sidebar = false", ""].join(
      "\n",
    ),
  );

  const state = (await review!.readApi("state")).state as {
    presentation: { view: Record<string, unknown> };
  };
  expect(state.presentation.view).toMatchObject({
    layout: "auto",
    tabWidth: 8,
    autoSplitMinWidth: 100,
    sidebar: false,
  });

  expect(await codeTabSize(page)).toBe("8");
  await expect(page.locator("nav.sidebar")).toHaveCount(0);
  await expect(page.getByTestId("toggle-sidebar")).toHaveAttribute("aria-pressed", "false");

  // 600px is unified under either threshold. 1000px leaves the diff area roughly 120
  // monospace columns: unified under the built-in threshold of 160, split under the configured
  // 100. Narrowing first makes the switch back to split something the page must do itself.
  const app = page.locator(".review-app");
  await page.setViewportSize({ width: 600, height: 800 });
  await expect(app).toHaveAttribute("data-layout", "unified");
  await page.setViewportSize({ width: 1000, height: 800 });
  await expect(app).toHaveAttribute("data-layout", "split");

  // A browser choice survives reload without changing the host's auto-layout default.
  await page.getByRole("radio", { name: "Unified", exact: true }).click();
  await page.reload();
  await expect(app).toHaveAttribute("data-layout", "unified");
  expect(await codeTabSize(page)).toBe("8");
  const unchanged = (await review!.readApi("state")).state as typeof state;
  expect(unchanged.presentation.view.layout).toBe("auto");
});

test("starts from the terminal's default tab width and split threshold", async ({ page }) => {
  await page.setViewportSize({ width: 1000, height: 800 });
  await openTestConfiguredReview(page, 'mode = "auto"\n');

  expect(await codeTabSize(page)).toBe("4");
  await expect(page.locator(".review-app")).toHaveAttribute("data-layout", "unified");
});

test("publishes command config over top-level defaults", async ({ page }) => {
  await openTestConfiguredReview(
    page,
    "tab_width = 8\n[patch]\ntab_width = 6\nauto_split_min_width = 100\n",
  );

  const state = (await review!.readApi("state")).state as {
    presentation: { view: Record<string, unknown> };
  };
  expect(state.presentation.view).toMatchObject({ tabWidth: 6, autoSplitMinWidth: 100 });
  expect(await codeTabSize(page)).toBe("6");
});

test("publishes CLI overrides over command config while retaining untouched config fields", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1000, height: 800 });
  await openTestConfiguredReview(
    page,
    "tab_width = 8\nauto_split_min_width = 100\nsidebar = false\n[patch]\ntab_width = 6\n",
    ["--tab-width", "3", "--mode", "unified"],
  );

  const state = (await review!.readApi("state")).state as {
    presentation: { view: Record<string, unknown> };
  };
  expect(state.presentation.view).toMatchObject({
    layout: "unified",
    tabWidth: 3,
    autoSplitMinWidth: 100,
  });
  expect(await codeTabSize(page)).toBe("3");
  await expect(page.locator(".review-app")).toHaveAttribute("data-layout", "unified");
});

test("keeps the existing responsive minimum for a configured sidebar", async ({ page }) => {
  await page.setViewportSize({ width: 400, height: 800 });
  await openTestConfiguredReview(page, "sidebar = true\ntab_width = 8\n");

  expect(await codeTabSize(page)).toBe("8");
  await expect(page.locator("nav.sidebar")).toHaveCount(0);
  await page.setViewportSize({ width: 1000, height: 800 });
  await expect(page.locator("nav.sidebar")).toHaveCount(1);
});

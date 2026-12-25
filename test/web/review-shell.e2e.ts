/**
 * Drives the page shell's keyboard, viewed-file, sidebar, and address behavior against a real
 * live review.
 *
 * Keyboard: Space on a focused "Viewed" checkbox toggles it instead of paging the stream;
 * `]` typed through AltGr (Ctrl+Alt) or Option (Alt) navigates; a focused side panel scrolls
 * itself while letter shortcuts still work from it. Writing: a composer opens where the diff is
 * drawn, so a collapsed viewed file expands and a rendered Markdown file returns to its diff.
 * Viewed files: a mark sent as the review reloads is not applied to content the reader never
 * saw, a double press inverts instead of repeating, and a held key sends once. Sidebar and
 * address: clicking the selected file in the tree jumps to it, a directory row leaves the file
 * highlighted, repeated jumps add one history entry, a pasted link's access key leaves the
 * address, and closing a dialog with its own chord restores focus. Filter: a refused edit
 * resets the field, and a filter matching nothing says so in the terminal's words and clears
 * from the empty stream, while an empty review says there are no changes.
 */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import AxeBuilder from "@axe-core/playwright";
import type { Page } from "@playwright/test";
import { expect, test } from "./webTest";
import { parseReviewCapabilityFragment } from "../../packages/hunk/src/session/reviewHttpProtocol";
import {
  startTestWebReview,
  watchTestPageProblems,
  type TestWebReview,
  type TestWebReviewOptions,
} from "./webTestHarness";

let review: TestWebReview | undefined;
let problems: string[] = [];

test.use({ viewport: { width: 1440, height: 900 } });

test.afterEach(async () => {
  // Check the page before stopping (a stopped daemon cuts its event stream), but always stop.
  try {
    expect(problems).toEqual([]);
  } finally {
    await review?.stop();
    review = undefined;
  }
});

/** Open one scenario in the given sidebar mode and wait until every file has loaded. */
async function openTestReview(
  page: Page,
  input: string,
  sidebarMode: "flat" | "tree" = "flat",
  options: TestWebReviewOptions = {},
) {
  review = await startTestWebReview(input, options);
  problems = await watchTestPageProblems(page);
  await page.addInitScript(
    (mode) =>
      window.localStorage.setItem(
        "hunk.review.view",
        `{"layout":"unified","sidebarMode":"${mode}"}`,
      ),
    sidebarMode,
  );
  await page.goto(review.url);
  await expect(page.locator('.toolbar [data-state="connected"]')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId("load-progress")).toHaveCount(0, { timeout: 30_000 });
  await expect(page.locator("section[data-selected]")).toBeVisible({ timeout: 15_000 });
}

/** The stream section of one file. */
function section(page: Page, path: string) {
  return page.locator(`section.file-section[aria-label="${path}"]`);
}

/** The header checkbox of one file. */
function headerCheckbox(page: Page, path: string) {
  return section(page, path).locator(".viewed-toggle input");
}

/** How many viewed marks the session reports through the shared state. */
async function sharedViewedCount() {
  const state = (await review!.readApi("state")).state as { viewedFiles: Record<string, unknown> };
  return Object.keys(state.viewedFiles).length;
}

/** The scroll offset of the review stream. */
function streamScroll(page: Page) {
  return page.locator(".review-stream").evaluate((stream) => stream.scrollTop);
}

/** Where the reader is: the selected file and hunk. */
async function selectedHunk(page: Page) {
  return `${await page.locator("section[data-selected]").getAttribute("aria-label")}#${await page
    .getByTestId("selected-hunk")
    .getAttribute("data-hunk-index")}`;
}

// Intent: the accent marks position and focus; an "on" toggle or a checked segment is neutral.
test("pressed toggles and checked segments stay off the accent color", async ({ page }) => {
  await openTestReview(page, "--rich");

  const colors = await page.evaluate(() => {
    const resolve = (value: string) => {
      const probe = document.createElement("i");
      probe.style.backgroundColor = value;
      document.body.append(probe);
      const resolved = getComputedStyle(probe).backgroundColor;
      probe.remove();
      return resolved;
    };
    const paint = (element: Element | null) => {
      const style = getComputedStyle(element!);
      return { background: style.backgroundColor, border: style.borderTopColor };
    };

    return {
      accent: resolve("var(--hunk-accent)"),
      accentMuted: resolve("var(--hunk-accent-muted)"),
      toggle: paint(document.querySelector('[data-testid="toggle-line-numbers"] .menu-switch')),
      pressed: paint(document.querySelector('[data-testid="toggle-sidebar"][aria-pressed="true"]')),
      segment: paint(document.querySelector('.segmented button[aria-checked="true"]')),
    };
  });

  for (const painted of [colors.toggle, colors.pressed, colors.segment]) {
    expect([painted.background, painted.border]).not.toContain(colors.accent);
    expect([painted.background, painted.border]).not.toContain(colors.accentMuted);
  }
});

/** The toolbar's height and whether any of its controls spill past its edges. */
async function toolbarFit(page: Page) {
  return page.locator(".toolbar").evaluate((toolbar) => {
    const bounds = toolbar.getBoundingClientRect();
    const spilled = Array.from(toolbar.querySelectorAll<HTMLElement>("button, input, .status"))
      .filter((control) => control.offsetParent !== null && !control.closest("[role=menu]"))
      .filter((control) => {
        const box = control.getBoundingClientRect();
        return box.top < bounds.top || box.bottom > bounds.bottom || box.right > bounds.right + 1;
      })
      .map((control) => control.dataset.testid ?? control.getAttribute("aria-label") ?? "?");
    return { height: bounds.height, spilled };
  });
}

/** The review bar's height and whether any of its controls spill past its edges. */
async function reviewBarFit(page: Page) {
  return page.getByTestId("review-bar").evaluate((bar) => {
    const bounds = bar.getBoundingClientRect();
    const spilled = Array.from(bar.querySelectorAll<HTMLElement>("button, .viewed-progress"))
      .filter((control) => control.offsetParent !== null)
      .filter((control) => {
        const box = control.getBoundingClientRect();
        return box.top < bounds.top || box.bottom > bounds.bottom || box.right > bounds.right + 1;
      })
      .map((control) => control.dataset.testid ?? "?");
    return { height: bounds.height, spilled };
  });
}

// Intent: the toolbar and the review bar are one row each at every width; narrow windows drop
// labels, not rows.
test("keeps the toolbar and the review bar on one row at desktop and narrow widths", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openTestReview(page, "--rich");
  const wide = await toolbarFit(page);
  expect(wide.height).toBeLessThan(50);
  expect(wide.spilled).toEqual([]);
  await expect(page.getByTestId("file-count")).toBeVisible();
  await expect(page.getByTestId("filter-input")).toBeVisible();
  const wideBar = await reviewBarFit(page);
  expect(wideBar.height).toBeLessThan(40);
  expect(wideBar.spilled).toEqual([]);
  await expect(page.getByTestId("bar-key-hints")).toBeVisible();
  await expect(page.locator(".bar-next-path")).toBeVisible();

  await page.setViewportSize({ width: 800, height: 900 });
  await expect.poll(async () => (await toolbarFit(page)).height).toBeLessThan(50);
  expect((await toolbarFit(page)).spilled).toEqual([]);
  await expect(page.getByTestId("toggle-side-panel")).toBeInViewport();
  await expect(page.getByTestId("filter-input")).toBeVisible();
  // Key hints drop first; progress, the next file, and Copy notes stay.
  await expect.poll(async () => (await reviewBarFit(page)).height).toBeLessThan(40);
  expect((await reviewBarFit(page)).spilled).toEqual([]);
  await expect(page.getByTestId("bar-key-hints")).toBeHidden();
  await expect(page.getByTestId("viewed-progress")).toBeVisible();
  await expect(page.getByTestId("next-unviewed")).toBeVisible();
  await expect(page.getByTestId("copy-notes")).toBeInViewport();
});

test("fits phone-width review controls and moves toolbar actions into View", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openTestReview(page, "--rich", "flat", {
    args: ["--agent-notes"],
    context: {
      "src/app/main.ts": { annotations: [{ newRange: [13, 13], summary: "Threshold raised." }] },
    },
  });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  const toolbar = await toolbarFit(page);
  expect(toolbar.height).toBeLessThan(50);
  expect(toolbar.spilled).toEqual([]);
  const bar = await reviewBarFit(page);
  expect(bar.height).toBeLessThan(40);
  expect(bar.spilled).toEqual([]);
  const next = await page.getByTestId("next-unviewed").boundingBox();
  const copy = await page.getByTestId("copy-notes").boundingBox();
  expect(next!.x + next!.width).toBeLessThanOrEqual(copy!.x);
  await expect(page.getByTestId("bar-notes")).toBeVisible();
  await expect(page.getByTestId("filter-input")).toBeInViewport();
  await expect(page.getByTestId("toggle-side-panel")).toBeInViewport();

  await page.getByTestId("view-menu-button").click();
  const menu = page.getByRole("menu", { name: "View" });
  await expect(menu).toBeInViewport({ ratio: 1 });
  await expect(menu.getByRole("menuitemradio")).toHaveCount(3);
  const split = menu.getByRole("menuitemradio", { name: "Split" });
  await split.click();
  await expect(split).toBeChecked();
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowDown");
  await expect(menu.getByRole("menuitem", { name: "Refresh" })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(menu).toBeHidden();
  await expect(page.getByTestId("view-menu-button")).toBeFocused();
  await page.keyboard.press("Enter");
  await page.evaluate(() => {
    navigator.clipboard.writeText = async () => {
      throw new DOMException("Clipboard denied", "NotAllowedError");
    };
  });
  await menu.getByRole("menuitem", { name: "Copy link" }).click();
  const feedback = menu.locator('[aria-live="polite"]');
  await expect(feedback).toHaveText("Copy failed");
  await expect(feedback).toBeVisible();
  await page.evaluate(() => {
    navigator.clipboard.writeText = async () => {};
  });
  await menu.getByRole("menuitem", { name: "Copy failed" }).click();
  await expect(feedback).toHaveText("Copied");
  const audit = await new AxeBuilder({ page }).include(".toolbar").include(".review-bar").analyze();
  expect(audit.violations).toEqual([]);
  await menu.getByRole("menuitem", { name: "Commands" }).click();
  await expect(page.getByTestId("command-palette")).toBeVisible();

  await page.keyboard.press("Escape");
  await review!.endSession();
  await expect(page.getByTestId("session-ended")).toBeVisible({ timeout: 15_000 });
  await page.getByTestId("view-menu-button").click();
  await expect(menu.getByRole("menuitem", { name: "Refresh" })).toBeDisabled();
});

// Intent: the View menu behaves like a menu, and its shared row reaches every surface.
test("the View menu opens, moves with the arrow keys, and toggles shared agent notes", async ({
  page,
}) => {
  await openTestReview(page, "--rich");
  const button = page.getByTestId("view-menu-button");
  const menu = page.getByRole("menu", { name: "View" });

  await button.click();
  await expect(menu).toBeVisible();
  await expect(button).toHaveAttribute("aria-expanded", "true");
  await expect(page.getByTestId("toggle-wrap")).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(page.getByTestId("toggle-line-numbers")).toBeFocused();
  await page.keyboard.press("End");
  await expect(page.getByTestId("theme-picker")).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(page.getByTestId("toggle-wrap")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(menu).toBeHidden();
  await expect(button).toBeFocused();

  // Agent notes are shared, so the row says so and the session's state follows it.
  await button.click();
  const agentNotes = page.getByRole("menuitemcheckbox", { name: /Agent notes.*shared/ });
  const sharedVisibility = async () =>
    ((await review!.readApi("state")).state as { showAgentNotes: boolean }).showAgentNotes;
  const before = await sharedVisibility();
  await expect(agentNotes).toHaveAttribute("aria-checked", String(before));
  await agentNotes.click();
  await expect(agentNotes).toHaveAttribute("aria-checked", String(!before));
  await expect.poll(sharedVisibility).toBe(!before);
  await expect(menu).toBeVisible();
  await agentNotes.click();
  await expect(agentNotes).toHaveAttribute("aria-checked", String(before));

  // A click elsewhere closes it.
  await page.locator(".review-stream").click({ position: { x: 5, y: 5 } });
  await expect(menu).toBeHidden();

  // The Commands button opens the palette.
  await page.getByRole("button", { name: "Commands" }).click();
  await expect(page.getByTestId("command-palette")).toBeVisible();
});

// Intent: Space is a checkbox's only native key; the page must not turn it into a page-down.
test("Space on a focused Viewed checkbox toggles it instead of paging", async ({ page }) => {
  await openTestReview(page, "--rich");
  const progress = page.getByTestId("viewed-progress");
  const checkbox = headerCheckbox(page, "src/app/main.ts");
  await checkbox.focus();
  const before = await streamScroll(page);

  await page.keyboard.press("Space");
  await expect(checkbox).toBeChecked();
  await expect(progress).toContainText("1 of");
  await expect.poll(sharedViewedCount).toBe(1);
  expect(await streamScroll(page)).toBe(before);

  // The flat sidebar row's box keeps Space too.
  await page.getByRole("checkbox", { name: "Viewed main.ts", exact: true }).focus();
  await page.keyboard.press("Space");
  await expect(progress).toContainText("0 of");
  expect(await streamScroll(page)).toBe(before);
});

// Intent: German and Nordic layouts type `]` with AltGr (Windows: Ctrl+Alt) or Option (macOS:
// Alt); hunk navigation must still fire, while real browser chords stay the browser's.
test("hunk keys typed through AltGr and Option navigate", async ({ page }) => {
  await openTestReview(page, "--rich");
  await page.locator(".review-stream").focus();
  const start = await selectedHunk(page);

  await page.keyboard.down("Control");
  await page.keyboard.down("Alt");
  await page.keyboard.press("]");
  await page.keyboard.up("Alt");
  await page.keyboard.up("Control");
  await expect.poll(() => selectedHunk(page)).not.toBe(start);
  const afterAltGr = await selectedHunk(page);

  await page.keyboard.down("Alt");
  await page.keyboard.press("[");
  await page.keyboard.up("Alt");
  await expect.poll(() => selectedHunk(page)).not.toBe(afterAltGr);

  // A real chord is not a hunk key: Ctrl+] does nothing.
  const before = await selectedHunk(page);
  await page.keyboard.press("Control+]");
  await page.waitForTimeout(200);
  expect(await selectedHunk(page)).toBe(before);
});

// Intent: the side panel body is a focusable scroll region; the arrow and paging keys scroll
// it, and letter shortcuts still run from it.
test("a focused side panel scrolls from the keyboard and keeps letter shortcuts", async ({
  page,
}) => {
  await openTestReview(page, "--rich");
  await page.setViewportSize({ width: 1440, height: 380 });
  await page.keyboard.press("O");
  const panel = page.locator('[role="tabpanel"]');
  await expect(panel).toBeVisible();
  await expect
    .poll(() => panel.evaluate((element) => element.scrollHeight > element.clientHeight))
    .toBe(true);
  await panel.focus();
  const streamBefore = await streamScroll(page);

  await page.keyboard.press("PageDown");
  await expect.poll(() => panel.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);
  await page.keyboard.press("End");
  await page.keyboard.press("Home");
  await expect.poll(() => panel.evaluate((element) => element.scrollTop)).toBe(0);
  expect(await streamScroll(page)).toBe(streamBefore);

  const start = await selectedHunk(page);
  await page.keyboard.press("]");
  await expect.poll(() => selectedHunk(page)).not.toBe(start);
});

// Intent: a composer renders only in the diff, so opening one shows the diff first.
test("c expands a collapsed viewed file and opens its composer", async ({ page }) => {
  await openTestReview(page, "--rich");
  const main = section(page, "src/app/main.ts");
  await page
    .getByRole("button", { name: /main\.ts/ })
    .first()
    .click();
  await page.keyboard.press("Shift+V");
  await expect(main.locator('.file-collapse[aria-expanded="false"]')).toBeVisible();

  await page.locator(".review-stream").focus();
  await page.keyboard.press("c");
  await expect(page.locator(".note-composer")).toBeVisible();
  await expect(main.locator(".file-body")).toBeVisible();
  await expect(main.locator(".note-composer")).toBeVisible();
});

test("c returns a rendered Markdown file to its diff and opens its composer", async ({ page }) => {
  await openTestReview(page, "--previews");
  const guide = section(page, "docs/guide.md");
  await guide.scrollIntoViewIfNeeded();
  await guide.getByTestId("markdown-mode-rendered").click();
  await expect(guide.getByTestId("markdown-preview")).toBeVisible();
  // Switching modes does not select the file, and where a scroll leaves the selection depends on
  // how much of the short review has drawn, so the test picks the file itself.
  await page.locator(".flat-file", { hasText: "guide.md" }).click();
  await expect(guide).toHaveAttribute("data-selected", "");

  await page.keyboard.press("c");
  await expect(guide.locator(".note-composer")).toBeVisible();
  await expect(guide.getByTestId("markdown-preview")).toHaveCount(0);
});

// Intent: a mark belongs to the content the reader saw; a click that races a reload which
// changes the file is refused, not retried against the new content.
test("a viewed mark sent as the file changes is not applied to the new content", async ({
  page,
}) => {
  await openTestReview(page, "--rich");
  let refuseNext = true;
  await page.route("**/actions", async (route) => {
    const body = route.request().postDataJSON() as { action: { type: string; fileKey?: string } };
    if (!refuseNext || body.action.type !== "files/set-viewed") return route.continue();
    refuseNext = false;
    await route.fulfill({
      status: 409,
      contentType: "application/json",
      body: JSON.stringify({ code: "stale-generation", message: "stale" }),
    });
    // The reload edits `src/app/main.ts` and leaves every other file as it was.
    await review!.reload();
  });

  await headerCheckbox(page, "src/app/main.ts").click();
  await expect(page.getByTestId("toasts")).toContainText(
    "The review changed after this request was prepared.",
  );
  await expect(headerCheckbox(page, "src/app/main.ts")).not.toBeChecked();
  expect(await sharedViewedCount()).toBe(0);
  await expect(page.getByTestId("viewed-progress")).toContainText("0 of");
  await expect(section(page, "src/app/main.ts").locator(".viewed-toggle")).toHaveAttribute(
    "data-status",
    "unviewed",
  );

  // A file the reload left alone is sent again once the new generation shows.
  refuseNext = true;
  const other = page.locator("section.file-section").nth(1);
  const otherPath = (await other.getAttribute("aria-label"))!;
  expect(otherPath).not.toBe("src/app/main.ts");
  await headerCheckbox(page, otherPath).click();
  await expect.poll(sharedViewedCount).toBe(1);
});

// Intent: pressing V twice quickly flips the mark twice, and a held key sends one request.
test("double toggles invert the pending mark and a held V sends once", async ({ page }) => {
  await openTestReview(page, "--rich");
  const sent: boolean[] = [];
  page.on("request", (request) => {
    if (request.method() !== "POST" || !request.url().endsWith("/actions")) return;
    const action = (request.postDataJSON() as { action: { type: string; viewed?: boolean } })
      .action;
    if (action.type === "files/set-viewed") sent.push(action.viewed!);
  });
  await page.locator(".review-stream").focus();

  await page.keyboard.press("Shift+V");
  await page.keyboard.press("Shift+V");
  await expect.poll(() => sent.length).toBe(2);
  expect(sent).toEqual([true, false]);
  await expect.poll(sharedViewedCount).toBe(0);

  sent.length = 0;
  await page.keyboard.down("Shift");
  for (let repeat = 0; repeat < 5; repeat += 1) await page.keyboard.down("V");
  await page.keyboard.up("V");
  await page.keyboard.up("Shift");
  await expect.poll(sharedViewedCount).toBe(1);
  expect(sent).toEqual([true]);
});

// Intent: the tree jump is a click, not only a selection change, because scrolling already made
// the file under the viewport the selection.
test("clicking the selected file in the tree jumps to its top", async ({ page }) => {
  await openTestReview(page, "--rich", "tree");
  const row = page.locator('file-tree-container [data-item-path="src/app/main.ts"]');
  await row.first().click();
  const offset = () =>
    section(page, "src/app/main.ts").evaluate(
      (element) =>
        element.getBoundingClientRect().top -
        document.querySelector(".review-stream")!.getBoundingClientRect().top,
    );
  await expect.poll(offset).toBeLessThan(40);
  const atTop = await offset();

  await page.locator(".review-stream").evaluate((stream) => (stream.scrollTop += 220));
  await expect.poll(offset).toBeLessThan(atTop - 100);
  await row.first().click();
  await expect.poll(offset).toBeLessThan(atTop + 40);
  expect(await offset()).toBeGreaterThan(atTop - 40);
});

test("a directory row leaves the selected file highlighted in the tree", async ({ page }) => {
  await openTestReview(page, "--rich", "tree");
  const main = page.locator('file-tree-container [data-item-path="src/app/main.ts"]');
  await main.click();
  await expect(main).toHaveAttribute("aria-selected", "true");

  // A directory that holds no selected file takes the click; the highlight stays on the file.
  const folder = page.locator(
    'file-tree-container [data-item-type="folder"][data-item-path="src/gen/"]',
  );
  await folder.click();
  await expect(folder).toHaveAttribute("aria-expanded", "false");
  await expect(main).toHaveAttribute("aria-selected", "true");
  await expect(
    page.locator('file-tree-container [data-item-type="folder"][aria-selected="true"]'),
  ).toHaveCount(0);
});

// Intent: a jump to where the reader already is adds no history entry.
test("repeated jumps to the same file add one history entry", async ({ page }) => {
  await openTestReview(page, "--rich");
  const length = () => page.evaluate(() => window.history.length);
  const start = await length();
  const row = page.locator(".flat-file").nth(1);

  await row.click();
  await expect.poll(length).toBe(start + 1);
  await row.click();
  await row.click();
  await page.waitForTimeout(300);
  expect(await length()).toBe(start + 1);
});

// Intent: a copied link pasted into a tab already on the session leaves the key in tab storage
// only, and history writes never put it back.
test("a pasted link's access key leaves the address", async ({ page }) => {
  await openTestReview(page, "--rich");
  const capability = parseReviewCapabilityFragment(new URL(review!.url).hash)!;
  await page.evaluate((key) => {
    window.location.hash = `#capability=${key}`;
  }, capability);
  await expect.poll(() => page.evaluate(() => window.location.hash)).not.toContain("capability");

  await page.locator(".review-stream").focus();
  await page.keyboard.press("]");
  await page.waitForTimeout(200);
  expect(await page.evaluate(() => window.location.hash)).not.toContain("capability");
  await page.reload();
  await expect(page.locator('.toolbar [data-state="connected"]')).toBeVisible({ timeout: 30_000 });
});

// Intent: whichever way a dialog closes, focus returns to what had it.
test("the chord that opened a dialog closes it and restores focus", async ({ page }) => {
  await openTestReview(page, "--rich");
  const button = page.getByTestId("copy-link");
  await button.focus();

  await page.keyboard.press("Control+k");
  await expect(page.getByTestId("command-palette")).toBeVisible();
  await page.keyboard.press("Control+k");
  await expect(page.getByTestId("command-palette")).toHaveCount(0);
  await expect(button).toBeFocused();

  await page.keyboard.press("Control+p");
  await expect(page.getByTestId("go-to-file")).toBeVisible();
  await page.keyboard.press("Control+p");
  await expect(page.getByTestId("go-to-file")).toHaveCount(0);
  await expect(button).toBeFocused();
});

// Intent: a refused filter edit must not leave text the session never accepted in the field.
test("a refused filter edit resets the field to the shared filter", async ({ page }) => {
  await openTestReview(page, "--rich");
  await page.route("**/actions", async (route) => {
    const body = route.request().postDataJSON() as { action: { type: string } };
    if (body.action.type !== "filter/set") return route.continue();
    await route.fulfill({ status: 200, contentType: "application/json", body: "{}" });
  });
  const filter = page.getByTestId("filter-input");
  await filter.fill("zzz-never-accepted");
  await expect(filter).toHaveValue("");
});

// Intent: an empty stream says why, in the terminal's words — a filter that matches nothing is
// not an empty review — and offers the way back; clearing the filter restores every file.
test("a filter matching nothing says so and clears back to the review", async ({ page }) => {
  await openTestReview(page, "test/web/fixtures/two-files.patch");
  const filter = page.getByTestId("filter-input");
  const empty = page.locator(".stream-empty");
  await filter.fill("no-such-file");
  await expect(page.locator("section[data-file-key]")).toHaveCount(0);
  await expect(empty).toContainText("No files match the current filter.");
  await expect(empty).not.toContainText("No changes to review.");
  await expect(page.locator(".sidebar-count")).toHaveText("0");

  await empty.getByRole("button", { name: "Clear filter" }).click();
  await expect(filter).toHaveValue("");
  await expect(page.locator("section[data-file-key]")).toHaveCount(2);
  await expect(empty).toHaveCount(0);
  await expect
    .poll(async () => (await review!.readApi("state")).state)
    .toMatchObject({
      filter: "",
    });
});

// Intent: a review with no files says so in the terminal's words and never blames the filter.
test("an empty review says there are no changes", async ({ page }) => {
  const directory = mkdtempSync(join(tmpdir(), "hunk-web-empty-"));
  try {
    const patch = join(directory, "empty.patch");
    writeFileSync(patch, "");
    review = await startTestWebReview(patch);
    problems = await watchTestPageProblems(page);
    await page.goto(review.url);
    await expect(page.locator('.toolbar [data-state="connected"]')).toBeVisible({
      timeout: 30_000,
    });
    await expect(page.locator(".stream-empty")).toHaveText("No changes to review.");
    await expect(page.locator(".stream-empty").getByRole("button")).toHaveCount(0);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

// Intent: a side pane or half-screen window still says which review this is and which file is next.
test("keeps the review title and the next file readable at in-between widths", async ({ page }) => {
  await page.setViewportSize({ width: 900, height: 900 });
  // With a note, the bar also counts notes, which leaves the least room for the file name.
  await openTestReview(page, "--rich", "flat", {
    args: ["--agent-notes"],
    context: {
      "src/app/main.ts": { annotations: [{ newRange: [13, 13], summary: "Threshold raised." }] },
    },
  });
  await expect(page.getByTestId("bar-notes")).toBeVisible();
  const title = page.locator(".review-title");
  const nextName = page.locator(".bar-next-name");

  for (const width of [900, 800, 791, 790, 681, 641, 640, 601, 600, 560]) {
    await page.setViewportSize({ width, height: 900 });
    // The title's floor is 78px of text; fonts differ by platform, so this asks for clearly more.
    await expect
      .poll(async () => (await title.boundingBox())!.width, { message: `title at ${width}px` })
      .toBeGreaterThan(100);
    await expect(nextName).toHaveText("renamed-new.ts");
    // A name clipped to a letter still counts as visible, so measure it.
    await expect
      .poll(async () => (await nextName.boundingBox())!.width, { message: `name at ${width}px` })
      .toBeGreaterThan(40);
    expect((await toolbarFit(page)).spilled).toEqual([]);
    expect((await reviewBarFit(page)).spilled).toEqual([]);
  }

  const next = (await page.getByTestId("next-unviewed").boundingBox())!;
  const copy = (await page.getByTestId("copy-notes").boundingBox())!;
  expect(next.x + next.width).toBeLessThanOrEqual(copy.x);
});

// Intent: rotating a phone or dragging a pane wider with the menu open must not strand the keyboard.
test("the View menu keeps the keyboard when a resize hides the focused row", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openTestReview(page, "--rich");
  const menu = page.getByRole("menu", { name: "View" });
  await page.getByTestId("view-menu-button").click();
  await expect(menu.getByRole("menuitemradio", { name: "Auto" })).toBeFocused();

  await page.setViewportSize({ width: 844, height: 390 });
  await expect(page.getByTestId("toggle-wrap")).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(page.getByTestId("toggle-line-numbers")).toBeFocused();

  // A row that stays keeps its focus.
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByTestId("toggle-line-numbers")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(menu).toBeHidden();
  await expect(page.getByTestId("view-menu-button")).toBeFocused();
});

// Intent: the controls a phone hides leave their feedback behind: progress, shortcuts, and fit.
test("phone widths show refresh progress, shortcuts, and a bar that fits once all is viewed", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 700 });
  await openTestReview(page, "--rich");
  const button = page.getByTestId("view-menu-button");
  const menu = page.getByRole("menu", { name: "View" });

  let release!: () => void;
  const held = new Promise<void>((resolve) => (release = resolve));
  await page.route("**/refresh", async (route) => {
    await held;
    await route.continue();
  });
  await button.click();
  const refresh = menu.getByRole("menuitem", { name: "Refresh" });
  await expect(refresh.locator("kbd")).toHaveText("r");
  await expect(menu.getByRole("menuitem", { name: "Commands" }).locator("kbd")).toBeVisible();
  await refresh.click();
  await expect(button.locator(".view-busy")).toBeVisible();
  release();
  await expect(button.locator(".view-busy")).toHaveCount(0);

  // The shortcut starts a refresh with its own row focused; the keyboard stays in the menu, and
  // the busy row neither closes it nor asks again.
  let requests = 0;
  let releaseSecond!: () => void;
  const heldSecond = new Promise<void>((resolve) => (releaseSecond = resolve));
  await page.unroute("**/refresh");
  await page.route("**/refresh", async (route) => {
    requests += 1;
    await heldSecond;
    await route.continue();
  });
  await button.click();
  await refresh.focus();
  await page.keyboard.press("r");
  const busy = menu.getByRole("menuitem", { name: "Refreshing…" });
  await expect(busy).toHaveAttribute("aria-disabled", "true");
  await expect(busy).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(menu).toBeVisible();
  await expect(busy).toBeFocused();
  releaseSecond();
  await expect(button.locator(".view-busy")).toHaveCount(0);
  await expect(refresh).toBeFocused();
  expect(requests).toBe(1);
  await page.keyboard.press("Escape");
  await expect(menu).toBeHidden();

  const state = (await review!.readApi("state")).state as { files: { key: string }[] };
  for (const file of state.files) {
    await review!.postAction({ type: "files/set-viewed", fileKey: file.key, viewed: true });
  }
  await expect(page.getByTestId("all-viewed")).toHaveText("All files viewed");
  expect((await reviewBarFit(page)).spilled).toEqual([]);
  const audit = await new AxeBuilder({ page }).include(".toolbar").include(".review-bar").analyze();
  expect(audit.violations).toEqual([]);
});

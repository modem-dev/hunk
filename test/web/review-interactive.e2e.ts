/**
 * Drives the page's writing side against a real headless session.
 *
 * Covers the note lifecycle from the keyboard and the mouse (create, edit, reply, delete,
 * cancel), confirmed by the agent's own `hunk session comment list`; a thread drawn as one
 * card with its Reply row and the accent ring following the active note; a line-range note from a
 * drag in the gutter and a one-line note inside an expanded gap, which travels with the
 * expansion proof; drafts surviving a tab reload; the shared filter and agent-note visibility
 * reaching a second page on the same session; refresh after a file edit; the capability leaving
 * the address bar while the tab keeps working; and the `too-many-notes` and stale-generation
 * error paths.
 */
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import AxeBuilder from "@axe-core/playwright";
import type { Page } from "@playwright/test";
import { expect, test } from "./webTest";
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
  // Check the page before stopping (a stopped daemon cuts its event stream), but stop even when
  // the check fails, so a page problem never leaves the daemon and session running.
  try {
    expect(problems).toEqual([]);
  } finally {
    await review?.stop();
    review = undefined;
  }
});

/** Start the rich review in the unified layout and open the page on it. */
async function openTestReview(page: Page, options: TestWebReviewOptions = {}) {
  review = await startTestWebReview("--rich", {
    ...options,
    args: ["--agent-notes", ...(options.args ?? [])],
  });
  problems = await watchTestPageProblems(page);
  await page.addInitScript(() =>
    window.localStorage.setItem("hunk.review.view", '{"layout":"unified","sidebarMode":"flat"}'),
  );
  await page.goto(review.url);
  await expect(page.locator('.toolbar [data-state="connected"]')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId("load-progress")).toHaveCount(0, { timeout: 30_000 });
}

/** The notes the session holds, as the agent's own CLI lists them. */
async function listTestNotes() {
  const output = await review!.hunk([
    "session",
    "comment",
    "list",
    review!.sessionId,
    "--type",
    "all",
    "--json",
  ]);
  return JSON.stringify(JSON.parse(output));
}

/** The first file's section. */
function mainSection(page: Page) {
  return page.locator("section[data-file-key]").first();
}

/** The note card with one summary. */
function noteCard(page: Page, summary: string) {
  return page.locator(".note-card", { hasText: summary });
}

/** Type into the open composer and save it with the save chord. */
async function writeAndSave(page: Page, text: string) {
  const composer = page.locator(".note-composer").last();
  await composer.locator("textarea").fill(text);
  await composer.locator("textarea").press("Control+Enter");
  await expect(page.locator(".note-composer")).toHaveCount(0, { timeout: 15_000 });
}

test("creates, edits, replies to, and deletes reviewer notes", async ({ page }) => {
  await openTestReview(page);

  await page.keyboard.press("c");
  await expect(page.locator(".note-composer")).toBeVisible();
  await expect(page.locator(".composer-hint")).toContainText("Enter to save");
  await writeAndSave(page, "Threshold needs a comment.");
  const card = noteCard(page, "Threshold needs a comment.");
  await expect(card).toBeVisible();
  await expect(card.locator(".note-author")).toHaveText("Reviewer");
  await expect(card.locator(".note-role")).toHaveText("browser");
  expect(await listTestNotes()).toContain("Threshold needs a comment.");

  // Edit from the card.
  await card.getByRole("button", { name: /^Edit/ }).click();
  await writeAndSave(page, "Threshold needs a short comment.");
  await expect(noteCard(page, "Threshold needs a short comment.")).toBeVisible();
  await expect.poll(listTestNotes).toContain("Threshold needs a short comment.");

  // Reply from the keyboard to the active note.
  await noteCard(page, "Threshold needs a short comment.").click();
  await page.keyboard.press("Shift+R");
  await writeAndSave(page, "Added one.");
  await expect(noteCard(page, "Added one.")).toHaveAttribute("data-depth", "1");

  // A note with replies is refused by the session, with its sentence.
  await noteCard(page, "Threshold needs a short comment.")
    .getByRole("button", { name: /^Delete/ })
    .click();
  await expect(page.getByTestId("toasts")).toContainText(
    "That note still has replies attached to it.",
  );
  // The reply itself goes with `D`.
  await noteCard(page, "Added one.").click();
  await page.keyboard.press("Shift+D");
  await expect(noteCard(page, "Added one.")).toHaveCount(0);
  await expect.poll(listTestNotes).not.toContain("Added one.");

  // Esc on an empty composer cancels at once; with text it asks first.
  await page.keyboard.press("c");
  await page.locator(".note-composer textarea").press("Escape");
  await expect(page.locator(".note-composer")).toHaveCount(0);
  await page.keyboard.press("c");
  await page.locator(".note-composer textarea").fill("half a thought");
  await page.locator(".note-composer textarea").press("Escape");
  await page.getByRole("button", { name: "Discard" }).click();
  await expect(page.locator(".note-composer")).toHaveCount(0);
});

test("draws a thread as one card, replies from its row, and rings the active note", async ({
  page,
}) => {
  await openTestReview(page);

  await page.keyboard.press("c");
  await writeAndSave(page, "Thread root.");
  const thread = page.locator(".note-thread", { hasText: "Thread root." });
  const row = thread.locator(".note-reply-row");
  await expect(row).toBeVisible();

  // The row opens the thread's reply composer in its own place, and comes back once it closes.
  await row.click();
  await expect(thread.locator(".note-composer")).toBeVisible();
  await expect(thread.locator(".note-composer textarea")).toBeFocused();
  await expect(row).toHaveCount(0);
  await writeAndSave(page, "Thread reply.");
  await expect(thread.locator(".note-card")).toHaveCount(2);
  await expect(thread.locator(".note-reply-row")).toBeVisible();
  await expect(page.locator(".note-thread")).toHaveCount(1);

  // Icon actions keep their names and add the key that does the same to the active note.
  const root = noteCard(page, "Thread root.");
  await expect(root.getByRole("button", { name: "Edit (E)" })).toHaveAttribute("title", "Edit (E)");
  await expect(root.getByRole("button", { name: "Reply (R)" })).toBeVisible();
  await expect(root.getByRole("button", { name: "Delete (D)" })).toBeVisible();

  // A second thread in another hunk, for the active mark to move to.
  await page.keyboard.press("]");
  await page.keyboard.press("c");
  await writeAndSave(page, "Second thread.");
  const second = page.locator(".note-thread", { hasText: "Second thread." });
  await expect(second).toBeVisible();

  // Clicking a message marks it and its thread; the mark moves without rebuilding either card.
  await root.click();
  await expect(root).toHaveAttribute("data-active", "");
  await expect(thread).toHaveAttribute("data-active", "");
  await expect(second).not.toHaveAttribute("data-active");
  await thread.evaluate((element) => element.setAttribute("data-probe", ""));
  const ring = (locator: typeof thread) =>
    locator.evaluate((element) => getComputedStyle(element).borderTopColor);
  const ringed = await ring(thread);
  expect(ringed).not.toBe(await ring(second));

  // Note navigation moves the mark to the next note in the shared order: the reply, then the
  // second thread.
  const runCommand = async (title: string) => {
    await page.keyboard.press("Control+k");
    await page.keyboard.type(title);
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("command-palette")).toHaveCount(0);
  };
  await runCommand("Next review note");
  await expect(noteCard(page, "Thread reply.")).toHaveAttribute("data-active", "");
  await expect(root).not.toHaveAttribute("data-active");
  await expect(thread).toHaveAttribute("data-active", "");
  await runCommand("Next review note");
  await expect(second).toHaveAttribute("data-active", "");
  await expect(noteCard(page, "Second thread.")).toHaveAttribute("data-active", "");
  await expect(thread).not.toHaveAttribute("data-active");
  expect(await ring(second)).toBe(ringed);
  await runCommand("Previous review note");
  await expect(thread).toHaveAttribute("data-active", "");
  await expect(second).not.toHaveAttribute("data-active");
  await expect(thread).toHaveAttribute("data-probe", "");

  // `}` tours annotated hunks and lands on the hunk's first note, so only that thread is ringed.
  await page.keyboard.press("}");
  await expect(page.locator(".note-thread[data-active]")).toHaveCount(1);
});

test("selects, edits, replies to, and deletes a note with the keyboard alone", async ({ page }) => {
  await openTestReview(page);

  await page.keyboard.press("c");
  await writeAndSave(page, "Keyboard root.");
  // Leaving the hunk drops the active note, so the keys have nothing to act on yet.
  await page.keyboard.press("]");
  await expect(noteCard(page, "Keyboard root.")).not.toHaveAttribute("data-active");
  await page.keyboard.press("Shift+E");
  await expect(page.locator(".note-composer")).toHaveCount(0);

  // `{` walks back to the annotated hunk and makes its note active.
  await page.keyboard.press("{");
  await expect(noteCard(page, "Keyboard root.")).toHaveAttribute("data-active", "");
  await page.keyboard.press("Shift+E");
  await expect(page.locator(".note-composer textarea")).toHaveValue("Keyboard root.");
  await writeAndSave(page, "Keyboard root, edited.");
  await expect(noteCard(page, "Keyboard root, edited.")).toBeVisible();

  // Force deferred viewport settlement to run with the next key, as it can after edit redraw.
  await expect(noteCard(page, "Keyboard root, edited.")).toBeFocused();
  await page.getByTestId("review-stream").dispatchEvent("scroll");

  // Reply acts on the same note.
  await page.keyboard.press("Shift+R");
  await writeAndSave(page, "Keyboard reply.");
  // Stepping to the reply is the palette's "Next review note"; then `D` acts on it.
  await page.keyboard.press("Control+k");
  await page.keyboard.type("Next review note");
  await page.keyboard.press("Enter");
  await expect(noteCard(page, "Keyboard reply.")).toHaveAttribute("data-active", "");

  // Delete, like the terminal's `D`, removes at once: no dialog, no undo.
  await page.keyboard.press("Shift+D");
  await expect(noteCard(page, "Keyboard reply.")).toHaveCount(0);
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect.poll(listTestNotes).not.toContain("Keyboard reply.");

  // The root, reached again from another hunk, goes the same way.
  await page.keyboard.press("]");
  await page.keyboard.press("{");
  await expect(noteCard(page, "Keyboard root, edited.")).toHaveAttribute("data-active", "");
  await page.keyboard.press("Shift+D");
  await expect(noteCard(page, "Keyboard root, edited.")).toHaveCount(0);
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect.poll(listTestNotes).not.toContain("Keyboard root");
});

test("writes a range note from the gutter and a line note inside an expanded gap", async ({
  page,
}) => {
  await openTestReview(page);
  const main = mainSection(page);

  // Drag across the line numbers of three context rows.
  await main.locator('[data-column-number="14"]').first().hover();
  await page.mouse.down();
  await main.locator('[data-column-number="16"]').first().hover();
  await page.mouse.up();
  await expect(page.locator(".note-composer .note-range")).toHaveText("lines 14–16");
  await writeAndSave(page, "These three lines move together.");
  await expect(
    noteCard(page, "These three lines move together.").locator(".note-range"),
  ).toHaveText("lines 14–16");

  // Expand the leading gap, then use the hover affordance on a line only the expansion drew.
  await main.locator('.gap-separator[data-gap-id="before:0"]').first().click();
  await expect(main.locator('[data-column-number="3"]').first()).toBeVisible({ timeout: 15_000 });
  await main.locator('[data-line="3"]').last().hover();
  await main.locator("[data-utility-button]").click();
  await expect(page.locator(".note-composer .note-range")).toHaveText("line 3");
  await writeAndSave(page, "Expanded context note.");
  await expect(noteCard(page, "Expanded context note.")).toBeVisible();
  await expect.poll(listTestNotes).toContain("Expanded context note.");
});

// Intent: the rest of a Git file is one row of its own below the diff, states no count before its
// source is read, and its lines take notes the session accepts.
for (const layout of ["split", "unified"] as const) {
  test(`expands and annotates the rest of a file after its last hunk (${layout})`, async ({
    page,
  }) => {
    await openTestReview(page);
    await page.getByTestId(`layout-${layout}`).click();
    const main = mainSection(page);
    const rest = main.locator('.gap-separator[data-gap-id^="trailing:"]');
    await expect(rest).toHaveText("rest of file");
    const row = (await rest.boundingBox())!;
    const diff = (await main.locator(".pierre-host").boundingBox())!;
    expect(Math.abs(row.width - diff.width)).toBeLessThanOrEqual(2);
    expect(Math.abs(row.y - (diff.y + diff.height))).toBeLessThanOrEqual(2);

    await rest.click();
    await expect(main.locator(".gap-collapse")).toHaveText(/^Hide \d+ unchanged lines$/);
    await expect(rest).toHaveCount(0);
    const lastLine = main.locator("[data-line]").last();
    await lastLine.scrollIntoViewIfNeeded();
    await lastLine.hover();
    await main.locator("[data-utility-button]").click();
    await writeAndSave(page, "About the last line.");
    await expect(noteCard(page, "About the last line.")).toBeVisible();
    await expect.poll(listTestNotes).toContain("About the last line.");

    await main.locator(".gap-collapse").click();
    await expect(rest).toHaveText(/^\d+ unchanged lines$/);
  });
}

test("keeps unsent drafts across a tab reload", async ({ page }) => {
  await openTestReview(page);
  await page.keyboard.press("c");
  await page.locator(".note-composer textarea").fill("Survives a reload.");
  await page.reload();
  await expect(page.locator(".note-composer textarea")).toHaveValue("Survives a reload.", {
    timeout: 30_000,
  });
  await page.locator(".note-composer textarea").press("Control+Enter");
  await expect(noteCard(page, "Survives a reload.")).toBeVisible({ timeout: 15_000 });
  await page.reload();
  await expect(noteCard(page, "Survives a reload.")).toBeVisible({ timeout: 30_000 });
  await expect(page.locator(".note-composer")).toHaveCount(0);
});

test("shares the filter and note visibility with a second page", async ({ page, context }) => {
  await openTestReview(page);
  await review!.hunk([
    "session",
    "comment",
    "add",
    review!.sessionId,
    "--file",
    "src/app/main.ts",
    "--new-line",
    "13",
    "--summary",
    "An agent note.",
  ]);
  const other = await context.newPage();
  const otherProblems = await watchTestPageProblems(other);
  await other.goto(review!.url);
  await expect(noteCard(other, "An agent note.")).toBeVisible({ timeout: 30_000 });

  await page.keyboard.press("/");
  await expect(page.getByTestId("filter-input")).toBeFocused();
  await page.keyboard.type("module-1");
  await expect(other.getByTestId("shared-filter")).toHaveText("filter: module-1");
  await expect(other.locator("section[data-file-key]")).toHaveCount(10);
  await expect(other.getByTestId("file-count")).toHaveText("10 files");
  // A filter that matches nothing counts nothing, not the whole review.
  await page.getByTestId("filter-input").fill("no-such-file");
  await expect(other.locator("section[data-file-key]")).toHaveCount(0);
  await expect(other.getByTestId("file-count")).toHaveText("0 files");
  await page.getByTestId("filter-input").fill("");
  await expect(other.getByTestId("shared-filter")).toHaveCount(0);

  await page.locator(".review-stream").click({ position: { x: 5, y: 5 } });
  await page.keyboard.press("a");
  await expect(noteCard(other, "An agent note.")).toHaveCount(0);
  // The next press flips this page's own copy of the setting, so wait until it has it too.
  await expect(noteCard(page, "An agent note.")).toHaveCount(0);
  await page.keyboard.press("a");
  await expect(noteCard(other, "An agent note.")).toBeVisible();
  expect(otherProblems).toEqual([]);
});

test("refreshes the review after a file changes", async ({ page }) => {
  await openTestReview(page);
  const generation = await page.locator(".review-app").getAttribute("data-generation");
  const path = join(review!.repo!, "src", "app", "main.ts");
  writeFileSync(path, readFileSync(path, "utf8").replace("line10 = 10;", "line10 = 1010;"));
  execFileSync("git", ["add", "-A"], { cwd: review!.repo!, stdio: "ignore" });
  await page.getByTestId("refresh").click();
  await expect(page.locator(".review-app")).not.toHaveAttribute(
    "data-generation",
    generation ?? "",
    {
      timeout: 30_000,
    },
  );
  await expect(mainSection(page).locator("diffs-container")).toContainText("1010");
});

test("moves the capability out of the address and keeps working after a reload", async ({
  page,
}) => {
  await openTestReview(page);
  expect(page.url()).not.toContain("capability");
  await page.reload();
  await expect(page.locator('.toolbar [data-state="connected"]')).toBeVisible({ timeout: 30_000 });
  expect(page.url()).not.toContain("capability");

  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.getByTestId("copy-link").click();
  await expect(page.getByTestId("copy-link")).toHaveText("Copied");
  const copied = await page.evaluate(() => navigator.clipboard.readText());
  // The full link: this review's address and capability, plus where the reader is.
  const copiedUrl = new URL(copied);
  const printedUrl = new URL(review!.url);
  expect(copiedUrl.origin + copiedUrl.pathname).toBe(printedUrl.origin + printedUrl.pathname);
  expect(new URLSearchParams(copiedUrl.hash.slice(1)).get("capability")).toBe(
    new URLSearchParams(printedUrl.hash.slice(1)).get("capability"),
  );

  // A fresh tab with neither the fragment nor this tab's storage cannot reach the review.
  const bare = await page.context().newPage();
  await bare.goto(review!.url.replace(/#.*$/, ""));
  await expect(bare.getByRole("alert")).toContainText("hunk session open");
  await bare.close();
});

test("reports too-many-notes and retries a stale generation", async ({ page }) => {
  await openTestReview(page);
  // Fill the review's note budget to its count bound (4,000) from the agent side.
  for (let batch = 0; batch < 2; batch += 1) {
    await review!.hunk(
      ["session", "comment", "apply", review!.sessionId, "--stdin"],
      JSON.stringify({
        comments: Array.from({ length: 2_000 }, (_unused, index) => ({
          filePath: `src/gen/module-${String(index % 40).padStart(2, "0")}.ts`,
          newLine: 2,
          summary: `n${batch}-${index}`,
        })),
      }),
    );
  }
  await page.keyboard.press("c");
  await page.locator(".note-composer textarea").fill("One too many.");
  await page.locator(".note-composer textarea").press("Control+Enter");
  await expect(page.locator(".note-composer [role=alert]")).toContainText(
    "as many notes as Hunk can store",
  );
  await page.locator(".note-composer").getByRole("button", { name: "Cancel" }).click();
  await page.getByRole("button", { name: "Discard" }).click();
  await review!.hunk(["session", "comment", "clear", review!.sessionId, "--yes"]);

  // The next note send meets a stale generation while the session reloads, which edits
  // `src/app/main.ts` and leaves every other file as it was.
  let refusals = 0;
  let refuseNext = true;
  await page.route("**/actions", async (route) => {
    const body = route.request().postDataJSON() as { action: { type: string } };
    if (!refuseNext || body.action.type !== "notes/add-user") return route.continue();
    refuseNext = false;
    refusals += 1;
    await route.fulfill({
      status: 409,
      contentType: "application/json",
      body: JSON.stringify({ code: "stale-generation", message: "stale" }),
    });
    await review!.reload();
  });

  // A note on the file the reload changed is not sent again: its lines moved.
  await page.keyboard.press("c");
  await page.locator(".note-composer textarea").fill("Written before the edit.");
  await page.locator(".note-composer textarea").press("Control+Enter");
  await expect(page.locator(".note-composer [role=alert]")).toContainText(
    "The review changed after this request was prepared.",
  );
  await page.locator(".note-composer").getByRole("button", { name: "Cancel" }).click();
  await page.getByRole("button", { name: "Discard" }).click();

  // A note on an unchanged file waits for the reload and is sent again.
  refuseNext = true;
  await page.locator(".review-stream").click({ position: { x: 5, y: 5 } });
  await page.keyboard.press(".");
  await page.keyboard.press("c");
  await writeAndSave(page, "Sent after the reload.");
  await expect(noteCard(page, "Sent after the reload.")).toBeVisible();
  await expect.poll(listTestNotes).toContain("src/app/renamed-new.ts");
  expect(refusals).toBe(2);
});

// The byte bound, reached the way a reviewer would: large browser notes. Before session wire
// v22 any note above 4,096 bytes disconnected the session, so this variant was unreachable.
test("reports too-many-notes at the stored-note byte bound", async ({ page }) => {
  await openTestReview(page);
  const state = (await review!.readApi("state")).state as {
    files: Array<{ key: string; path: string }>;
  };
  const target = state.files.find((file) => file.path === "src/gen/module-07.ts")!;
  // Large notes until one is refused, then halve, until even a one-byte note does not fit.
  let size = 250 * 1024;
  let added = 0;
  while (size > 0) {
    const response = await review!.postAction({
      type: "notes/add-user",
      fileKey: target.key,
      hunkIndex: 0,
      body: "b".repeat(size),
    });
    const outcome = (await response.json()) as { ok: boolean; code?: string };
    if (outcome.ok) {
      added += 1;
    } else {
      expect(outcome.code).toBe("too-many-notes");
      size = Math.floor(size / 2);
    }
  }
  expect(added).toBeGreaterThan(8);
  // Still registered: the agent surface answers for the session.
  expect(await listTestNotes()).toContain("src/gen/module-07.ts");

  await page.keyboard.press("c");
  await page.locator(".note-composer textarea").fill("One too many.");
  await page.locator(".note-composer textarea").press("Control+Enter");
  await expect(page.locator(".note-composer [role=alert]")).toContainText(
    "as many notes as Hunk can store",
  );
  // The draft keeps its text after the refusal.
  await expect(page.locator(".note-composer textarea")).toHaveValue("One too many.");
});

test("has no serious accessibility violations with a composer open", async ({ page }) => {
  await openTestReview(page);
  await page.keyboard.press("c");
  await expect(page.locator(".note-composer")).toBeVisible();
  const results = await new AxeBuilder({ page })
    .exclude("diffs-container")
    .exclude("file-tree-container")
    .analyze();
  const serious = results.violations
    .filter((violation) => violation.impact === "serious" || violation.impact === "critical")
    .map((violation) => violation.id);
  expect(serious).toEqual([]);
});

test("a new comment follows the centered hunk while a note still has focus", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 660 });
  await openTestReview(page);
  await page.keyboard.press("c");
  await writeAndSave(page, "First hunk note.");

  const card = noteCard(page, "First hunk note.");
  await expect(card).toBeFocused();
  const target = mainSection(page).locator('[data-line="45"]').last();
  await target.evaluate((line) => line.scrollIntoView({ block: "center" }));
  await expect(card).toBeInViewport();
  await expect(card).toBeFocused();

  await page.keyboard.press("c");
  await expect(page.locator(".note-composer .note-range")).toHaveText(/^line 4[2-8]$/);
});

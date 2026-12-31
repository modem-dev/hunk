/**
 * Drives the review page against a real headless session through the agent's own commands.
 *
 * Covers what the shared-state route brings the page: sidecar and live notes (added, batched,
 * replied to, removed, cleared) appearing and disappearing live, a reviewer reply threaded
 * under an agent note, STML markup, agent highlights, `hunk session navigate` moving the page,
 * annotated navigation, a custom theme from config with the session-theme override, the page's
 * position reported to `hunk session context`, and a reload keeping notes and position.
 */
import AxeBuilder from "@axe-core/playwright";
import type { Page } from "@playwright/test";
import { expect, test } from "./webTest";
import {
  chooseTestTheme,
  openTestThemeMenu,
  startTestWebReview,
  waitForTestCondition,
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

/** Agent context for the rich scenario's first file: one plain note and one STML note. */
const MAIN_CONTEXT: TestWebReviewOptions["context"] = {
  "src/app/main.ts": {
    summary: "Raises the threshold and adds a formatter.",
    annotations: [
      {
        newRange: [13, 13],
        summary: "Threshold raised from 5 to 10.",
        rationale: "Matches the new defaults.",
        author: "sonnet",
      },
      {
        newRange: [45, 47],
        summary: "describe() is new.",
        markup:
          '<box border title="Check"><text><badge color="success">OK</badge> <b>describe</b> is new</text></box>',
      },
    ],
  },
};

/** Start the rich review with agent notes showing, and open the page on it. */
async function openTestReview(page: Page, options: TestWebReviewOptions = {}) {
  review = await startTestWebReview("--rich", {
    ...options,
    args: ["--agent-notes", ...(options.args ?? [])],
  });
  problems = await watchTestPageProblems(page);
  await page.goto(review.url);
  await expect(page.locator('.toolbar [data-state="connected"]')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId("load-progress")).toHaveCount(0, { timeout: 30_000 });
}

/** Add one live comment and return its id. */
async function addTestComment(file: string, line: number, summary: string, extra: string[] = []) {
  const output = await review!.hunk([
    "session",
    "comment",
    "add",
    review!.sessionId,
    "--file",
    file,
    "--new-line",
    String(line),
    "--summary",
    summary,
    "--json",
    ...extra,
  ]);
  return (JSON.parse(output) as { result: { commentId: string } }).result.commentId;
}

/** How long each batch of files takes to draw on the slowed page: past any fixed settle wait. */
const SLOW_DRAW_MS = 3_500;

/**
 * Stall the page's main thread each time files mount, before they draw, as a slow machine
 * does. Blocking for a set time rather than throttling the CPU keeps the delay the same on
 * every machine. `window.__slowDraws` counts the stalls.
 */
async function slowTestDrawing(page: Page) {
  await page.evaluate((stallMs) => {
    const counter = window as unknown as { __slowDraws: number };
    counter.__slowDraws = 0;
    new MutationObserver((records) => {
      const mounted = records.some((record) =>
        Array.from(record.addedNodes).some(
          (node) => node instanceof Element && node.matches(".pierre-frame"),
        ),
      );
      if (!mounted) return;
      const until = performance.now() + stallMs;
      while (performance.now() < until);
      counter.__slowDraws += 1;
    }).observe(document.querySelector(".review-stream")!, { childList: true, subtree: true });
  }, SLOW_DRAW_MS);
}

/** Wait until at least one slowed batch of files mounted and every mounted file has drawn. */
async function waitForTestDrawing(page: Page) {
  await waitForTestCondition(
    "the slowed files to draw",
    () =>
      page.evaluate(async () => {
        const settled = () =>
          (window as unknown as { __slowDraws: number }).__slowDraws > 0 &&
          Array.from(document.querySelectorAll(".pierre-host")).every((host) =>
            host.querySelector("diffs-container")?.shadowRoot?.querySelector("[data-line]"),
          );
        const height = () => document.querySelector(".review-stream")!.scrollHeight;
        const before = height();
        if (!settled()) return undefined;
        await new Promise((resolve) => setTimeout(resolve, 500));
        return settled() && height() === before ? true : undefined;
      }),
    60_000,
  );
}

/** The note card with one summary. */
function noteCard(page: Page, summary: string) {
  return page.locator(".note-card", { hasText: summary });
}

test("highlights STML code blocks in the page theme and leaves unknown languages plain", async ({
  page,
}) => {
  const markup = [
    '<code title="suggestion" lang="ts">\n  const answer: number = 42;\u202e\n  return answer;\n</code>',
    '<code lang="no-such-language">const plain = 1;</code>',
    '<code lang="diff">-old\n+new</code>',
  ].join("");
  await openTestReview(page, {
    args: ["--experimental"],
    context: {
      "src/app/main.ts": {
        summary: "Suggests a change.",
        annotations: [{ newRange: [13, 13], summary: "Suggestion.", markup }],
      },
    },
  });

  const [typescript, unknown, diff] = [0, 1, 2].map((index) =>
    page.locator(".note-card .stml-code").nth(index),
  );
  const keyword = typescript!.locator("span", { hasText: /^const$/ });
  await expect(keyword).toHaveCSS("color", "rgb(255, 123, 114)");
  // The text is the block's own, dedented, with hidden characters still marked.
  await expect(typescript!).toHaveText(/const answer: number = 42;.*\n\s*return answer;/s);
  await expect(typescript!.locator(".hidden-char")).toHaveCount(1);
  await expect(unknown!).toHaveText("const plain = 1;");
  await expect(unknown!.locator("span")).toHaveCount(0);
  await expect(diff!.locator("span")).toHaveText(["-old", "+new"]);

  await chooseTestTheme(page, "github-light-default");
  await expect(keyword).toHaveCSS("color", "rgb(207, 34, 46)");
  await expect(typescript!.locator(".hidden-char")).toHaveCount(1);
});

test("renders sidecar notes, STML markup, and the session title", async ({ page }) => {
  await openTestReview(page, { args: ["--experimental"], context: MAIN_CONTEXT });

  const plain = noteCard(page, "Threshold raised from 5 to 10.");
  await expect(plain).toBeVisible();
  await expect(plain.locator(".note-author")).toHaveText("sonnet");
  await expect(plain.locator(".note-role")).toHaveText("agent");
  await expect(plain.locator(".note-avatar")).toHaveAttribute("data-kind", "agent");
  await expect(plain.locator(".note-range")).toHaveText("line 13");
  await expect(plain.locator(".note-rationale")).toHaveText("Matches the new defaults.");
  await expect(page.locator(".note-card .stml-badge")).toHaveText("OK");
  await expect(page.locator(".note-card .stml-box-title")).toHaveText("Check");
  await expect(page.locator(".review-title")).toHaveText("review-repo staged changes");

  await page.getByRole("radio", { name: "Flat" }).click();
  await expect(
    page.locator(".flat-file", { hasText: "main.ts" }).locator("[data-badge]").first(),
  ).toHaveText("2 notes");
});

test("shows live comments as an agent adds, replies to, removes, and clears them", async ({
  page,
}) => {
  await openTestReview(page);

  const first = await addTestComment("src/app/main.ts", 13, "First live note", [
    "--author",
    "opus",
  ]);
  await expect(noteCard(page, "First live note")).toBeVisible();
  await expect(noteCard(page, "First live note").locator(".note-author")).toHaveText("opus");
  await expect(noteCard(page, "First live note").locator(".note-age")).toHaveText("now");

  await review!.hunk([
    "session",
    "comment",
    "add",
    review!.sessionId,
    "--reply-to",
    first,
    "--summary",
    "Agent reply",
  ]);
  await expect(noteCard(page, "Agent reply")).toHaveAttribute("data-depth", "1");
  // A reply is a message inside its root's card, not a card of its own.
  const thread = page.locator(".note-thread", { hasText: "First live note" });
  await expect(thread.locator(".note-card")).toHaveCount(2);
  await expect(thread.locator(".note-card").nth(1)).toContainText("Agent reply");

  // A reply written through the review link (as another browser tab would) threads under the
  // agent's note and is labelled by where it came from.
  const state = (await review!.readApi("state")).state as {
    notes: { note: { id: string; fileKey: string; anchor: { ownerHunkIndex?: number } } }[];
  };
  const parent = state.notes.find((entry) => entry.note.id === first)!.note;
  const response = await review!.postAction({
    type: "notes/add-user",
    fileKey: parent.fileKey,
    hunkIndex: parent.anchor.ownerHunkIndex ?? 0,
    parentId: first,
    body: "Reviewer reply",
  });
  expect(response.ok).toBe(true);
  const reply = noteCard(page, "Reviewer reply");
  await expect(reply).toHaveAttribute("data-source", "user");
  await expect(reply.locator(".note-author")).toHaveText("Reviewer");
  await expect(reply.locator(".note-role")).toHaveText("browser");
  await expect(reply.locator(".note-avatar")).toHaveAttribute("data-kind", "person");

  await review!.hunk(
    ["session", "comment", "apply", review!.sessionId, "--stdin"],
    JSON.stringify({
      comments: [
        { filePath: "src/gen/module-03.ts", newLine: 2, summary: "Batch one" },
        { filePath: "src/gen/module-04.ts", newLine: 2, summary: "Batch two" },
      ],
    }),
  );
  await page.getByRole("radio", { name: "Flat" }).click();
  await expect(page.locator(".flat-file", { hasText: "module-03.ts" })).toContainText("1 note");
  await page.locator(".flat-file", { hasText: "module-04.ts" }).click();
  await expect(noteCard(page, "Batch two")).toBeVisible();

  // A note with replies stays; a leaf note can be removed.
  await page.locator(".flat-file", { hasText: "main.ts" }).click();
  const removable = await addTestComment("src/app/main.ts", 46, "Removable note");
  await expect(noteCard(page, "Removable note")).toBeVisible();
  await review!.hunk(["session", "comment", "rm", review!.sessionId, removable]);
  await expect(noteCard(page, "Removable note")).toHaveCount(0);
  await expect(noteCard(page, "First live note")).toBeVisible();

  // Agent notes with a reviewer's reply cannot be cleared alone; `--all` clears both.
  await review!.hunk(["session", "comment", "clear", review!.sessionId, "--all", "--yes"]);
  await expect(page.locator(".note-card")).toHaveCount(0);
  await expect(page.locator(".flat-file", { hasText: "module-04.ts" })).not.toContainText("*");
});

test("follows hunk session navigate and highlights", async ({ page }) => {
  await openTestReview(page);

  await review!.hunk([
    "session",
    "navigate",
    review!.sessionId,
    "--file",
    "src/gen/module-30.ts",
    "--hunk",
    "1",
  ]);
  await expect(page.locator("section[data-selected] .file-path")).toHaveText(
    "src/gen/module-30.ts",
  );
  await expect(page.getByTestId("selected-hunk")).toBeInViewport();

  await review!.hunk([
    "session",
    "highlight",
    "add",
    review!.sessionId,
    "--file",
    "src/gen/module-30.ts",
    "--new-line",
    "2",
    "--start",
    "7",
    "--end",
    "12",
    "--tone",
    "warning",
  ]);
  const mark = page.locator('.agent-highlight[data-tone="warning"]');
  await expect(mark).toHaveCount(1);
  await expect(mark).toBeInViewport();
});

// Intent: a mark sits on its characters in a page opened after it was added. The renderer settles
// the line-number column a moment after drawing, without changing the file's size, so a box
// measured before that must be measured again.
test("draws a highlight over its characters when the page opens with it", async ({ page }) => {
  await openTestReview(page);
  await review!.hunk([
    "session",
    "highlight",
    "add",
    review!.sessionId,
    "--file",
    "src/app/main.ts",
    "--new-line",
    "13",
    "--start",
    "13",
    "--end",
    "22",
  ]);
  const mark = page.locator(".agent-highlight");
  await expect(mark).toHaveCount(1);

  /** How far the mark's left edge is from the characters it marks. */
  const distance = () =>
    page
      .locator("section.file-section")
      .first()
      .evaluate((section) => {
        const root = section.querySelector("diffs-container")!.shadowRoot!;
        const line = root.querySelector('[data-line="13"]:not([data-line-type*="deletion"])')!;
        const walker = document.createTreeWalker(line, NodeFilter.SHOW_TEXT);
        const range = document.createRange();
        for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text) {
          const start = node.data.indexOf("threshold");
          if (start < 0) continue;
          range.setStart(node, start);
          range.setEnd(node, start + "threshold".length);
          break;
        }
        const box = section.querySelector(".agent-highlight")!.getBoundingClientRect();
        return Math.round(Math.abs(box.left - range.getBoundingClientRect().left));
      });
  await expect.poll(distance).toBeLessThanOrEqual(1);

  // The page draws the file with its mark already known.
  await page.reload();
  await expect(mark).toHaveCount(1);
  await expect.poll(distance).toBeLessThanOrEqual(1);
});

// Intent: an agent's jump keeps its file on screen and selected however long the files around it
// take to draw, rather than for a fixed time after the jump.
test("keeps a navigated file in place while slow files above it draw", async ({ page }) => {
  await openTestReview(page);
  await slowTestDrawing(page);

  await review!.hunk([
    "session",
    "navigate",
    review!.sessionId,
    "--file",
    "src/gen/module-30.ts",
    "--hunk",
    "1",
  ]);
  await waitForTestDrawing(page);

  await expect(page.locator("section[data-selected] .file-path")).toHaveText(
    "src/gen/module-30.ts",
  );
  await expect(page.getByTestId("selected-hunk")).toBeInViewport();
});

// Intent: files keep their reserved space between mounting and drawing. A stream that shrinks in
// between has its scroll position clamped by the browser, which reads as the reader scrolling
// and drops an agent's jump.
test("keeps the stream's height while mounted files wait to draw", async ({ page }) => {
  await openTestReview(page);
  const heights = await page.evaluateHandle(() => {
    const stream = document.querySelector(".review-stream")!;
    const seen = [stream.scrollHeight];
    // Runs right after each mount, before the files draw in a later effect.
    new MutationObserver((records) => {
      const mounted = records.some((record) =>
        Array.from(record.addedNodes).some(
          (node) => node instanceof Element && node.matches(".pierre-frame"),
        ),
      );
      if (mounted) seen.push(stream.scrollHeight);
    }).observe(stream, { childList: true, subtree: true });
    return seen;
  });

  await review!.hunk([
    "session",
    "navigate",
    review!.sessionId,
    "--file",
    "src/gen/module-30.ts",
    "--hunk",
    "1",
  ]);
  await expect(page.getByTestId("selected-hunk")).toBeInViewport();

  const [before, ...atMount] = await heights.jsonValue();
  expect(atMount.length).toBeGreaterThan(0);
  expect(Math.min(...atMount)).toBeGreaterThanOrEqual(before!);
});

// Intent: holding a jump's target never fights the reader, even before the files have drawn.
test("lets the reader scroll away from a navigated file while slow files draw", async ({
  page,
}) => {
  await openTestReview(page);
  await slowTestDrawing(page);
  await page.locator(".review-stream").hover();

  await review!.hunk([
    "session",
    "navigate",
    review!.sessionId,
    "--file",
    "src/gen/module-30.ts",
    "--hunk",
    "1",
  ]);
  await expect(page.locator("section[data-selected] .file-path")).toHaveText(
    "src/gen/module-30.ts",
  );
  await page.mouse.wheel(0, -2_000);
  await waitForTestDrawing(page);

  await expect(page.locator("section[data-selected] .file-path")).not.toHaveText(
    "src/gen/module-30.ts",
  );
  await expect(page.locator('section[aria-label="src/gen/module-30.ts"]')).not.toBeInViewport();
});

// Intent: an agent's line reveal is exact for its own reveal only; a later hunk jump in the
// same file lands on its hunk instead of being pulled back to the agent's line.
test("lands a later hunk jump on its own hunk after an agent reveal", async ({ page }) => {
  await openTestReview(page);
  const railHunk = () =>
    page.locator('[data-testid="selected-hunk"]').getAttribute("data-hunk-index");

  await review!.hunk([
    "session",
    "navigate",
    review!.sessionId,
    "--file",
    "src/app/main.ts",
    "--new-line",
    "46",
  ]);
  await expect.poll(railHunk).toBe("1");
  await page.keyboard.press("[");

  await waitForTestCondition(
    "hunk 0 to be revealed under the header",
    () =>
      page.evaluate(() => {
        const rail = document.querySelector<HTMLElement>('[data-testid="selected-hunk"]');
        const header = document.querySelector<HTMLElement>("section[data-selected] .file-header");
        if (!rail || !header || rail.dataset.hunkIndex !== "0") return undefined;
        const gap = rail.getBoundingClientRect().top - header.getBoundingClientRect().bottom;
        return gap >= 0 && gap <= 20 ? true : undefined;
      }),
    10_000,
  );
});

test("walks annotated hunks with the keyboard", async ({ page }) => {
  await openTestReview(page);
  await addTestComment("src/gen/module-10.ts", 2, "Tenth module note");
  await addTestComment("src/gen/module-20.ts", 2, "Twentieth module note");
  await page.getByRole("radio", { name: "Flat" }).click();
  await expect(page.locator(".flat-file", { hasText: "module-20.ts" })).toContainText("1 note");

  await page.keyboard.press("}");
  await expect(page.locator("section[data-selected] .file-path")).toHaveText(
    "src/gen/module-10.ts",
  );
  await expect(noteCard(page, "Tenth module note")).toBeInViewport();
  await page.keyboard.press("}");
  await expect(page.locator("section[data-selected] .file-path")).toHaveText(
    "src/gen/module-20.ts",
  );
  await page.keyboard.press("{");
  await expect(page.locator("section[data-selected] .file-path")).toHaveText(
    "src/gen/module-10.ts",
  );
});

test("starts from a custom session theme and lets this browser override it", async ({ page }) => {
  await openTestReview(page, {
    config: [
      'theme = "ocean"',
      "",
      "[themes.ocean]",
      'base = "nord"',
      'label = "Ocean"',
      'accent = "#7fd1ff"',
      "",
    ].join("\n"),
  });
  const accent = () =>
    page.evaluate(() =>
      getComputedStyle(document.documentElement).getPropertyValue("--hunk-accent").trim(),
    );
  await expect.poll(accent).toBe("#7fd1ff");
  await expect(page.getByTestId("theme-picker")).toContainText("Theme: Ocean");

  await openTestThemeMenu(page);
  await page.locator('[role="option"][data-theme-id="dracula"]').click();
  await expect.poll(accent).not.toBe("#7fd1ff");
  await page.reload();
  await expect(page.getByTestId("theme-picker")).toContainText("Theme: dracula");

  await openTestThemeMenu(page);
  await page.getByRole("option", { name: /Use session theme/ }).click();
  await expect.poll(accent).toBe("#7fd1ff");
});

test("reports where the reader is to hunk session context", async ({ page }) => {
  await openTestReview(page);
  await page.locator(".review-stream").hover();
  await page.mouse.wheel(0, 2_400);
  const selected = await waitForTestCondition("the selection to follow the scroll", async () => {
    const path = await page.locator("section[data-selected] .file-path").textContent();
    return path?.startsWith("src/gen/") ? path : undefined;
  });
  await waitForTestCondition("the session to report the page's position", async () => {
    const context = JSON.parse(
      await review!.hunk(["session", "context", review!.sessionId, "--json"]),
    ) as { context?: { selectedFile?: { path?: string } } };
    return JSON.stringify(context).includes(selected) ? true : undefined;
  });
});

// Intent: a jump moves the reader without a scroll the stream settles on, and the session
// must still learn where the reader went.
test("reports a sidebar jump to hunk session context", async ({ page }) => {
  await openTestReview(page);
  await page.getByRole("radio", { name: "Flat" }).click();
  await page.locator(".flat-file", { hasText: "module-30.ts" }).click();
  await expect(page.locator("section[data-selected] .file-path")).toHaveText(
    "src/gen/module-30.ts",
  );

  await waitForTestCondition(
    "the session to report the jump",
    async () => {
      const context = await review!.hunk(["session", "context", review!.sessionId, "--json"]);
      return context.includes("src/gen/module-30.ts") ? true : undefined;
    },
    15_000,
  );
});

test("keeps notes and the reader's place across a reload", async ({ page }) => {
  await openTestReview(page, { context: MAIN_CONTEXT });
  await addTestComment("src/gen/module-20.ts", 2, "Survives the reload");
  await page.evaluate(() => {
    const stream = document.querySelector<HTMLElement>(".review-stream")!;
    const section = Array.from(
      document.querySelectorAll<HTMLElement>("section[data-file-key]"),
    ).find((candidate) => candidate.textContent?.includes("src/gen/module-20.ts"))!;
    stream.scrollTop = section.offsetTop;
  });
  await expect(noteCard(page, "Survives the reload")).toBeVisible({ timeout: 15_000 });
  const generation = await page.locator(".review-app").getAttribute("data-generation");

  await review!.reload();
  await expect(page.locator(".review-app")).not.toHaveAttribute(
    "data-generation",
    generation ?? "",
    {
      timeout: 30_000,
    },
  );
  await expect(noteCard(page, "Survives the reload")).toBeInViewport({ timeout: 15_000 });
  await page.getByRole("radio", { name: "Flat" }).click();
  await page.locator(".flat-file", { hasText: "main.ts" }).click();
  await expect(noteCard(page, "Threshold raised from 5 to 10.")).toBeVisible({
    timeout: 15_000,
  });
});

test("has no serious accessibility violations with notes showing", async ({ page }) => {
  await openTestReview(page, { args: ["--experimental"], context: MAIN_CONTEXT });
  await addTestComment("src/app/main.ts", 46, "A live note");
  await expect(noteCard(page, "A live note")).toBeVisible();
  const results = await new AxeBuilder({ page })
    .exclude("diffs-container")
    .exclude("file-tree-container")
    .analyze();
  const serious = results.violations
    .filter((violation) => violation.impact === "serious" || violation.impact === "critical")
    .map(
      (violation) =>
        `${violation.id}: ${violation.nodes
          .map((node) => node.target.join(" "))
          .slice(0, 3)
          .join(", ")}`,
    );
  expect(serious).toEqual([]);
});

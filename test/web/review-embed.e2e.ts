/**
 * Shows a real live review inside another local page's frame.
 *
 * The page refuses every frame by default. A daemon started with `HUNK_REVIEW_FRAME_ORIGINS`
 * serves it to the named loopback origin, where it loads its review, and still refuses others.
 * Resizing the frame leaves the keyboard with the page around it.
 */
import { createServer, type Server } from "node:http";
import type { Page } from "@playwright/test";
import { expect, test } from "./webTest";
import { PATCH_FIXTURE, startTestWebReview, type TestWebReview } from "./webTestHarness";

let review: TestWebReview | undefined;
const hosts: Server[] = [];

test.afterEach(async () => {
  await review?.stop();
  review = undefined;
  for (const host of hosts.splice(0)) host.close();
});

/** Serve an empty page on its own loopback origin, standing in for a tool that embeds a review. */
async function startTestHostPage() {
  const host = createServer((_request, response) => {
    response
      .writeHead(200, { "content-type": "text/html" })
      .end("<!doctype html><title>Host</title>");
  });
  hosts.push(host);
  await new Promise<void>((resolve) => host.listen(0, "127.0.0.1", resolve));
  const address = host.address();
  if (typeof address !== "object" || !address) throw new Error("The host page has no port.");
  return `http://127.0.0.1:${address.port}`;
}

/** Frame the review in the page at `origin` and return the frame. */
async function embedTestReview(page: Page, origin: string, url: string) {
  await page.goto(origin);
  await page.evaluate((src) => {
    const frame = document.createElement("iframe");
    frame.src = src;
    document.body.append(frame);
  }, url);
  return page.frameLocator("iframe");
}

test("a named origin can frame a live review, and another cannot", async ({ page }) => {
  const allowed = await startTestHostPage();
  const other = await startTestHostPage();
  review = await startTestWebReview(PATCH_FIXTURE, { env: { HUNK_REVIEW_FRAME_ORIGINS: allowed } });

  const frame = await embedTestReview(page, allowed, review.url);
  await expect(frame.getByText("Connected")).toBeVisible();

  const refused = page.waitForEvent("console", (message) =>
    message.text().includes("frame-ancestors"),
  );
  const refusedFrame = await embedTestReview(page, other, review.url);
  await refused;
  await expect(refusedFrame.locator("#root")).toHaveCount(0);
});

test("no page can frame a review by default", async ({ page }) => {
  const host = await startTestHostPage();
  review = await startTestWebReview(PATCH_FIXTURE);

  const refused = page.waitForEvent("console", (message) =>
    message.text().includes("frame-ancestors"),
  );
  const frame = await embedTestReview(page, host, review.url);
  await refused;
  await expect(frame.locator("#root")).toHaveCount(0);
});

// Intent: dragging a pane wider while typing beside it must not send the typing into the review.
test("resizing the frame with the View menu open leaves focus in the page around it", async ({
  page,
}) => {
  const host = await startTestHostPage();
  review = await startTestWebReview(PATCH_FIXTURE, { env: { HUNK_REVIEW_FRAME_ORIGINS: host } });
  const frame = await embedTestReview(page, host, review.url);
  const resizeFrame = (width: number) =>
    page.locator("iframe").evaluate((element, value) => {
      element.style.width = `${value}px`;
      element.style.height = "500px";
    }, width);
  await page.evaluate(() => document.body.prepend(document.createElement("textarea")));
  await resizeFrame(390);
  await expect(frame.getByText("Connected")).toBeAttached();

  await frame.getByTestId("view-menu-button").click();
  await expect(frame.getByRole("menuitemradio", { name: "Auto" })).toBeFocused();
  await page.locator("textarea").click();
  await page.keyboard.type("hello ");

  // Typing goes on only once the review has handled the resize, or this would pass regardless.
  const inner = page.frames().find((candidate) => candidate.url().startsWith(review!.origin))!;
  await inner.evaluate(() => {
    window.addEventListener("resize", () =>
      requestAnimationFrame(() => (document.body.dataset.testResized = "true")),
    );
  });
  await resizeFrame(900);
  await expect(frame.locator("body")).toHaveAttribute("data-test-resized", "true");
  await expect(frame.getByRole("menuitemradio", { name: "Auto" })).toBeHidden();
  await page.keyboard.type("world");

  await expect(page.locator("textarea")).toHaveValue("hello world");
  await expect(page.locator("textarea")).toBeFocused();
});

/**
 * Shows a real live review inside another local page's frame.
 *
 * The page refuses every frame by default. A daemon started with `HUNK_REVIEW_FRAME_ORIGINS`
 * serves it to the named loopback origin, where it loads its review, and still refuses others.
 */
import { createServer, type Server } from "node:http";
import { expect, test, type Page } from "@playwright/test";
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

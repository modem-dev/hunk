import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createTestRuntimeDir } from "../../../../../test/helpers/runtime-dir";
import { reviewPagePath } from "../reviewHttpProtocol";
import { serveSessionBrokerDaemon } from "./brokerServer";
import {
  archiveReviewPageAssets,
  directoryReviewPageAssets,
  encodeReviewPageAssetArchive,
  REVIEW_PAGE_DOCUMENT_NAME,
  REVIEW_PAGE_MANIFEST_NAME,
  type ReviewPageAssetManifest,
  type ReviewPageAssets,
} from "./reviewPageAssets";
import { REVIEW_PAGE_CONTENT_SECURITY_POLICY, ReviewPageServer } from "./reviewPageServer";

const ORIGIN = "http://127.0.0.1:47657";
const SCRIPT = "main-abc123.js";
const STYLESHEET = "main-abc123.css";
const DOCUMENT = `<!doctype html><link rel="stylesheet" href="/review-assets/${STYLESHEET}"><script type="module" src="/review-assets/${SCRIPT}"></script>`;
const MANIFEST: ReviewPageAssetManifest = { formatVersion: 1, assets: [SCRIPT, STYLESHEET] };
const FILES = new Map<string, Uint8Array<ArrayBuffer>>([
  [REVIEW_PAGE_DOCUMENT_NAME, new TextEncoder().encode(DOCUMENT)],
  [SCRIPT, new TextEncoder().encode("console.log('page');")],
  [STYLESHEET, new TextEncoder().encode("body{margin:0}")],
]);

const directories: string[] = [];

afterAll(() => {
  for (const directory of directories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

/** Write one page build directory, plus a file the manifest does not list. */
function createTestPageDirectory() {
  const directory = mkdtempSync(join(tmpdir(), "hunk-page-server-"));
  directories.push(directory);
  for (const [name, bytes] of FILES) {
    writeFileSync(join(directory, name), bytes);
  }
  writeFileSync(join(directory, "unlisted.js"), "secret();");
  writeFileSync(join(directory, REVIEW_PAGE_MANIFEST_NAME), JSON.stringify(MANIFEST));
  return directory;
}

/** Both ways a distribution carries the build: plain files and the gzip archive. */
const STORES: Array<[string, () => Promise<ReviewPageAssets>]> = [
  ["a build directory", async () => directoryReviewPageAssets(createTestPageDirectory())!],
  [
    "an embedded archive",
    async () =>
      (await archiveReviewPageAssets(new Blob([encodeReviewPageAssetArchive(MANIFEST, FILES)])))!,
  ],
];

/** Request one path from a page server over the given store. */
function requestTestPage(
  assets: ReviewPageAssets | undefined,
  path: string,
  init: RequestInit = {},
  frameOrigins?: readonly string[],
) {
  const server = new ReviewPageServer({ loadAssets: async () => assets, frameOrigins });
  return server.handle(new Request(`${ORIGIN}${path}`, init));
}

/** Read a body whichever way it was encoded, the way a browser would. */
async function readTestBody(response: Response) {
  const bytes = await response.bytes();
  return new TextDecoder().decode(
    response.headers.get("content-encoding") === "gzip" ? Bun.gunzipSync(bytes) : bytes,
  );
}

for (const [label, createStore] of STORES) {
  describe(`review page server over ${label}`, () => {
    test("serves the same document, with no secret, for every session id", async () => {
      const assets = await createStore();
      const first = (await requestTestPage(assets, reviewPagePath("session-1")))!;
      const second = (await requestTestPage(assets, reviewPagePath("no-such-session")))!;

      expect(first.status).toBe(200);
      expect(second.status).toBe(200);
      const firstBody = await readTestBody(first);
      expect(await readTestBody(second)).toBe(firstBody);
      expect(firstBody).toBe(DOCUMENT);
      // A capability is 43 base64url characters; the document must contain nothing like one.
      expect(firstBody).not.toMatch(/[A-Za-z0-9_-]{43}/);
    });

    test("sends the page policy and security headers on the document", async () => {
      const response = (await requestTestPage(await createStore(), reviewPagePath("s")))!;

      expect(response.headers.get("content-type")).toBe("text/html; charset=utf-8");
      expect(response.headers.get("content-security-policy")).toBe(
        REVIEW_PAGE_CONTENT_SECURITY_POLICY,
      );
      // Images come only from blob URLs the page mints for previews; no remote or data: images.
      const imageSources = REVIEW_PAGE_CONTENT_SECURITY_POLICY.split("; ").filter((directive) =>
        directive.startsWith("img-src"),
      );
      expect(imageSources).toEqual(["img-src blob:"]);
      expect(REVIEW_PAGE_CONTENT_SECURITY_POLICY).not.toContain("data:");
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(response.headers.get("x-content-type-options")).toBe("nosniff");
      expect(response.headers.get("referrer-policy")).toBe("no-referrer");
      expect(response.headers.get("x-frame-options")).toBe("DENY");
      expect(response.headers.get("cross-origin-opener-policy")).toBe("same-origin");
      expect(response.headers.has("access-control-allow-origin")).toBe(false);
    });

    test("lets only the named origins frame the document", async () => {
      const assets = await createStore();
      const origins = ["http://127.0.0.1:8797", "http://localhost:8797"];
      const page = (await requestTestPage(assets, reviewPagePath("s"), {}, origins))!;
      const script = (await requestTestPage(assets, `/review-assets/${SCRIPT}`, {}, origins))!;

      expect(page.headers.get("content-security-policy")).toBe(
        REVIEW_PAGE_CONTENT_SECURITY_POLICY.replace(
          "frame-ancestors 'none'",
          `frame-ancestors ${origins.join(" ")}`,
        ),
      );
      expect(page.headers.has("x-frame-options")).toBe(false);
      expect(script.headers.get("x-frame-options")).toBe("DENY");
      expect(script.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
    });

    test("serves listed assets with their type and immutable caching", async () => {
      const assets = await createStore();
      const script = (await requestTestPage(assets, `/review-assets/${SCRIPT}`))!;
      const stylesheet = (await requestTestPage(assets, `/review-assets/${STYLESHEET}`))!;

      expect(script.status).toBe(200);
      expect(script.headers.get("content-type")).toBe("text/javascript; charset=utf-8");
      expect(script.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");
      expect(script.headers.get("x-content-type-options")).toBe("nosniff");
      expect(script.headers.get("cross-origin-resource-policy")).toBe("same-origin");
      expect(await readTestBody(script)).toBe("console.log('page');");
      expect(stylesheet.headers.get("content-type")).toBe("text/css; charset=utf-8");
      expect(await readTestBody(stylesheet)).toBe("body{margin:0}");
    });

    test("answers 404 for names the manifest does not list", async () => {
      const assets = await createStore();
      for (const path of [
        "/review-assets/unknown-000000.js",
        "/review-assets/unlisted.js",
        `/review-assets/${REVIEW_PAGE_MANIFEST_NAME}`,
        `/review-assets/${REVIEW_PAGE_DOCUMENT_NAME}`,
        "/review-assets/",
        "/review-assets",
      ]) {
        const response = (await requestTestPage(assets, path))!;
        expect(response.status).toBe(404);
        expect(response.headers.get("x-content-type-options")).toBe("nosniff");
      }
    });

    test("cannot be walked out of its prefixes", async () => {
      const assets = await createStore();
      for (const path of [
        "/review-assets/..%2Fmanifest.json",
        "/review-assets/%2e%2e%2fmanifest.json",
        "/review-assets/sub/main-abc123.js",
        "/review-assets/.%2E/package.json",
        "/review-assets/main-abc123.js%00",
        "/review/session-1/../../review-assets/unlisted.js",
        "/review/session-1/extra/",
        "/review/session-1",
        "/review/a%2Fb/",
        "/review/",
      ]) {
        const response = await requestTestPage(assets, path);
        // Either declined (normalized outside the prefixes) or refused; never a file.
        expect(response === undefined || response.status === 404).toBe(true);
      }
    });

    test("answers HEAD with headers and no body", async () => {
      const response = (await requestTestPage(await createStore(), `/review-assets/${SCRIPT}`, {
        method: "HEAD",
      }))!;

      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toBe("text/javascript; charset=utf-8");
      expect(Number(response.headers.get("content-length"))).toBeGreaterThan(0);
      expect((await response.bytes()).byteLength).toBe(0);
    });

    test("refuses methods other than GET and HEAD", async () => {
      const assets = await createStore();
      for (const method of ["POST", "PUT", "DELETE", "OPTIONS", "PATCH"]) {
        for (const path of [reviewPagePath("s"), `/review-assets/${SCRIPT}`]) {
          const response = (await requestTestPage(assets, path, { method }))!;
          expect(response.status).toBe(405);
          expect(response.headers.get("allow")).toBe("GET, HEAD");
        }
      }
    });
  });
}

describe("review page server encoding and availability", () => {
  test("serves archived files compressed only to clients that accept gzip", async () => {
    const assets = await STORES[1]![1]();
    const compressed = (await requestTestPage(assets, `/review-assets/${SCRIPT}`, {
      headers: { "accept-encoding": "gzip, deflate, br" },
    }))!;
    const plain = (await requestTestPage(assets, `/review-assets/${SCRIPT}`, {
      headers: { "accept-encoding": "identity, gzip;q=0" },
    }))!;

    expect(compressed.headers.get("content-encoding")).toBe("gzip");
    expect(compressed.headers.get("vary")).toBe("accept-encoding");
    expect(plain.headers.has("content-encoding")).toBe(false);
    expect(await plain.text()).toBe("console.log('page');");
  });

  test("answers 503 when this build carries no page", async () => {
    const response = (await requestTestPage(undefined, reviewPagePath("s")))!;

    expect(response.status).toBe(503);
    expect(response.headers.get("content-type")).toBe("text/plain; charset=utf-8");
  });

  // Finding: a rebuild's directory swap, or a deleted `dist/web`, left the document missing; the
  // route sent a zero-length body that threw when read instead of answering like an absent build.
  test("answers 503 when the build's document file is gone", async () => {
    const directory = createTestPageDirectory();
    const assets = directoryReviewPageAssets(directory)!;
    rmSync(join(directory, REVIEW_PAGE_DOCUMENT_NAME));

    for (const method of ["GET", "HEAD"]) {
      const response = (await requestTestPage(assets, reviewPagePath("s"), { method }))!;
      expect(response.status).toBe(503);
      expect(response.headers.get("content-type")).toBe("text/plain; charset=utf-8");
      expect(response.headers.get("cache-control")).toBe("no-store");
    }
    // Listed assets that are still on disk keep answering.
    expect((await requestTestPage(assets, `/review-assets/${SCRIPT}`))!.status).toBe(200);
  });

  test("declines every path outside its prefixes", async () => {
    const assets = await STORES[0]![1]();
    for (const path of [
      "/health",
      "/review-api/session-1/publication",
      "/reviewer/",
      "/review-assetsx/main.js",
      "/session-api",
    ]) {
      expect(await requestTestPage(assets, path)).toBeUndefined();
    }
  });
});

describe("review page inside the daemon", () => {
  const originalPort = process.env.HUNK_MCP_PORT;
  const originalHost = process.env.HUNK_MCP_HOST;
  const originalHunkRuntimeDir = process.env.HUNK_RUNTIME_DIR;
  const originalRuntimeDir = process.env.XDG_RUNTIME_DIR;
  const runtime = createTestRuntimeDir("hunk-page-daemon-runtime-");
  let stop: (() => void) | undefined;
  let origin = "";

  beforeAll(async () => {
    const listener = createServer();
    await new Promise<void>((resolve) => listener.listen(0, "127.0.0.1", () => resolve()));
    const address = listener.address();
    const port = typeof address === "object" && address ? address.port : 0;
    await new Promise<void>((resolve) => listener.close(() => resolve()));

    delete process.env.HUNK_RUNTIME_DIR;
    process.env.XDG_RUNTIME_DIR = runtime.path;
    process.env.HUNK_MCP_HOST = "127.0.0.1";
    process.env.HUNK_MCP_PORT = String(port);
    const assets = directoryReviewPageAssets(createTestPageDirectory());
    const server = await serveSessionBrokerDaemon({ loadReviewPageAssets: async () => assets });
    stop = () => server.stop(true);
    origin = `http://127.0.0.1:${port}`;
  });

  afterAll(async () => {
    stop?.();
    for (const [key, value] of [
      ["HUNK_MCP_PORT", originalPort],
      ["HUNK_MCP_HOST", originalHost],
      ["XDG_RUNTIME_DIR", originalRuntimeDir],
      ["HUNK_RUNTIME_DIR", originalHunkRuntimeDir],
    ] as const) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await runtime.cleanup();
  });

  test("serves the page on the daemon's origin", async () => {
    const response = await fetch(`${origin}${reviewPagePath("session-1")}`);

    expect(response.status).toBe(200);
    expect(await response.text()).toBe(DOCUMENT);
    expect(response.headers.get("content-security-policy")).toBe(
      REVIEW_PAGE_CONTENT_SECURITY_POLICY,
    );
  });

  test("runs the daemon's Host and Origin checks before the page", async () => {
    const wrongHost = await fetch(`${origin}${reviewPagePath("session-1")}`, {
      headers: { host: "evil.example" },
    });
    const wrongOrigin = await fetch(`${origin}/review-assets/${SCRIPT}`, {
      headers: { origin: "http://evil.example" },
    });

    expect(wrongHost.status).toBe(403);
    expect(wrongOrigin.status).toBe(403);
  });

  test("leaves the review API and the daemon's own routes unchanged", async () => {
    const api = await fetch(`${origin}/review-api/session-1/publication`);
    const health = await fetch(`${origin}/health`);
    const unknown = await fetch(`${origin}/not-a-route`);

    expect(api.status).toBe(401);
    expect(health.status).toBe(200);
    expect(unknown.status).toBe(404);
  });
});

describe("a daemon with a malformed frame origin", () => {
  test("keeps serving reviews, lets no page frame them, and says why", async () => {
    const runtime = createTestRuntimeDir("hunk-page-framing-runtime-");
    const listener = createServer();
    await new Promise<void>((resolve) => listener.listen(0, "127.0.0.1", () => resolve()));
    const address = listener.address();
    const port = typeof address === "object" && address ? address.port : 0;
    await new Promise<void>((resolve) => listener.close(() => resolve()));

    const settings: Record<string, string | undefined> = {
      HUNK_RUNTIME_DIR: undefined,
      XDG_RUNTIME_DIR: runtime.path,
      HUNK_MCP_HOST: "127.0.0.1",
      HUNK_MCP_PORT: String(port),
      HUNK_REVIEW_FRAME_ORIGINS: "http://localhost:8797/",
    };
    const originals = Object.keys(settings).map((key) => [key, process.env[key]] as const);
    const apply = (entries: Iterable<readonly [string, string | undefined]>) => {
      for (const [key, value] of entries) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    };
    const reported: string[] = [];
    const originalError = console.error;
    let stop: (() => void) | undefined;

    try {
      apply(Object.entries(settings));
      console.error = (...parts: unknown[]) => void reported.push(parts.join(" "));
      const assets = directoryReviewPageAssets(createTestPageDirectory());
      const server = await serveSessionBrokerDaemon({ loadReviewPageAssets: async () => assets });
      stop = () => server.stop(true);
      const response = await fetch(`http://127.0.0.1:${port}${reviewPagePath("session-1")}`);

      expect(response.status).toBe(200);
      expect(response.headers.get("content-security-policy")).toBe(
        REVIEW_PAGE_CONTENT_SECURITY_POLICY,
      );
      expect(response.headers.get("x-frame-options")).toBe("DENY");
      expect(reported.join("\n")).toContain("No page may frame a review on this daemon.");
    } finally {
      console.error = originalError;
      stop?.();
      apply(originals);
      await runtime.cleanup();
    }
  });
});

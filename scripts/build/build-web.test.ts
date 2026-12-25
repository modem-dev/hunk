import { describe, expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { currentDirectoryReviewPageAssets } from "../../packages/hunk/src/session/broker/reviewPageAssets";
import { ReviewPageServer } from "../../packages/hunk/src/session/broker/reviewPageServer";
import { reviewAssetPath } from "../../packages/hunk/src/session/reviewHttpProtocol";
import { BUNDLED_SHIKI_THEME_IDS } from "../../packages/hunk/src/core/theme/catalog";
import { TERMINAL_THEME_ID } from "../../packages/hunk/src/core/theme/terminalColors";
import { THEMES } from "../../packages/hunk/src/ui/themes";
import {
  buildWebThemeIndex,
  installBuild,
  moveSourceMaps,
  renderReviewPageDocument,
} from "./build-web";
import { REPO_ROOT } from "./package-paths";

/** Write a fake page build listing `assets` into `directory`. */
function writeTestBuild(directory: string, assets: string[]) {
  mkdirSync(directory, { recursive: true });
  writeFileSync(path.join(directory, "index.html"), assets.join("\n"));
  writeFileSync(
    path.join(directory, "manifest.json"),
    JSON.stringify({ formatVersion: 1, assets }),
  );
  for (const name of assets) {
    writeFileSync(path.join(directory, name), name);
  }
}

describe("installBuild", () => {
  // Intent: a page loaded before a dev rebuild still finds its hashed assets, and only the
  // one replaced generation is kept, so the build directory does not grow.
  test("keeps the replaced build's listed assets until the next build", () => {
    const root = mkdtempSync(path.join(os.tmpdir(), "hunk-build-web-"));
    const outdir = path.join(root, "web");
    const has = (name: string) => existsSync(path.join(outdir, name));

    try {
      writeTestBuild(outdir, ["main-a.js"]);
      writeFileSync(path.join(outdir, "unlisted.js"), "");
      writeTestBuild(path.join(root, "staging-b"), ["main-b.js"]);
      installBuild(path.join(root, "staging-b"), outdir);

      expect([has("main-a.js"), has("main-b.js")]).toEqual([true, true]);
      expect(has("unlisted.js")).toBe(false);

      writeTestBuild(path.join(root, "staging-c"), ["main-c.js"]);
      installBuild(path.join(root, "staging-c"), outdir);

      expect([has("main-a.js"), has("main-b.js"), has("main-c.js")]).toEqual([false, true, true]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  // Intent: a daemon reads the live manifest on every asset lookup, so recording the kept
  // assets replaces the file in one rename (a new inode) rather than rewriting it in place,
  // where a concurrent read could see it half-written.
  test("records the kept assets by replacing the manifest, not rewriting it", () => {
    const root = mkdtempSync(path.join(os.tmpdir(), "hunk-build-web-"));
    const outdir = path.join(root, "web");

    try {
      writeTestBuild(outdir, ["main-a.js"]);
      const staging = path.join(root, "staging-b");
      writeTestBuild(staging, ["main-b.js"]);
      const installedInode = statSync(path.join(staging, "manifest.json")).ino;
      installBuild(staging, outdir);

      const manifestPath = path.join(outdir, "manifest.json");
      expect(JSON.parse(readFileSync(manifestPath, "utf8")).retained).toEqual(["main-a.js"]);
      expect(statSync(manifestPath).ino).not.toBe(installedInode);
      expect(readdirSync(outdir).filter((name) => name.endsWith(".tmp"))).toEqual([]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  // Intent: the daemon serves only names a manifest records, so a kept asset must be recorded
  // to reach an open page; unknown names and the generation before it still 404.
  test("serves the replaced build's assets through the page server after a rebuild", async () => {
    const root = mkdtempSync(path.join(os.tmpdir(), "hunk-build-web-"));
    const outdir = path.join(root, "web");
    const server = new ReviewPageServer({
      loadAssets: async () => currentDirectoryReviewPageAssets(outdir),
    });
    const status = async (name: string) =>
      (await server.handle(new Request(`http://127.0.0.1${reviewAssetPath(name)}`)))!.status;

    try {
      writeTestBuild(outdir, ["chunk-a.js"]);
      expect(await status("chunk-a.js")).toBe(200);
      writeTestBuild(path.join(root, "staging-b"), ["chunk-b.js"]);
      installBuild(path.join(root, "staging-b"), outdir);

      expect(await status("chunk-a.js")).toBe(200);
      expect(await status("chunk-b.js")).toBe(200);
      expect(await status("chunk-unknown.js")).toBe(404);

      writeTestBuild(path.join(root, "staging-c"), ["chunk-c.js"]);
      installBuild(path.join(root, "staging-c"), outdir);
      expect(await status("chunk-a.js")).toBe(404);
      expect(await status("chunk-b.js")).toBe(200);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("moveSourceMaps", () => {
  // Intent: the coverage build's maps never reach the served directory, whose names the page
  // server validates, and resolve to repository-relative sources wherever they are read.
  test("moves each map out of the build with repository-relative sources", () => {
    const root = mkdtempSync(path.join(os.tmpdir(), "hunk-source-maps-"));
    const staging = path.join(root, "web.staging");
    const sourcemapDir = path.join(root, "sourcemaps");

    try {
      mkdirSync(staging, { recursive: true });
      mkdirSync(sourcemapDir, { recursive: true });
      writeFileSync(path.join(sourcemapDir, "stale-old.js.map"), "{}");
      writeFileSync(path.join(staging, "main-abc.js"), "code");
      writeFileSync(
        path.join(staging, "main-abc.js.map"),
        JSON.stringify({
          version: 3,
          sources: ["../packages/hunk/src/web/main.tsx", "../node_modules/react/index.js"],
          sourcesContent: ["source", "source"],
          mappings: "AAAA",
        }),
      );

      moveSourceMaps(staging, sourcemapDir);

      expect(readdirSync(staging)).toEqual(["main-abc.js"]);
      expect(readdirSync(sourcemapDir)).toEqual(["main-abc.js.map"]);
      const map = JSON.parse(readFileSync(path.join(sourcemapDir, "main-abc.js.map"), "utf8"));
      const fromRepository = (relative: string) =>
        path.relative(REPO_ROOT, path.join(root, relative)).replaceAll("\\", "/");
      expect(map).toEqual({
        version: 3,
        sources: [
          fromRepository("packages/hunk/src/web/main.tsx"),
          fromRepository("node_modules/react/index.js"),
        ],
        mappings: "AAAA",
      });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("buildWebThemeIndex", () => {
  // Intent: the browser gets the terminal's own resolved tokens for every built-in theme,
  // so there is no second derivation to drift, and the terminal theme is left out.
  test("carries every built-in theme's tokens as the terminal resolves them", () => {
    const index = buildWebThemeIndex();

    expect(index.themes.map((theme) => theme.id)).toEqual([...BUNDLED_SHIKI_THEME_IDS]);
    expect(index.themes.some((theme) => theme.id === TERMINAL_THEME_ID)).toBe(false);
    for (const [position, theme] of index.themes.entries()) {
      const source = THEMES[position]!;
      expect(theme.appearance).toBe(source.appearance);
      expect(theme.tokens.addedBg).toBe(source.addedBg);
      expect(theme.tokens.fileNew).toBe(source.fileNew);
      expect(Object.values(theme.tokens).every((value) => typeof value === "string")).toBe(true);
    }
  });
});

describe("renderReviewPageDocument", () => {
  test("names the theme index and loads only hashed assets", () => {
    const html = renderReviewPageDocument("main-1.js", ["main-1.css"], "themes-1.json");

    expect(html).toContain('<meta name="hunk-theme-index" content="/review-assets/themes-1.json">');
    expect(html).toContain('<script type="module" src="/review-assets/main-1.js">');
    expect(html).not.toMatch(/<script>|<style>|style="/);
  });
});

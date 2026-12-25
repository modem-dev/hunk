#!/usr/bin/env bun

/**
 * Runs the browser review suite while recording which client source lines it executes.
 *
 * Builds the page into `packages/hunk/dist/web` with external source maps written to
 * `coverage/web/sourcemaps`, then runs Playwright with `HUNK_WEB_COVERAGE_DIR` set so
 * `test/web/webTest.ts` records V8 coverage for every page and writes per-worker lcov files to
 * `coverage/web/lcov`. `bun run coverage:report` merges them with the Bun suite's coverage.
 * The build left behind differs from `bun run build:web` only by a source-map debug id comment
 * in each script. Extra arguments are forwarded to `playwright test`.
 */

import { rmSync } from "node:fs";
import path from "node:path";
import { buildWebAssets } from "../build/build-web";
import { REPO_ROOT } from "../build/package-paths";
import { WEB_COVERAGE_DIR_ENV } from "./coverage/v8-coverage";

const WEB_COVERAGE_DIR = path.join(REPO_ROOT, "coverage", "web");

/** Build the page with source maps, run Playwright, and return its exit code. */
export async function main(args = process.argv.slice(2)) {
  rmSync(WEB_COVERAGE_DIR, { recursive: true, force: true });
  await buildWebAssets({ sourcemapDir: path.join(WEB_COVERAGE_DIR, "sourcemaps") });

  const proc = Bun.spawn(
    [
      process.execPath,
      "run",
      "playwright",
      "test",
      "--config",
      "test/web/playwright.config.ts",
      "--trace",
      "off",
      ...args,
    ],
    {
      cwd: REPO_ROOT,
      env: { ...process.env, [WEB_COVERAGE_DIR_ENV]: WEB_COVERAGE_DIR },
      stdin: "inherit",
      stdout: "inherit",
      stderr: "inherit",
    },
  );
  return proc.exited;
}

if (import.meta.main) {
  process.exitCode = await main();
}

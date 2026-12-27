/**
 * Supplies the Playwright `test` and `expect` every browser review suite imports.
 *
 * With `HUNK_WEB_COVERAGE_DIR` unset, `test` behaves exactly like Playwright's own. When
 * `bun run test:web:coverage` sets it, every page any test opens records precise V8 coverage:
 * the fixture-owned page, pages a test opens in that context, and pages in contexts a test
 * creates from `browser`. Each page's coverage is collected before the page or its context
 * closes, mapped through the source maps the coverage build wrote to
 * `<dir>/sourcemaps`, and accumulated per worker; the worker writes
 * `<dir>/lcov/worker-<index>-<pid>.info` when it ends.
 *
 * Suites must import `test` from here rather than from `@playwright/test`, or their pages go
 * unmeasured; `webTest.test.ts` enforces that.
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  expect,
  test as base,
  type Browser,
  type BrowserContext,
  type Page,
} from "@playwright/test";
import { formatLcov, type LineCoverage } from "../../scripts/test/coverage/lcov";
import {
  addV8CoverageLines,
  decodeSourceMapPositions,
  WEB_COVERAGE_DIR_ENV,
  type SourceMapPositions,
  type SourceMapV3,
} from "../../scripts/test/coverage/v8-coverage";

export { expect };

/** Return true for a source path the coverage report measures. */
function isPackageSource(source: string) {
  return source.startsWith("packages/") && !source.includes("/node_modules/");
}

/** Accumulates the browser coverage of every page one Playwright worker drives. */
class WebCoverageRecorder {
  readonly coverage: LineCoverage = new Map();
  private readonly started = new Map<Page, Promise<boolean>>();
  private readonly positionsByScript = new Map<string, SourceMapPositions | null>();

  constructor(private readonly sourcemapDir: string) {}

  /** Measure every page `context` opens, and collect them before it closes. */
  trackContext(context: BrowserContext) {
    context.on("page", (page) => this.trackPage(page));
    for (const page of context.pages()) this.trackPage(page);

    const close = context.close.bind(context);
    context.close = async (...args) => {
      await Promise.all(context.pages().map((page) => this.collect(page)));
      return close(...args);
    };
  }

  /** Start measuring `page` and return when it is recording. */
  trackPage(page: Page) {
    let started = this.started.get(page);
    if (started) return started;

    started = page.coverage
      .startJSCoverage({ resetOnNavigation: false })
      .then(() => true)
      .catch(() => false);
    this.started.set(page, started);

    const close = page.close.bind(page);
    page.close = async (...args) => {
      await this.collect(page);
      return close(...args);
    };
    return started;
  }

  /** Stop measuring `page` and add its coverage; later calls do nothing. */
  private async collect(page: Page) {
    const started = this.started.get(page);
    if (!started) return;
    this.started.delete(page);
    if (!(await started) || page.isClosed()) return;

    for (const entry of await page.coverage.stopJSCoverage()) {
      const positions = this.positionsFor(entry.url, entry.source);
      if (positions) addV8CoverageLines(this.coverage, entry.functions, positions, isPackageSource);
    }
  }

  /** Decode the source map of the served script at `url`, or null for scripts without one. */
  private positionsFor(url: string, source: string | undefined) {
    const scriptName = new URL(url).pathname.split("/").at(-1) ?? "";
    if (this.positionsByScript.has(scriptName)) return this.positionsByScript.get(scriptName)!;

    const mapPath = join(this.sourcemapDir, `${scriptName}.map`);
    const positions =
      source !== undefined && scriptName.endsWith(".js") && existsSync(mapPath)
        ? decodeSourceMapPositions(JSON.parse(readFileSync(mapPath, "utf8")) as SourceMapV3, source)
        : null;
    this.positionsByScript.set(scriptName, positions);
    return positions;
  }
}

/** The recorder measuring each worker's browser, when the run records coverage. */
const recorders = new WeakMap<Browser, WebCoverageRecorder>();

/** Route every context `browser` creates, including through `newPage`, to `recorder`. */
function measureBrowserContexts(browser: Browser, recorder: WebCoverageRecorder) {
  recorders.set(browser, recorder);

  const newContext = browser.newContext.bind(browser);
  browser.newContext = async (...args) => {
    const context = await newContext(...args);
    recorder.trackContext(context);
    return context;
  };
}

export const test = base.extend({
  browser: [
    async ({ browser }, use, workerInfo) => {
      const directory = process.env[WEB_COVERAGE_DIR_ENV];
      if (!directory) {
        await use(browser);
        return;
      }

      const recorder = new WebCoverageRecorder(join(directory, "sourcemaps"));
      measureBrowserContexts(browser, recorder);
      await use(browser);

      const outputDir = join(directory, "lcov");
      mkdirSync(outputDir, { recursive: true });
      writeFileSync(
        join(outputDir, `worker-${workerInfo.workerIndex}-${process.pid}.info`),
        formatLcov(recorder.coverage),
      );
    },
    { scope: "worker" },
  ],

  page: async ({ browser, page }, use) => {
    // Waiting here guarantees the fixture page records from its first navigation.
    await recorders.get(browser)?.trackPage(page);
    await use(page);
  },
});

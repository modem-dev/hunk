#!/usr/bin/env bun

/**
 * Merges the recorded coverage of every suite and reports line totals for every package.
 *
 * `bun run test:coverage` and `bun run test:web:coverage` leave `*.info` files under `coverage/`;
 * this merges whichever exist, writes `coverage/lcov.info`, and prints totals per area plus the
 * files with the most uncovered lines. Each module's executable lines come from its source, not from
 * the recordings, so a module no suite loaded and a function the browser build dropped both count as
 * uncovered instead of going missing from the total.
 *
 * Options:
 *   --min <percent>  Exit with a failure when total line coverage is below this percentage.
 *   --top <count>    List this many files with the most uncovered lines (default 15).
 */

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { REPO_ROOT } from "../../build/package-paths";
import { addLcov, formatLcov, type LineCoverage } from "./lcov";
import { decodeSourceMapPositions, type SourceMapV3 } from "./v8-coverage";

const COVERAGE_DIR = path.join(REPO_ROOT, "coverage");
const MERGED_REPORT_NAME = "lcov.info";
const DEFAULT_TOP = 15;

/** Covered and executable line counts for one file or group of files. */
export interface LineTotals {
  name: string;
  covered: number;
  total: number;
}

/** Return true for a repository-relative path whose lines the report counts. */
export function isMeasuredSource(source: string) {
  return (
    /^packages\/[^/]+\/src\/.+\.(?:[cm]?[jt]s|[jt]sx)$/.test(source) &&
    !/\.(?:test\.[cm]?[jt]sx?|d\.[cm]?ts)$/.test(source)
  );
}

/** List every measured source under `root` as sorted repository-relative paths. */
export function listMeasuredSources(root = REPO_ROOT) {
  return [...new Bun.Glob("packages/*/src/**/*").scanSync({ cwd: root })]
    .map((source) => source.replaceAll("\\", "/"))
    .filter(isMeasuredSource)
    .sort();
}

/**
 * Return true for a line that only closes a block or a parameter list.
 *
 * Bun's coverage omits these although its source maps name them. Dropping them everywhere gives a
 * file the same line total whichever suite loaded it.
 */
function isClosingLine(text: string) {
  return /^\}$|^[)}](?:[:)].*)? \{$/.test(text.trim());
}

/**
 * Return the 1-based lines of a module that produce code, without running it.
 *
 * Bun's own coverage counts the lines its transpiler maps, so this reads the same source map. A
 * module that only declares types has no executable lines.
 */
export async function findExecutableLines(modulePath: string) {
  const result = await Bun.build({
    entrypoints: [modulePath],
    target: "bun",
    sourcemap: "external",
    // An unused private function is still untested code, so it must stay in the map.
    treeShaking: false,
    // Imports stay unresolved: only this module's own statements are of interest.
    plugins: [
      {
        name: "externalize-imports",
        setup(build) {
          build.onResolve({ filter: /.*/ }, (args) =>
            args.importer ? { path: args.path, external: true } : undefined,
          );
        },
      },
    ],
  });

  const script = result.outputs.find((output) => output.kind === "entry-point");
  if (!script?.sourcemap) throw new Error(`No source map for ${modulePath}`);
  const map = JSON.parse(await script.sourcemap.text()) as SourceMapV3;
  const { positions } = decodeSourceMapPositions(map, await script.text());

  const text = readFileSync(modulePath, "utf8").split("\n");
  return [...new Set(positions.map((position) => position.line))]
    .filter((line) => !isClosingLine(text[line - 1] ?? "}"))
    .sort((left, right) => left - right);
}

/** Merge every suite's lcov file under `directory`, ignoring the merged report itself. */
export function readRecordedCoverage(directory: string) {
  const coverage: LineCoverage = new Map();
  const reports = existsSync(directory)
    ? [...new Bun.Glob("**/*.info").scanSync({ cwd: directory })]
        .filter((name) => name !== MERGED_REPORT_NAME)
        .sort()
    : [];

  for (const name of reports) addLcov(coverage, readFileSync(path.join(directory, name), "utf8"));
  return { coverage, reports };
}

/**
 * Return the coverage of `sources` alone, with every executable line present.
 *
 * Lines without a recorded count are uncovered. The browser build maps no position for some lines
 * it does run, such as imports it inlines, so browser-only modules read slightly low, never high.
 */
export async function completeCoverage(
  recorded: LineCoverage,
  sources: string[],
  root = REPO_ROOT,
): Promise<LineCoverage> {
  const complete: LineCoverage = new Map();

  for (const source of sources) {
    const recordedLines = recorded.get(source);
    const executable = await findExecutableLines(path.join(root, source));
    if (executable.length === 0) continue;
    complete.set(source, new Map(executable.map((line) => [line, recordedLines?.get(line) ?? 0])));
  }

  return complete;
}

/** Name the area a source is reported under: a package, or a directory within `packages/hunk`. */
export function coverageArea(source: string) {
  const [, packageName, , directory, ...rest] = source.split("/");
  if (packageName !== "hunk") return `packages/${packageName}`;
  return rest.length > 0 ? `packages/hunk/src/${directory}` : "packages/hunk/src";
}

/** Sum line totals by the name `nameOf` gives each source. */
export function sumLines(coverage: LineCoverage, nameOf: (source: string) => string) {
  const groups = new Map<string, LineTotals>();
  for (const [source, lines] of coverage) {
    const name = nameOf(source);
    const totals = groups.get(name) ?? { name, covered: 0, total: 0 };
    totals.total += lines.size;
    for (const count of lines.values()) if (count > 0) totals.covered += 1;
    groups.set(name, totals);
  }
  return [...groups.values()].sort((left, right) => (left.name < right.name ? -1 : 1));
}

/** Format one covered/total pair as an aligned report row. */
function formatRow({ name, covered, total }: LineTotals) {
  // Rounding down keeps a total just under the threshold from printing as having met it.
  const percent = (Math.floor((covered / total) * 10_000) / 100).toFixed(2);
  return `${`${percent}%`.padStart(8)}  ${`${covered}/${total}`.padStart(13)}  ${name}`;
}

/** Return true when `totals` reaches `minimum` percent. */
export function meetsMinimum({ covered, total }: LineTotals, minimum: number) {
  return covered * 100 >= minimum * total;
}

/** Format per-area totals, the files with the most uncovered lines, and the overall total. */
export function formatCoverageReport(coverage: LineCoverage, top = DEFAULT_TOP) {
  const uncovered = ({ covered, total }: LineTotals) => total - covered;
  const files = sumLines(coverage, (source) => source)
    .filter((file) => uncovered(file) > 0)
    .sort((left, right) => uncovered(right) - uncovered(left))
    .slice(0, top);
  const [total] = sumLines(coverage, () => "total");
  if (!total) throw new Error("No measured source has executable lines.");

  const report = [
    "Line coverage by area",
    ...sumLines(coverage, coverageArea).map(formatRow),
    ...(files.length > 0 ? ["", "Most uncovered lines", ...files.map(formatRow)] : []),
    "",
    formatRow(total),
  ].join("\n");
  return { report, total };
}

/** Parse a non-negative number option, or throw naming it. */
function parseNumberOption(name: string, value: string) {
  const parsed = Number(value);
  if (value.trim() === "" || !Number.isFinite(parsed) || parsed < 0) {
    throw new Error(`--${name} needs a non-negative number, not "${value}".`);
  }
  return parsed;
}

/** Print the merged report and return the process exit code. */
export async function main(args = process.argv.slice(2)) {
  const { values } = parseArgs({
    args,
    options: { min: { type: "string" }, top: { type: "string" } },
    strict: true,
  });
  const minimum = values.min === undefined ? undefined : parseNumberOption("min", values.min);
  const top = values.top === undefined ? DEFAULT_TOP : parseNumberOption("top", values.top);

  const { coverage: recorded, reports } = readRecordedCoverage(COVERAGE_DIR);
  if (reports.length === 0) {
    console.error(
      "No recorded coverage. Run `bun run test:coverage` or `bun run test:web:coverage`.",
    );
    return 1;
  }

  const coverage = await completeCoverage(recorded, listMeasuredSources());
  writeFileSync(path.join(COVERAGE_DIR, MERGED_REPORT_NAME), formatLcov(coverage));
  const { report, total } = formatCoverageReport(coverage, top);
  console.log(report);

  if (minimum !== undefined && !meetsMinimum(total, minimum)) {
    console.error(`Line coverage is below the required ${minimum}%.`);
    return 1;
  }
  return 0;
}

if (import.meta.main) {
  process.exitCode = await main();
}

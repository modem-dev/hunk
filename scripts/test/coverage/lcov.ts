/**
 * Reads, merges, and writes the line records of lcov reports.
 *
 * Both coverage producers speak this format: Bun writes it for the default suite, and
 * `test/web/webTest.ts` writes it for browser pages. Only `SF` and `DA` records matter here, since
 * the report measures lines and derives its own totals. This module stays free of Bun APIs because
 * Playwright loads it under Node.
 */

/** Execution counts by 1-based line, for each repository-relative source path. */
export type LineCoverage = Map<string, Map<number, number>>;

/** Return the line counts recorded for `source`, creating an empty record when it is new. */
export function lineCountsFor(coverage: LineCoverage, source: string) {
  let lines = coverage.get(source);
  if (!lines) {
    lines = new Map();
    coverage.set(source, lines);
  }
  return lines;
}

/**
 * Add one lcov report's line counts to `coverage`.
 *
 * Counts for a line that several reports measured are summed, so the line is covered when any of
 * them executed it.
 */
export function addLcov(coverage: LineCoverage, report: string) {
  let lines: Map<number, number> | undefined;

  for (const record of report.split(/\r?\n/)) {
    if (record.startsWith("SF:")) {
      lines = lineCountsFor(coverage, record.slice("SF:".length).replaceAll("\\", "/"));
    } else if (record === "end_of_record") {
      lines = undefined;
    } else if (lines && record.startsWith("DA:")) {
      const [line, count] = record.slice("DA:".length).split(",").map(Number);
      if (!Number.isSafeInteger(line) || !Number.isFinite(count)) {
        throw new Error(`Malformed lcov line record: ${record}`);
      }
      lines.set(line!, (lines.get(line!) ?? 0) + count!);
    }
  }
}

/** Format line counts as an lcov report with sources and lines in order. */
export function formatLcov(coverage: LineCoverage) {
  const records: string[] = [];

  for (const source of [...coverage.keys()].sort()) {
    const lines = [...coverage.get(source)!].sort(([left], [right]) => left - right);
    records.push(
      "TN:",
      `SF:${source}`,
      ...lines.map(([line, count]) => `DA:${line},${count}`),
      `LF:${lines.length}`,
      `LH:${lines.filter(([, count]) => count > 0).length}`,
      "end_of_record",
    );
  }

  return records.length > 0 ? `${records.join("\n")}\n` : "";
}

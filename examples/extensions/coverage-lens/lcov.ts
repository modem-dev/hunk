/** Execution counts for one source file, keyed by one-based line. */
export type LineHits = ReadonlyMap<number, number>;

export interface LcovReport {
  readonly files: ReadonlyMap<string, LineHits>;
  /** File extensions the report measures, which tells "never loaded" apart from "not code". */
  readonly measuredExtensions: ReadonlySet<string>;
  /** Entries whose path lies outside the repository. */
  readonly unmatchedPaths: number;
}

/** Return a path's lower-case extension including its dot, or an empty string. */
export function pathExtension(path: string) {
  return /\.[^./\\]+$/.exec(path)?.[0].toLowerCase() ?? "";
}

/**
 * Parse an LCOV tracefile into per-line hits.
 *
 * A file may appear once per test name, so repeated `DA` records add up. Throws when the text holds
 * no `SF` record or a line record is malformed, because a half-read report would show tested lines
 * as untested.
 */
export function parseLcov(
  text: string,
  resolvePath: (reported: string) => string | null,
): LcovReport {
  const files = new Map<string, Map<number, number>>();
  const measuredExtensions = new Set<string>();
  let unmatchedPaths = 0;
  let sources = 0;
  let open = false;
  let current: Map<number, number> | null = null;
  let lineNumber = 0;

  for (let start = 0; start < text.length; ) {
    const newline = text.indexOf("\n", start);
    const end = newline === -1 ? text.length : newline;
    const record = text.slice(start, end).trim();
    start = end + 1;
    lineNumber += 1;

    if (record.startsWith("SF:")) {
      sources += 1;
      open = true;
      const reported = record.slice(3);
      const path = resolvePath(reported);
      measuredExtensions.add(pathExtension(reported));

      if (path === null) {
        unmatchedPaths += 1;
        current = null;
      } else {
        current = files.get(path) ?? new Map();
        files.set(path, current);
      }
      continue;
    }

    if (record === "end_of_record") {
      open = false;
      current = null;
      continue;
    }

    if (!record.startsWith("DA:")) continue;
    const data = /^DA:(\d+),(-?\d+)(?:,.*)?$/.exec(record);
    if (!data || !open) throw new Error(`line ${lineNumber} is not a valid LCOV record`);
    if (!current) continue;

    const line = Number(data[1]);
    // Some tools write negative counts for lines whose counters overflowed.
    current.set(line, (current.get(line) ?? 0) + Math.max(0, Number(data[2])));
  }

  if (sources === 0) throw new Error("it has no SF records, so it is not an LCOV report");
  if (open) throw new Error("it ends in the middle of a record");
  return { files, measuredExtensions, unmatchedPaths };
}

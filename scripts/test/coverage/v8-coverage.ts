/**
 * Maps V8's execution counts for a generated script back to the source lines behind it.
 *
 * V8 reports nested character ranges of the minified script, while the coverage report counts
 * source lines. The script's source map names a source line for each generated position, so a line
 * takes the highest count found at any position it produced. This module stays free of Bun APIs
 * because Playwright loads it under Node.
 */

import { lineCountsFor, type LineCoverage } from "./lcov";

/** Names the directory a browser coverage run records into; unset means coverage is off. */
export const WEB_COVERAGE_DIR_ENV = "HUNK_WEB_COVERAGE_DIR";

/** The source map fields that position lookups read. */
export interface SourceMapV3 {
  sources: string[];
  mappings: string;
}

/** Source positions of a generated script, ordered by character offset in the script. */
export interface SourceMapPositions {
  sources: string[];
  positions: { offset: number; source: number; line: number }[];
}

/** One function's ranges as V8's profiler reports them, outermost first. */
export interface V8FunctionCoverage {
  ranges: { startOffset: number; endOffset: number; count: number }[];
}

const BASE64_DIGITS = new Map(
  [..."ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/"].map(
    (digit, value) => [digit, value] as const,
  ),
);

/** Decode one mapping segment's base64 VLQ fields. */
function decodeSegment(segment: string) {
  const fields: number[] = [];
  let value = 0;
  let shift = 0;

  for (const character of segment) {
    const digit = BASE64_DIGITS.get(character);
    if (digit === undefined) throw new Error(`Invalid source map segment: ${segment}`);

    value += (digit & 31) << shift;
    if (digit & 32) {
      shift += 5;
      continue;
    }

    fields.push(value & 1 ? -(value >>> 1) : value >>> 1);
    value = 0;
    shift = 0;
  }

  return fields;
}

/** Return the offset at which each line of `script` starts. */
function lineStartOffsets(script: string) {
  const starts = [0];
  for (let index = script.indexOf("\n"); index >= 0; index = script.indexOf("\n", index + 1)) {
    starts.push(index + 1);
  }
  return starts;
}

/** Resolve a source map's positions to character offsets in `script` and 1-based source lines. */
export function decodeSourceMapPositions(map: SourceMapV3, script: string): SourceMapPositions {
  const starts = lineStartOffsets(script);
  const positions: SourceMapPositions["positions"] = [];
  let source = 0;
  let sourceLine = 0;

  for (const [generatedLine, segments] of map.mappings.split(";").entries()) {
    const start = starts[generatedLine];
    let column = 0;

    for (const segment of segments.split(",")) {
      if (!segment) continue;

      // Columns restart on each generated line; every other field is relative to the last segment.
      const fields = decodeSegment(segment);
      column += fields[0]!;
      if (fields.length < 4) continue;
      source += fields[1]!;
      sourceLine += fields[2]!;

      if (start !== undefined) {
        positions.push({ offset: start + column, source, line: sourceLine + 1 });
      }
    }
  }

  positions.sort((left, right) => left.offset - right.offset);
  return { sources: map.sources, positions };
}

/**
 * Add one script execution to `coverage`, for the sources `includesSource` accepts.
 *
 * Every mapped line of an accepted source is recorded, with a zero count when V8 never ran it.
 */
export function addV8CoverageLines(
  coverage: LineCoverage,
  functions: V8FunctionCoverage[],
  { sources, positions }: SourceMapPositions,
  includesSource: (source: string) => boolean,
) {
  const included = sources.map(includesSource);
  const executed: LineCoverage = new Map();

  // V8 ranges nest without crossing, so a stack in this order always has the innermost on top.
  const ranges = functions
    .flatMap((fn) => fn.ranges)
    .sort(
      (left, right) => left.startOffset - right.startOffset || right.endOffset - left.endOffset,
    );
  const enclosing: typeof ranges = [];
  let next = 0;

  for (const { offset, source, line } of positions) {
    while (next < ranges.length && ranges[next]!.startOffset <= offset) {
      const range = ranges[next++]!;
      while (enclosing.length > 0 && enclosing.at(-1)!.endOffset <= range.startOffset) {
        enclosing.pop();
      }
      enclosing.push(range);
    }
    while (enclosing.length > 0 && enclosing.at(-1)!.endOffset <= offset) enclosing.pop();
    if (!included[source]) continue;

    const lines = lineCountsFor(executed, sources[source]!);
    lines.set(line, Math.max(lines.get(line) ?? 0, enclosing.at(-1)?.count ?? 0));
  }

  for (const [source, lines] of executed) {
    const totals = lineCountsFor(coverage, source);
    for (const [line, count] of lines) totals.set(line, (totals.get(line) ?? 0) + count);
  }
}

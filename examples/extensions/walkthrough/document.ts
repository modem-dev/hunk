/**
 * Turns resolved source files into the two inputs built-in `hunk patch` reads: a patch whose hunks
 * hold only context lines, and an `--agent-context` sidecar carrying the tour's notes.
 *
 * Pure. Hunk addresses a context line by either side's number, so old and new numbering both equal
 * the real file's line numbers and session commands can use the numbers an editor shows.
 */
import { HunkExtensionUserError } from "hunkdiff/extension";
import type { LineRange } from "./targets";

/** A note pinned to a line span of one file. */
export interface WalkNote {
  readonly range?: LineRange;
  readonly summary: string;
  readonly detail?: string;
}

/** One file to show, already read, with every range asked for across the walk. */
export interface WalkFile {
  /** Slash-separated path from the review root. */
  readonly path: string;
  readonly text: string;
  /** Empty means the whole file. */
  readonly ranges: readonly LineRange[];
  readonly notes: readonly WalkNote[];
}

/** Splits text into lines without inventing one after a final newline. */
function splitLines(text: string): { lines: string[]; endsWithNewline: boolean } {
  const normalized = text.replaceAll("\r\n", "\n");
  const endsWithNewline = normalized.endsWith("\n");
  const lines = normalized === "" ? [] : normalized.split("\n");
  if (endsWithNewline) lines.pop();
  return { lines, endsWithNewline };
}

/** Clamps a range's end to the file and refuses one that starts past it. */
function clampRange(range: LineRange, lineCount: number, path: string): LineRange {
  if (range.start > lineCount) {
    throw new HunkExtensionUserError(
      `${path} has ${lineCount} lines, so it cannot start at line ${range.start}.`,
    );
  }
  return { start: range.start, end: Math.min(range.end, lineCount) };
}

/** Sorts ranges and joins those that overlap or touch, as unified-diff hunks must. */
export function mergeRanges(ranges: readonly LineRange[]): LineRange[] {
  const merged: LineRange[] = [];
  for (const range of [...ranges].sort((a, b) => a.start - b.start)) {
    const previous = merged.at(-1);
    if (previous && range.start <= previous.end + 1) {
      merged[merged.length - 1] = {
        start: previous.start,
        end: Math.max(previous.end, range.end),
      };
    } else {
      merged.push(range);
    }
  }
  return merged;
}

/** Builds one file's patch section from context lines only. */
function buildFilePatch(file: WalkFile): string {
  const { lines, endsWithNewline } = splitLines(file.text);
  if (lines.length === 0) {
    throw new HunkExtensionUserError(`${file.path} is empty, so there is nothing to walk through.`);
  }

  const whole = { start: 1, end: lines.length };
  const ranges = file.ranges.length === 0 ? [whole] : file.ranges;
  const path = file.path.replaceAll("\\", "\\\\");
  const out = [`diff --git a/${path} b/${path}`, `--- a/${path}`, `+++ b/${path}`];

  for (const { start, end } of mergeRanges(
    ranges.map((range) => clampRange(range, lines.length, file.path)),
  )) {
    const span = `${start},${end - start + 1}`;
    out.push(`@@ -${span} +${span} @@`);
    for (const line of lines.slice(start - 1, end)) out.push(` ${line}`);
    if (end === lines.length && !endsWithNewline) out.push("\\ No newline at end of file");
  }
  return `${out.join("\n")}\n`;
}

/** Builds the patch that shows every file in walk order. */
export function buildWalkPatch(files: readonly WalkFile[]): string {
  return files.map(buildFilePatch).join("");
}

/** Builds the sidecar for a tour's notes, or `null` when no stop carries one. */
export function buildWalkSidecar(files: readonly WalkFile[], author?: string): string | null {
  if (files.every((file) => file.notes.length === 0)) return null;

  return JSON.stringify({
    version: 1,
    files: files.map((file) => {
      const lineCount = splitLines(file.text).lines.length;
      return {
        path: file.path,
        annotations: file.notes.map((note) => {
          // A note on a whole file sits at its top rather than spanning every line.
          const range = note.range
            ? clampRange(note.range, lineCount, file.path)
            : { start: 1, end: 1 };
          return {
            newRange: [range.start, range.end],
            summary: note.summary,
            rationale: note.detail,
            author,
          };
        }),
      };
    }),
  });
}

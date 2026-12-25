import { describe, expect, test } from "bun:test";
import { lines } from "../../../../../test/helpers/diff-helpers";
import { createTestPatchedDiffFile } from "../../../../../test/helpers/search-fixtures";
import { projectReviewDocument } from "../../core/review/document";
import type { ReviewFile } from "../../core/review/types";
import { FindSession, type FindFile, type FindMatch } from "./findSession";

/** Project one reviewed file from its two texts. */
function createTestFindFile(path: string, before: string[], after: string[]): ReviewFile {
  return projectReviewDocument([createTestPatchedDiffFile(path, lines(...before), lines(...after))])
    .files[0]!;
}

const alpha = createTestFindFile(
  "alpha.ts",
  ["keep foo", "old foo", "tail"],
  ["keep foo", "new foo foo", "tail"],
);
const beta = createTestFindFile("beta.ts", ["one"], ["Foo two"]);
const gamma = createTestFindFile("gamma.ts", ["nothing"], ["here"]);

/** The stream's entries for some files; a string is a file still loading. */
function entries(...files: (ReviewFile | string)[]): FindFile[] {
  return files.map((file) => (typeof file === "string" ? { key: file } : { key: file.key, file }));
}

/** A session over some files, all counted, with an optional query and start. */
function createTestSession(files: FindFile[], query: string, fromKey?: string) {
  const session = new FindSession();
  session.setFiles(files, "unified");
  session.setQuery(query, fromKey === undefined ? undefined : { fileKey: fromKey });
  session.scan(Number.POSITIVE_INFINITY);
  return session;
}

/** Name one match as `path:side:line@start`. */
function label(match: FindMatch | undefined) {
  if (!match) return undefined;
  const { side, lineNumber, matchRange } = match.target.line;
  return `${match.target.path}:${side}:${lineNumber}@${matchRange[0]}`;
}

describe("FindSession", () => {
  test("walks every match once in drawn order and wraps", () => {
    const session = createTestSession(entries(alpha, gamma, beta), "foo", alpha.key);
    const visited = [label(session.settle())];
    for (let index = 0; index < 5; index += 1) {
      session.step("forward", undefined);
      visited.push(label(session.settle()));
    }

    // The unchanged first line counts once, though split view draws it in both columns.
    expect(visited).toEqual([
      "alpha.ts:new:1@5",
      "alpha.ts:old:2@4",
      "alpha.ts:new:2@4",
      "alpha.ts:new:2@8",
      "beta.ts:new:1@0",
      "alpha.ts:new:1@5",
    ]);
    expect(session.status()).toEqual({ index: 1, total: 5, counted: true });

    session.step("backward", undefined);
    expect(label(session.settle())).toBe("beta.ts:new:1@0");
    expect(session.status().index).toBe(5);
  });

  test("starts at the first match at or after the line on screen", () => {
    const session = new FindSession();
    session.setFiles(entries(alpha, beta), "unified");
    session.setQuery("foo", { fileKey: alpha.key, line: { side: "new", line: 2 } });
    session.scan(Number.POSITIVE_INFINITY);
    expect(label(session.settle())).toBe("alpha.ts:new:2@4");

    // A position past the file's last line starts in the next file.
    session.setQuery("foo", {
      fileKey: alpha.key,
      line: { side: "new", line: Number.POSITIVE_INFINITY },
    });
    session.scan(Number.POSITIVE_INFINITY);
    expect(label(session.settle())).toBe("beta.ts:new:1@0");
  });

  test("uses smart case and ends on a blank query", () => {
    const session = createTestSession(entries(alpha, beta), "Foo", alpha.key);
    expect(label(session.settle())).toBe("beta.ts:new:1@0");
    expect(session.status().total).toBe(1);

    session.setQuery("  ", { fileKey: alpha.key });
    expect(session.settle()).toBeUndefined();
    expect(session.status()).toEqual({ total: 0, counted: true });
    expect(session.marksFor(beta.key)).toBeUndefined();
  });

  test("moves to the first match before the whole review is counted", () => {
    const session = new FindSession();
    session.setFiles(entries(gamma, alpha, beta), "unified");
    session.setQuery("foo", { fileKey: alpha.key });

    // One file per slice: the file the reader is on comes first.
    let time = 0;
    const done = session.scan(0, () => time++);
    expect(done).toBe(false);
    expect(label(session.settle())).toBe("alpha.ts:new:1@5");
    expect(session.status()).toEqual({ index: 1, total: 4, counted: false });
  });

  test("picks up a file that lands later, and moves there when nothing matched before", () => {
    const loading = entries(gamma, beta.key);
    const session = createTestSession(loading, "foo", gamma.key);
    expect(session.settle()).toBeUndefined();

    session.setFiles(entries(gamma, beta), "unified");
    session.scan(Number.POSITIVE_INFINITY);
    expect(label(session.settle())).toBe("beta.ts:new:1@0");
  });

  test("does not move to a late file once the reader has gone elsewhere", () => {
    const session = createTestSession(entries(gamma, beta.key), "foo", gamma.key);
    session.settle();
    session.cancelMove();

    session.setFiles(entries(gamma, beta), "unified");
    session.scan(Number.POSITIVE_INFINITY);
    expect(session.settle()).toBeUndefined();
    expect(session.status()).toEqual({ total: 1, counted: true });
  });

  test("keeps the current match across a layout change and a reload", () => {
    const files = entries(alpha, beta);
    const session = createTestSession(files, "foo", alpha.key);
    session.settle();
    session.step("forward", undefined);
    session.settle();
    session.step("forward", undefined);
    expect(label(session.settle())).toBe("alpha.ts:new:2@4");

    session.setFiles(files, "split");
    expect(label(session.current)).toBe("alpha.ts:new:2@4");

    // The same content arrives as new objects.
    session.setFiles(entries({ ...alpha }, { ...beta }), "split");
    session.scan(Number.POSITIVE_INFINITY);
    expect(session.settle()).toBeUndefined();
    expect(session.status()).toEqual({ index: 3, total: 5, counted: true });
  });

  test("forgets a current match whose file the filter removes", () => {
    const session = createTestSession(entries(alpha, beta), "foo", alpha.key);
    session.settle();

    session.setFiles(entries(beta), "unified");
    expect(session.current).toBeUndefined();
    expect(session.status()).toEqual({ total: 1, counted: true });
    session.step("forward", { fileKey: alpha.key });
    expect(label(session.settle())).toBe("beta.ts:new:1@0");
  });

  test("marks every match, one of them current, and keeps unchanged marks", () => {
    const session = createTestSession(entries(alpha, beta), "foo", alpha.key);
    session.settle();
    expect(session.marksFor(alpha.key)).toEqual([
      { side: "new", line: 1, start: 5, end: 8, tone: "current" },
      { side: "old", line: 2, start: 4, end: 7, tone: "match" },
      { side: "new", line: 2, start: 4, end: 7, tone: "match" },
      { side: "new", line: 2, start: 8, end: 11, tone: "match" },
    ]);

    const untouched = session.marksFor(beta.key);
    session.step("forward", undefined);
    session.settle();
    expect(session.marksFor(beta.key)).toBe(untouched!);
    expect(session.marksFor(alpha.key)?.map((mark) => mark.tone)).toEqual([
      "match",
      "current",
      "match",
      "match",
    ]);
  });

  test("bounds the marks painted around the current match, but counts them all", () => {
    const wide = createTestFindFile("wide.ts", ["one"], ["e".repeat(5_000)]);
    const long = createTestFindFile("long.ts", ["one"], Array<string>(5_000).fill("e"));
    for (const [file, limit] of [
      [wide, 100],
      [long, 2_000],
    ] as const) {
      const session = createTestSession(entries(file), "e", file.key);
      session.settle();
      session.step("backward", undefined);
      session.settle();
      expect(session.status().total).toBeGreaterThanOrEqual(5_000);
      const marks = session.marksFor(file.key)!;
      expect(marks.length).toBeLessThanOrEqual(limit + 1);
      expect(marks.filter((mark) => mark.tone === "current")).toHaveLength(1);
    }
  });

  test("ignores a file that draws no hunks", () => {
    const tooLarge: ReviewFile = { ...alpha, hunks: [] };
    const session = createTestSession(entries(tooLarge), "foo", tooLarge.key);
    expect(session.settle()).toBeUndefined();
    expect(session.status().total).toBe(0);
  });
});

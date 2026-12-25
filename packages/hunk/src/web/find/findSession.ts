/**
 * Holds one find-in-diff search over the files the page shows: the query, how many matches each
 * file holds, and the current match.
 *
 * Matching, smart case, and visiting order are `core/review/search.ts`, shared with the terminal's
 * content search. This module adds what a long review needs. Files are counted in slices
 * (`scan`), starting with the file the reader is on, so typing over thousands of files never holds
 * the page up; only the counts are kept, and a file's matches are built when the reader steps
 * into it or it is painted. A move that depends on a file not counted yet waits as a request
 * and settles as soon as the counts decide it (`settle`).
 *
 * The files are the stream's, in order, including ones still loading: a file that lands is
 * counted then, and a reload keeps the query and finds the current match again. Pure state with
 * no DOM and no timers; `findController.ts` drives it.
 */
import type { ReviewRowLayout } from "../../core/review/geometry";
import {
  collectReviewSearchMarks,
  compileReviewSearch,
  countReviewSearchMatches,
  findReviewSearchTargets,
  parseReviewPatchLines,
  reviewSearchLineOrderKey,
  stepToReviewSearchTarget,
  type ReviewSearchDirection,
  type ReviewSearchMark,
  type ReviewSearchRange,
  type ReviewSearchTarget,
} from "../../core/review/search";
import type { ReviewFile, ReviewSide } from "../../core/review/types";
import type { ReviewAgentHighlight } from "../../session/reviewSharedState";

/** The most marks one file and one line paint at once; more would hold the page while they draw. */
const MAX_PAINTED_MARKS_PER_FILE = 2_000;
const MAX_PAINTED_MARKS_PER_LINE = 100;

/** One place in the stream, in order; `file` is absent while it loads. */
export interface FindFile {
  key: string;
  file?: ReviewFile;
}

/** Where a search starts: a file, and the first line on screen when the reader is inside it. */
export interface FindPosition {
  fileKey: string;
  line?: { side: ReviewSide; line: number };
}

/** One match, addressed by its file and its target there. */
export interface FindMatch {
  fileKey: string;
  target: ReviewSearchTarget;
}

/** What the find bar says about the search. */
export interface FindStatus {
  /** One-based place of the current match, when there is one. */
  index?: number;
  total: number;
  /** False while loaded files are still being counted. */
  counted: boolean;
}

/** A move waiting for the counts that decide it. */
interface FindRequest {
  direction: ReviewSearchDirection;
  /** Absent to continue from the current match. */
  from?: FindPosition;
}

/** The outcome of looking for a match before every file is counted. */
type FindSeek = FindMatch | "none" | "uncounted";

/** Whether two targets are the same occurrence, whatever layout ordered them. */
function sameOccurrence(left: ReviewSearchTarget, right: ReviewSearchTarget) {
  return (
    left.hunkIndex === right.hunkIndex &&
    left.line.offset === right.line.offset &&
    left.line.matchRange[0] === right.line.matchRange[0] &&
    left.line.text === right.line.text
  );
}

/** Keep at most `limit` marks, the ones around the current match, or the first ones without it. */
function marksAround(marks: readonly ReviewSearchMark[], limit: number) {
  if (marks.length <= limit) return marks;
  const current = marks.findIndex((mark) => mark.tone === "current");
  const start = Math.max(0, Math.min(current - (limit >> 1), marks.length - limit));
  return marks.slice(start, start + limit);
}

/**
 * Bound one file's marks before they are painted. Each mark is measured and drawn on its own, so
 * a one-letter query over a long file or a minified line would hold the page for many seconds.
 * The count and stepping still cover every match.
 */
function boundMarks(marks: readonly ReviewSearchMark[]) {
  const byLine = new Map<string, ReviewSearchMark[]>();
  for (const mark of marks) {
    const key = `${mark.side}:${mark.line}`;
    const line = byLine.get(key);
    if (line) line.push(mark);
    else byLine.set(key, [mark]);
  }
  return marksAround(
    [...byLine.values()].flatMap((line) => marksAround(line, MAX_PAINTED_MARKS_PER_LINE)),
    MAX_PAINTED_MARKS_PER_FILE,
  );
}

/** One search over the page's visible files. */
export class FindSession {
  private files: readonly FindFile[] = [];
  private layout: ReviewRowLayout = "unified";
  private rawQuery = "";
  private locate: ((line: string) => ReviewSearchRange[]) | undefined;
  /** Matches per counted file, by file object: a reload brings new objects. */
  private counts = new Map<ReviewFile, number>();
  private targets = new Map<ReviewFile, ReviewSearchTarget[]>();
  private marks = new Map<
    ReviewFile,
    { current: ReviewSearchTarget | undefined; marks: ReviewAgentHighlight[] }
  >();
  private uncounted: ReviewFile[] = [];
  private currentMatch: FindMatch | undefined;
  private request: FindRequest | undefined;

  /** The query as typed. */
  get query() {
    return this.rawQuery;
  }

  /** The current match, if the reader has moved to one. */
  get current() {
    return this.currentMatch;
  }

  /** Whether loaded files are still to be counted. */
  get scanning() {
    return this.uncounted.length > 0;
  }

  /**
   * Search for new text. With `from`, move to the first match at or after it, or going backward
   * the last one before it; without, only count and mark, leaving the reader where they are. A
   * blank query ends the search.
   */
  setQuery(query: string, from?: FindPosition, direction: ReviewSearchDirection = "forward") {
    this.rawQuery = query;
    const compiled = compileReviewSearch(query, "literal");
    this.locate = compiled.ok ? compiled.locate : undefined;
    this.counts.clear();
    this.targets.clear();
    this.marks.clear();
    this.currentMatch = undefined;
    this.request = this.locate && from ? { direction, from } : undefined;
    this.queueUncounted(from?.fileKey);
  }

  /** Adopt the stream's files and layout, keeping the current match where it still exists. */
  setFiles(files: readonly FindFile[], layout: ReviewRowLayout) {
    if (files === this.files && layout === this.layout) return;
    if (layout !== this.layout) this.targets.clear();
    this.files = files;
    this.layout = layout;

    // Forget files that left, so a long session of reloads does not keep every generation.
    const shown = new Set(files.map((entry) => entry.file));
    for (const cache of [this.counts, this.targets, this.marks]) {
      for (const file of Array.from(cache.keys())) if (!shown.has(file)) cache.delete(file);
    }

    this.queueUncounted(this.request?.from?.fileKey ?? this.currentMatch?.fileKey);
    this.currentMatch = this.relocate(this.currentMatch);
  }

  /**
   * Ask for the next or previous match. Continues from the current match, or from `from` when
   * there is none. `settle` answers it.
   */
  step(direction: ReviewSearchDirection, from: FindPosition | undefined) {
    if (!this.locate) return;
    this.request = { direction, ...(this.currentMatch || !from ? {} : { from }) };
  }

  /** Count files for at most `budgetMs`, at least one per call. Returns whether all are counted. */
  scan(budgetMs: number, now: () => number = () => performance.now()) {
    if (!this.locate) return true;
    const deadline = now() + budgetMs;
    while (this.uncounted.length > 0) {
      const file = this.uncounted.pop()!;
      this.counts.set(file, countReviewSearchMatches(this.searchFile(file), this.locate));
      if (now() >= deadline) break;
    }
    return this.uncounted.length === 0;
  }

  /** Answer a waiting move once the counts decide it; returns the match moved to. */
  settle(): FindMatch | undefined {
    if (!this.request) return undefined;
    const found = this.seek(this.request);
    // A search that found nothing keeps waiting only while files that could match are missing.
    if (found === "uncounted") return undefined;
    if (found === "none") {
      if (this.files.every((entry) => entry.file)) this.request = undefined;
      return undefined;
    }
    this.request = undefined;
    this.currentMatch = found;
    return found;
  }

  /** Stop waiting for a first match, because the reader went elsewhere. */
  cancelMove() {
    this.request = undefined;
  }

  /** The current match's place and the total, over the files counted so far. */
  status(): FindStatus {
    let total = 0;
    let before = 0;
    for (const { key, file } of this.files) {
      if (key === this.currentMatch?.fileKey) before = total;
      total += (file && this.counts.get(file)) ?? 0;
    }
    const counted = !this.scanning;
    const current = this.currentMatch;
    if (!current) return { total, counted };

    const file = this.files.find((entry) => entry.key === current.fileKey)?.file;
    const place = file ? this.targetsOf(file).indexOf(current.target) : -1;
    return place < 0 ? { total, counted } : { index: before + place + 1, total, counted };
  }

  /** The marks to paint on one file, the same array until they change; none is `undefined`. */
  marksFor(fileKey: string): ReviewAgentHighlight[] | undefined {
    const file = this.files.find((entry) => entry.key === fileKey)?.file;
    if (!file || !this.locate || file.hunks.length === 0) return undefined;
    const current = this.currentMatch?.fileKey === fileKey ? this.currentMatch.target : undefined;
    const cached = this.marks.get(file);
    if (cached && cached.current === current) {
      return cached.marks.length > 0 ? cached.marks : undefined;
    }

    const found = collectReviewSearchMarks(
      this.searchFile(file),
      this.locate,
      current
        ? {
            fileId: file.key,
            hunkIndex: current.hunkIndex,
            lineOffset: current.line.offset,
            matchStart: current.line.matchRange[0],
          }
        : null,
    );
    const marks = boundMarks(found).map(({ side, line, range, tone }) => ({
      side,
      line,
      start: range[0],
      end: range[1],
      tone,
    }));
    this.marks.set(file, { current, marks });
    return marks.length > 0 ? marks : undefined;
  }

  /** One file as the shared search reads it, addressed by its stable key. */
  private searchFile(file: ReviewFile) {
    return { id: file.key, path: file.path, patch: file.patch };
  }

  /** Queue every loaded file without a count, the starting file first and the rest after it. */
  private queueUncounted(startKey: string | undefined) {
    this.uncounted = [];
    if (!this.locate) return;
    const start = Math.max(
      0,
      this.files.findIndex((entry) => entry.key === startKey),
    );
    const ordered = [...this.files.slice(start), ...this.files.slice(0, start)];
    for (const { file } of ordered) {
      if (!file || this.counts.has(file)) continue;
      // A file that draws no hunks (binary, too large) has no line to show a match on.
      if (file.hunks.length === 0) this.counts.set(file, 0);
      else this.uncounted.push(file);
    }
    this.uncounted.reverse();
  }

  /** One file's matches in the order the layout draws them. */
  private targetsOf(file: ReviewFile) {
    let targets = this.targets.get(file);
    if (!targets && this.locate && file.hunks.length > 0) {
      targets = findReviewSearchTargets([this.searchFile(file)], this.locate, this.layout);
      this.targets.set(file, targets);
    }
    return targets ?? [];
  }

  /** Find the match one request leads to, walking outward from its file and wrapping. */
  private seek({ direction, from }: FindRequest): FindSeek {
    const current = this.currentMatch;
    const startKey = from?.fileKey ?? current?.fileKey;
    const start = this.files.findIndex((entry) => entry.key === startKey);
    const step = direction === "forward" ? 1 : -1;
    const count = this.files.length;

    /** A file's first or last match in walking order. */
    const edgeOf = (entry: FindFile): FindSeek => {
      if (!entry.file) return "none";
      const matches = this.counts.get(entry.file);
      if (matches === undefined) return "uncounted";
      const target = matches > 0 ? this.targetsOf(entry.file).at(step > 0 ? 0 : -1) : undefined;
      return target ? { fileKey: entry.key, target } : "none";
    };

    // Inside the starting file, only matches beyond the position count until the walk wraps.
    const startFile = this.files[start]?.file;
    if (startFile) {
      const rank = from ? this.rankOf(startFile, from) : current!.target.rank;
      const targets = this.targetsOf(startFile);
      const within = stepToReviewSearchTarget(targets, rank, direction);
      if (within && !within.wrapped) {
        return { fileKey: startKey!, target: targets[within.index]! };
      }
    }

    const origin = start < 0 ? (step > 0 ? -1 : count) : start;
    for (let distance = 1; distance <= count; distance += 1) {
      const entry = this.files[(((origin + step * distance) % count) + count) % count]!;
      const found = edgeOf(entry);
      if (found !== "none") return found;
    }
    return "none";
  }

  /** The rank just before one position in a file, so a match on its first line counts as ahead. */
  private rankOf(file: ReviewFile, { line }: FindPosition): readonly number[] {
    if (!line) return [0, -1];
    // An expanded gap line is outside the patch; the next patch line on its side stands for it.
    const start = parseReviewPatchLines(file.patch).find(
      (candidate) => candidate.side === line.side && (candidate.lineNumber ?? 0) >= line.line,
    );
    return start
      ? [0, start.hunkIndex, ...reviewSearchLineOrderKey(start, this.layout), -1]
      : [0, Number.POSITIVE_INFINITY];
  }

  /** Find a match again after the files or the layout changed, or the nearest one after it. */
  private relocate(match: FindMatch | undefined): FindMatch | undefined {
    const file = match && this.files.find((entry) => entry.key === match.fileKey)?.file;
    if (!match || !file) return undefined;
    const targets = this.targetsOf(file);
    const same = targets.find((target) => sameOccurrence(target, match.target));
    if (same) return { fileKey: match.fileKey, target: same };
    const next = stepToReviewSearchTarget(targets, [...match.target.rank, -1], "forward");
    return next ? { fileKey: match.fileKey, target: targets[next.index]! } : undefined;
  }
}

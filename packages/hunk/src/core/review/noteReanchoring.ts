/**
 * Follows a saved note's lines from one version of a reviewed file to the next.
 *
 * A reload replaces the document under notes that address lines by number, so an edit above a
 * note leaves it beside unrelated code. This module finds where the note's unchanged lines are
 * now, and answers nothing when it cannot tell; the reducer decides what an unanswered note
 * becomes.
 *
 * It is synchronous and reads only what both documents carry: the lines inside their hunks. A
 * line in a collapsed or expanded gap, before or after the reload, is therefore never followed.
 *
 * Text alone is weak evidence, because `}` or `return;` may repeat out of sight between hunks.
 * A match therefore needs a landmark: a line that one version shows once and that names the same
 * line in the other.
 *
 * - An unchanged line is named by its old-side number and text, as long as both versions diff
 *   against the same old file.
 * - An added or deleted line is named by its text, which must be unique among the changed lines.
 *   A diff shows all of those, so none can repeat it out of sight.
 *
 * The note's lines, and every line between them and the landmark, must be the same in both.
 */
import { resolveReviewNoteAnchor } from "./anchors";
import type {
  ReviewFile,
  ReviewLineAddress,
  ReviewLineRange,
  ReviewRangeAnchor,
  ReviewSide,
} from "./types";

interface ShownLine {
  text: string;
  changed: boolean;
  /** The line's old-side number; absent for an added line. */
  oldLine?: number;
}

type ShownLines = ReadonlyMap<number, ShownLine>;

/** Collect the lines one file's hunks show on one side, by line number. */
function shownReviewLines(file: ReviewFile, side: ReviewSide): ShownLines {
  const shown = new Map<number, ShownLine>();
  const sideLines = side === "new" ? file.additionLines : file.deletionLines;

  for (const hunk of file.hunks) {
    let oldLine = hunk.deletionStart;
    let newLine = hunk.additionStart;
    for (const block of hunk.hunkContent) {
      const changed = block.type === "change";
      const oldCount = changed ? block.deletions : block.lines;
      const newCount = changed ? block.additions : block.lines;
      const count = side === "new" ? newCount : oldCount;
      const lineIndex = side === "new" ? block.additionLineIndex : block.deletionLineIndex;

      for (let offset = 0; offset < count; offset += 1) {
        const text = sideLines[lineIndex + offset];
        if (text === undefined) continue;
        shown.set((side === "new" ? newLine : oldLine) + offset, {
          // A last line without a newline gains one when lines are appended below it.
          text: text.replace(/\r?\n$/, ""),
          changed,
          ...(side === "old" || !changed ? { oldLine: oldLine + offset } : {}),
        });
      }
      oldLine += oldCount;
      newLine += newCount;
    }
  }
  return shown;
}

/** Return whether every old-side line both versions show reads the same in each. */
function oldSideAgrees(previousOld: ShownLines, nextOld: ShownLines) {
  for (const [line, { text }] of previousOld) {
    const other = nextOld.get(line);
    if (other && other.text !== text) return false;
  }
  return true;
}

/** Name one shown line so the same line has the same name in the other version, if it can. */
function landmarkName({ text, changed, oldLine }: ShownLine, sameOldSide: boolean) {
  if (sameOldSide && oldLine !== undefined) return `${oldLine}:${text}`;
  // Brackets and blank lines come and go with the code around them; they identify nothing.
  return changed && /[\p{L}\p{N}]/u.test(text) ? `changed:${text}` : undefined;
}

/** Index one version's landmarks by name; null marks a name more than one line carries. */
function landmarkLines(shown: ShownLines, sameOldSide: boolean) {
  const lines = new Map<string, number | null>();
  for (const [line, content] of shown) {
    const name = landmarkName(content, sameOldSide);
    if (name !== undefined) lines.set(name, lines.has(name) ? null : line);
  }
  return lines;
}

/** Build the function that says how far one side's line range moved, if that is certain. */
function createSideTracker(previous: ShownLines, next: ShownLines, sameOldSide: boolean) {
  const previousLandmarks = landmarkLines(previous, sameOldSide);
  const nextLandmarks = landmarkLines(next, sameOldSide);

  /** Say how far one line moved when it is a landmark in both versions. */
  const landmarkOffset = (line: number) => {
    const content = previous.get(line);
    const name = content && landmarkName(content, sameOldSide);
    if (name === undefined || previousLandmarks.get(name) !== line) return undefined;
    const nextLine = nextLandmarks.get(name);
    return nextLine == null ? undefined : nextLine - line;
  };

  /** Return whether every line from `from` through `to` is the same line after moving. */
  const unchanged = (from: number, to: number, offset: number) => {
    for (let line = from; line <= to; line += 1) {
      const before = previous.get(line);
      const after = next.get(line + offset);
      if (!before || before.text !== after?.text) return false;
      // Two different lines of one old file are not the same line, however alike they read.
      if (
        sameOldSide &&
        before.oldLine !== undefined &&
        after.oldLine !== undefined &&
        before.oldLine !== after.oldLine
      ) {
        return false;
      }
    }
    return true;
  };

  /**
   * Return whether the range's text repeats next to it as often after moving as before.
   *
   * With a landmark on one side only, a copy inserted on the other side could be the original:
   * `a }` becoming `a } }` does not say which bracket is new.
   */
  const sameRepeats = (start: number, end: number, offset: number, direction: 1 | -1) => {
    const length = end - start + 1;
    const countRepeats = (shown: ShownLines, from: number) => {
      let copies = 0;
      for (;;) {
        const base = from + direction * length * (copies + 1);
        for (let index = 0; index < length; index += 1) {
          const line = shown.get(base + index);
          if (!line || line.text !== previous.get(start + index)?.text) return copies;
        }
        copies += 1;
      }
    };
    return countRepeats(previous, start) === countRepeats(next, start + offset);
  };

  /**
   * Compare how the code beside a range moved with the range's own offset, looking one way.
   *
   * Text can be unique among the changed lines of both versions and still be a different line:
   * `return null;` fixed in one function and written in another. Answers undefined when no
   * landmark on that side is in both versions.
   */
  const neighborAgrees = (from: number, step: 1 | -1, offset: number) => {
    if (!previous.has(from)) return next.has(from + offset) ? undefined : true;
    for (let line = from; previous.has(line); line += step) {
      const other = landmarkOffset(line);
      if (other !== undefined) return other === offset;
    }
    return undefined;
  };

  return ([start, end]: ReviewLineRange): number | undefined => {
    const offsets = new Set<number>();

    // Nearest landmark at or after the range's start, then at or before its end.
    for (let line = start; previous.has(line); line += 1) {
      const offset = landmarkOffset(line);
      if (offset === undefined) continue;
      const settled = line <= end || sameRepeats(start, end, offset, -1);
      if (settled && unchanged(start, Math.max(end, line), offset)) offsets.add(offset);
      break;
    }
    for (let line = end; previous.has(line); line -= 1) {
      const offset = landmarkOffset(line);
      if (offset === undefined) continue;
      const settled = line >= start || sameRepeats(start, end, offset, 1);
      if (settled && unchanged(Math.min(start, line), end, offset)) offsets.add(offset);
      break;
    }

    // Two answers mean the lines were duplicated or split apart; either would be a guess.
    if (offsets.size !== 1) return undefined;
    const offset = [...offsets][0]!;
    // Code inserted directly above or below leaves one side behind, so one agreeing side is enough.
    const beside = [neighborAgrees(start - 1, -1, offset), neighborAgrees(end + 1, 1, offset)];
    return beside.includes(false) && !beside.includes(true) ? undefined : offset;
  };
}

/** Finds where one anchor's lines are in the reloaded file, or undefined when unsure. */
export type ReviewAnchorTracker = (anchor: ReviewRangeAnchor) => ReviewRangeAnchor | undefined;

/**
 * Build the tracker for one file that came back with different content.
 *
 * An anchor is followed as a whole: when it spans both sides and either side is unsure, neither
 * moves. Hunk ownership is re-resolved from the new geometry.
 */
export function createReviewAnchorTracker(
  previous: ReviewFile,
  next: ReviewFile,
): ReviewAnchorTracker {
  const previousOld = shownReviewLines(previous, "old");
  const nextOld = shownReviewLines(next, "old");
  const sameOldSide = oldSideAgrees(previousOld, nextOld);
  const sideOffset = {
    old: createSideTracker(previousOld, nextOld, sameOldSide),
    new: createSideTracker(
      shownReviewLines(previous, "new"),
      shownReviewLines(next, "new"),
      sameOldSide,
    ),
  };

  return (anchor) => {
    const { oldRange, newRange, preferred, ownerHunkIndex } = anchor;
    const oldOffset = oldRange && sideOffset.old(oldRange);
    const newOffset = newRange && sideOffset.new(newRange);
    if (
      (!oldRange && !newRange) ||
      (oldRange && oldOffset === undefined) ||
      (newRange && newOffset === undefined)
    ) {
      return undefined;
    }

    const preferredOffset = preferred?.side === "old" ? oldOffset : newOffset;
    if (preferred && preferredOffset === undefined) return undefined;
    return resolveReviewNoteAnchor(next.hunks, {
      ...(oldRange ? { oldRange: shiftRange(oldRange, oldOffset!) } : {}),
      ...(newRange ? { newRange: shiftRange(newRange, newOffset!) } : {}),
      ...(preferred ? { preferred: shiftAddress(preferred, preferredOffset!) } : {}),
      ...(ownerHunkIndex !== undefined ? { fallbackOwnerHunkIndex: ownerHunkIndex } : {}),
    });
  };
}

/** Move one inclusive range by a line offset. */
function shiftRange([start, end]: ReviewLineRange, offset: number): ReviewLineRange {
  return [start + offset, end + offset];
}

/** Move one line address by a line offset. */
function shiftAddress({ side, line }: ReviewLineAddress, offset: number): ReviewLineAddress {
  return { side, line: line + offset };
}

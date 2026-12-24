/**
 * Quotes the diff lines a note covers, for text read away from the diff.
 *
 * Lines come from the file's hunks, plus the gaps the reviewer expanded when their source is
 * loaded. A note on a line neither holds has no excerpt: its line reference still names it.
 */
import { reviewExpandedGapContents, reviewFileWithExpandedGaps } from "./expansion";
import { selectExpandedGapIdsByFileKey } from "./selectors";
import type { ReviewState } from "./state";
import type { ReviewFile, ReviewLineRange, ReviewNote } from "./types";

/** Whether an optional inclusive range names one line. */
function rangeIncludes(range: ReviewLineRange | undefined, line: number) {
  return range !== undefined && line >= range[0] && line <= range[1];
}

/** Fold every gap the reviewer opened into the file's hunks, when its source is loaded. */
function fileWithOpenedGaps(
  state: Pick<ReviewState, "expandedGaps" | "sourceStatusByFileKey">,
  file: ReviewFile,
) {
  const source = state.sourceStatusByFileKey[file.key];
  if (source?.kind !== "loaded") return file;
  const gapIds = [...(selectExpandedGapIdsByFileKey(state)[file.key] ?? [])];
  return reviewFileWithExpandedGaps(file, reviewExpandedGapContents(file, gapIds, source.text));
}

/** The lines one note covers, in diff order, each with its `+`, `-`, or space prefix. */
export function reviewNoteDiffExcerpt(
  state: Pick<ReviewState, "document" | "expandedGaps" | "sourceStatusByFileKey">,
  note: Pick<ReviewNote, "fileKey" | "anchor">,
): string[] {
  const { oldRange, newRange } = note.anchor;
  const stored = state.document.files.find((file) => file.key === note.fileKey);
  if (!stored || (!oldRange && !newRange)) return [];

  const file = fileWithOpenedGaps(state, stored);
  const excerpt: string[] = [];
  const quote = (prefix: string, text: string | undefined) => {
    if (text !== undefined) excerpt.push(`${prefix}${text.replace(/\r?\n$/, "")}`);
  };

  for (const hunk of file.hunks) {
    // Line numbers and line-array indices advance together within one hunk.
    const oldLine = (index: number) => hunk.deletionStart + index - hunk.deletionLineIndex;
    const newLine = (index: number) => hunk.additionStart + index - hunk.additionLineIndex;

    for (const block of hunk.hunkContent) {
      if (block.type === "context") {
        for (let offset = 0; offset < block.lines; offset += 1) {
          const oldIndex = block.deletionLineIndex + offset;
          const newIndex = block.additionLineIndex + offset;
          if (
            rangeIncludes(oldRange, oldLine(oldIndex)) ||
            rangeIncludes(newRange, newLine(newIndex))
          ) {
            quote(" ", file.additionLines[newIndex] ?? file.deletionLines[oldIndex]);
          }
        }
        continue;
      }

      for (let offset = 0; offset < block.deletions; offset += 1) {
        const index = block.deletionLineIndex + offset;
        if (rangeIncludes(oldRange, oldLine(index))) quote("-", file.deletionLines[index]);
      }
      for (let offset = 0; offset < block.additions; offset += 1) {
        const index = block.additionLineIndex + offset;
        if (rangeIncludes(newRange, newLine(index))) quote("+", file.additionLines[index]);
      }
    }
  }
  return excerpt;
}

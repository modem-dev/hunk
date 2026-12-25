/**
 * Walks one file's patch in rendered order as runs of rows instead of individual rows.
 *
 * `diffRows.ts` expands each block into the rows it paints, while `diffSectionExtent.ts` only
 * counts them. Sharing the walk keeps the two from disagreeing about which rows a patch draws.
 */
import type { FileDiffMetadata, Hunk } from "@pierre/diffs";
import {
  reviewLeadingGap,
  reviewTrailingGap,
  type ReviewGapAddress,
} from "../../core/review/expansion";

/** A run of code lines, addressed by where each side starts in the patch and in the file. */
interface DiffLineBlock {
  hunkIndex: number;
  /** Old-side lines in the run; a context run counts the same lines on both sides. */
  deletions: number;
  /** New-side lines in the run; a context run counts the same lines on both sides. */
  additions: number;
  deletionLineIndex: number;
  additionLineIndex: number;
  deletionLineNumber: number;
  additionLineNumber: number;
}

export type DiffRowBlock =
  | { kind: "gap"; gap: ReviewGapAddress }
  | { kind: "hunk-header"; hunkIndex: number; hunk: Hunk }
  | ({ kind: "context" } & DiffLineBlock)
  | ({ kind: "change" } & DiffLineBlock);

/**
 * Yield every block one file draws, top to bottom.
 *
 * A hunk scope suppresses collapsed gaps along with the hunks it leaves out.
 */
export function* diffRowBlocks(
  metadata: FileDiffMetadata,
  visibleHunkIndexes?: ReadonlySet<number>,
): Generator<DiffRowBlock, void, undefined> {
  for (const [hunkIndex, hunk] of metadata.hunks.entries()) {
    if (visibleHunkIndexes && !visibleHunkIndexes.has(hunkIndex)) continue;

    const leadingGap = visibleHunkIndexes ? undefined : reviewLeadingGap(metadata, hunkIndex);
    if (leadingGap) {
      yield { kind: "gap", gap: leadingGap };
    }

    yield { kind: "hunk-header", hunkIndex, hunk };

    let deletionLineIndex = hunk.deletionLineIndex;
    let additionLineIndex = hunk.additionLineIndex;
    let deletionLineNumber = hunk.deletionStart;
    let additionLineNumber = hunk.additionStart;

    for (const content of hunk.hunkContent) {
      const isContext = content.type === "context";
      const deletions = isContext ? content.lines : content.deletions;
      const additions = isContext ? content.lines : content.additions;

      yield {
        kind: isContext ? "context" : "change",
        hunkIndex,
        deletions,
        additions,
        deletionLineIndex,
        additionLineIndex,
        deletionLineNumber,
        additionLineNumber,
      };

      deletionLineIndex += deletions;
      additionLineIndex += additions;
      deletionLineNumber += deletions;
      additionLineNumber += additions;
    }
  }

  const trailingGap = visibleHunkIndexes ? undefined : reviewTrailingGap(metadata);
  if (trailingGap) {
    yield { kind: "gap", gap: trailingGap };
  }
}

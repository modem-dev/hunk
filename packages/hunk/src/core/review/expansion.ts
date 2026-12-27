/**
 * Collapsed-gap addressing: which file lines an expandable gap covers.
 *
 * A gap is addressed by a stable id (`before:<hunkIndex>` / `trailing:<hunkIndex>`) and
 * resolves to one inclusive line range per side. Renderers draw those ranges, expansion
 * slices source text with them, and note validation accepts or rejects a line against
 * them — so all three must resolve the same address (`docs/browser-review-seam-audit.md`,
 * A1/A2/A5).
 *
 * The input is the parsed diff geometry rather than a projected `ReviewFile`, so the
 * terminal's row builder can resolve an address without projecting a document first;
 * `reviewGapSourceForFile` adapts a semantic file onto the same shape.
 */
import {
  normalizedReviewSourceLines,
  rebaseReviewHunk,
  type ReviewHunkContent,
  type ReviewHunkSpan,
} from "./geometry";
import type {
  ReviewFileChangeKind,
  ReviewFile,
  ReviewHunk,
  ReviewLineRange,
  ReviewSide,
} from "./types";

export type ReviewGapPosition = "before" | "trailing";

export interface ReviewGapHunk extends ReviewHunkSpan, ReviewHunkContent {
  collapsedBefore: number;
  additionLineIndex: number;
  deletionLineIndex: number;
  noEOFCRAdditions?: boolean;
  noEOFCRDeletions?: boolean;
}

/** One file's expansion-side source as a surface loaded it. */
export interface ReviewLoadedSource {
  text: string;
  /**
   * Lines on the old side, when that side could be read too.
   *
   * The patch and the old side fix how long the new side was when the diff was taken, so this is
   * what reveals that `text` has gained or lost lines since.
   */
  oldLineCount?: number;
}

/** Count one side's lines the way every tail comparison does. */
export function reviewSourceLineCount(text: string) {
  return normalizedReviewSourceLines(text).length;
}

/** Pair expansion-side text with the length of the old side, when a surface could read it. */
export function reviewLoadedSource(
  text: string,
  oldText: string | null | undefined,
): ReviewLoadedSource {
  return typeof oldText === "string"
    ? { text, oldLineCount: reviewSourceLineCount(oldText) }
    : { text };
}

/**
 * What full source says about the lines after a file's last hunk, without the source itself.
 *
 * A session that served the text to another surface keeps this instead of the text, and
 * `reviewMeasuredTrailingGap` then answers exactly as the surface holding the text does.
 */
export interface ReviewSourceMeasurement {
  /** New-side lines after the last hunk; undefined when the text does not match the patch. */
  newTail: number | undefined;
  /** Lines on the old side, when that side was read too. */
  oldLineCount?: number;
}

/** The full source behind a file's gaps, present once a surface has loaded or measured it. */
export interface ReviewGapFullSource {
  loaded?: ReviewLoadedSource;
  measured?: ReviewSourceMeasurement;
}

/**
 * The parsed facts gap addressing needs.
 *
 * `additionLines` / `deletionLines` are the patch's per-side line arrays; their lengths
 * are the file's line totals only when the patch is complete. A partial patch says nothing
 * about where the file ends, so its trailing gap depends on `fullSource`.
 */
export interface ReviewGapSource {
  hunks: readonly ReviewGapHunk[];
  additionLines: readonly string[];
  deletionLines: readonly string[];
  isPartial: boolean;
  /** Absent when nothing can read the lines a partial patch omitted after its last hunk. */
  fullSource?: ReviewGapFullSource;
}

export interface ReviewGapAddress {
  position: ReviewGapPosition;
  hunkIndex: number;
  oldRange: ReviewLineRange;
  newRange: ReviewLineRange;
  /** Lines the gap reveals; both sides always span exactly this many. */
  lineCount: number;
  /**
   * Set on a partial patch's trailing gap while nothing has established how long it is.
   *
   * Both ranges are then empty (each ends one line before it starts) and `lineCount` is zero,
   * so no line can be addressed inside the gap until loaded source measures it.
   */
  unmeasured?: true;
}

/** Name what one gap holds, without claiming a length nobody has measured. */
export function reviewGapLabel(gap: Pick<ReviewGapAddress, "lineCount" | "unmeasured">) {
  return gap.unmeasured
    ? "rest of file"
    : `${gap.lineCount} unchanged ${gap.lineCount === 1 ? "line" : "lines"}`;
}

/** Build the stable id of one collapsed gap inside a single file. */
export function reviewGapId(position: ReviewGapPosition, hunkIndex: number) {
  return `${position}:${hunkIndex}`;
}

/** Parse one gap id back into its position and hunk index, or undefined when malformed. */
export function parseReviewGapId(gapId: string) {
  const match = /^(before|trailing):(\d+)$/.exec(gapId);
  if (!match) {
    return undefined;
  }
  const hunkIndex = Number(match[2]);
  return Number.isSafeInteger(hunkIndex)
    ? { position: match[1] as ReviewGapPosition, hunkIndex }
    : undefined;
}

/**
 * Decide whether full source can extend a file past its last hunk.
 *
 * An added or deleted file's patch already carries every line, so its source never does.
 */
export function reviewGapFullSource(input: {
  changeKind: ReviewFileChangeKind;
  readable: boolean;
  loaded: ReviewLoadedSource | undefined;
}): ReviewGapFullSource | undefined {
  if (!input.readable || input.changeKind === "new" || input.changeKind === "deleted") {
    return undefined;
  }
  return input.loaded === undefined ? {} : { loaded: input.loaded };
}

/**
 * Adapt one projected semantic file onto the geometry gap addressing reads.
 *
 * `loaded` is the expansion side's source when the caller holds it; without it a partial
 * patch's trailing gap stays unmeasured.
 */
export function reviewGapSourceForFile(
  file: ReviewFile,
  loaded?: ReviewLoadedSource,
): ReviewGapSource {
  return {
    hunks: file.hunks,
    additionLines: file.additionLines,
    deletionLines: file.deletionLines,
    isPartial: file.flags.partial,
    fullSource: reviewGapFullSource({
      changeKind: file.changeKind,
      readable: file.sourceIdentity !== undefined,
      loaded,
    }),
  };
}

/**
 * Return whether loaded source decides how much file follows the last hunk.
 *
 * A surface loading such a file reads the old side as well, for `reviewLoadedSource`.
 */
export function reviewTailNeedsSource(file: ReviewFile) {
  const source = reviewGapSourceForFile(file);
  return source.isPartial && source.fullSource !== undefined && source.hunks.length > 0;
}

/**
 * The gap of unchanged lines the patch omitted before one hunk.
 *
 * Each side's gap ends at the last line before the hunk's own content. A side with rows
 * ends one line before its start; a side with none — the old side of a pure insertion,
 * the new side of a pure deletion — is positioned *at* that last line, so the gap ends
 * there. Getting this wrong shifts every expanded line label on that side by one, which
 * is exactly what the terminal's own copy did (A1).
 *
 * The gap's length is the parser's `collapsedBefore`. Returns undefined when there is no
 * gap, or when its start would fall outside the file.
 */
export function reviewLeadingGap(
  source: ReviewGapSource,
  hunkIndex: number,
): ReviewGapAddress | undefined {
  const hunk = source.hunks[hunkIndex];
  if (!hunk || hunk.collapsedBefore <= 0) {
    return undefined;
  }

  const oldEnd = hunk.deletionStart - (hunk.deletionCount > 0 ? 1 : 0);
  const newEnd = hunk.additionStart - (hunk.additionCount > 0 ? 1 : 0);
  const oldStart = oldEnd - hunk.collapsedBefore + 1;
  const newStart = newEnd - hunk.collapsedBefore + 1;
  if (oldStart <= 0 || newStart <= 0) {
    return undefined;
  }

  return {
    position: "before",
    hunkIndex,
    oldRange: [oldStart, oldEnd],
    newRange: [newStart, newEnd],
    lineCount: hunk.collapsedBefore,
  };
}

/**
 * The last line of one side that lies at or before the end of a hunk.
 *
 * A side with no rows is positioned at the line before it, which is therefore that last line.
 */
function lastLineThroughHunk(hunk: ReviewHunkSpan, side: ReviewSide) {
  const start = side === "new" ? hunk.additionStart : hunk.deletionStart;
  const count = side === "new" ? hunk.additionCount : hunk.deletionCount;
  return count > 0 ? start + count - 1 : start;
}

/** Count the context rows at one edge of a hunk. */
function edgeContextLines(hunk: ReviewHunkContent, edge: "leading" | "trailing") {
  const block = hunk.hunkContent.at(edge === "leading" ? 0 : -1);
  return block?.type === "context" ? (block.lines ?? 0) : 0;
}

/**
 * Return whether a partial patch itself shows that its last hunk reaches the end of the file.
 *
 * A missing final newline marks the last line. Otherwise a diff cuts context short only where
 * the file runs out, so trailing context narrower than the widest context any hunk shows ends
 * it. A patch that shows no wider context proves nothing: a one-line file looks like a first-line
 * edit made with no context, so the gap is offered and loaded source settles it. Offering a row
 * that turns out empty is preferred to hiding lines the file has.
 */
function patchReachesFileEnd(hunks: readonly ReviewGapHunk[]) {
  const last = hunks.at(-1)!;
  if (last.noEOFCRAdditions || last.noEOFCRDeletions) {
    return true;
  }
  const trailing = edgeContextLines(last, "trailing");
  return hunks.some(
    (hunk) =>
      edgeContextLines(hunk, "leading") > trailing || edgeContextLines(hunk, "trailing") > trailing,
  );
}

/**
 * Count the new-side source lines after the last hunk, or undefined when the text does not hold
 * the hunk where the patch says it is.
 *
 * A file edited above or inside the hunk since the diff was taken would otherwise be counted
 * from the wrong line.
 */
export function reviewSourceTailLength(
  source: Pick<ReviewGapSource, "hunks" | "additionLines">,
  text: string,
) {
  const hunk = source.hunks.at(-1);
  if (!hunk) return undefined;
  const sourceLines = normalizedReviewSourceLines(text);
  for (let offset = 0; offset < hunk.additionCount; offset += 1) {
    const patchLine = source.additionLines[hunk.additionLineIndex + offset];
    if (patchLine?.replace(/\r?\n$/u, "") !== sourceLines[hunk.additionStart - 1 + offset]) {
      return undefined;
    }
  }
  const tail = sourceLines.length - lastLineThroughHunk(hunk, "new");
  return tail >= 0 ? tail : undefined;
}

/**
 * Accept a new-side tail only when the old side has as many lines left.
 *
 * The lines after the last hunk are unchanged, so any other number means lines were added or
 * removed there since the diff was taken. An edit that keeps the count, or an old side nobody
 * could read, goes unnoticed.
 */
function agreedSourceTail(source: ReviewGapSource, measured: ReviewSourceMeasurement) {
  const { newTail, oldLineCount } = measured;
  if (newTail === undefined || oldLineCount === undefined) return newTail;
  return newTail === oldLineCount - lastLineThroughHunk(source.hunks.at(-1)!, "old")
    ? newTail
    : undefined;
}

// Splitting a source is linear in its size and every row plan of a file asks again, so the
// answer is kept per parsed hunk list for the source it was computed from.
const SOURCE_TAILS = new WeakMap<
  readonly ReviewGapHunk[],
  { loaded: ReviewLoadedSource; tail: number | undefined }
>();

/** Read the source tail behind one partial patch, counting each loaded source once. */
function sourceTail(source: ReviewGapSource, loaded: ReviewLoadedSource) {
  const known = SOURCE_TAILS.get(source.hunks);
  if (known?.loaded.text === loaded.text && known.loaded.oldLineCount === loaded.oldLineCount) {
    return known.tail;
  }
  const tail = agreedSourceTail(source, {
    newTail: reviewSourceTailLength(source, loaded.text),
    oldLineCount: loaded.oldLineCount,
  });
  SOURCE_TAILS.set(source.hunks, { loaded, tail });
  return tail;
}

/** The unchanged lines a complete patch holds after its last hunk, when both sides agree. */
function completePatchTail(source: ReviewGapSource) {
  const hunk = source.hunks.at(-1)!;
  const oldTail = source.deletionLines.length - lastLineThroughHunk(hunk, "old");
  const newTail = source.additionLines.length - lastLineThroughHunk(hunk, "new");
  return oldTail === newTail ? oldTail : 0;
}

/**
 * The gap of unchanged lines after the file's last hunk.
 *
 * A complete patch holds the whole file, so what each side has left is the length, and the two
 * must agree because the gap renders as paired rows. A partial patch does not say where the
 * file ends. Its gap is exact once the full source is loaded; before that it is offered as
 * `unmeasured` when a source could be read and the patch does not already show the file ending.
 */
export function reviewTrailingGap(source: ReviewGapSource): ReviewGapAddress | undefined {
  const hunkIndex = source.hunks.length - 1;
  const hunk = source.hunks[hunkIndex];
  if (!hunk || (source.isPartial && !source.fullSource)) {
    return undefined;
  }

  const { loaded, measured } = source.fullSource ?? {};
  const lineCount = !source.isPartial
    ? completePatchTail(source)
    : loaded !== undefined
      ? sourceTail(source, loaded)
      : measured && agreedSourceTail(source, measured);
  if (lineCount === undefined ? patchReachesFileEnd(source.hunks) : lineCount <= 0) {
    return undefined;
  }

  const oldStart = lastLineThroughHunk(hunk, "old") + 1;
  const newStart = lastLineThroughHunk(hunk, "new") + 1;
  return {
    position: "trailing",
    hunkIndex,
    oldRange: [oldStart, oldStart + (lineCount ?? 0) - 1],
    newRange: [newStart, newStart + (lineCount ?? 0) - 1],
    lineCount: lineCount ?? 0,
    ...(lineCount === undefined ? { unmeasured: true as const } : {}),
  };
}

/** How many lines each open gap shows, by gap id; `Infinity` shows the whole gap. */
export type ReviewExpandedGaps = ReadonlyMap<string, number>;

/** Where the shown and hidden lines of one open gap fall. */
export interface ReviewGapReveal {
  /** Offset of the first shown line from the gap's first line. */
  shownOffset: number;
  shownCount: number;
  /** Per-side ranges of the lines still hidden; absent once the whole gap is shown. */
  hidden?: Pick<ReviewGapAddress, "oldRange" | "newRange" | "lineCount">;
}

/**
 * Split one measured gap into the lines an expansion shows and the lines it leaves hidden.
 *
 * Lines appear from the edge of the hunk the gap is addressed by: a leading gap grows upwards
 * from the hunk below it, the trailing gap downwards from the last hunk. The gap's own address
 * never changes, so a line stays addressable whether or not it is shown yet.
 */
export function reviewGapReveal(
  gap: Pick<ReviewGapAddress, "position" | "oldRange" | "newRange" | "lineCount">,
  shownLines: number,
): ReviewGapReveal {
  const shownCount = Math.min(shownLines, gap.lineCount);
  const hiddenCount = gap.lineCount - shownCount;
  const fromEnd = gap.position === "before";
  const shownOffset = fromEnd ? hiddenCount : 0;
  if (hiddenCount === 0) {
    return { shownOffset, shownCount };
  }

  const hiddenRange = ([start, end]: ReviewLineRange): ReviewLineRange =>
    fromEnd ? [start, end - shownCount] : [start + shownCount, end];
  return {
    shownOffset,
    shownCount,
    hidden: {
      oldRange: hiddenRange(gap.oldRange),
      newRange: hiddenRange(gap.newRange),
      lineCount: hiddenCount,
    },
  };
}

/** Resolve a file's trailing gap from a measurement, by the rule loaded text goes through. */
export function reviewMeasuredTrailingGap(file: ReviewFile, measured: ReviewSourceMeasurement) {
  const source = reviewGapSourceForFile(file);
  return reviewTrailingGap({
    ...source,
    ...(source.fullSource ? { fullSource: { measured } } : {}),
  });
}

/** Resolve one gap id against the current geometry, or undefined when it addresses nothing. */
export function reviewGapAddress(
  source: ReviewGapSource,
  gapId: string,
): ReviewGapAddress | undefined {
  const parsed = parseReviewGapId(gapId);
  if (!parsed) {
    return undefined;
  }
  if (parsed.position === "before") {
    return reviewLeadingGap(source, parsed.hunkIndex);
  }
  const trailing = reviewTrailingGap(source);
  return trailing?.hunkIndex === parsed.hunkIndex ? trailing : undefined;
}

/**
 * A caller's claim that one line it is addressing came from an expanded gap.
 *
 * A line inside a gap is not in the patch at all, so nothing about the file proves it
 * exists: a surface that expanded a gap and then addressed a line in it has to say which
 * gap, and which content it was reading. The identity is what makes the claim checkable
 * across a reload — the same gap over different source text is a different set of lines.
 */
export interface ReviewExpandedLineClaim {
  gapId: string;
  side: ReviewSide;
  line: number;
  /** Identity of the source the caller expanded; must still be the file's own. */
  sourceIdentity: string;
}

/**
 * Resolve one expanded-line claim against the file's current geometry.
 *
 * Returns the gap the line belongs to, or undefined when the claim does not hold — the
 * gap is gone, the line falls outside it, or the source behind it has been replaced. The
 * gap's `hunkIndex` is what an anchor uses as the owning hunk, so a note on an expanded
 * line stays attached to the hunk the reviewer was reading (`docs/browser-review-seam-
 * audit.md`, B10/D3). `measuredTail` is the trailing gap as source the session read measured it;
 * a line after a partial patch's last hunk cannot be proven to exist without it.
 */
export function resolveReviewExpandedLine(
  file: ReviewFile,
  claim: ReviewExpandedLineClaim,
  measuredTail?: ReviewGapAddress,
): ReviewGapAddress | undefined {
  if (file.sourceIdentity === undefined || file.sourceIdentity !== claim.sourceIdentity) {
    return undefined;
  }
  const address =
    measuredTail && claim.gapId === reviewGapId("trailing", measuredTail.hunkIndex)
      ? measuredTail
      : reviewGapAddress(reviewGapSourceForFile(file), claim.gapId);
  if (!address) {
    return undefined;
  }
  const [start, end] = claim.side === "old" ? address.oldRange : address.newRange;
  return claim.line >= start && claim.line <= end ? address : undefined;
}

/**
 * Which side's full source text fills this file's expanded gaps.
 *
 * A deleted file has no new side to read, so its gaps come from the old one. Both ranges
 * of a gap stay addressable either way; this only decides where the text is read from.
 */
export function reviewExpansionSide(changeKind: ReviewFileChangeKind): ReviewSide {
  return changeKind === "deleted" ? "old" : "new";
}

/** One expanded gap and the source lines that fill it. */
export interface ReviewExpandedGapContent {
  address: ReviewGapAddress;
  /** Exactly `address.lineCount` lines of the expansion side's source, in file order. */
  lines: readonly string[];
}

/**
 * Resolve which expanded gaps can be filled from one side's full source text.
 *
 * Every id is resolved through `reviewGapAddress` and sliced from the expansion side with
 * `normalizedReviewSourceLines`, so a renderer that draws whole files fills exactly the
 * lines the terminal's rows show. A gap the source does not fully cover is left out rather
 * than filled short.
 */
export function reviewExpandedGapContents(
  file: ReviewFile,
  expandedGapIds: readonly string[],
  loaded: ReviewLoadedSource,
): ReviewExpandedGapContent[] {
  const source = reviewGapSourceForFile(file, loaded);
  const side = reviewExpansionSide(file.changeKind);
  const sourceLines = normalizedReviewSourceLines(loaded.text);
  const contents: ReviewExpandedGapContent[] = [];
  for (const gapId of new Set(expandedGapIds)) {
    const address = reviewGapAddress(source, gapId);
    if (!address || address.unmeasured) continue;
    const [start, end] = side === "old" ? address.oldRange : address.newRange;
    const lines = sourceLines.slice(start - 1, end);
    if (lines.length === address.lineCount) {
      contents.push({ address, lines });
    }
  }
  return contents;
}

/**
 * Append `lines` to `target` one by one.
 *
 * A gap can hold more lines than an engine takes as spread arguments, so `push(...lines)`
 * would throw `RangeError` on a large expansion.
 */
function appendLines(target: string[], lines: readonly string[]) {
  for (const line of lines) target.push(line);
}

/** One context block of `lines` rows, before re-basing gives it its indices. */
function contextBlock(lines: number) {
  return { type: "context" as const, lines, additionLineIndex: 0, deletionLineIndex: 0 };
}

/**
 * Fold expanded gaps into a file's hunks as context, for a renderer that draws whole files.
 *
 * The terminal draws expanded gap rows itself; a renderer that takes one parsed file and
 * draws all of it (Pierre in the browser) needs the expansion expressed as hunk geometry
 * instead. A leading gap becomes a context block at the start of the hunk after it and a
 * trailing gap one at the end of the last hunk, with the hunk's starts, counts, and row
 * spans widened by the gap and its collapsed count cleared. Row totals change only for a
 * partial patch's trailing gap: every other gap's rows are already counted in the file's split
 * and unified totals, collapsed or not.
 *
 * A complete patch already holds every line, so only the hunk moves. A partial patch holds
 * just the patch's lines, so the gap's lines are inserted into both line arrays where the
 * hunk's content begins and every later hunk is re-based past them with `rebaseReviewHunk`;
 * a trailing gap's lines go at the end.
 *
 * The result is a render view of the same file — key and identities unchanged — never a
 * publishable file.
 */
export function reviewFileWithExpandedGaps(
  file: ReviewFile,
  expanded: readonly ReviewExpandedGapContent[],
): ReviewFile {
  if (expanded.length === 0) {
    return file;
  }
  const before = new Map<number, ReviewExpandedGapContent>();
  let trailing: ReviewExpandedGapContent | undefined;
  for (const content of expanded) {
    if (content.address.position === "before") before.set(content.address.hunkIndex, content);
    else trailing = content;
  }

  const partial = file.flags.partial;
  const terminated = (line: string) => line.endsWith("\n");
  // Parsed lines keep their terminators; inserted ones follow the file's convention so a
  // renderer that joins lines cannot run two of them together.
  const terminator =
    file.additionLines.some(terminated) || file.deletionLines.some(terminated) ? "\n" : "";
  const insertLines = (content: ReviewExpandedGapContent) => {
    const inserted = content.lines.map((line) => `${line}${terminator}`);
    appendLines(additionLines, inserted);
    appendLines(deletionLines, inserted);
  };
  const additionLines: string[] = partial ? [] : file.additionLines;
  const deletionLines: string[] = partial ? [] : file.deletionLines;
  let copiedAdditions = 0;
  let copiedDeletions = 0;
  let shift = 0;
  const lastIndex = file.hunks.length - 1;

  const hunks = file.hunks.map((hunk, index) => {
    const leading = before.get(index);
    const after = index === lastIndex ? trailing : undefined;
    if (partial) {
      // Copy the patch lines up to this hunk, then insert the gap's lines where it begins.
      appendLines(additionLines, file.additionLines.slice(copiedAdditions, hunk.additionLineIndex));
      appendLines(deletionLines, file.deletionLines.slice(copiedDeletions, hunk.deletionLineIndex));
      copiedAdditions = hunk.additionLineIndex;
      copiedDeletions = hunk.deletionLineIndex;
      if (leading) {
        insertLines(leading);
      }
    }
    if (!leading && !after && shift === 0) {
      return hunk;
    }

    const leadingCount = leading?.address.lineCount ?? 0;
    const trailingCount = after?.address.lineCount ?? 0;
    // Where the widened hunk begins on each side: at a leading gap's first line, else where it
    // began. A side with no rows of its own is positioned at the line before it, so the rows a
    // trailing gap gives it start one line later.
    const additionStart = leading
      ? leading.address.newRange[0]
      : hunk.additionStart + (after && hunk.additionCount === 0 ? 1 : 0);
    const deletionStart = leading
      ? leading.address.oldRange[0]
      : hunk.deletionStart + (after && hunk.deletionCount === 0 ? 1 : 0);
    // A complete patch holds line N of each side at index N - 1; a partial patch had the
    // leading gap inserted at the hunk's old origin.
    const origins =
      (leading || after) && !partial
        ? { additionLineIndex: additionStart - 1, deletionLineIndex: deletionStart - 1 }
        : {
            additionLineIndex: hunk.additionLineIndex + shift,
            deletionLineIndex: hunk.deletionLineIndex + shift,
          };
    if (partial) shift += leadingCount;
    const widened: ReviewHunk = {
      ...hunk,
      hunkContent: [
        ...(leading ? [contextBlock(leadingCount)] : []),
        ...hunk.hunkContent,
        ...(after ? [contextBlock(trailingCount)] : []),
      ],
      collapsedBefore: hunk.collapsedBefore - leadingCount,
      additionStart,
      deletionStart,
      additionCount: hunk.additionCount + leadingCount + trailingCount,
      deletionCount: hunk.deletionCount + leadingCount + trailingCount,
      splitLineStart: hunk.splitLineStart - leadingCount,
      unifiedLineStart: hunk.unifiedLineStart - leadingCount,
      splitLineCount: hunk.splitLineCount + leadingCount + trailingCount,
      unifiedLineCount: hunk.unifiedLineCount + leadingCount + trailingCount,
    };
    return rebaseReviewHunk(widened, origins).hunk;
  });

  if (partial) {
    appendLines(additionLines, file.additionLines.slice(copiedAdditions));
    appendLines(deletionLines, file.deletionLines.slice(copiedDeletions));
    if (trailing) insertLines(trailing);
  }
  const addedRows = partial ? (trailing?.address.lineCount ?? 0) : 0;
  return {
    ...file,
    hunks,
    additionLines,
    deletionLines,
    splitLineCount: file.splitLineCount + addedRows,
    unifiedLineCount: file.unifiedLineCount + addedRows,
  };
}

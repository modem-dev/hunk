/**
 * Writes the unified patch for two file texts without a VCS.
 *
 * Direct file comparisons and `git difftool` launches diff here; VCS reviews arrive as patch text
 * and never do. The search is jsdiff's forward Myers walk, with the same tie-breaks and edge
 * pruning, over interned line ids and typed arrays instead of strings and linked objects. Its
 * hunks are therefore byte-identical to jsdiff's until a rewrite exceeds `EXACT_SEARCH_CELLS`.
 * Past that, lines unique to both sides anchor a bounded two-ended search. The patch is still
 * correct and close to minimal, but may group changes differently.
 */
import { escapeUntrackedPatchPath } from "../../lib/patchPath";

type LineOp = "equal" | "insert" | "delete";

interface LineRun {
  op: LineOp;
  count: number;
}

/** Trace entries the exact search may keep; at four bytes each, this caps the trace at 64 MB. */
const EXACT_SEARCH_CELLS = 16_000_000;

/** Bookkeeping entries stored after each trace row: its first diagonal and its cell count. */
const TRACE_ROW_FOOTER = 2;

/** Edits the two-ended search explores from each end before it settles for the best split so far. */
const SPLIT_SEARCH_EDITS = 1_024;

const UNREACHED = -1;
const UNREACHED_BACKWARD = 0x7fffffff;

/** Split text into lines that keep their newline, so a missing final newline stays visible. */
function splitLines(text: string) {
  const lines: string[] = [];
  let start = 0;

  for (;;) {
    const newline = text.indexOf("\n", start);
    if (newline === -1) {
      break;
    }

    lines.push(text.slice(start, newline + 1));
    start = newline + 1;
  }

  if (start < text.length) {
    lines.push(text.slice(start));
  }

  return lines;
}

/** Give equal lines equal ids so the search compares integers, and report any shared line. */
function internLines(oldLines: string[], newLines: string[]) {
  const ids = new Map<string, number>();
  const oldIds = new Int32Array(oldLines.length);
  const newIds = new Int32Array(newLines.length);

  for (let index = 0; index < oldLines.length; index += 1) {
    const line = oldLines[index]!;
    let id = ids.get(line);
    if (id === undefined) {
      id = ids.size;
      ids.set(line, id);
    }
    oldIds[index] = id;
  }

  const oldIdCount = ids.size;
  let hasSharedLine = false;
  for (let index = 0; index < newLines.length; index += 1) {
    const line = newLines[index]!;
    let id = ids.get(line);
    if (id === undefined) {
      id = ids.size;
      ids.set(line, id);
    } else if (id < oldIdCount) {
      hasSharedLine = true;
    }
    newIds[index] = id;
  }

  return { oldIds, newIds, hasSharedLine };
}

/** Append a run, merging it into the previous one when both have the same operation. */
function pushRun(runs: LineRun[], op: LineOp, count: number) {
  if (count === 0) {
    return;
  }

  const last = runs[runs.length - 1];
  if (last?.op === op) {
    last.count += count;
  } else {
    runs.push({ op, count });
  }
}

/**
 * Find the shortest edit script, or return null once its trace outgrows `EXACT_SEARCH_CELLS`.
 *
 * Diagonal `k` is `old consumed - new consumed`. Each trace cell stores where its edit landed on
 * the old side: `oldAt + 1` for an insertion, `-oldAt - 1` for a deletion, with `oldAt` counted
 * before the matching lines that follow.
 */
function searchExact(oldIds: Int32Array, newIds: Int32Array): LineRun[] | null {
  const oldCount = oldIds.length;
  const newCount = newIds.length;

  let opening = 0;
  while (opening < oldCount && opening < newCount && oldIds[opening] === newIds[opening]) {
    opening += 1;
  }

  if (opening === oldCount && opening === newCount) {
    return opening > 0 ? [{ op: "equal", count: opening }] : [];
  }

  let origin = Math.min(oldCount + newCount, 1024) + 2;
  let furthest = new Int32Array(2 * origin + 1).fill(UNREACHED);
  furthest[origin] = opening;

  // A diagonal that reached an edge of the edit graph makes those beyond it pointless.
  let minDiagonal = -Infinity;
  let maxDiagonal = Infinity;
  let trace = new Int32Array(4_096);
  let rowStart = 0;

  for (let edits = 1; edits <= oldCount + newCount; edits += 1) {
    if (edits + 1 >= origin) {
      const grownOrigin = origin * 2;
      const grown = new Int32Array(2 * grownOrigin + 1).fill(UNREACHED);
      grown.set(furthest, grownOrigin - origin);
      furthest = grown;
      origin = grownOrigin;
    }

    const first = Math.max(minDiagonal, -edits);
    const cells = ((Math.min(maxDiagonal, edits) - first) >> 1) + 1;
    const rowEnd = rowStart + cells + TRACE_ROW_FOOTER;
    if (rowEnd > EXACT_SEARCH_CELLS) {
      return null;
    }

    if (rowEnd > trace.length) {
      const grown = new Int32Array(
        Math.min(EXACT_SEARCH_CELLS, Math.max(trace.length * 2, rowEnd)),
      );
      grown.set(trace);
      trace = grown;
    }
    trace[rowEnd - 2] = first;
    trace[rowEnd - 1] = cells;

    // `maxDiagonal` can shrink during the walk, so the bound is read on every step.
    for (let diagonal = first; diagonal <= Math.min(maxDiagonal, edits); diagonal += 2) {
      const slot = origin + diagonal;
      const beforeDelete = furthest[slot - 1]!;
      const beforeInsert = furthest[slot + 1]!;
      furthest[slot - 1] = UNREACHED;

      const insertedAt = beforeInsert - 1 - diagonal;
      const canInsert = beforeInsert !== UNREACHED && insertedAt >= 0 && insertedAt < newCount;
      const canDelete = beforeDelete !== UNREACHED && beforeDelete < oldCount;
      if (!canInsert && !canDelete) {
        furthest[slot] = UNREACHED;
        continue;
      }

      const inserts = !canDelete || (canInsert && beforeDelete < beforeInsert);
      let oldAt = inserts ? beforeInsert : beforeDelete + 1;
      trace[rowStart + ((diagonal - first) >> 1)] = inserts ? oldAt + 1 : -oldAt - 1;

      let newAt = oldAt - diagonal;
      while (oldAt < oldCount && newAt < newCount && oldIds[oldAt] === newIds[newAt]) {
        oldAt += 1;
        newAt += 1;
      }

      if (oldAt >= oldCount && newAt >= newCount) {
        return backtrack(trace, rowEnd, diagonal, oldCount);
      }

      furthest[slot] = oldAt;
      if (oldAt >= oldCount) {
        maxDiagonal = Math.min(maxDiagonal, diagonal - 1);
      }
      if (newAt >= newCount) {
        minDiagonal = Math.max(minDiagonal, diagonal + 1);
      }
    }

    rowStart = rowEnd;
  }

  return null;
}

/** Follow the trace back from the end of both files and return its runs in file order. */
function backtrack(trace: Int32Array, traceEnd: number, finalDiagonal: number, oldCount: number) {
  const runs: LineRun[] = [];
  let diagonal = finalDiagonal;
  let oldAt = oldCount;
  let rowEnd = traceEnd;

  while (rowEnd > 0) {
    const first = trace[rowEnd - 2]!;
    const rowStart = rowEnd - TRACE_ROW_FOOTER - trace[rowEnd - 1]!;
    const cell = trace[rowStart + ((diagonal - first) >> 1)]!;
    if (cell > 0) {
      const landed = cell - 1;
      pushRun(runs, "equal", oldAt - landed);
      pushRun(runs, "insert", 1);
      oldAt = landed;
      diagonal += 1;
    } else {
      const landed = -cell - 1;
      pushRun(runs, "equal", oldAt - landed);
      pushRun(runs, "delete", 1);
      oldAt = landed - 1;
      diagonal -= 1;
    }
    rowEnd = rowStart;
  }

  pushRun(runs, "equal", oldAt);
  return runs.reverse();
}

/** Pair lines that occur exactly once on each side, keeping the longest in-order sequence. */
function findAnchors(oldIds: Int32Array, newIds: Int32Array) {
  const REPEATED = -1;
  const newPositions = new Map<number, number>();
  for (let index = 0; index < newIds.length; index += 1) {
    const id = newIds[index]!;
    newPositions.set(id, newPositions.has(id) ? REPEATED : index);
  }

  const oldCounts = new Map<number, number>();
  for (const id of oldIds) {
    oldCounts.set(id, (oldCounts.get(id) ?? 0) + 1);
  }

  const pairs: Array<{ oldAt: number; newAt: number; previous: number }> = [];
  // `tails[n]` is the pair ending the best sequence of length n + 1.
  const tails: number[] = [];
  for (let oldAt = 0; oldAt < oldIds.length; oldAt += 1) {
    const id = oldIds[oldAt]!;
    const newAt = newPositions.get(id);
    if (newAt === undefined || newAt === REPEATED || oldCounts.get(id) !== 1) {
      continue;
    }

    let low = 0;
    let high = tails.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (pairs[tails[middle]!]!.newAt < newAt) {
        low = middle + 1;
      } else {
        high = middle;
      }
    }

    pairs.push({ oldAt, newAt, previous: low > 0 ? tails[low - 1]! : -1 });
    tails[low] = pairs.length - 1;
  }

  const anchors: Array<{ oldAt: number; newAt: number }> = [];
  for (let index = tails[tails.length - 1] ?? -1; index !== -1; index = pairs[index]!.previous) {
    anchors.push(pairs[index]!);
  }
  return anchors.reverse();
}

/** One rectangle of the edit graph: the old and new line ranges still to be compared. */
interface Box {
  oldStart: number;
  oldEnd: number;
  newStart: number;
  newEnd: number;
}

/** Furthest old position per diagonal, walking from the start and from the end of a box. */
interface SplitFrontiers {
  forward: Int32Array;
  backward: Int32Array;
}

/**
 * Pick a point where a box with differing first and last lines can be cut in two.
 *
 * Myers walks run from both ends and normally meet on a shortest path. After `maxEdits` steps, the
 * walk that covered more lines supplies the cut instead, so every call makes progress in bounded
 * edits. Diagonals are `old - new` in file coordinates, offset to stay positive.
 */
function findSplit(
  oldIds: Int32Array,
  newIds: Int32Array,
  { oldStart, oldEnd, newStart, newEnd }: Box,
  { forward, backward }: SplitFrontiers,
  maxEdits: number,
) {
  const origin = newIds.length + 1;
  const lowest = oldStart - newEnd;
  const highest = oldEnd - newStart;
  const forwardCenter = oldStart - newStart;
  const backwardCenter = oldEnd - newEnd;
  const forwardMeets = (forwardCenter - backwardCenter) % 2 !== 0;
  let forwardLow = forwardCenter;
  let forwardHigh = forwardCenter;
  let backwardLow = backwardCenter;
  let backwardHigh = backwardCenter;
  forward[origin + forwardCenter] = oldStart;
  backward[origin + backwardCenter] = oldEnd;

  for (let edits = 1; ; edits += 1) {
    // Widen by one diagonal per side, or step back in at the edge to keep the parity.
    if (forwardLow > lowest) {
      forwardLow -= 1;
      forward[origin + forwardLow - 1] = UNREACHED;
    } else {
      forwardLow += 1;
    }
    if (forwardHigh < highest) {
      forwardHigh += 1;
      forward[origin + forwardHigh + 1] = UNREACHED;
    } else {
      forwardHigh -= 1;
    }

    for (let diagonal = forwardHigh; diagonal >= forwardLow; diagonal -= 2) {
      const slot = origin + diagonal;
      let oldAt = Math.max(forward[slot - 1]! + 1, forward[slot + 1]!);
      let newAt = oldAt - diagonal;
      while (oldAt < oldEnd && newAt < newEnd && oldIds[oldAt] === newIds[newAt]) {
        oldAt += 1;
        newAt += 1;
      }

      forward[slot] = oldAt;
      if (
        forwardMeets &&
        diagonal >= backwardLow &&
        diagonal <= backwardHigh &&
        backward[slot]! <= oldAt
      ) {
        return { oldAt, newAt };
      }
    }

    if (backwardLow > lowest) {
      backwardLow -= 1;
      backward[origin + backwardLow - 1] = UNREACHED_BACKWARD;
    } else {
      backwardLow += 1;
    }
    if (backwardHigh < highest) {
      backwardHigh += 1;
      backward[origin + backwardHigh + 1] = UNREACHED_BACKWARD;
    } else {
      backwardHigh -= 1;
    }

    for (let diagonal = backwardHigh; diagonal >= backwardLow; diagonal -= 2) {
      const slot = origin + diagonal;
      let oldAt = Math.min(backward[slot - 1]!, backward[slot + 1]! - 1);
      let newAt = oldAt - diagonal;
      while (oldAt > oldStart && newAt > newStart && oldIds[oldAt - 1] === newIds[newAt - 1]) {
        oldAt -= 1;
        newAt -= 1;
      }

      backward[slot] = oldAt;
      if (
        !forwardMeets &&
        diagonal >= forwardLow &&
        diagonal <= forwardHigh &&
        oldAt <= forward[slot]!
      ) {
        return { oldAt, newAt };
      }
    }

    if (edits < maxEdits) {
      continue;
    }

    // A walk can step one line past the box edge, so clamp each candidate back onto it. Where
    // nothing matches, every diagonal covers the same lines; the one nearest the walk's own center
    // then advances both files evenly instead of drifting past lines they still share.
    let best = { oldAt: oldStart, newAt: newStart };
    let covered = 0;
    let drift = 0;
    for (let diagonal = forwardLow; diagonal <= forwardHigh; diagonal += 2) {
      const oldAt = Math.min(forward[origin + diagonal]!, oldEnd, newEnd + diagonal);
      const newAt = oldAt - diagonal;
      const lines = oldAt - oldStart + (newAt - newStart);
      const distance = Math.abs(diagonal - forwardCenter);
      if (lines > covered || (lines === covered && distance < drift)) {
        covered = lines;
        drift = distance;
        best = { oldAt, newAt };
      }
    }
    for (let diagonal = backwardLow; diagonal <= backwardHigh; diagonal += 2) {
      const oldAt = Math.max(backward[origin + diagonal]!, oldStart, newStart + diagonal);
      const newAt = oldAt - diagonal;
      const lines = oldEnd - oldAt + (newEnd - newAt);
      const distance = Math.abs(diagonal - backwardCenter);
      if (lines > covered || (lines === covered && distance < drift)) {
        covered = lines;
        drift = distance;
        best = { oldAt, newAt };
      }
    }
    return best;
  }
}

/** Diff one gap between anchors in linear memory by cutting it into ever smaller boxes. */
function searchBounded(oldIds: Int32Array, newIds: Int32Array, maxEdits: number): LineRun[] {
  const runs: LineRun[] = [];
  const diagonals = oldIds.length + newIds.length + 3;
  const frontiers: SplitFrontiers = {
    forward: new Int32Array(diagonals),
    backward: new Int32Array(diagonals),
  };
  // An explicit stack, last box first, because a long gap can need many cuts.
  const pending: Array<Box | { equal: number }> = [
    { oldStart: 0, oldEnd: oldIds.length, newStart: 0, newEnd: newIds.length },
  ];

  for (let next = pending.pop(); next; next = pending.pop()) {
    if ("equal" in next) {
      pushRun(runs, "equal", next.equal);
      continue;
    }

    let { oldStart, oldEnd, newStart, newEnd } = next;
    const prefixStart = oldStart;
    while (oldStart < oldEnd && newStart < newEnd && oldIds[oldStart] === newIds[newStart]) {
      oldStart += 1;
      newStart += 1;
    }
    pushRun(runs, "equal", oldStart - prefixStart);

    const suffixEnd = oldEnd;
    while (oldStart < oldEnd && newStart < newEnd && oldIds[oldEnd - 1] === newIds[newEnd - 1]) {
      oldEnd -= 1;
      newEnd -= 1;
    }
    pending.push({ equal: suffixEnd - oldEnd });

    if (oldStart === oldEnd || newStart === newEnd) {
      pushRun(runs, "delete", oldEnd - oldStart);
      pushRun(runs, "insert", newEnd - newStart);
      continue;
    }

    const box = { oldStart, oldEnd, newStart, newEnd };
    const { oldAt, newAt } = findSplit(oldIds, newIds, box, frontiers, maxEdits);
    pending.push({ oldStart: oldAt, oldEnd, newStart: newAt, newEnd });
    pending.push({ oldStart, oldEnd: oldAt, newStart, newEnd: newAt });
  }

  return runs;
}

/** Put the deletions of every change before its insertions. */
function orderChanges(runs: LineRun[]) {
  const ordered: LineRun[] = [];
  let deleted = 0;
  let inserted = 0;
  for (const { op, count } of [...runs, { op: "equal" as const, count: 0 }]) {
    if (op === "delete") {
      deleted += count;
    } else if (op === "insert") {
      inserted += count;
    } else {
      pushRun(ordered, "delete", deleted);
      pushRun(ordered, "insert", inserted);
      pushRun(ordered, "equal", count);
      deleted = 0;
      inserted = 0;
    }
  }
  return ordered;
}

/**
 * Diff line ids too different for the exact search.
 *
 * Exported so tests can force early cuts with a small `maxEdits`.
 */
export function searchAnchored(
  oldIds: Int32Array,
  newIds: Int32Array,
  maxEdits = SPLIT_SEARCH_EDITS,
): LineRun[] {
  const runs: LineRun[] = [];
  let oldAt = 0;
  let newAt = 0;
  const end = { oldAt: oldIds.length, newAt: newIds.length };
  for (const anchor of [...findAnchors(oldIds, newIds), end]) {
    // Copied rather than viewed so the search always runs on one array kind.
    const oldGap = oldIds.slice(oldAt, anchor.oldAt);
    const newGap = newIds.slice(newAt, anchor.newAt);
    for (const { op, count } of searchBounded(oldGap, newGap, maxEdits)) {
      pushRun(runs, op, count);
    }

    if (anchor !== end) {
      pushRun(runs, "equal", 1);
    }
    oldAt = anchor.oldAt + 1;
    newAt = anchor.newAt + 1;
  }

  return orderChanges(runs);
}

/** Choose the cheapest search that answers for this pair of files. */
function diffLines(oldLines: string[], newLines: string[]) {
  const { oldIds, newIds, hasSharedLine } = internLines(oldLines, newLines);
  if (!hasSharedLine) {
    const runs: LineRun[] = [];
    pushRun(runs, "delete", oldLines.length);
    pushRun(runs, "insert", newLines.length);
    return runs;
  }

  return searchExact(oldIds, newIds) ?? searchAnchored(oldIds, newIds);
}

/** Format one side of a hunk range; an empty side names the line before it. */
function formatRange(start: number, count: number) {
  return `${count === 0 ? start : start + 1},${count}`;
}

/** Quote a path that parsers would otherwise cut short, trim, or decode as already quoted. */
function formatHeaderPath(path: string) {
  return path !== path.trim() || /^"|[\t\r\n]/.test(path)
    ? `"${escapeUntrackedPatchPath(path).replaceAll('"', '\\"')}"`
    : path;
}

export interface FilePairPatchOptions {
  context: number;
  /**
   * Texts to compare in place of the shown ones, for files whose decoding is lossy.
   *
   * Each must have the same line breaks as the text it stands in for.
   */
  compare?: { oldText: string; newText: string };
}

/** Create the unified patch that turns `oldText` into `newText`, both shown under `path`. */
export function createFilePairPatch(
  path: string,
  oldText: string,
  newText: string,
  { context, compare }: FilePairPatchOptions,
) {
  const oldLines = splitLines(oldText);
  const newLines = splitLines(newText);
  const runs = compare
    ? diffLines(splitLines(compare.oldText), splitLines(compare.newText))
    : diffLines(oldLines, newLines);

  const headerPath = formatHeaderPath(path);
  const output = [
    `Index: ${headerPath}\n`,
    "===================================================================\n",
    `--- ${headerPath}\t\n`,
    `+++ ${headerPath}\t\n`,
  ];
  let body: string[] = [];
  let hunkStart: { oldAt: number; newAt: number } | null = null;
  let oldAt = 0;
  let newAt = 0;

  const pushLines = (marker: " " | "+" | "-", lines: string[], start: number, end: number) => {
    for (let index = start; index < end; index += 1) {
      const line = lines[index]!;
      body.push(marker + line);
      if (!line.endsWith("\n")) {
        body.push("\n\\ No newline at end of file\n");
      }
    }
  };

  const closeHunk = (oldEnd: number, newEnd: number) => {
    if (!hunkStart) {
      return;
    }

    const oldRange = formatRange(hunkStart.oldAt, oldEnd - hunkStart.oldAt);
    const newRange = formatRange(hunkStart.newAt, newEnd - hunkStart.newAt);
    output.push(`@@ -${oldRange} +${newRange} @@\n`);
    for (const line of body) {
      output.push(line);
    }
    body = [];
    hunkStart = null;
  };

  runs.forEach(({ op, count }, index) => {
    if (op === "equal") {
      if (hunkStart) {
        // Nearby changes share one hunk when their context would touch or overlap.
        const joinsNextChange = count <= context * 2 && index < runs.length - 1;
        const kept = joinsNextChange ? count : Math.min(count, context);
        pushLines(" ", oldLines, oldAt, oldAt + kept);
        if (!joinsNextChange) {
          closeHunk(oldAt + kept, newAt + kept);
        }
      }

      oldAt += count;
      newAt += count;
      return;
    }

    if (!hunkStart) {
      const lead = Math.min(runs[index - 1]?.count ?? 0, context);
      hunkStart = { oldAt: oldAt - lead, newAt: newAt - lead };
      pushLines(" ", oldLines, oldAt - lead, oldAt);
    }

    if (op === "delete") {
      pushLines("-", oldLines, oldAt, oldAt + count);
      oldAt += count;
    } else {
      pushLines("+", newLines, newAt, newAt + count);
      newAt += count;
    }
  });

  closeHunk(oldAt, newAt);
  return output.join("");
}

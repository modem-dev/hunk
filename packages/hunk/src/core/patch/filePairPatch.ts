/**
 * Writes the unified patch for two file texts without a VCS.
 *
 * Direct file comparisons and `git difftool` launches diff here; VCS reviews arrive as patch text
 * and never do. The search is jsdiff's forward Myers walk, with the same tie-breaks and edge
 * pruning, over interned line ids and typed arrays instead of strings and linked objects. The
 * patch is therefore byte-identical to jsdiff's `createTwoFilesPatch` until a rewrite exceeds
 * `EXACT_SEARCH_CELLS`. Past that, unique lines anchor a bounded diff that is still a correct
 * patch but may group changes differently.
 */

type LineOp = "equal" | "insert" | "delete";

interface LineRun {
  op: LineOp;
  count: number;
}

/** Search steps kept for backtracking; each is four bytes, so this caps the trace at 64 MB. */
const EXACT_SEARCH_CELLS = 16_000_000;

/** Search steps shared by every gap between anchors once the exact search has given up. */
const ANCHORED_SEARCH_CELLS = 4_000_000;

/** Nested anchor passes allowed before a gap is searched directly. */
const MAX_ANCHOR_DEPTH = 32;

const UNREACHED = -1;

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

/** Replace every old line with every new line. */
function replaceAll(oldCount: number, newCount: number) {
  const runs: LineRun[] = [];
  pushRun(runs, "delete", oldCount);
  pushRun(runs, "insert", newCount);
  return runs;
}

/**
 * Find the shortest edit script, or return null once the search outgrows `budget.cells`.
 *
 * Diagonal `k` is `old consumed - new consumed`. Each trace cell stores where its edit landed on
 * the old side: `oldAt + 1` for an insertion, `-oldAt - 1` for a deletion, with `oldAt` counted
 * before the matching lines that follow.
 */
function searchExact(
  oldIds: Int32Array,
  newIds: Int32Array,
  budget: { cells: number },
): LineRun[] | null {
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
  const trace: Int32Array[] = [];
  const traceStarts: number[] = [];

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
    budget.cells -= cells;
    if (budget.cells < 0) {
      return null;
    }

    const row = new Int32Array(cells);
    trace.push(row);
    traceStarts.push(first);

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
      row[(diagonal - first) >> 1] = inserts ? oldAt + 1 : -oldAt - 1;

      let newAt = oldAt - diagonal;
      while (oldAt < oldCount && newAt < newCount && oldIds[oldAt] === newIds[newAt]) {
        oldAt += 1;
        newAt += 1;
      }

      if (oldAt >= oldCount && newAt >= newCount) {
        return backtrack(trace, traceStarts, diagonal, oldCount);
      }

      furthest[slot] = oldAt;
      if (oldAt >= oldCount) {
        maxDiagonal = Math.min(maxDiagonal, diagonal - 1);
      }
      if (newAt >= newCount) {
        minDiagonal = Math.max(minDiagonal, diagonal + 1);
      }
    }
  }

  return null;
}

/** Follow the trace back from the end of both files and return its runs in file order. */
function backtrack(
  trace: Int32Array[],
  traceStarts: number[],
  finalDiagonal: number,
  oldCount: number,
) {
  const runs: LineRun[] = [];
  let diagonal = finalDiagonal;
  let oldAt = oldCount;

  for (let index = trace.length - 1; index >= 0; index -= 1) {
    const cell = trace[index]![(diagonal - traceStarts[index]!) >> 1]!;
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

/** Diff a pair too different for the exact search by splitting it at lines unique to both sides. */
function searchAnchored(
  oldIds: Int32Array,
  newIds: Int32Array,
  budget: { cells: number },
  depth = 0,
): LineRun[] {
  const shorter = Math.min(oldIds.length, newIds.length);
  let prefix = 0;
  while (prefix < shorter && oldIds[prefix] === newIds[prefix]) {
    prefix += 1;
  }

  let suffix = 0;
  while (
    suffix < shorter - prefix &&
    oldIds[oldIds.length - 1 - suffix] === newIds[newIds.length - 1 - suffix]
  ) {
    suffix += 1;
  }

  const oldMiddle = oldIds.subarray(prefix, oldIds.length - suffix);
  const newMiddle = newIds.subarray(prefix, newIds.length - suffix);
  const runs: LineRun[] = [];
  pushRun(runs, "equal", prefix);

  const anchors =
    oldMiddle.length > 0 && newMiddle.length > 0 && depth < MAX_ANCHOR_DEPTH
      ? findAnchors(oldMiddle, newMiddle)
      : [];

  if (anchors.length > 0) {
    let oldAt = 0;
    let newAt = 0;
    for (const anchor of [...anchors, { oldAt: oldMiddle.length, newAt: newMiddle.length }]) {
      const gap = searchAnchored(
        oldMiddle.subarray(oldAt, anchor.oldAt),
        newMiddle.subarray(newAt, anchor.newAt),
        budget,
        depth + 1,
      );
      for (const run of gap) {
        pushRun(runs, run.op, run.count);
      }

      if (anchor.oldAt < oldMiddle.length) {
        pushRun(runs, "equal", 1);
      }
      oldAt = anchor.oldAt + 1;
      newAt = anchor.newAt + 1;
    }
  } else {
    const middle =
      oldMiddle.length > 0 && newMiddle.length > 0 && budget.cells > 0
        ? searchExact(oldMiddle, newMiddle, budget)
        : null;
    for (const run of middle ?? replaceAll(oldMiddle.length, newMiddle.length)) {
      pushRun(runs, run.op, run.count);
    }
  }

  pushRun(runs, "equal", suffix);
  return runs;
}

/** Choose the cheapest search that answers for this pair of files. */
function diffLines(oldLines: string[], newLines: string[]) {
  const { oldIds, newIds, hasSharedLine } = internLines(oldLines, newLines);
  if (!hasSharedLine) {
    return replaceAll(oldLines.length, newLines.length);
  }

  return (
    searchExact(oldIds, newIds, { cells: EXACT_SEARCH_CELLS }) ??
    searchAnchored(oldIds, newIds, { cells: ANCHORED_SEARCH_CELLS })
  );
}

/** Format one side of a hunk range; an empty side names the line before it. */
function formatRange(start: number, count: number) {
  return `${count === 0 ? start : start + 1},${count}`;
}

/** Create the unified patch that turns `oldText` into `newText`, both shown under `path`. */
export function createFilePairPatch(
  path: string,
  oldText: string,
  newText: string,
  { context }: { context: number },
) {
  const oldLines = splitLines(oldText);
  const newLines = splitLines(newText);
  const runs = diffLines(oldLines, newLines);

  const output = [
    `Index: ${path}\n`,
    "===================================================================\n",
    `--- ${path}\t\n`,
    `+++ ${path}\t\n`,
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

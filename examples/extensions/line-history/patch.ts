/** One changed line with the source text used to pair replacements. */
interface ChangedLine {
  line: number;
  text: string;
}

/** A run of removals and additions with no context between them. */
interface ChangeBlock {
  removed: ChangedLine[];
  added: ChangedLine[];
}

export interface PatchHunk {
  oldStart: number;
  oldEnd: number;
  newStart: number;
  newEnd: number;
  /** Old-side number of the first line after the hunk, minus its new-side number. */
  deltaAfter: number;
  /** New-side context line numbers mapped to their old-side numbers. */
  context: ReadonlyMap<number, number>;
  blocks: readonly ChangeBlock[];
}

export interface ParsedPatch {
  /** Possibly abbreviated old-side blob id, or null when the patch does not record one. */
  oldBlob: string | null;
  hunks: readonly PatchHunk[];
}

/** Where a reviewed line sits on the old side. */
export type OldLineLocation =
  | {
      kind: "old";
      line: number;
      relation: "unchanged" | "removed" | "replaced" | "near";
      hunkIndex: number | null;
    }
  | { kind: "added"; hunkIndex: number };

/** Parses the blob id and line mapping from one file's unified patch. */
export function parsePatch(patch: string): ParsedPatch {
  // Moved-line coloring is the only escape sequence Git itself adds to a patch.
  // eslint-disable-next-line no-control-regex
  const lines = patch.replace(/\u001b\[[0-9;]*m/gu, "").split("\n");
  const hunks: PatchHunk[] = [];
  let oldBlob: string | null = null;
  let index = 0;

  while (index < lines.length) {
    const line = lines[index]!;
    const blob = /^index ([0-9a-f]{7,64})\.\.[0-9a-f]{7,64}/u.exec(line);
    if (blob) oldBlob = blob[1]!;

    const header = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/u.exec(line);
    index += 1;
    if (!header) continue;

    const oldCount = Number(header[2] ?? 1);
    const newCount = Number(header[4] ?? 1);
    // A zero-length range names the line before the change, not the first changed line.
    const oldStart = Number(header[1]) + (oldCount === 0 ? 1 : 0);
    const newStart = Number(header[3]) + (newCount === 0 ? 1 : 0);
    const context = new Map<number, number>();
    const blocks: ChangeBlock[] = [];
    let block: ChangeBlock | null = null;
    let oldLine = oldStart;
    let newLine = newStart;

    while (
      index < lines.length &&
      (oldLine < oldStart + oldCount || newLine < newStart + newCount)
    ) {
      const row = lines[index]!;
      index += 1;
      if (row.startsWith("\\")) continue;

      if (row.startsWith("-") || row.startsWith("+")) {
        if (!block) blocks.push((block = { removed: [], added: [] }));
        const text = row.slice(1);
        if (row.startsWith("-")) block.removed.push({ line: oldLine++, text });
        else block.added.push({ line: newLine++, text });
        continue;
      }

      block = null;
      context.set(newLine++, oldLine++);
    }

    hunks.push({
      oldStart,
      oldEnd: oldStart + oldCount - 1,
      newStart,
      newEnd: newStart + newCount - 1,
      deltaAfter: oldLine - newLine,
      context,
      blocks,
    });
  }

  return { oldBlob, hunks };
}

/** Scores two lines from 0 to 1 by the character pairs they share, ignoring indentation. */
function similarity(left: string, right: string) {
  const a = left.trim();
  const b = right.trim();
  if (a === b) return 1;
  if (a.length < 2 || b.length < 2) return 0;

  const pairs = new Map<string, number>();
  for (let index = 0; index < a.length - 1; index += 1) {
    const pair = a.slice(index, index + 2);
    pairs.set(pair, (pairs.get(pair) ?? 0) + 1);
  }

  let shared = 0;
  for (let index = 0; index < b.length - 1; index += 1) {
    const pair = b.slice(index, index + 2);
    const remaining = pairs.get(pair) ?? 0;
    if (remaining === 0) continue;
    pairs.set(pair, remaining - 1);
    shared += 1;
  }

  return (2 * shared) / (a.length + b.length - 2);
}

/** Finds the removed line an added line most plausibly rewrites. */
function pairReplacement(block: ChangeBlock, added: ChangedLine, position: number) {
  const fallback = block.removed[Math.min(position, block.removed.length - 1)];
  if (!fallback) return null;

  let best = fallback;
  let bestScore = similarity(fallback.text, added.text);
  for (const candidate of block.removed) {
    const score = similarity(candidate.text, added.text);
    if (score > bestScore) {
      best = candidate;
      bestScore = score;
    }
  }

  return bestScore >= 0.5
    ? { line: best.line, relation: "replaced" as const }
    : { line: fallback.line, relation: "near" as const };
}

/** Maps one reviewed line to the old-side line whose history explains it. */
export function locateOldLine(
  patch: ParsedPatch,
  side: "old" | "new",
  line: number,
): OldLineLocation {
  let delta = 0;

  for (const [hunkIndex, hunk] of patch.hunks.entries()) {
    const start = side === "old" ? hunk.oldStart : hunk.newStart;
    const end = side === "old" ? hunk.oldEnd : hunk.newEnd;
    if (line < start) break;
    if (line > end) {
      delta = hunk.deltaAfter;
      continue;
    }

    if (side === "old") {
      const removed = hunk.blocks.some((block) => block.removed.some((row) => row.line === line));
      return { kind: "old", line, relation: removed ? "removed" : "unchanged", hunkIndex };
    }

    const contextLine = hunk.context.get(line);
    if (contextLine !== undefined) {
      return { kind: "old", line: contextLine, relation: "unchanged", hunkIndex };
    }

    for (const block of hunk.blocks) {
      const position = block.added.findIndex((row) => row.line === line);
      if (position === -1) continue;
      const paired = pairReplacement(block, block.added[position]!, position);
      return paired ? { kind: "old", ...paired, hunkIndex } : { kind: "added", hunkIndex };
    }
    return { kind: "added", hunkIndex };
  }

  return {
    kind: "old",
    line: side === "old" ? line : line + delta,
    relation: "unchanged",
    hunkIndex: null,
  };
}

/** Lists the old-side lines one hunk removes or rewrites. */
export function removedLines(hunk: PatchHunk): number[] {
  return hunk.blocks.flatMap((block) => block.removed.map((row) => row.line));
}

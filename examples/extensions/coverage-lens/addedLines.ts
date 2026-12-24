/** One new-side line a unified patch shows. */
export interface PatchLine {
  readonly line: number;
  readonly text: string;
  readonly added: boolean;
}

/** List every new-side line of a unified patch with its line number and exact text. */
export function newSideLines(patch: string): PatchLine[] {
  const lines: PatchLine[] = [];
  let next = 0;
  let oldRemaining = 0;
  let newRemaining = 0;

  for (const raw of patch.split("\n")) {
    if (oldRemaining <= 0 && newRemaining <= 0) {
      const header = /^@@ -\d+(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(raw);
      if (header) {
        oldRemaining = Number(header[1] ?? 1);
        next = Number(header[2]);
        newRemaining = Number(header[3] ?? 1);
      }
      continue;
    }

    // Counts from the hunk header decide where it ends, so code that looks like a header is code.
    const marker = raw[0];
    if (marker === "\\") continue;
    if (marker === "-") {
      oldRemaining -= 1;
      continue;
    }

    const added = marker === "+";
    lines.push({ line: next, text: raw.slice(1), added });
    next += 1;
    newRemaining -= 1;
    if (!added) oldRemaining -= 1;
  }

  return lines;
}

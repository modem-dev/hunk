/**
 * Extracts one hunk's raw text, from its `@@` header through its last body line, from a file's
 * patch.
 *
 * Hunk ordinals follow the `@@` lines in the file patch, which is the same order the parsed
 * `metadata.hunks` array uses.
 */
export function extractHunk(filePatch: string, hunkIndex: number): string | undefined {
  if (!Number.isInteger(hunkIndex) || hunkIndex < 0) {
    return undefined;
  }

  const lines = filePatch.replaceAll("\r\n", "\n").split("\n");
  while (lines.length > 0 && lines[lines.length - 1] === "") {
    lines.pop();
  }

  // Body lines always carry a ` `, `+`, `-`, or `\` prefix, so only hunk headers start with `@@`.
  const hunkStarts = lines.flatMap((line, index) => (line.startsWith("@@") ? [index] : []));
  const start = hunkStarts[hunkIndex];
  if (start === undefined) {
    return undefined;
  }

  const end = hunkStarts[hunkIndex + 1] ?? lines.length;
  return `${lines.slice(start, end).join("\n")}\n`;
}

/** Read the old/new line counts a unified-diff hunk header promises, or null for other lines. */
export function readHunkLineCounts(line: string) {
  const match = /^@@ -\d+(?:,(\d+))? \+\d+(?:,(\d+))? @@/.exec(line);
  if (!match) {
    return null;
  }

  return { old: Number(match[1] ?? 1), new: Number(match[2] ?? 1) };
}

/**
 * Give blank context lines back the leading space that marks them as context.
 *
 * Git's `diff.suppressBlankEmpty`, GNU diff's `--suppress-blank-empty`, and tools that trim
 * trailing whitespace write them as empty lines. `git apply` and `patch` accept that spelling, but
 * the parser rejects the whole file. Only lines an open hunk still owes on both sides change, so
 * the blank lines between files and commits stay as they are.
 */
export function restoreBlankContextLines(patchText: string) {
  if (!patchText.includes("\n\n")) {
    return patchText;
  }

  const lines = patchText.split("\n");
  let oldLinesLeft = 0;
  let newLinesLeft = 0;

  // The last entry is the text after the final newline, never a line of its own.
  for (let index = 0; index < lines.length - 1; index += 1) {
    const line = lines[index]!;

    if (oldLinesLeft <= 0 && newLinesLeft <= 0) {
      const counts = readHunkLineCounts(line);
      oldLinesLeft = counts?.old ?? 0;
      newLinesLeft = counts?.new ?? 0;
      continue;
    }

    const marker = line[0];
    if (marker === "-") {
      oldLinesLeft -= 1;
    } else if (marker === "+") {
      newLinesLeft -= 1;
    } else if (marker === " " || (marker === undefined && oldLinesLeft > 0 && newLinesLeft > 0)) {
      lines[index] = line || " ";
      oldLinesLeft -= 1;
      newLinesLeft -= 1;
    } else if (marker !== "\\") {
      // Not a hunk body line, so the open hunk was cut short; this may be the next header.
      const counts = readHunkLineCounts(line);
      oldLinesLeft = counts?.old ?? 0;
      newLinesLeft = counts?.new ?? 0;
    }
  }

  return lines.join("\n");
}

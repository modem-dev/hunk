/**
 * Parses `suggestion` blocks out of review notes and applies them to document text.
 *
 * Everything here is pure: `tracker.ts` decides whether a suggestion is still safe to apply, and
 * `index.tsx` talks to Hunk.
 */

/** One fenced `suggestion` block, before it is attached to source lines. */
export interface ParsedSuggestion {
  /** Replacement lines without terminators. Empty means "delete the lines". */
  readonly replacement: readonly string[];
  /**
   * Lines replaced above and below the commented line, from a GitLab-style `suggestion:-A+B` info
   * string. `null` for a plain GitHub-style block, which replaces exactly what the note covers.
   */
  readonly offsets: { readonly above: number; readonly below: number } | null;
}

/** An inclusive, one-based range of new-side lines. */
export type LineRange = readonly [start: number, end: number];

const FENCE = /^ {0,3}(`{3,}|~{3,})\s*(.*?)\s*$/u;
const SUGGESTION_INFO = /^suggestion(?::-(\d{1,3})\+(\d{1,3}))?$/u;

/**
 * Collect every closed `suggestion` block in Markdown note text.
 *
 * Other fenced blocks are skipped whole, so a suggestion quoted inside a longer fence is not an
 * offer to edit. An unclosed block is ignored because its replacement may be cut short.
 */
export function parseSuggestions(text: string): ParsedSuggestion[] {
  const suggestions: ParsedSuggestion[] = [];
  let open: { marker: string; info: string; body: string[] } | null = null;

  for (const line of text.split(/\r\n|\n|\r/u)) {
    const fence = FENCE.exec(line);

    if (!open) {
      if (fence) open = { marker: fence[1]!, info: fence[2]!, body: [] };
      continue;
    }

    const closes =
      fence?.[2] === "" &&
      fence[1]![0] === open.marker[0] &&
      fence[1]!.length >= open.marker.length;
    if (!closes) {
      open.body.push(line);
      continue;
    }

    const info = SUGGESTION_INFO.exec(open.info);
    if (info) {
      suggestions.push({
        replacement: open.body,
        offsets: info[1] === undefined ? null : { above: Number(info[1]), below: Number(info[2]) },
      });
    }
    open = null;
  }

  return suggestions;
}

/** Return the first line of prose in a note, for a compact list label. */
export function suggestionLabel(text: string) {
  let fence: string | null = null;

  for (const line of text.split(/\r\n|\n|\r/u)) {
    const marker = FENCE.exec(line)?.[1];
    if (marker) {
      if (fence === null) fence = marker;
      else if (marker[0] === fence[0] && marker.length >= fence.length) fence = null;
      continue;
    }
    if (fence === null && line.trim()) return line.trim();
  }

  return "Suggested edit";
}

/** Index the new-side lines a unified patch shows by their one-based line number. */
export function patchNewLines(patch: string): ReadonlyMap<number, string> {
  const lines = new Map<number, string>();
  let next = 0;
  let remaining = 0;

  for (const raw of patch.split("\n")) {
    const header = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/u.exec(raw);
    if (header) {
      next = Number(header[1]);
      remaining = header[2] === undefined ? 1 : Number(header[2]);
      continue;
    }

    // Counting down the hunk keeps the next file's `+++` header from reading as an added line.
    if (remaining === 0 || raw.startsWith("-") || raw.startsWith("\\")) continue;
    lines.set(next, withoutCarriageReturn(raw.slice(1)));
    next += 1;
    remaining -= 1;
  }

  return lines;
}

/** Drop a CRLF terminator's `\r`, which patches and split documents both leave behind. */
function withoutCarriageReturn(line: string) {
  return line.endsWith("\r") ? line.slice(0, -1) : line;
}

/** Split a document into its lines, each with the exact terminator that followed it. */
function splitDocument(text: string) {
  return [...text.matchAll(/([^\n]*?)(\r?\n|$)/gu)]
    .filter((match) => match[0] !== "")
    .map((match) => ({ text: match[1]!, terminator: match[2]! }));
}

/** Read a range of document lines, or `null` when the document is too short to contain it. */
export function documentLines(text: string, [start, end]: LineRange): string[] | null {
  const lines = splitDocument(text);
  if (start < 1 || end < start || end > lines.length) return null;
  return lines.slice(start - 1, end).map((line) => line.text);
}

/**
 * Report whether a document still has every line a patch shows, at the line the patch shows it.
 *
 * Checking more than the replaced lines catches an insertion above them that happens to leave an
 * identical line, such as a lone `}`, in their place.
 */
export function matchesPatch(text: string, patch: string) {
  const lines = splitDocument(text);
  return [...patchNewLines(patch)].every(([line, shown]) => lines[line - 1]?.text === shown);
}

/** Compare two line lists exactly. */
export function sameLines(left: readonly string[], right: readonly string[]) {
  return left.length === right.length && left.every((line, index) => line === right[index]);
}

/**
 * Replace a range of lines while keeping the file's own line endings.
 *
 * New lines take the terminator of the first line they replace. A file without a final newline
 * still has none afterwards, including when its last lines are deleted.
 */
export function replaceLines(
  text: string,
  [start, end]: LineRange,
  replacement: readonly string[],
) {
  const lines = splitDocument(text);
  const terminator =
    lines[start - 1]?.terminator || lines.find((line) => line.terminator)?.terminator || "\n";
  const endsWithoutNewline = lines.at(-1)?.terminator === "";

  lines.splice(
    start - 1,
    end - start + 1,
    ...replacement.map((line) => ({ text: line, terminator })),
  );

  const last = lines.at(-1);
  if (last && end >= start && endsWithoutNewline) last.terminator = "";
  return lines.map((line) => line.text + line.terminator).join("");
}

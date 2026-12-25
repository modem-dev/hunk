import { HunkUserError } from "./errors";

/** One `key = value` statement above the first table header, as offsets into the source. */
interface TopLevelAssignment {
  /** Decoded key path; a dotted key has more than one segment. */
  path: string[];
  valueStart: number;
  /** End of the value itself, before any trailing blanks or comment. */
  valueEnd: number;
}

interface TopLevelRegion {
  assignments: TopLevelAssignment[];
  /** Start of the first table header's line, or the source length when there is no table. */
  end: number;
}

/** Return the offset just past the string that opens at `start`. */
function skipString(source: string, start: number) {
  const quote = source[start]!;
  const multiline = source.startsWith(quote.repeat(3), start);
  const delimiter = multiline ? quote.repeat(3) : quote;
  let index = start + delimiter.length;

  while (index < source.length && !source.startsWith(delimiter, index)) {
    // Only double-quoted strings have escapes.
    index += quote === '"' && source[index] === "\\" ? 2 : 1;
  }

  index += delimiter.length;

  // A multi-line string may end in up to two of its own quotes before the delimiter.
  while (multiline && source[index] === quote) index += 1;

  return index;
}

/** Return the offset of the line break that ends the line containing `start`. */
function findLineEnd(source: string, start: number) {
  const index = source.indexOf("\n", start);

  return index < 0 ? source.length : index;
}

/** Decode one key segment; an undecodable quoted key keeps its source text and matches nothing. */
function decodeKeySegment(segment: string) {
  if (segment.startsWith("'")) return segment.slice(1, -1);
  if (!segment.startsWith('"')) return segment;

  try {
    return JSON.parse(segment) as string;
  } catch {
    return segment;
  }
}

/** Read a key path up to its `=`, returning the offset just past the `=`. */
function readKeyPath(source: string, start: number) {
  const path: string[] = [];
  let segmentStart = start;
  let index = start;

  while (index < source.length) {
    const character = source[index]!;

    if (character === '"' || character === "'") {
      index = skipString(source, index);
      continue;
    }

    if (character === "." || character === "=") {
      path.push(decodeKeySegment(source.slice(segmentStart, index).trim()));
      segmentStart = index + 1;
    }

    index += 1;
    if (character === "=") break;
  }

  return { path, end: index };
}

/** Return the end of the value at `start`, following brackets and strings across lines. */
function findValueEnd(source: string, start: number) {
  let depth = 0;
  let index = start;
  let valueEnd = start;

  while (index < source.length) {
    const character = source[index]!;

    if (character === "#") {
      if (depth === 0) break;
      index = findLineEnd(source, index);
      continue;
    }

    if (character === "\n" && depth === 0) break;

    if (character === '"' || character === "'") {
      index = skipString(source, index);
      valueEnd = index;
      continue;
    }

    if (character === "[" || character === "{") depth += 1;
    if (character === "]" || character === "}") depth -= 1;

    index += 1;
    if (!/\s/.test(character)) valueEnd = index;
  }

  return valueEnd;
}

/** Locate the assignments above the first table header of a document that already parses. */
function scanTopLevelRegion(source: string): TopLevelRegion {
  const assignments: TopLevelAssignment[] = [];
  let index = 0;

  while (index < source.length) {
    const character = source[index]!;

    // JavaScript counts a leading byte order mark as whitespace.
    if (/\s/.test(character)) {
      index += 1;
      continue;
    }

    if (character === "#") {
      index = findLineEnd(source, index);
      continue;
    }

    if (character === "[") {
      return { assignments, end: source.lastIndexOf("\n", index) + 1 };
    }

    const key = readKeyPath(source, index);
    const valueStart = key.end + source.slice(key.end).search(/\S|$/);
    const valueEnd = findValueEnd(source, valueStart);
    assignments.push({ path: key.path, valueStart, valueEnd });
    index = findLineEnd(source, valueEnd);
  }

  return { assignments, end: source.length };
}

/** Pick the line ending an edit should add. */
function detectNewline(source: string) {
  return source.includes("\r\n") ? "\r\n" : "\n";
}

/** Insert one assignment line after the top-level keys, keeping a blank line before a table. */
function insertAssignment(source: string, assignment: string, end: number) {
  const newline = detectNewline(source);
  const byteOrderMark = source.startsWith("\uFEFF") ? "\uFEFF" : "";
  const before = source.slice(byteOrderMark.length, end);
  const after = source.slice(Math.max(end, byteOrderMark.length));

  if (after.length === 0) {
    const separator = before.length === 0 || before.endsWith("\n") ? "" : newline;

    return `${byteOrderMark}${before}${separator}${assignment}${newline}`;
  }

  const spacer = /(?:^|\n)(\r?\n)$/.exec(before)?.[1] ?? "";
  const lead = before.slice(0, before.length - spacer.length);

  return `${byteOrderMark}${lead}${assignment}${newline}${spacer || newline}${after}`;
}

/** Report whether an edited document parses to the original values plus the one changed key. */
function changesOnlyKey(
  before: Record<string, unknown>,
  nextSource: string,
  key: string,
  serializedValue: string,
) {
  try {
    const value = (Bun.TOML.parse(`value = ${serializedValue}`) as { value: unknown }).value;

    return Bun.deepEquals(Bun.TOML.parse(nextSource), { ...before, [key]: value }, true);
  } catch {
    return false;
  }
}

/**
 * Set one top-level TOML key while preserving every other value, comment, and section.
 *
 * Bun has no TOML writer, so this edits the text. The scan above is lenient, and the result is
 * therefore parsed and compared with the original before it is returned. Throws instead of
 * returning a document that does not parse or that changes another setting, for example when the
 * file already holds a table under the same name. The result ends with a line break.
 */
export function setTopLevelTomlValue(source: string, key: string, serializedValue: string) {
  let before: Record<string, unknown>;
  try {
    before = Bun.TOML.parse(source) as Record<string, unknown>;
  } catch (error) {
    throw new HunkUserError(
      `The config file is not valid TOML: ${error instanceof Error ? error.message : String(error)}`,
    );
  }

  const region = scanTopLevelRegion(source);
  const existing = region.assignments.find(({ path }) => path.length === 1 && path[0] === key);
  const edited = existing
    ? source.slice(0, existing.valueStart) + serializedValue + source.slice(existing.valueEnd)
    : insertAssignment(source, `${key} = ${serializedValue}`, region.end);
  const nextSource = edited.endsWith("\n") ? edited : `${edited}${detectNewline(source)}`;

  if (!changesOnlyKey(before, nextSource, key, serializedValue)) {
    throw new HunkUserError(
      `Could not set ${key} in the config file without changing other settings. Edit it by hand.`,
    );
  }

  return nextSource;
}

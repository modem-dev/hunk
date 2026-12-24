import { sanitizeTerminalText } from "../../lib/terminalText";
import { wrapText } from "./text";

/**
 * Wrap a commit message body into terminal rows while keeping its authored line breaks.
 *
 * Each source line wraps independently at word boundaries, blank lines stay as paragraph
 * separators, and leading indentation (bullets, quoted code) carries onto continuation rows up
 * to half the width. Surrounding blank lines are dropped, so a whitespace-only body yields no rows.
 */
export function wrapCommitMessageLines(body: string | undefined, width: number): string[] {
  if (!body || width <= 0) return [];
  const lines = sanitizeTerminalText(body.replace(/\r\n?/g, "\n").replaceAll("\t", "    "), {
    preserveNewlines: true,
    preserveTabs: false,
  })
    .split("\n")
    .map((line) => line.trimEnd());
  while (lines[0] === "") lines.shift();
  while (lines.at(-1) === "") lines.pop();

  return lines.flatMap((line) => {
    if (!line) return [""];
    const indentWidth = Math.min(line.length - line.trimStart().length, Math.floor(width / 2));
    const indent = " ".repeat(indentWidth);
    return wrapText(line, width - indentWidth).map((row) => `${indent}${row}`);
  });
}

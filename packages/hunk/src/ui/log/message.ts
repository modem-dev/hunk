import { wrapCommitMessageLines } from "../lib/commitMessage";
import { fitText } from "../lib/text";
import { LOG_DAY_HEADER_HEIGHT, LOG_ENTRY_HEIGHT } from "./geometry";

export interface LogMessageProjection {
  /** Wrapped body rows shown under the commit metadata row. */
  lines: string[];
  /** Wrapped rows left out to keep the expanded entry inside the viewport. */
  hiddenLineCount: number;
}

/**
 * Reserve enough history body for the expanded commit's own entry and a repeated day heading,
 * so the selection always fits after expansion.
 */
export function maxLogMessageRows(bodyHeight: number) {
  return Math.max(0, bodyHeight - LOG_ENTRY_HEIGHT - LOG_DAY_HEADER_HEIGHT);
}

/**
 * Project one expanded commit body into at most `maxRows` wrapped rows.
 *
 * Bodies that overflow keep their leading rows and end with a "more lines" row pointing at the
 * opened review, which shows the whole message in a scrollable pane.
 */
export function projectLogMessage(
  body: string | undefined,
  width: number,
  maxRows: number,
): LogMessageProjection {
  const wrapped = wrapCommitMessageLines(body, width);
  if (maxRows <= 0 || wrapped.length === 0) return { lines: [], hiddenLineCount: 0 };
  if (wrapped.length <= maxRows) return { lines: wrapped, hiddenLineCount: 0 };

  const lines = wrapped.slice(0, maxRows - 1);
  const hiddenLineCount = wrapped.length - lines.length;
  const marker = `… ${hiddenLineCount} more line${hiddenLineCount === 1 ? "" : "s"} · open the commit to read all`;
  return { lines: [...lines, fitText(marker, width, "…")], hiddenLineCount };
}

/**
 * Copies the selected hunk's raw diff text, as the terminal's `Y` does.
 *
 * The text is `extractHunk`'s over the file's own patch, so both surfaces put the same `@@`
 * header and `+`/`-` lines on the clipboard; a native selection of the drawn rows carries no
 * signs. The copy happens in this browser and nothing is sent, so it also works after the
 * session ends. A key press has no control to show the result on, so the caller shows the
 * returned message.
 */
import { extractHunk } from "../../core/patch/hunk";
import { selectNormalizedSelection } from "../../core/review/selectors";
import type { ReviewState } from "../../core/review/state";

/** What to tell the reader after a copy. */
export interface CopyHunkResult {
  tone: "info" | "error";
  message: string;
}

/** Copy the hunk one review state selects; `writeText` is the clipboard's. */
export async function copySelectedHunk(
  state: ReviewState,
  writeText: (text: string) => Promise<void>,
): Promise<CopyHunkResult> {
  const { fileKey, hunkIndex } = selectNormalizedSelection(state);
  const file = state.document.files.find((entry) => entry.key === fileKey);
  const text = file ? extractHunk(file.patch, hunkIndex) : undefined;
  if (!text) return { tone: "info", message: "The selected file has no hunk to copy." };

  try {
    await writeText(text);
    return { tone: "info", message: "Copied hunk to clipboard" };
  } catch {
    return { tone: "error", message: "Could not copy the hunk to the clipboard." };
  }
}

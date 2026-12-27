/**
 * Cleans dirty patch text into the parser-safe form the diff model is built from.
 *
 * Patch text reaches Hunk colored by a pager, CRLF-terminated, or wrapped in `git log`
 * metadata, and the parser accepts none of that. "Sanitize" is the rewrite of that text;
 * "normalize" stays reserved for canonicalizing paths (`core/changeset/diffPaths.ts`), so a reader can
 * tell the two apart by name.
 *
 * Callers that need moved-line markers must read Git's SGR colors before calling this — the
 * escape sequences carrying them do not survive here.
 */
import { sanitizeGitPatch, type SanitizedGitPatch } from "./gitFormat";
import { stripGitLogMetadata } from "./gitLog";
import { restoreBlankContextLines } from "./hunk";

export { escapeUntrackedPatchPath } from "../../lib/patchPath";

/** Remove terminal escape sequences so Git-colored pager input still parses as plain patch text. */
export function stripTerminalControl(text: string) {
  if (!text.includes("\x1b")) {
    return text;
  }

  return (
    text
      // DCS and OSC sequences terminate on the same line: letting them span
      // newlines eats binary bytes (for example ESC ] ... BEL inside a binary
      // file a VCS emitted as text) and corrupts hunk line counts downstream.
      .replace(/\x1bP[^\n]*?\x1b\\/g, "")
      .replace(/\x1b\][^\n]*?(?:\x07|\x1b\\)/g, "")
      .replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, "")
      .replace(/\x1b[@-_]/g, "")
  );
}

/** Sanitize patch text and retain exact decoded Git paths beside parser-safe headers. */
export function sanitizePatch(patchText: string): SanitizedGitPatch {
  const sanitized = sanitizeGitPatch(
    stripGitLogMetadata(stripTerminalControl(patchText.replaceAll("\r\n", "\n"))),
  );

  // Runs last because combined diffs only have countable `@@` hunks once they are rewritten.
  return { ...sanitized, text: restoreBlankContextLines(sanitized.text) };
}

/** Sanitize patch text into the parser-friendly form used by text-only callers. */
export function sanitizePatchText(patchText: string) {
  return sanitizePatch(patchText).text;
}

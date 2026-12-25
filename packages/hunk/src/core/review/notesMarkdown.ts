/**
 * Writes a review's notes as Markdown to paste into any agent, issue, or chat: the browser's
 * "Copy notes for agent" button and the terminal's "Copy all your notes" command.
 *
 * The input is a shared note list (`noteList.ts`), grouped by file in review order, each thread
 * a root with its replies; the caller's selector decides which notes it holds. Each note names
 * its author (`reviewNoteAuthor`), its lines in words (`reviewNoteLocationWords`), and whether
 * it is stale; its body is the summary followed by the rationale. Replies are nested one list
 * level under their thread's root. Nothing here reads or changes review state.
 */
import { reviewNoteAuthor, reviewNoteLocationWords } from "./noteLabels";
import type { ReviewNoteListEntry, ReviewNoteListFile, ReviewNoteListThread } from "./noteList";
import type { ReviewNote } from "./types";

export interface ReviewNotesMarkdownOptions {
  /** Agent notes are hidden in the review, so the list left them out; the text says so. */
  agentNotesHidden?: boolean;
  /** Leave the author off threads only the reviewer at this terminal wrote. */
  omitOwnAuthor?: boolean;
  /** Diff lines to quote under a thread's root (`reviewNoteDiffExcerpt`); none are by default. */
  excerptFor?: (note: ReviewNote) => readonly string[];
}

/** Indent every line of a note body by `indent`, leaving blank lines empty. */
function indentLines(text: string, indent: string) {
  return text
    .split("\n")
    .map((line) => (line.trim() ? `${indent}${line}` : ""))
    .join("\n");
}

/**
 * Fence diff lines with more backticks than any run inside them, so code cannot end the fence.
 *
 * Every line is indented as it is: a blank context line is still a diff marker and whitespace.
 */
function diffFence(lines: readonly string[], indent: string) {
  let fence = "```";
  for (const line of lines) {
    for (const [run] of line.matchAll(/`+/g)) {
      if (run.length >= fence.length) fence = `${run}\``;
    }
  }
  return [`${fence}diff`, ...lines, fence].map((line) => `${indent}${line}`).join("\n");
}

/** One note's list item: author, location, stale mark, then its quoted code and body beneath. */
function noteItem(
  entry: ReviewNoteListEntry,
  indent: string,
  { named, excerpt = [] }: { named: boolean; excerpt?: readonly string[] },
) {
  const author = reviewNoteAuthor(entry.note);
  const heading = [
    ...(named ? [`**${author.name}**${author.role ? ` (${author.role})` : ""}`] : []),
    reviewNoteLocationWords(entry.note.anchor),
    ...(entry.stale ? ["stale"] : []),
  ].join(" · ");
  const body = [entry.note.summary, entry.note.rationale]
    .map((part) => part?.trim())
    .filter((part): part is string => Boolean(part))
    .join("\n\n");
  const lines = [`${indent}- ${heading}`];
  if (excerpt.length > 0) lines.push(diffFence(excerpt, `${indent}  `));
  if (body) lines.push(indentLines(body, `${indent}  `));
  return lines.join("\n");
}

/** One thread's list item, with its replies nested under the root. */
function threadItem(
  { root, replies }: ReviewNoteListThread,
  { omitOwnAuthor, excerptFor }: ReviewNotesMarkdownOptions,
) {
  const named = !omitOwnAuthor || [root, ...replies].some((entry) => entry.origin !== "reviewer");
  // A stale note's lines hold different code now, so quoting them would mislead.
  const excerpt = root.stale ? [] : excerptFor?.(root.note);
  return [
    noteItem(root, "", { named, excerpt }),
    ...replies.map((reply) => noteItem(reply, "  ", { named })),
  ].join("\n");
}

/** The listed notes as one Markdown document, or an empty string when there are none. */
export function formatReviewNotesMarkdown(
  files: readonly ReviewNoteListFile[],
  options: ReviewNotesMarkdownOptions = {},
) {
  if (files.every((file) => file.threads.length === 0)) return "";

  const sections = ["# Review notes"];
  if (options.agentNotesHidden) {
    sections.push("_Agent notes are hidden in this review and are left out._");
  }
  for (const file of files) {
    if (file.threads.length === 0) continue;
    const items = file.threads.map((thread) => threadItem(thread, options));
    sections.push(`## \`${file.path}\``, items.join("\n"));
  }
  return `${sections.join("\n\n")}\n`;
}

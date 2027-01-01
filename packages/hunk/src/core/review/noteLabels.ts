/**
 * Words a review note card shows around its body: who wrote it, how long ago, and where.
 *
 * Every surface titles a note the same way — "Your note" for the reviewer's own, the author's
 * name or "Agent note" otherwise, then a compact age — and names its lines GitHub-style
 * (`R12`, `L3–L5`). The terminal draws these into fixed cells and sanitizes them for a
 * terminal first; the browser draws them as text. Neither restates the rules.
 *
 * Text read away from the diff's gutters — the browser's cards and copied Markdown — names
 * lines in words instead (`line 13`, `old lines 3–5`) and says what role an author has.
 */
import type { ReviewNoteSource } from "../run/commandInputs";
import { reviewNoteListOrigin } from "./noteList";
import type { ReviewLineRange, ReviewNote } from "./types";

/** Format a compact, stable-enough age for a saved note's title (`now`, `5m`, `3h`, `2d`). */
export function reviewNoteAge(createdAt: string | undefined, now = Date.now()) {
  const timestamp = createdAt ? Date.parse(createdAt) : Number.NaN;
  if (!Number.isFinite(timestamp)) {
    return "";
  }

  const elapsedMinutes = Math.max(0, Math.floor((now - timestamp) / 60_000));
  if (elapsedMinutes < 1) return "now";
  if (elapsedMinutes < 60) return `${elapsedMinutes}m`;
  const elapsedHours = Math.floor(elapsedMinutes / 60);
  if (elapsedHours < 24) return `${elapsedHours}h`;
  const elapsedDays = Math.floor(elapsedHours / 24);
  if (elapsedDays < 7) return `${elapsedDays}d`;
  const elapsedWeeks = Math.floor(elapsedDays / 7);
  if (elapsedWeeks < 52) return `${elapsedWeeks}w`;
  return `${Math.floor(elapsedWeeks / 52)}y`;
}

/** Who a threaded note card names: the reviewer, its author, or an anonymous agent. */
export function reviewNoteAuthorLabel(source: ReviewNoteSource, author: string | undefined) {
  const name = author?.trim() ?? "";
  return source === "user" ? "Your note" : name || "Agent note";
}

/** The author-and-age title a threaded note card shows (`Your note · 5m`). */
export function reviewNoteThreadTitle(
  note: { source: ReviewNoteSource; author?: string; createdAt?: string },
  now = Date.now(),
) {
  const age = reviewNoteAge(note.createdAt, now);
  return `${reviewNoteAuthorLabel(note.source, note.author)}${age ? ` · ${age}` : ""}`;
}

/** Format one inclusive line range GitHub-style: `R12`, or `R12–R14`. */
export function reviewNoteLineRangeLabel(prefix: "L" | "R", range: ReviewLineRange) {
  return range[0] === range[1]
    ? `${prefix}${range[0]}`
    : `${prefix}${range[0]}–${prefix}${range[1]}`;
}

/** Name the lines one note covers (`L3 → R4–R6`), or `hunk` when it names none. */
export function reviewNoteRangeLabel(ranges: {
  oldRange?: ReviewLineRange;
  newRange?: ReviewLineRange;
}) {
  const parts: string[] = [];
  if (ranges.oldRange) parts.push(reviewNoteLineRangeLabel("L", ranges.oldRange));
  if (ranges.newRange) parts.push(reviewNoteLineRangeLabel("R", ranges.newRange));
  return parts.join(" → ") || "hunk";
}

/** One inclusive range on one side, in words (`line 13`, `old lines 3–5`). */
function sideRangeWords(side: "old" | "new", range: ReviewLineRange) {
  const prefix = side === "old" ? "old " : "";
  return range[0] === range[1]
    ? `${prefix}line ${range[0]}`
    : `${prefix}lines ${range[0]}–${range[1]}`;
}

/**
 * Name the lines one note covers in words, or `hunk` when it names none.
 *
 * A note spanning both sides names the old range first, joined by an arrow as
 * `reviewNoteRangeLabel` joins them (`old line 3 → lines 4–6`).
 */
export function reviewNoteLocationWords(ranges: {
  oldRange?: ReviewLineRange;
  newRange?: ReviewLineRange;
}) {
  const parts: string[] = [];
  if (ranges.oldRange) parts.push(sideRangeWords("old", ranges.oldRange));
  if (ranges.newRange) parts.push(sideRangeWords("new", ranges.newRange));
  return parts.join(" → ") || "hunk";
}

/** Who wrote one note, for text that names its author's role. */
export interface ReviewNoteAuthor {
  /** Which avatar the card draws: an agent's or a person's. */
  kind: "agent" | "person";
  /** The author name the note carries, or the origin's plain word (`Agent`, `Reviewer`). */
  name: string;
  /** The quiet role chip (`agent`, `reviewer`, `browser`), left out when it repeats the name. */
  role?: string;
}

/** The author `notes/add-user` records when its caller names none. */
export const DEFAULT_REVIEWER_AUTHOR = "user";

/** The plain word and role chip each origin falls back to when a note names no author. */
const ORIGIN_WORDS = {
  agent: { name: "Agent", role: "agent" },
  reviewer: { name: "Reviewer", role: "reviewer" },
  browser: { name: "Reviewer", role: "browser" },
} as const;

/**
 * Name who wrote one note: its author, or the plain word for where it came from.
 *
 * Only identity the note carries is used. A note written through the review link is never
 * "You": anyone holding the link may have written it, so it is a reviewer whose chip says it
 * came from a browser. The reviewer's default author (`user`) counts as no name.
 */
export function reviewNoteAuthor(
  note: Pick<ReviewNote, "source" | "originalSource" | "author">,
): ReviewNoteAuthor {
  const origin = reviewNoteListOrigin(note);
  const words = ORIGIN_WORDS[origin];
  const author = note.author?.trim() ?? "";
  const named = origin === "agent" ? author : author === DEFAULT_REVIEWER_AUTHOR ? "" : author;
  const name = named || words.name;
  return {
    kind: origin === "agent" ? "agent" : "person",
    name,
    ...(name.toLowerCase() === words.role ? {} : { role: words.role }),
  };
}

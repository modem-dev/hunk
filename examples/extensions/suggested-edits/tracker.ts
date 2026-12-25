/**
 * Tracks the suggested edits in one review and decides which are still safe to apply.
 *
 * A note's line numbers only mean something for the content its author saw. Hunk marks a note
 * `stale` once its file changes but keeps the old anchor, so a stale suggestion is refused rather
 * than relocated by guesswork. The exception is a change this extension made itself: after applying
 * one suggestion, the others in that file move by a known amount, and stay usable for as long as
 * the file still holds exactly the text that was written.
 */
import type { ExtensionReviewSnapshotNote } from "hunkdiff/extension";
import {
  documentLines,
  matchesPatch,
  parseSuggestions,
  patchNewLines,
  replaceLines,
  sameLines,
  suggestionLabel,
  type LineRange,
} from "./suggestions";

/** One suggestion attached to the reviewed lines it wants to replace. */
export interface Suggestion {
  readonly id: string;
  readonly noteId: string;
  readonly fileKey: string;
  readonly path: string;
  readonly label: string;
  readonly author: string;
  /** Lines as the note's author saw them; `null` when the note covers no new-side line. */
  readonly range: LineRange | null;
  readonly replacement: readonly string[];
  readonly resolution: ExtensionReviewSnapshotNote["resolution"];
}

/** Whether a suggestion may be applied, with either the exact edit or a reason fit to show. */
export type SuggestionVerdict =
  | { readonly ready: true; readonly range: LineRange; readonly current: readonly string[] }
  | { readonly ready: false; readonly reason: string };

/** A suggestion's position in text this extension wrote. */
interface RebasedSuggestion {
  readonly original: LineRange;
  readonly range: LineRange;
  readonly current: readonly string[];
  readonly document: string;
}

/** A note as captured with the patch its author could see. */
interface TrackedNote {
  readonly note: ExtensionReviewSnapshotNote;
  readonly patch: string | undefined;
}

export interface TrackedFile {
  readonly path: string;
  readonly patch: string;
}

const CHANGED = "the file changed after this suggestion was written";

/** Resolve the new-side lines one parsed block replaces. */
function suggestionRange(
  note: ExtensionReviewSnapshotNote,
  offsets: { above: number; below: number } | null,
): LineRange | null {
  const { newRange, preferred } = note.anchor;
  if (preferred?.side === "old") return null;

  if (!offsets) return newRange ?? (preferred ? [preferred.line, preferred.line] : null);
  const line = preferred?.line ?? newRange?.[1];
  return line === undefined ? null : [line - offsets.above, line + offsets.below];
}

/** Expand one saved note into the suggestions its text carries. */
function noteSuggestions(note: ExtensionReviewSnapshotNote, path: string): Suggestion[] {
  const text = [note.summary, note.rationale ?? ""].join("\n\n");
  return parseSuggestions(text).map((parsed, index) => ({
    id: `${note.id}#${index}`,
    noteId: note.id,
    fileKey: note.fileKey,
    path,
    label: suggestionLabel(text),
    author: note.author ?? note.source,
    range: suggestionRange(note, parsed.offsets),
    replacement: parsed.replacement,
    resolution: note.resolution,
  }));
}

/** Own suggestion identity, order, the previewed entry, and apply history for one review. */
export class SuggestionTracker {
  private notes = new Map<string, TrackedNote>();
  private paths = new Map<string, string>();
  private files = new Map<string, TrackedFile>();
  private rebased = new Map<string, RebasedSuggestion>();
  private applied = new Set<string>();
  private activeId: string | null = null;
  private cached: readonly Suggestion[] | null = null;
  private readonly listeners = new Set<() => void>();

  /** Subscribe a pane; pairs with `suggestions` for `useSyncExternalStore`. */
  readonly subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  /** List suggestions in review order. The array is stable until something changes. */
  readonly suggestions = (): readonly Suggestion[] => {
    if (this.cached) return this.cached;

    const fileOrder = [...this.files.keys()];
    const position = (item: Suggestion) => {
      const index = fileOrder.indexOf(item.path);
      return index < 0 ? fileOrder.length : index;
    };
    this.cached = [...this.notes.values()]
      .flatMap(({ note }) => noteSuggestions(note, this.paths.get(note.fileKey) ?? ""))
      .sort((a, b) => position(a) - position(b) || (this.line(a) ?? 0) - (this.line(b) ?? 0));
    return this.cached;
  };

  private changed() {
    this.cached = null;
    for (const listener of this.listeners) listener();
  }

  /** Remember the files currently under review, in review order. */
  setFiles(files: readonly TrackedFile[]) {
    this.files = new Map(files.map((file) => [file.path, file]));
    this.changed();
  }

  /** Replace the inventory with an authoritative snapshot. */
  sync(
    notes: readonly ExtensionReviewSnapshotNote[],
    files: readonly { fileKey: string; path: string }[],
  ) {
    for (const file of files) this.paths.set(file.fileKey, file.path);
    const previous = this.notes;
    this.notes = new Map();
    for (const note of notes) this.track(note, previous.get(note.id));
    this.changed();
  }

  /** Follow one note as it is created, edited, or removed between snapshots. */
  noteChanged(kind: "created" | "updated" | "removed", note: ExtensionReviewSnapshotNote) {
    if (kind === "removed") this.notes.delete(note.id);
    else this.track(note, this.notes.get(note.id));
    this.changed();
  }

  private track(note: ExtensionReviewSnapshotNote, previous: TrackedNote | undefined) {
    // An active note describes the current patch by definition; a stale one describes an older one.
    const patch =
      note.resolution === "active"
        ? this.files.get(this.paths.get(note.fileKey) ?? "")?.patch
        : previous?.patch;

    // Rewriting a note makes a new offer, even where an earlier version was applied.
    if (
      previous &&
      (previous.note.summary !== note.summary || previous.note.rationale !== note.rationale)
    ) {
      for (const id of this.applied) {
        if (id.startsWith(`${note.id}#`)) this.applied.delete(id);
      }
    }
    this.notes.set(note.id, { note, patch });
  }

  isApplied(item: Suggestion) {
    return this.applied.has(item.id);
  }

  /** Return a suggestion's first line, following edits this extension already made above it. */
  line(item: Suggestion): number | null {
    return this.rebase(item)?.range[0] ?? item.range?.[0] ?? null;
  }

  /** List what is left to decide. */
  pending() {
    return this.suggestions().filter((item) => !this.isApplied(item));
  }

  /** Return the suggestion being previewed, defaulting to the first one still pending. */
  active(): Suggestion | null {
    const items = this.suggestions();
    return items.find((item) => item.id === this.activeId) ?? this.pending()[0] ?? items[0] ?? null;
  }

  activate(item: Suggestion) {
    this.activeId = item.id;
    this.changed();
  }

  /** Move the preview through pending suggestions, wrapping at either end. */
  step(direction: 1 | -1): Suggestion | null {
    const items = this.suggestions();
    const start = items.findIndex((item) => item.id === this.activeId);
    const from = start < 0 && direction < 0 ? 0 : start;

    for (let distance = 1; distance <= items.length; distance += 1) {
      const index = (from + direction * distance + items.length * 2) % items.length;
      const item = items[index]!;
      if (this.isApplied(item)) continue;
      this.activate(item);
      return item;
    }
    return null;
  }

  private rebase(item: Suggestion) {
    const entry = this.rebased.get(item.id);
    return entry && item.range && sameRange(entry.original, item.range) ? entry : undefined;
  }

  /**
   * Decide against the exact document an edit would be spliced into.
   *
   * `document` must be the file's current text: a verdict is a permission to replace those lines.
   */
  verdict(item: Suggestion, document: string): SuggestionVerdict {
    if (this.isApplied(item)) return { ready: false, reason: "it is already applied" };
    const outline = this.outline(item);
    if (!outline.ready) return outline;

    const rebase = this.rebase(item);
    if (item.resolution === "stale" && rebase?.document !== document) {
      return { ready: false, reason: CHANGED };
    }

    const lines = documentLines(document, outline.range);
    if (
      !lines ||
      !sameLines(lines, outline.current) ||
      !matchesPatch(document, this.files.get(item.path)?.patch ?? "")
    ) {
      return { ready: false, reason: "the file on disk differs from the one under review" };
    }
    return outline;
  }

  /** Describe the edit from reviewed text alone, for previews that cannot read the document. */
  outline(item: Suggestion): SuggestionVerdict {
    if (item.resolution === "orphaned") {
      return { ready: false, reason: "its lines are no longer in this review" };
    }
    if (!item.range) return { ready: false, reason: "it is attached to deleted lines" };

    const patch = this.files.get(item.path)?.patch;
    const rebase = this.rebase(item);
    if (item.resolution === "stale" && !rebase) return { ready: false, reason: CHANGED };

    const shown = patchNewLines(patch ?? "");
    const range = rebase?.range ?? item.range;
    let current: readonly string[];

    if (rebase) {
      // The new diff may no longer show these lines, but it must not contradict them.
      current = rebase.current;
      if (current.some((text, index) => (shown.get(range[0] + index) ?? text) !== text)) {
        return { ready: false, reason: CHANGED };
      }
    } else {
      const seen = this.notes.get(item.noteId)?.patch;
      if (seen !== patch) return { ready: false, reason: CHANGED };

      const lines: string[] = [];
      for (let line = range[0]; line <= range[1]; line += 1) {
        const text = shown.get(line);
        if (text === undefined) {
          // Only text the review shows can be checked against what the note's author saw.
          return { ready: false, reason: "it reaches past the lines this diff shows" };
        }
        lines.push(text);
      }
      current = lines;
    }

    if (sameLines(current, item.replacement)) {
      return { ready: false, reason: "the lines already read this way" };
    }
    return { ready: true, range, current };
  }

  /**
   * Build the document one ready suggestion produces, and how to record it once written.
   *
   * The file's other suggestions are carried over to the new text. Only ones applicable to the old
   * text move; one that overlaps the edit keeps no position and is refused from then on. Positions
   * are worked out here, before the write, because the reload it triggers replaces the patch they
   * are checked against. Call `commit` only after the write succeeded.
   */
  planApply(item: Suggestion, verdict: SuggestionVerdict & { ready: true }, document: string) {
    const text = replaceLines(document, verdict.range, item.replacement);
    const [start, end] = verdict.range;
    const shift = item.replacement.length - (end - start + 1);
    const siblings = this.suggestions().filter((other) => other.fileKey === item.fileKey);
    const moves = new Map<string, RebasedSuggestion>();

    for (const other of siblings) {
      if (other.id === item.id || !other.range) continue;
      const otherVerdict = this.verdict(other, document);
      if (!otherVerdict.ready) continue;

      const [otherStart, otherEnd] = otherVerdict.range;
      if (otherStart <= end && otherEnd >= start) continue;
      const delta = otherStart > end ? shift : 0;
      moves.set(other.id, {
        original: other.range,
        range: [otherStart + delta, otherEnd + delta],
        current: otherVerdict.current,
        document: text,
      });
    }

    const commit = () => {
      for (const other of siblings) this.rebased.delete(other.id);
      for (const [id, move] of moves) this.rebased.set(id, move);
      this.applied.add(item.id);
      this.changed();
    };
    return { text, commit };
  }
}

/** Compare two line ranges. */
function sameRange(left: LineRange, right: LineRange) {
  return left[0] === right[0] && left[1] === right[1];
}

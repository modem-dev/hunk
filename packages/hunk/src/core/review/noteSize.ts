/**
 * The one size a review note is measured against.
 *
 * A note is measured whole — its serialized JSON, including framing — never field by
 * field, so the check that admits a note and the check that publishes it cannot disagree.
 * Composers and producers call the same function (`docs/browser-review-seam-audit.md`, D1).
 */
import type { ReviewNote } from "./types";
import { utf8ByteLength } from "./validation";

/** Largest whole note any surface will accept, publish, or transport. */
export const MAX_REVIEW_NOTE_BYTES = 256 * 1024;

/**
 * The serialized size of one note.
 *
 * Measured over the note's JSON form, because that is what a snapshot carries: summing
 * the text fields alone would undercount the framing every one of them is wrapped in. Key
 * order does not affect the total, so two encoders that order fields differently agree.
 */
export function reviewNoteByteLength(note: ReviewNote) {
  return utf8ByteLength(JSON.stringify(note));
}

/** Whether one note fits within the shared size limit. */
export function reviewNoteWithinSizeLimit(note: ReviewNote) {
  return reviewNoteByteLength(note) <= MAX_REVIEW_NOTE_BYTES;
}

/**
 * Most stored notes — live and reviewer, replies included — one review holds.
 *
 * Every note travels in the session snapshot (`MAX_SNAPSHOT_REVIEW_NOTES`, `MAX_SNAPSHOT_LIVE_
 * COMMENTS`) beside at most `MAX_PROJECTED_SIDECAR_NOTES` sidecar annotations, so the two
 * together stay within the snapshot's note bound; `scripts/quality/review-vocabulary.test.ts`
 * asserts that coupling, because the broker limits cannot be imported into this browser-safe
 * module. Generous for any human or agent review: thousands of comments on one changeset. With
 * `MAX_REVIEW_NOTES_TOTAL_BYTES` it allows an average of about 500 serialized bytes per note
 * (roughly 200 characters of text after a live note's framing) at the full count.
 */
export const MAX_REVIEW_NOTES = 4_000;

/**
 * Most serialized bytes all stored notes of one review add up to.
 *
 * The shared-state snapshot carries every stored note and the projected sidecar annotations
 * inside `MAX_REVIEW_SHARED_STATE_BYTES` (4 MiB): 2 MiB here plus 1 MiB of sidecar leaves a
 * quarter for file metadata and framing. The session snapshot carries each note's text up to
 * twice (live-comment and note summaries), which can exceed the daemon's per-session ceiling, so
 * its projection is bounded jointly by `MAX_SNAPSHOT_NOTE_SUMMARY_BYTES` while the review keeps
 * every note. Eight maximum-size notes, or four thousand of about 200 characters.
 */
export const MAX_REVIEW_NOTES_TOTAL_BYTES = 2 * 1024 * 1024;

/**
 * Most sidecar annotations a snapshot or shared state carries.
 *
 * Sidecar annotations are launch input, not actions: they never count against the stored-note
 * bounds and never fail a review. A sidecar larger than this is still drawn in full by the
 * terminal; the projections other surfaces read carry the first ones in file order and report
 * how many they omitted.
 */
export const MAX_PROJECTED_SIDECAR_NOTES = 5_000;

/** Most serialized bytes of sidecar annotations a shared state carries; see above. */
export const MAX_PROJECTED_SIDECAR_NOTE_BYTES = 1024 * 1024;

/**
 * Most serialized bytes of note summaries one session snapshot carries.
 *
 * The daemon refuses a session whose retained registration and snapshot exceed 4 MiB
 * (`maxRetainedSessionBytes`), and a refused session is dropped on every reconnect. The
 * snapshot repeats each stored note's text in `liveComments` and `reviewNotes`, so the stored
 * bound alone (`MAX_REVIEW_NOTES_TOTAL_BYTES`) can reach twice its size, plus sidecar
 * annotations. This joint bound keeps all three together at 3 MiB, leaving a quarter of the
 * retained ceiling for registration metadata and the rest of the snapshot.
 * `scripts/quality/review-vocabulary.test.ts` asserts that arithmetic against the broker's
 * limit, which this browser-safe module cannot import. The review itself is not bounded by
 * this: the terminal keeps and draws every note, and only the daemon-facing projection stops.
 */
export const MAX_SNAPSHOT_NOTE_SUMMARY_BYTES = 3 * 1024 * 1024;

/** Which stored-note bound a change would exceed, if any. */
export type ReviewNoteCapacityIssue = "count" | "bytes";

const collectionBytes = new WeakMap<readonly { note: ReviewNote }[], number>();
const storedNoteBytes = new WeakMap<ReviewNote, number>();

/** Serialized bytes of one immutable stored note, cached by note identity. */
function storedNoteByteLength(note: ReviewNote) {
  let size = storedNoteBytes.get(note);
  if (size === undefined) {
    size = reviewNoteByteLength(note);
    storedNoteBytes.set(note, size);
  }
  return size;
}

/**
 * Total serialized bytes of one immutable note collection, cached by array identity.
 *
 * Every change makes a new array that keeps its unchanged notes, so the notes' own sizes are
 * cached too: adding one note to a review of thousands then measures one note, not all of them.
 */
function storedNotesByteLength(notes: readonly { note: ReviewNote }[]) {
  let total = collectionBytes.get(notes);
  if (total === undefined) {
    total = notes.reduce((sum, entry) => sum + storedNoteByteLength(entry.note), 0);
    collectionBytes.set(notes, total);
  }
  return total;
}

/**
 * Decide whether adding notes, or replacing one note's body, keeps a review within its bounds.
 *
 * Measured over the stored collections (live and reviewer notes) in the same unit as the
 * per-note bound. A replacement counts only its growth, so editing a note in a full review
 * that does not grow it is always allowed.
 */
export function reviewNoteCapacityIssue(
  state: {
    liveNotes: readonly { note: ReviewNote }[];
    userNotes: readonly { note: ReviewNote }[];
  },
  change: {
    add?: readonly ReviewNote[];
    replace?: { before: ReviewNote; after: ReviewNote };
  },
): ReviewNoteCapacityIssue | undefined {
  const added = change.add ?? [];
  if (
    added.length > 0 &&
    state.liveNotes.length + state.userNotes.length + added.length > MAX_REVIEW_NOTES
  ) {
    return "count";
  }
  const growth =
    added.reduce((sum, note) => sum + reviewNoteByteLength(note), 0) +
    (change.replace
      ? reviewNoteByteLength(change.replace.after) - reviewNoteByteLength(change.replace.before)
      : 0);
  if (growth <= 0) return undefined;
  const total = storedNotesByteLength(state.liveNotes) + storedNotesByteLength(state.userNotes);
  return total + growth > MAX_REVIEW_NOTES_TOTAL_BYTES ? "bytes" : undefined;
}

/**
 * Admit sidecar annotations into one projection, in the order offered, within the projected
 * sidecar bounds.
 *
 * `admit` measures a note as stored; `admitSize` takes the serialized size of whatever shape
 * the projection carries (the session snapshot's note summaries). Either returns false once an
 * annotation would exceed the count bound, the byte bound, or the per-note bound
 * (`MAX_REVIEW_NOTE_BYTES`, which every reader parses notes at); every later one is then
 * refused too, so a projection never skips one annotation and shows a later one.
 * `omitted` counts what was refused. `maxBytes` lowers the byte bound when stored notes have
 * already claimed part of a joint snapshot budget.
 */
export function createSidecarProjectionBudget(maxBytes = MAX_PROJECTED_SIDECAR_NOTE_BYTES) {
  let count = 0;
  let bytes = 0;
  let full = false;
  let omitted = 0;

  /** Admit one annotation of a measured serialized size, or close the projection. */
  function admitSize(size: number) {
    if (
      full ||
      size > MAX_REVIEW_NOTE_BYTES ||
      count + 1 > MAX_PROJECTED_SIDECAR_NOTES ||
      bytes + size > Math.min(maxBytes, MAX_PROJECTED_SIDECAR_NOTE_BYTES)
    ) {
      full = true;
      omitted += 1;
      return false;
    }
    count += 1;
    bytes += size;
    return true;
  }

  return {
    admit(note: ReviewNote) {
      return admitSize(reviewNoteByteLength(note));
    },
    admitSize,
    get omitted() {
      return omitted;
    },
  };
}

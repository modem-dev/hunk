/** @jsxImportSource react */
/**
 * Tells screen readers what the page did when nothing they are reading says so.
 *
 * Moving between hunks, files, and notes only scrolls the stream, and saving or deleting a note
 * only redraws a card, so both are spoken through one polite, visually hidden region. A held
 * `]` moves many times a second; navigation waits for a pause and speaks only the last place.
 * Scrolling is never announced: it changes the selection without a reveal. Failures stay with
 * the visible toasts (`./toasts.tsx`), which announce themselves.
 */
import { useEffect, useRef, useSyncExternalStore } from "react";
import { revealReviewHiddenText } from "../../core/review/hiddenText";
import { selectStoredReviewNoteById } from "../../core/review/selectors";
import type { ReviewState } from "../../core/review/state";

/** How long navigation must pause before the place it reached is announced. */
export const NAVIGATION_ANNOUNCE_DELAY_MS = 400;

/** How much of a note's text is spoken when navigation lands on it. */
const NOTE_EXCERPT_LENGTH = 100;

/** One spoken message; the id tells a repeated message from an unchanged one. */
export interface WebAnnouncement {
  id: number;
  message: string;
}

/** The page's spoken messages, observable by React. */
export class WebAnnouncer {
  private current: WebAnnouncement = { id: 0, message: "" };
  private readonly listeners = new Set<() => void>();
  private timer: ReturnType<typeof setTimeout> | undefined;

  getSnapshot = () => this.current;

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  /** Speak one message now. */
  say(message: string) {
    this.current = { id: this.current.id + 1, message };
    for (const listener of Array.from(this.listeners)) listener();
  }

  /** Speak where navigation landed once it pauses, replacing any place still waiting. */
  sayPlace(message: string) {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.say(message), NAVIGATION_ANNOUNCE_DELAY_MS);
  }
}

/** Name the selected place: its file, which hunk, and the note navigation landed on, if any. */
export function describeReviewPlace(
  state: Pick<
    ReviewState,
    "document" | "selection" | "reveal" | "activeNoteId" | "liveNotes" | "userNotes"
  >,
): string | undefined {
  const file = state.document.files.find((entry) => entry.key === state.selection.fileKey);
  if (!file) return undefined;
  const parts = [
    file.path,
    file.hunks.length > 0
      ? `hunk ${state.selection.hunkIndex + 1} of ${file.hunks.length}`
      : "no hunks",
  ];
  const note =
    state.reveal.scrollToNote && state.activeNoteId
      ? selectStoredReviewNoteById(state, state.activeNoteId)?.note
      : undefined;
  if (note) {
    const text = note.summary.replace(/\s+/g, " ").trim();
    parts.push(
      `note: ${text.length > NOTE_EXCERPT_LENGTH ? `${text.slice(0, NOTE_EXCERPT_LENGTH)}…` : text}`,
    );
  }
  return revealReviewHiddenText(parts.join(", "));
}

/** Announce each place a reveal lands on: keys, sidebar and palette jumps, and an agent's. */
export function useNavigationAnnouncements(announcer: WebAnnouncer, state: ReviewState) {
  const { hunkToken, fileTopToken } = state.reveal;
  const stateRef = useRef(state);
  stateRef.current = state;
  useEffect(() => {
    // No reveal has happened yet: the page is only opening.
    if (hunkToken === 0 && fileTopToken === 0) return;
    const place = describeReviewPlace(stateRef.current);
    if (place) announcer.sayPlace(place);
  }, [announcer, hunkToken, fileTopToken]);
}

/** The spoken region, always mounted so screen readers hear what arrives. */
export function AnnouncementRegion({ announcer }: { announcer: WebAnnouncer }) {
  const { id, message } = useSyncExternalStore(announcer.subscribe, announcer.getSnapshot);
  return (
    <div className="visually-hidden" role="status" aria-live="polite" data-testid="announcements">
      {/* Keyed so the same words said twice are a new node, which is what gets read. */}
      <span key={id}>{message}</span>
    </div>
  );
}

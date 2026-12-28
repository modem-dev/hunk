/**
 * Puts keyboard focus somewhere useful when the element that held it goes away.
 *
 * Saving or cancelling a composer, deleting a note, hiding the sidebar or the side panel, and
 * Escape in the filter each remove or leave the focused control. A browser then drops focus on
 * `<body>`, which loses a keyboard or screen-reader user's place, so these flows converge here:
 * a composer returns to its note's card, a hidden pane to its toolbar toggle, and everything
 * else to the review stream. Focus that was elsewhere is never moved, so closing a pane with
 * the mouse or from another control leaves the reader where they were.
 */
import { useLayoutEffect } from "react";

/** The main landmark's id, which the skip link names. */
export const REVIEW_MAIN_ID = "review";
/** The toolbar toggles that hidden panes hand focus back to. */
export const SIDEBAR_TOGGLE_ID = "files-sidebar-toggle";
export const SIDE_PANEL_TOGGLE_ID = "side-panel-toggle";

/** How long a saved note's card may take to be drawn, and redrawn, after its composer closes. */
const NOTE_CARD_WAIT_MS = 1_000;

/** Focus the review stream, where every review key works, without scrolling it. */
export function focusReviewStream() {
  document
    .getElementById(REVIEW_MAIN_ID)
    ?.querySelector<HTMLElement>(".review-stream")
    ?.focus({ preventScroll: true });
}

/** Whether focus is inside an element matching `selector`. */
export function focusIsWithin(selector: string) {
  return document.activeElement?.closest(selector) != null;
}

/** Keep viewport anchoring from overriding a visible active note that owns keyboard focus. */
export function activeNoteHasVisibleFocus(stream: HTMLElement, noteId: string) {
  const card = document.activeElement?.closest<HTMLElement>("article.note-card");
  if (!card || card.dataset.noteId !== noteId || !stream.contains(card)) return false;
  const view = stream.getBoundingClientRect();
  const bounds = card.getBoundingClientRect();
  return bounds.height > 0 && bounds.top < view.bottom && bounds.bottom > view.top;
}

/**
 * Focus one note's card once it is drawn, holding the stream's focus until then.
 *
 * Pierre redraws the card as the composer beside it closes, so focus follows the card for a
 * moment. The reader pressing a key, clicking, or focusing anything else ends that at once.
 * `onNote` hears which note it is as soon as that is known, so the note keys can act on it.
 */
export function focusNoteCard(noteId: () => string | undefined, onNote: (noteId: string) => void) {
  focusReviewStream();
  const deadline = performance.now() + NOTE_CARD_WAIT_MS;
  const abort = new AbortController();
  const stop = () => abort.abort();
  window.addEventListener("keydown", stop, { capture: true, signal: abort.signal });
  window.addEventListener("pointerdown", stop, { capture: true, signal: abort.signal });

  let told = false;
  const follow = () => {
    if (abort.signal.aborted) return;
    const active = document.activeElement;
    const id = noteId();
    const ours =
      active === null ||
      active === document.body ||
      active.matches(".review-stream") ||
      (active.matches(".note-card") && (active as HTMLElement).dataset.noteId === id);
    if (!ours || performance.now() > deadline) return stop();
    if (id !== undefined) {
      if (!told) onNote(id);
      told = true;
      const card = document.querySelector<HTMLElement>(
        `article.note-card[data-note-id="${CSS.escape(id)}"]`,
      );
      if (card && card !== active) card.focus({ preventScroll: true });
    }
    requestAnimationFrame(follow);
  };
  // Select the note now when its identity is known; only drawing it has to wait.
  follow();
}

/**
 * Hands focus to `toId` when this element unmounts while focus is inside `within`.
 *
 * Render it as the first child of the pane's fragment: React runs its cleanup before removing
 * any of the pane's elements, so focus can still be read. The move itself waits for the commit
 * to end, because React restores the focus it saw before the commit.
 */
export function ReturnFocusOnUnmount({ within, toId }: { within: string; toId: string }) {
  useLayoutEffect(
    () => () => {
      if (!focusIsWithin(within)) return;
      queueMicrotask(() => {
        // Another handler may have placed focus on purpose, or the pane may be back.
        if (document.activeElement && document.activeElement !== document.body) return;
        const target = document.getElementById(toId);
        target?.focus();
        // A narrow toolbar may not show the toggle, and a hidden element takes no focus.
        if (document.activeElement !== target) focusReviewStream();
      });
    },
    [within, toId],
  );
  return null;
}

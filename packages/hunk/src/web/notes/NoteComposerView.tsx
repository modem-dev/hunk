/** @jsxImportSource react */
/**
 * One note composer, drawn in the diff flow beside the line it is about.
 *
 * Keys follow the terminal's composer: the save chord (`Ctrl+Enter`, `⌘+Enter` on a Mac — the
 * catalog's `ctrl+s` belongs to the browser) saves, and `Esc` cancels, asking first only when
 * the body has text. A failed save keeps the text and shows the session's sentence beneath it;
 * a draft restored onto changed content says so and offers only Discard.
 */
import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { noteComposerSaveInFlight, type NoteComposer } from "./composerStore";

/** Whether the page runs on a Mac, where the save chord uses ⌘. */
function isMacPlatform() {
  return typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform);
}

/** The save chord as the reader's keyboard labels it. */
export function noteSaveChordLabel() {
  return isMacPlatform() ? "⌘+Enter" : "Ctrl+Enter";
}

const TITLES: Record<NoteComposer["kind"], string> = {
  new: "New note",
  reply: "Reply",
  edit: "Edit note",
};

export interface NoteComposerViewProps {
  composer: NoteComposer;
  /** Where the note goes, in words, e.g. `lines 12–14`. */
  location: string;
  onChange: (body: string) => void;
  onSave: () => void;
  onCancel: () => void;
  /** The composer took focus, on opening or being asked for again; its form is laid out. */
  onFocused?: (form: HTMLFormElement) => void;
  /** The session has ended: the text stays readable and copyable, but cannot be saved. */
  sessionEnded?: boolean;
}

/** One composer card. */
export function NoteComposerView({
  composer,
  location,
  onChange,
  onSave,
  onCancel,
  onFocused,
  sessionEnded = false,
}: NoteComposerViewProps) {
  const keepWritingRef = useRef<HTMLButtonElement | null>(null);
  const textRef = useRef<HTMLTextAreaElement | null>(null);
  const [confirming, setConfirming] = useState(false);
  const sending = composer.status === "sending";
  const changed = composer.status === "changed";
  // Discarding is refused while the save is in flight, so a note the session accepts is never
  // orphaned and a refusal finds its draft.
  const discardLocked = noteComposerSaveInFlight(composer);

  // Focus when the composer opens, and again when the reader opens it a second time.
  useEffect(() => {
    if (!changed) textRef.current?.focus({ preventScroll: true });
    // The browser's own focus scroll ignores the sticky file header, so the page does its own.
    if (textRef.current?.form) onFocused?.(textRef.current.form);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [composer.focusRequests]);

  // Asking to discard replaces the Cancel button; if it held focus, the safe answer takes it.
  useEffect(() => {
    if (confirming && document.activeElement === document.body) keepWritingRef.current?.focus();
  }, [confirming]);

  const cancel = () => {
    if (discardLocked) return;
    if (composer.body.trim().length > 0 && !changed) setConfirming(true);
    else onCancel();
  };

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      if (!sessionEnded) onSave();
    } else if (event.key === "Escape") {
      event.preventDefault();
      cancel();
    }
  };

  return (
    <form
      className="note-composer"
      data-composer-key={composer.key}
      data-status={composer.status}
      aria-label={`${TITLES[composer.kind]} at ${location}`}
      onSubmit={(event) => {
        event.preventDefault();
        if (!sessionEnded) onSave();
      }}
    >
      <header className="note-title">
        <span className="note-author">{TITLES[composer.kind]}</span>
        <span className="note-range">{location}</span>
      </header>
      <textarea
        ref={textRef}
        className="composer-body"
        value={composer.body}
        rows={Math.min(12, Math.max(3, composer.body.split("\n").length + 1))}
        placeholder="Write a note for this review"
        aria-label="Note text"
        // Read-only while sending, so focus is still here when the note lands or is refused.
        readOnly={sending}
        disabled={changed}
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={onKeyDown}
      />
      {changed ? (
        <p className="composer-message" role="status">
          The lines this draft was written for changed since it was saved. Copy the text if you need
          it, then discard the draft.
        </p>
      ) : null}
      {composer.status === "failed" && composer.error ? (
        <p className="composer-message" data-tone="error" role="alert">
          {composer.error}
        </p>
      ) : null}
      {confirming ? (
        <div className="composer-actions" role="group" aria-label="Discard this draft?">
          <span className="composer-confirm">Discard this draft?</span>
          <button type="button" className="tool-button" onClick={onCancel}>
            Discard
          </button>
          <button
            ref={keepWritingRef}
            type="button"
            className="tool-button"
            onClick={() => {
              setConfirming(false);
              textRef.current?.focus();
            }}
          >
            Keep writing
          </button>
        </div>
      ) : (
        <div className="composer-actions">
          <button
            type="submit"
            className="tool-button primary"
            aria-disabled={sending || undefined}
            disabled={changed || sessionEnded}
          >
            {sending ? "Saving…" : "Save"}
          </button>
          <button type="button" className="tool-button" disabled={discardLocked} onClick={cancel}>
            {changed ? "Discard" : "Cancel"}
          </button>
          <span className="composer-hint">{`${noteSaveChordLabel()} to save · Esc to cancel`}</span>
        </div>
      )}
    </form>
  );
}

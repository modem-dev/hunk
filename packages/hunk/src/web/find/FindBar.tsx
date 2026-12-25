/** @jsxImportSource react */
/**
 * The find bar: one line over the summary strip's place that searches every line of the diff.
 *
 * It takes the strip's row while open, so opening it moves no code and covers none. Typing
 * searches, Enter and Shift+Enter step through the matches without leaving the field, and Escape
 * closes the bar. The count is announced politely. The search itself is `findController.ts`;
 * this component holds only the text being typed, so a keystroke redraws nothing else.
 */
import { useLayoutEffect, useState, useSyncExternalStore, type RefObject } from "react";
import { formatCount } from "../format/lineCounts";
import { Icon } from "../icons/Icon";
import type { FindController } from "./findController";
import type { FindStatus } from "./findSession";

export interface FindBarProps {
  controller: FindController;
  inputRef: RefObject<HTMLInputElement | null>;
  /** True while files of the review are still arriving, so "no matches" is not final. */
  loading: boolean;
  onClose: () => void;
}

/** What the count says: the current match's place, or how many there are before a move. */
export function findStatusText(status: FindStatus | undefined, loading: boolean) {
  if (!status) return "";
  const { index, total } = status;
  if (total === 0) return loading ? "No matches yet" : "No matches";
  if (index !== undefined) return `${formatCount(index)} of ${formatCount(total)}`;
  return `${formatCount(total)} ${total === 1 ? "match" : "matches"}`;
}

/** The find bar, drawn while open. */
export function FindBar({ controller, inputRef, loading, onClose }: FindBarProps) {
  const { query, status, focusToken } = useSyncExternalStore(
    controller.subscribe,
    controller.getSnapshot,
  );
  const [text, setText] = useState(query);
  const empty = !status || status.total === 0;

  // Asking for the bar again, open or not, puts the reader in the field with its text selected.
  useLayoutEffect(() => {
    inputRef.current?.focus();
    inputRef.current?.select();
  }, [focusToken, inputRef]);

  return (
    <div
      className="find-bar"
      role="search"
      aria-label="Find in the diff"
      data-testid="find-bar"
      onKeyDown={(event) => {
        if (event.key !== "Escape" || event.nativeEvent.isComposing) return;
        event.preventDefault();
        event.stopPropagation();
        onClose();
      }}
    >
      <label className="find-field">
        <Icon name="search" className="filter-icon" />
        <span className="visually-hidden">Find in the diff</span>
        <input
          ref={inputRef}
          type="text"
          data-testid="find-input"
          placeholder="Find in the diff"
          autoComplete="off"
          autoCapitalize="off"
          spellCheck={false}
          enterKeyHint="search"
          value={text}
          onChange={(event) => {
            setText(event.target.value);
            controller.type(event.target.value);
          }}
          onKeyDown={(event) => {
            if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
            event.preventDefault();
            controller.step(event.shiftKey ? "backward" : "forward");
          }}
        />
        <span
          className="find-count"
          role="status"
          aria-live="polite"
          aria-atomic="true"
          data-testid="find-count"
          data-empty={status && empty ? "" : undefined}
        >
          {findStatusText(status, loading)}
        </span>
      </label>
      {/* Pressing a button leaves focus in the field, so typing and Enter still work. */}
      <div className="find-actions" onMouseDown={(event) => event.preventDefault()}>
        <button
          type="button"
          className="find-button"
          title="Previous match (Shift+Enter)"
          aria-label="Previous match"
          disabled={empty}
          onClick={() => controller.step("backward")}
        >
          <Icon name="chevron-up" />
        </button>
        <button
          type="button"
          className="find-button"
          title="Next match (Enter)"
          aria-label="Next match"
          disabled={empty}
          onClick={() => controller.step("forward")}
        >
          <Icon name="chevron-down" />
        </button>
        <button
          type="button"
          className="find-button"
          title="Close (Esc)"
          aria-label="Close find"
          onClick={onClose}
        >
          <Icon name="cross" />
        </button>
      </div>
    </div>
  );
}

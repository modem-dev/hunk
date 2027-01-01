/**
 * Decides how the files sidebar and the side panel share a narrow window with the review.
 *
 * A wide window docks both beside the stream, open or closed as this browser last chose. In a
 * narrow one (a phone, a small embed, or a desktop at 400% zoom) a docked pane would leave the
 * code a sliver, so a pane the reader asks for covers the stream instead, one at a time, over a
 * scrim. The stream keeps its full width, so nothing is laid out again behind it.
 *
 * The page opens and closes panes through this hook and stores the docked choices itself. What
 * is open in a narrow window is never stored and starts closed, so a stored open pane does not
 * cover the review on load, and widening the window brings the docked choices back.
 *
 * It also owns the keyboard around an open pane. Opening moves focus into it. Escape, the scrim,
 * and its toggle close it and return focus to what opened it; choosing a file or a note, or
 * running a review command, closes it and hands focus to the stream. The page makes the covered
 * review inert meanwhile. The toolbar and the review bar stay in view and keep working.
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import type { AppCommandCatalogEntry, AppCommandId } from "../../core/run/commandCatalog";
import { pageModalOpen } from "../palette/ModalDialog";
import type { ReviewStreamController } from "../stream/ReviewStream";

/** A pane beside the review. */
export type OverlayPane = "sidebar" | "panel";

/** Widest window, in CSS pixels, whose panes cover the review */
export const PANE_OVERLAY_MAX_WIDTH = 700;

/** Each pane's element id. */
export const PANE_ELEMENT_IDS: Readonly<Record<OverlayPane, string>> = {
  sidebar: "files-sidebar",
  panel: "side-panel",
};

/** The toolbar button that opens each pane. */
const PANE_TOGGLE_TEST_IDS: Readonly<Record<OverlayPane, string>> = {
  sidebar: "toggle-sidebar",
  panel: "toggle-side-panel",
};

/** Commands that only scroll the review, which nobody can see move under a pane. */
const SCROLL_COMMANDS: ReadonlySet<string> = new Set<AppCommandId>([
  "hunk.review.jumpToTop",
  "hunk.review.jumpToBottom",
  "hunk.review.pageDown",
  "hunk.review.pageUp",
  "hunk.review.halfPageDown",
  "hunk.review.halfPageUp",
  "hunk.review.stepDown",
  "hunk.review.stepUp",
  "hunk.review.scrollCodeLeft",
  "hunk.review.scrollCodeRight",
]);

/** What one page command does to an open pane: scrolling is ignored, other review commands close it. */
export function paneOverlayCommandEffect(
  entry: Pick<AppCommandCatalogEntry, "id" | "category">,
): "ignore" | "close" | "keep" {
  if (SCROLL_COMMANDS.has(entry.id)) return "ignore";
  return entry.category === "review" ? "close" : "keep";
}

/** Where focus goes once a pane closes: what opened it, or the review. */
export type PaneCloseFocus = "opener" | "stream";

interface PaneOverlayState {
  narrow: boolean;
  overlay: OverlayPane | undefined;
}

/**
 * Whether closing the pane drops the keyboard: it is in a pane, nowhere (after a tap on the
 * scrim), or in a dialog that closes along with the pane, as go to file does.
 */
function focusLeavesWithPane() {
  const active = document.activeElement;
  if (!active || active === document.body || active.closest('[aria-modal="true"]')) return true;
  return Object.values(PANE_ELEMENT_IDS).some((id) =>
    document.getElementById(id)?.contains(active),
  );
}

/** The focused search field with text in it, which Escape clears first in most browsers. */
function filledSearchField() {
  const active = document.activeElement;
  return active instanceof HTMLInputElement && active.type === "search" && active.value !== ""
    ? active
    : undefined;
}

/** The narrow window's panes: which one covers the review, and how to open and close it. */
export function usePaneOverlay(stream: RefObject<ReviewStreamController | null>) {
  const [query] = useState(() => window.matchMedia(`(max-width: ${PANE_OVERLAY_MAX_WIDTH}px)`));
  const [state, setState] = useState<PaneOverlayState>(() => ({
    narrow: query.matches,
    overlay: undefined,
  }));
  const latest = useRef(state);
  latest.current = state;
  const opener = useRef<{ pane: OverlayPane; element: HTMLElement | null } | undefined>(undefined);
  const pendingFocus = useRef<PaneCloseFocus | undefined>(undefined);

  const open = useCallback((pane: OverlayPane) => {
    const active = document.activeElement;
    // Switching panes keeps no opener inside the one that goes away.
    opener.current = {
      pane,
      element: active instanceof HTMLElement && !focusLeavesWithPane() ? active : null,
    };
    setState((current) => ({ ...current, overlay: pane }));
  }, []);

  const close = useCallback((focus: PaneCloseFocus) => {
    if (!latest.current.overlay) return;
    pendingFocus.current = focusLeavesWithPane() ? focus : undefined;
    setState((current) => ({ ...current, overlay: undefined }));
  }, []);

  // Crossing the breakpoint docks or undocks both panes; a pane that goes away gives focus back.
  useEffect(() => {
    const onChange = () => {
      const active = document.activeElement;
      if (active && active !== document.body && focusLeavesWithPane()) {
        pendingFocus.current = latest.current.overlay ? "opener" : "stream";
      }
      setState({ narrow: query.matches, overlay: undefined });
    };
    query.addEventListener("change", onChange);
    return () => query.removeEventListener("change", onChange);
  }, [query]);

  const { narrow, overlay } = state;
  useLayoutEffect(() => {
    const focus = pendingFocus.current;
    pendingFocus.current = undefined;
    // An embedding page that has the keyboard keeps it.
    if (!document.hasFocus()) return;
    if (overlay) {
      document.getElementById(PANE_ELEMENT_IDS[overlay])?.focus({ preventScroll: true });
      return;
    }
    // Only focus that went with the pane is moved; a command may have placed it already.
    if (!focus || (document.activeElement && document.activeElement !== document.body)) return;
    const from = focus === "opener" ? opener.current : undefined;
    const target =
      from === undefined
        ? stream.current?.element()
        : from.element?.isConnected
          ? from.element
          : document.querySelector<HTMLElement>(
              `[data-testid="${PANE_TOGGLE_TEST_IDS[from.pane]}"]`,
            );
    target?.focus({ preventScroll: true });
  }, [narrow, overlay, stream]);

  useEffect(() => {
    if (!overlay) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      if (pageModalOpen()) return;
      const search = filledSearchField();
      if (search) {
        // Firefox leaves the text alone, so there the same press closes the pane.
        const text = search.value;
        setTimeout(() => {
          if (search.isConnected && search.value === text) close("opener");
        });
        return;
      }
      event.preventDefault();
      close("opener");
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [close, overlay]);

  return { narrow, overlay, open, close };
}

/** @jsxImportSource react */
/**
 * Wires the find bar into the page: which files it searches, how a match is shown, and focus.
 *
 * The page mounts only the files near the viewport, so the browser's own find misses the rest;
 * this searches every file the stream shows, under the shared filter and "Hide viewed". It opens
 * from Ctrl/Cmd+F or the palette. A match off screen is shown the way an agent's line is: a
 * reveal point and a local `selection/select`, which also opens a collapsed file and returns a
 * rendered Markdown file to its diff. A match already on screen is only selected, so stepping
 * through nearby matches does not move the code. Long unwrapped lines then scroll sideways to
 * the match.
 *
 * Page-local by design: the query is never sent, so it also works after the session ends.
 */
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type RefObject,
} from "react";
import type { ReviewFile } from "../../core/review/types";
import type { ReviewAgentHighlight } from "../../session/reviewSharedState";
import type { WebLocalCommandId } from "../commands/webLocalCommands";
import { pageModalOpen } from "../palette/ModalDialog";
import type { ReviewSession } from "../session/reviewSession";
import type { ReviewRevealPoint, ReviewStreamController } from "../stream/ReviewStream";
import { FindBar } from "./FindBar";
import { FindController, type FindMarks } from "./findController";
import { firstPositionOnScreen, isMatchOnScreen, showMatchSideways } from "./findGeometry";
import type { FindMatch } from "./findSession";

/** How long a match's file may take to draw before the page stops waiting to scroll it sideways. */
const DRAW_WAIT_MS = 10_000;

/** How long a jump keeps the browser's scroll anchoring off: as long as the stream holds it. */
const JUMP_HOLD_MS = 3_000;

export interface UseFindInDiffOptions {
  session: Pick<ReviewSession, "review">;
  /** The stream's files in order, loaded or not. */
  slots: readonly { key: string }[];
  /** The loaded files by key, as the page's store holds them. */
  files: ReadonlyMap<string, ReviewFile>;
  layout: "split" | "unified";
  loading: boolean;
  stream: RefObject<ReviewStreamController | null>;
  setRevealPoint: (point: ReviewRevealPoint | undefined) => void;
  agentHighlights: FindMarks;
  /** Told the files near the viewport, as the stream reports them. */
  onViewportFiles: (fileKeys: readonly string[]) => void;
}

/** Joins an agent's marks and the search's per file, keeping each file's array while unchanged. */
function createHighlightMerger() {
  const merged = new WeakMap<
    readonly ReviewAgentHighlight[],
    { agent: readonly ReviewAgentHighlight[]; both: ReviewAgentHighlight[] }
  >();
  return (agentHighlights: FindMarks, marks: FindMarks): FindMarks => {
    const keys = Object.keys(marks);
    if (keys.length === 0) return agentHighlights;
    const all: Record<string, ReviewAgentHighlight[]> = { ...agentHighlights };
    for (const key of keys) {
      const found = marks[key]!;
      const agent = agentHighlights[key];
      if (!agent) {
        all[key] = found;
        continue;
      }
      let entry = merged.get(found);
      if (entry?.agent !== agent) {
        entry = { agent, both: [...agent, ...found] };
        merged.set(found, entry);
      }
      all[key] = entry!.both;
    }
    return all;
  };
}

/** The page's find bar, its marks, and its command. */
export function useFindInDiff(options: UseFindInDiffOptions) {
  const latest = useRef(options);
  latest.current = options;
  const inputRef = useRef<HTMLInputElement | null>(null);
  const returnFocus = useRef<HTMLElement | null>(null);
  const frame = useRef(0);
  const restoreAnchoring = useRef<(() => void) | undefined>(undefined);

  /**
   * Turn the browser's scroll anchoring off around one jump. Stepping quickly between far files
   * mounts and drops many at once, and anchoring then moves the viewport by thousands of pixels,
   * which the stream takes for the reader scrolling and gives up the match. The stream keeps the
   * revealed line in place itself meanwhile; anchoring returns once the reader takes over.
   */
  const suspendAnchoring = useCallback((element: HTMLElement) => {
    restoreAnchoring.current?.();
    element.style.overflowAnchor = "none";
    const timer = setTimeout(() => restoreAnchoring.current?.(), JUMP_HOLD_MS);
    restoreAnchoring.current = () => {
      clearTimeout(timer);
      element.style.overflowAnchor = "";
      restoreAnchoring.current = undefined;
    };
  }, []);

  /** Scroll long code sideways to a match, once its file has drawn. */
  const followSideways = useCallback((match: FindMatch) => {
    cancelAnimationFrame(frame.current);
    const deadline = performance.now() + DRAW_WAIT_MS;
    const attempt = () => {
      const { stream, layout } = latest.current;
      const element = stream.current?.element();
      if (!element || showMatchSideways(element, match, layout)) return;
      if (performance.now() < deadline) frame.current = requestAnimationFrame(attempt);
    };
    frame.current = requestAnimationFrame(attempt);
  }, []);

  /** Select one match's hunk, bringing its line on screen when it is not there. */
  const showMatch = useCallback(
    (match: FindMatch) => {
      const { session, stream, layout, setRevealPoint } = latest.current;
      const element = stream.current?.element();
      const { side, lineNumber } = match.target.line;
      const onScreen = element ? isMatchOnScreen(element, match, layout) : false;
      if (!onScreen) {
        if (element) suspendAnchoring(element);
        setRevealPoint(
          lineNumber === null
            ? undefined
            : {
                fileKey: match.fileKey,
                side,
                line: lineNumber,
                character: match.target.line.matchRange[0],
              },
        );
      }
      session.review.apply({
        type: "selection/select",
        fileKey: match.fileKey,
        hunkIndex: match.target.hunkIndex,
        reveal: { anchor: onScreen ? "none" : "hunk", scrollToNote: false },
      });
      followSideways(match);
    },
    [followSideways, suspendAnchoring],
  );

  const [controller] = useState(
    () =>
      new FindController({
        position: () => {
          const element = latest.current.stream.current?.element();
          return element ? firstPositionOnScreen(element) : undefined;
        },
        onMove: (match) => showMatch(match),
      }),
  );
  useEffect(
    () => () => {
      cancelAnimationFrame(frame.current);
      restoreAnchoring.current?.();
      controller.dispose();
    },
    [controller],
  );

  const { slots, files, layout } = options;
  const searched = useMemo(
    () =>
      slots.map(({ key }) => {
        const file = files.get(key);
        return file ? { key, file } : { key };
      }),
    [slots, files],
  );
  useEffect(() => controller.setFiles(searched, layout), [controller, searched, layout]);

  const isOpen = useSyncExternalStore(controller.subscribe, () => controller.getSnapshot().open);
  const marks = useSyncExternalStore(controller.subscribe, controller.getMarks);
  const [merge] = useState(createHighlightMerger);
  const highlights = useMemo(
    () => merge(options.agentHighlights, marks),
    [merge, options.agentHighlights, marks],
  );

  // A reader who has moved on is not pulled back by a first match still waiting for its file.
  useEffect(() => {
    const element = isOpen ? latest.current.stream.current?.element() : undefined;
    if (!element) return;
    const moveOn = () => {
      restoreAnchoring.current?.();
      controller.cancelMove();
    };
    const inputs = ["wheel", "touchstart", "pointerdown", "keydown"] as const;
    for (const input of inputs) element.addEventListener(input, moveOn, { passive: true });
    return () => {
      for (const input of inputs) element.removeEventListener(input, moveOn);
    };
  }, [controller, isOpen]);

  const open = useCallback(() => {
    // Opening from inside the bar (the palette over it) keeps the place to return to.
    const active = document.activeElement;
    if (active instanceof HTMLElement && !active.closest(".find-bar")) returnFocus.current = active;
    controller.open();
  }, [controller]);

  const close = useCallback(() => {
    cancelAnimationFrame(frame.current);
    const target = returnFocus.current;
    returnFocus.current = null;
    controller.close();
    // The reader is at a match now: focus goes back without scrolling to where it came from. A
    // control that is gone (its file unmounted) leaves focus with the stream.
    queueMicrotask(() => {
      const focusable = target?.isConnected ? target : latest.current.stream.current?.element();
      if (focusable && focusable !== document.body) focusable.focus({ preventScroll: true });
    });
  }, [controller]);

  /**
   * Whether this press of the find chord is the browser's: pressed again in the find field, over
   * a modal dialog (whose text is all on the page), or before there is a review to search. A held
   * key is still the press that opened the bar.
   */
  const leaveChordToBrowser = useCallback((id: WebLocalCommandId, event: { repeat: boolean }) => {
    if (id !== "hunk.web.findInDiff" || event.repeat) return false;
    return (
      document.activeElement === inputRef.current ||
      pageModalOpen() ||
      !latest.current.stream.current
    );
  }, []);

  const onViewportFiles = useCallback(
    (fileKeys: readonly string[]) => {
      controller.setNearby(fileKeys);
      latest.current.onViewportFiles(fileKeys);
    },
    [controller],
  );

  return {
    open,
    leaveChordToBrowser,
    onViewportFiles,
    highlights,
    bar: isOpen ? (
      <FindBar
        controller={controller}
        inputRef={inputRef}
        loading={options.loading}
        onClose={close}
      />
    ) : null,
  };
}

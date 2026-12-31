/** @jsxImportSource react */
/**
 * The review stream: every file of the review, top to bottom, in review order.
 *
 * Selecting a file in the sidebar scrolls this stream to it; it never narrows the stream to
 * one file. Files mount Pierre only as they approach the viewport and unmount when they are
 * far away, and every file that is not drawn keeps the height it was last measured at (or the
 * height its row count reserves), so the scrollbar stays stable and a 2,000-file review stays
 * responsive.
 *
 * Four flows move or read the viewport here:
 *
 * - Reveals. The page's local store bumps a reveal token when a selection asks to be shown
 *   (`]`, `.`, a sidebar click): a `file-top` reveal puts the file's header at the top, a
 *   `hunk` reveal puts the selected hunk just under the sticky file header, and `none` leaves
 *   the viewport alone. A hunk in a file that has not mounted yet is scrolled to by estimate
 *   and corrected once the file draws. An agent's reveal (`hunk session navigate`, a comment
 *   added with `--focus`) may name an exact line or note; the hunk reveal then lands on that
 *   line or note card instead of the hunk's first row. Files drawing or landing around a
 *   revealed target change height, so the target is held in place (and keeps the selection)
 *   for as long as files are still loading or drawing, however slow the page, and for a moment
 *   after the last one, until the reader's own wheel, touch, pointer, or key input, or a scroll
 *   command.
 * - Viewport anchoring. When the reader scrolls by hand — wheel, scrollbar, keys, or the
 *   page's own scroll commands — and the scroll settles, the hunk nearest the viewport's
 *   middle becomes the selection through `selection/anchor`, which never moves a viewport
 *   (`REVIEW_VIEWPORT_ANCHOR_REVEAL`, audit B11). A target the page just revealed holds the
 *   selection for as long as it stays where the reveal put it, so mounting files nearby
 *   cannot steal it.
 * - Scroll commands, through the `controller` this component fills in. The page settles the
 *   viewport before every command (`controller.settle`), so a key pressed before the scroll's
 *   quiet period ends starts from the hunk that scroll brought to the middle, as the terminal
 *   adopts it before reading its next key.
 * - Reloads. A new generation swaps the document under the reader; the stream keeps the file
 *   at the top of the viewport, and the reader's offset inside it, where they were.
 */
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type MutableRefObject,
  type ReactNode,
} from "react";
import type { ReviewState } from "../../core/review/state";
import type { ReviewFile } from "../../core/review/types";
import { reviewHunkIndexAtOffset } from "../../core/review/viewportAnchor";
import { REVIEW_EMPTY_MESSAGE } from "../../core/review/emptyState";
import type { ReviewAgentHighlight, ReviewSharedNote } from "../../session/reviewSharedState";
import type { ClientReviewMirrorFileSlot } from "../mirror/clientReviewMirror";
import type { NoteComposer } from "../notes/composerStore";
import type { ReviewNoteInteraction } from "../notes/noteInteraction";
import {
  FileSection,
  reservedBodyHeight,
  STREAM_HEADER_HEIGHT_PX,
  STREAM_ROW_HEIGHT_PX,
  COLLAPSED_BODY_HEIGHT_PX,
  type ReviewViewedControls,
} from "./FileSection";
import type { ReviewViewedStatus } from "../viewed/viewedFiles";
import { drawnCharactersRect } from "./highlightGeometry";
import { planReviewFileRender, reviewDrawnRows, type ReviewFileRenderPlan } from "./fileProjection";
import { estimateReviewFileGeometry, type ReviewFileGeometry } from "./hunkGeometry";
import { updateMountedFiles, type FileProximity } from "./mountedFiles";
import { StreamMeasurements } from "./streamMeasurements";

const NO_HIGHLIGHTS: readonly ReviewAgentHighlight[] = [];

/** How far beyond the viewport files mount, and how far before they unmount. */
const MOUNT_MARGIN = "150% 0px 150% 0px";

/** How long a reload keeps re-applying the reader's place while files settle. */
const PIN_AFTER_SWAP_MS = 800;

/**
 * How long the stream's height must hold still before a jump to an edge stops holding it,
 * and the most it holds. Mounting files draw asynchronously (grammars load lazily), so the
 * quiet window covers a slow first draw; the reader's own input releases it sooner.
 */
const EDGE_SETTLE_MS = 1_000;
const EDGE_HOLD_MAX_MS = 5_000;

/** How long scrolling must pause before the viewport counts as settled. */
const SCROLL_SETTLE_MS = 120;

/**
 * How long a reveal keeps its target in place once nothing near it is left to load or draw:
 * late changes such as a font or a preview still move it. Files that are loading or drawing
 * do not spend this time, because a slow page can take longer than any fixed wait.
 */
const REVEAL_SETTLE_MS = 3_000;

/** Space left between the sticky file header and a revealed hunk. */
const REVEAL_MARGIN_PX = 8;

/** How far a held reveal target may drift before the reader is deemed to have moved. */
const HOLD_TOLERANCE_PX = 6;

/** Columns one code-scroll step moves, and how many a Shift step moves (the terminal's 8). */
const CODE_SCROLL_COLUMNS = 1;
const FAST_CODE_SCROLL_COLUMNS = 8;

/** What the page's scroll commands ask of the stream. */
export interface ReviewStreamController {
  /** Scroll by one row, half a viewport, or one viewport, up (-1) or down (1). */
  scroll(direction: -1 | 1, unit: "step" | "half" | "page"): void;
  /** Scroll to the start or the end of the review. */
  scrollToEdge(edge: "top" | "bottom"): void;
  /** Scroll the selected file's code sideways, one column or a fast step. */
  scrollCode(direction: -1 | 1, fast: boolean): void;
  /** The scrolling element, for overviews that follow the viewport (the minimap). */
  element(): HTMLDivElement | null;
  /**
   * Every shown file's body height as the stream lays it out: measured once drawn, reserved
   * from its rows before. An overview projects these instead of reading the DOM.
   */
  bodyHeights(): Map<string, number>;
  /**
   * One loaded file's rows as the stream draws them, with each collapsed gap as its single
   * separator row, so an overview places hunks where they are drawn.
   */
  drawnRows(fileKey: string): ReturnType<typeof reviewDrawnRows> | undefined;
  /**
   * Listen for the stream's heights changing without a scroll: a body drawn taller or
   * shorter (wrapping, a gap, a preview), or a viewed file collapsing or opening.
   */
  subscribeLayout(listener: () => void): () => void;
  /** Scroll the stream to one offset, as the reader moving by hand. */
  scrollTo(top: number): void;
  /**
   * Adopt a viewport move that has not settled yet as the selection now, so a command that
   * reads the selection starts from where the last scroll left the reader.
   */
  settle(target?: "selection" | "viewport"): void;
}

export interface ReviewStreamProps {
  slots: readonly ClientReviewMirrorFileSlot[];
  review: ReviewState;
  layout: "split" | "unified";
  wrapLines: boolean;
  showLineNumbers: boolean;
  syntaxTheme: string;
  appearance: "light" | "dark";
  /** Width of one code column in CSS pixels, for sideways code scrolling. */
  columnWidth: number;
  onToggleGap: (fileKey: string, gapId: string) => void;
  onCollapseGaps: (fileKey: string) => void;
  /** A click on one hunk's rows. */
  onSelectHunk: (fileKey: string, hunkIndex: number) => void;
  /** The generation shown; a change is a reload that keeps the reader's place. */
  generation?: string;
  /** The reader's scroll settled with this hunk nearest the middle of the viewport. */
  onViewportAnchor: (fileKey: string, hunkIndex: number) => void;
  /** A visible focused note keeps its shortcuts until a command needs the viewport. */
  focusedNoteId: () => string | undefined;
  /** Filled in with the stream's scroll commands. */
  controller: MutableRefObject<ReviewStreamController | null>;
  /** The shared snapshot's sidecar annotations. */
  sidecarNotes: readonly ReviewSharedNote[];
  /** Agent attention marks by file key. */
  highlights: Readonly<Record<string, ReviewAgentHighlight[]>>;
  /** An exact line or note the next hunk reveal of its file should land on. */
  revealPoint?: ReviewRevealPoint;
  /** Every open composer on the page. */
  composers: readonly NoteComposer[];
  /** What note gestures do. */
  interaction: ReviewNoteInteraction;
  /** Each file's viewed mark as the page shows it. */
  viewedStatuses?: ReadonlyMap<string, ReviewViewedStatus>;
  /** Files whose bodies are collapsed: viewed files, and files the reader folded. */
  collapsedFiles?: ReadonlySet<string>;
  /** What the viewed and collapse controls do; stable for the page's lifetime. */
  viewed?: ReviewViewedControls;
  /** The keymap's chord for toggling the selected file's viewed mark, shown on its header. */
  viewedKeyHint?: string;
  /** What an empty stream says, when the page knows better than an empty review. */
  emptyMessage?: ReactNode;
  /** True while the review's first generation is still loading file by file. */
  loading?: boolean;
  /**
   * The files near the viewport, in review order, each time that set changes — loaded or
   * not, so the page can load the ones still missing first.
   */
  onViewportFiles?: (fileKeys: readonly string[]) => void;
}

const NO_COLLAPSED: ReadonlySet<string> = new Set();

const NO_COMPOSERS: readonly NoteComposer[] = [];

/** A line or note inside one file, which a hunk reveal lands on instead of the hunk's top. */
export interface ReviewRevealPoint {
  fileKey: string;
  side?: "old" | "new";
  line?: number;
  /** A character of `line` to bring into view when the line wraps over many rows. */
  character?: number;
  noteId?: string;
}

/**
 * How far below its line's top a reveal aims so one character shows. Zero while the character is
 * within half a viewport of the top, so a line keeps its start on screen whenever it can.
 */
function wrappedCharacterOffset(root: HTMLElement, line: Element, character: number) {
  const first = drawnCharactersRect(line, 0, 1);
  const target = drawnCharactersRect(line, character, character + 1);
  if (!first || !target) return 0;
  return Math.max(0, target.top - first.top - root.clientHeight / 2);
}

/** Where one reveal point is drawn, in stream coordinates, when its file has drawn it. */
function revealPointTop(root: HTMLElement, section: HTMLElement, point: ReviewRevealPoint) {
  const shadow = section.querySelector("diffs-container")?.shadowRoot;
  const scopes: ParentNode[] = shadow ? [section, shadow] : [section];
  let element: Element | null | undefined;
  for (const scope of scopes) {
    if (point.noteId) {
      element = scope.querySelector(`[data-note-id="${CSS.escape(point.noteId)}"]`);
    } else if (point.line !== undefined) {
      element = Array.from(scope.querySelectorAll(`[data-line="${point.line}"]`)).find(
        (candidate) =>
          candidate.closest("[data-code]") !== null &&
          (point.side === "old") ===
            ((candidate.closest("[data-code]")?.hasAttribute("data-deletions") ?? false) ||
              (candidate.getAttribute("data-line-type") ?? "").includes("deletion")),
      );
    }
    if (element) break;
  }
  if (!element) return undefined;
  const offset =
    point.noteId || point.character === undefined
      ? 0
      : wrappedCharacterOffset(root, element, point.character);
  const top = element.getBoundingClientRect().top - root.getBoundingClientRect().top;
  return top + root.scrollTop + offset;
}

/** What a reveal put on screen, and where, so later scrolling can tell if the reader moved. */
interface RevealHold {
  fileKey: string;
  /** Absent for a file-top reveal. */
  hunkIndex?: number;
  /** The target's offset from the top of the viewport right after the reveal. */
  viewportY: number;
  /** Where the target and the viewport were in the stream when the hold last placed it. */
  top: number;
  scrollTop: number;
  /** Until when layout around the target is still followed, once `unsettled` is false. */
  settleUntil: number;
  /** Whether files were still loading or drawing when the hold last placed its target. */
  unsettled: boolean;
  /**
   * Set until the reader takes over (wheel, touch, pointer, key, or a scroll command): files
   * around the target that change height as they draw or land leave the target where the
   * reveal put it, and the selection stays on it, while the hold is `unsettled` and then
   * until `settleUntil`.
   */
  followLayout?: true;
}

/** Where the stream scrolls to put a reveal target at its place in the viewport. */
function revealScrollTop(targetTop: number, hunkIndex: number | undefined) {
  return hunkIndex === undefined
    ? targetTop
    : targetTop - STREAM_HEADER_HEIGHT_PX - REVEAL_MARGIN_PX;
}

/** End a reveal's corrections: the reader has moved, so nothing pulls the viewport back. */
function releaseRevealHold(held: RevealHold | undefined) {
  if (!held) return;
  delete held.followLayout;
}

/** Plans one file per document state, reusing the previous plan when nothing it reads moved. */
function usePlans(review: ReviewState) {
  const cache = useRef(
    new WeakMap<ReviewFile, { gaps: string; status: unknown; plan: ReviewFileRenderPlan }>(),
  );
  return useCallback(
    (file: ReviewFile) => {
      const gaps = review.expandedGaps
        .filter((gap) => gap.fileKey === file.key)
        .map((gap) => `${gap.gapId}:${gap.expanded}`)
        .join();
      const status = review.sourceStatusByFileKey[file.key];
      const cached = cache.current.get(file);
      if (cached && cached.gaps === gaps && cached.status === status) return cached.plan;
      const plan = planReviewFileRender(file, review);
      cache.current.set(file, { gaps, status, plan });
      return plan;
    },
    [review],
  );
}

/**
 * Keep the stream at one edge while the files around it settle, and return the release.
 *
 * A jump to an edge lands on the height laid out at that moment, but the files it brings
 * near the viewport then mount and draw at their real heights, and files far above unmount;
 * left alone, the reader ends short of the end. The edge is re-applied each frame until the
 * stream's height has held still for `EDGE_SETTLE_MS` (or `EDGE_HOLD_MAX_MS` passes), and the
 * reader's own wheel, touch, pointer, or key input releases it at once.
 */
function holdScrollEdge(root: HTMLElement, edge: "top" | "bottom") {
  const apply = () => {
    root.scrollTop = edge === "top" ? 0 : root.scrollHeight - root.clientHeight;
  };
  const started = performance.now();
  let height = root.scrollHeight;
  let changedAt = started;
  let frame = 0;
  const step = () => {
    const now = performance.now();
    if (root.scrollHeight !== height) {
      height = root.scrollHeight;
      changedAt = now;
    }
    apply();
    if (now - changedAt < EDGE_SETTLE_MS && now - started < EDGE_HOLD_MAX_MS) {
      frame = requestAnimationFrame(step);
    } else {
      release();
    }
  };
  const inputs = ["wheel", "touchstart", "pointerdown", "keydown"] as const;
  const release = () => {
    cancelAnimationFrame(frame);
    for (const input of inputs) root.removeEventListener(input, release);
  };
  for (const input of inputs) root.addEventListener(input, release, { passive: true });
  apply();
  frame = requestAnimationFrame(step);
  return release;
}

/** The section element for one file key. */
function sectionFor(root: HTMLElement, fileKey: string) {
  return root.querySelector<HTMLElement>(`section[data-file-key="${CSS.escape(fileKey)}"]`);
}

/** The first section ending below one offset in the stream, found by bisection. */
function sectionAtOffset(root: HTMLElement, offset: number) {
  // Sections are laid out in order, so bisection finds the answer without walking every file.
  const sections = root.querySelectorAll<HTMLElement>("section[data-file-key]");
  let low = 0;
  let high = sections.length - 1;
  let found: HTMLElement | undefined;
  while (low <= high) {
    const middle = (low + high) >> 1;
    const section = sections[middle]!;
    if (section.offsetTop + section.offsetHeight > offset) {
      found = section;
      high = middle - 1;
    } else {
      low = middle + 1;
    }
  }
  return found;
}

/** The scrollable stream of file sections. */
export function ReviewStream(props: ReviewStreamProps) {
  const { slots, review, controller } = props;
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const [mounted, setMounted] = useState<ReadonlySet<string>>(new Set());
  // A layout or wrap change reflows every file, so earlier measurements and hunk geometry no
  // longer hold; `sync` drops them in the render that sees the change, so that render, the
  // scrollbar's heights, and the minimap's all start from the same estimates.
  const measurements = useRef<StreamMeasurements<ReviewFileGeometry> | undefined>(undefined);
  measurements.current ??= new StreamMeasurements(props.layout, props.wrapLines);
  measurements.current.sync(props.layout, props.wrapLines);
  const { heights, geometries } = measurements.current;
  const planOf = usePlans(review);
  const filesByKey = useMemo(
    () => new Map(review.document.files.map((file) => [file.key, file])),
    [review.document],
  );
  // One array per file, rebuilt only when composers change, so other files skip re-rendering.
  const composersByFile = useMemo(() => {
    const byFile = new Map<string, NoteComposer[]>();
    for (const composer of props.composers) {
      byFile.set(composer.fileKey, [...(byFile.get(composer.fileKey) ?? []), composer]);
    }
    return byFile;
  }, [props.composers]);
  const latest = useRef({ props, filesByKey, planOf });
  latest.current = { props, filesByKey, planOf };
  // The sections only change when the review's files do; a file landing in a slot that was
  // already shown must not re-observe every section of a long review.
  const sectionKeys = useMemo(() => slots.map((slot) => slot.key).join("\0"), [slots]);

  // Mount files near the viewport; unmount them once they are well outside it.
  useEffect(() => {
    const root = scrollRef.current;
    if (!root) return;
    const observer = new IntersectionObserver(
      (entries) => {
        const observations: FileProximity[] = [];
        const bodies = new Map<string, Element>();
        for (const entry of entries) {
          const fileKey = (entry.target as HTMLElement).dataset.fileKey;
          if (!fileKey) continue;
          observations.push({ fileKey, near: entry.isIntersecting });
          const body = entry.target.querySelector(".file-body");
          if (body) bodies.set(fileKey, body);
        }
        setMounted((current) => {
          const update = updateMountedFiles(current, observations);
          for (const fileKey of update.unmounted) {
            const body = bodies.get(fileKey);
            if (body) heights.set(fileKey, body.getBoundingClientRect().height);
            geometries.delete(fileKey);
          }
          return update.mounted;
        });
      },
      { root, rootMargin: MOUNT_MARGIN },
    );
    for (const section of Array.from(
      root.querySelectorAll<HTMLElement>("section[data-file-key]"),
    )) {
      observer.observe(section);
    }
    return () => observer.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sectionKeys]);

  // Tell the page which files the reader is about to see, so the missing ones load first.
  useEffect(() => {
    const { props: current } = latest.current;
    current.onViewportFiles?.(
      current.slots.filter((slot) => mounted.has(slot.key)).map((slot) => slot.key),
    );
  }, [mounted, sectionKeys]);

  /**
   * Where one reveal target sits in stream coordinates, and whether that is measured.
   *
   * A hunk in a file that has not drawn is placed proportionally through the file's
   * reserved body — close enough to mount the file, after which the reveal is corrected.
   */
  const targetTop = useCallback((fileKey: string, hunkIndex?: number) => {
    const root = scrollRef.current;
    const section = root && sectionFor(root, fileKey);
    if (!root || !section) return undefined;
    if (hunkIndex === undefined) return { top: section.offsetTop, exact: true };
    const point = latest.current.props.revealPoint;
    if (point?.fileKey === fileKey) {
      const top = revealPointTop(root, section, point);
      if (top !== undefined) return { top, exact: true };
    }
    const bodyTop = section.offsetTop + STREAM_HEADER_HEIGHT_PX;
    const measured = geometries.get(fileKey)?.hunks[hunkIndex];
    if (measured) return { top: bodyTop + measured.top, exact: true };
    const hunkCount = latest.current.filesByKey.get(fileKey)?.hunks.length ?? 1;
    const bodyHeight = section.offsetHeight - STREAM_HEADER_HEIGHT_PX;
    return { top: bodyTop + (bodyHeight * hunkIndex) / Math.max(1, hunkCount), exact: false };
  }, []);

  // What the last reveal put on screen; scrolling that leaves it in place is not the reader.
  const hold = useRef<RevealHold | undefined>(undefined);
  const mountedRef = useRef(mounted);
  mountedRef.current = mounted;
  const releasePin = useRef<(() => void) | undefined>(undefined);
  const layoutListeners = useRef(new Set<() => void>());

  /** Scroll one target into its reveal position and remember where it landed. */
  const reveal = useCallback(
    (fileKey: string, hunkIndex?: number) => {
      const root = scrollRef.current;
      const target = targetTop(fileKey, hunkIndex);
      if (!root || !target) return;
      // An explicit jump wins over keeping the reader's place across a reload.
      releasePin.current?.();
      root.scrollTop = revealScrollTop(target.top, hunkIndex);
      const landed = targetTop(fileKey, hunkIndex) ?? target;
      hold.current = {
        fileKey,
        ...(hunkIndex !== undefined ? { hunkIndex } : {}),
        viewportY: landed.top - root.scrollTop,
        top: landed.top,
        scrollTop: root.scrollTop,
        settleUntil: performance.now() + REVEAL_SETTLE_MS,
        unsettled: true,
        followLayout: true,
      };
    },
    [targetTop],
  );

  // Only a new reveal request scrolls; a selection made by scrolling or clicking must not.
  const { fileTopToken, hunkToken } = review.reveal;
  const selectedKey = review.selection.fileKey;
  const selectedHunk = review.selection.hunkIndex;
  // Only the file that draws the active note is handed it, so moving the mark re-renders one or
  // two sections rather than every file in the stream.
  const activeNoteId = review.activeNoteId;
  const activeNoteFileKey = useMemo(() => {
    if (!activeNoteId) return undefined;
    const stored = [...review.liveNotes, ...review.userNotes].find(
      (entry) => entry.note.id === activeNoteId,
    );
    return (
      stored?.note.fileKey ??
      props.sidecarNotes.find((entry) => entry.note.id === activeNoteId)?.note.fileKey
    );
  }, [activeNoteId, review.liveNotes, review.userNotes, props.sidecarNotes]);
  useEffect(() => {
    if (fileTopToken === 0 || !selectedKey) return;
    reveal(selectedKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fileTopToken]);
  useEffect(() => {
    if (hunkToken === 0 || !selectedKey) return;
    reveal(selectedKey, selectedHunk);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hunkToken]);

  /**
   * Whether files near a revealed target are still to change height: the review is loading,
   * the target's file has not come near the viewport yet, or a mounted diff has not drawn.
   */
  const revealUnsettled = useCallback((root: HTMLElement, fileKey: string) => {
    if (latest.current.props.loading === true || !mountedRef.current.has(fileKey)) return true;
    return root.querySelector(".pierre-host[data-undrawn]") !== null;
  }, []);

  /**
   * Scroll a followed reveal's target back to its place when the stream moved it, and say
   * whether the reveal is still being followed. A target the end of the stream kept lower than
   * its place rises to it once the stream grows.
   *
   * Following lasts while files load or draw and `REVEAL_SETTLE_MS` after the last of them.
   * The change that settles the last file arrives after it has drawn, so expiry reads what the
   * previous placement saw. Once the review has loaded, a viewport that moved on its own (not
   * toward the target, as the browser's scroll anchoring moves it, and not clamped by a stream
   * that shrank) is the reader, which ends it. While a long review loads, only the reader's
   * input ends it, since landing files move the viewport in every way.
   */
  const followReveal = useCallback(() => {
    const root = scrollRef.current;
    const held = hold.current;
    if (!root || !held?.followLayout) return false;
    const loading = latest.current.props.loading === true;
    if (!held.unsettled && performance.now() > held.settleUntil) {
      releaseRevealHold(held);
      return false;
    }
    const target = targetTop(held.fileKey, held.hunkIndex);
    if (!target) return true;
    const top = revealScrollTop(target.top, held.hunkIndex);
    // A viewport that ended up at the target's place (the browser's scroll anchoring, or a
    // stream that grew under a clamped reveal) is where the reveal wanted it, whoever moved it.
    if (!loading && Math.abs(root.scrollTop - top) > HOLD_TOLERANCE_PX) {
      const scrolled = root.scrollTop - held.scrollTop;
      const clamped = scrolled < 0 && root.scrollTop >= root.scrollHeight - root.clientHeight - 1;
      // Scroll anchoring follows whatever it anchored to at the top of the viewport, which can
      // move less than the target: a hunk also shifts inside its own file as that file draws.
      const shift = target.top - held.top;
      const anchored =
        scrolled >= Math.min(0, shift) - HOLD_TOLERANCE_PX &&
        scrolled <= Math.max(0, shift) + HOLD_TOLERANCE_PX;
      if (!clamped && !anchored) {
        releaseRevealHold(held);
        return false;
      }
    }
    if (Math.abs(root.scrollTop - top) >= 1) root.scrollTop = top;
    held.viewportY = target.top - root.scrollTop;
    held.top = target.top;
    held.scrollTop = root.scrollTop;
    const wasUnsettled = held.unsettled;
    held.unsettled = revealUnsettled(root, held.fileKey);
    if (wasUnsettled || held.unsettled) held.settleUntil = performance.now() + REVEAL_SETTLE_MS;
    return true;
  }, [revealUnsettled, targetTop]);

  // A file that drew corrects a reveal that had to estimate where its hunk was, or that the
  // file pushed out of place.
  const onGeometry = useCallback(
    (fileKey: string, geometry: ReviewFileGeometry) => {
      geometries.set(fileKey, geometry);
      followReveal();
    },
    [followReveal],
  );

  /** Adopt the hunk nearest the middle of the viewport as the selection. */
  const anchorToViewport = useCallback(() => {
    const root = scrollRef.current;
    if (!root) return;
    const held = hold.current;
    if (held) {
      if (followReveal()) return;
      const target = targetTop(held.fileKey, held.hunkIndex);
      if (target && Math.abs(target.top - root.scrollTop - held.viewportY) <= HOLD_TOLERANCE_PX) {
        return;
      }
      hold.current = undefined;
    }

    const center = root.scrollTop + root.clientHeight / 2;
    const section = sectionAtOffset(root, center);
    const fileKey = section?.dataset.fileKey;
    const file = fileKey ? latest.current.filesByKey.get(fileKey) : undefined;
    if (!section || !fileKey || !file) return;
    const offset = center - section.offsetTop - STREAM_HEADER_HEIGHT_PX;
    // A file that has not drawn is read from the rows it reserves, so a key pressed before it
    // draws starts from the hunk the reader will see there.
    const geometry =
      geometries.get(fileKey) ??
      estimateReviewFileGeometry(
        reviewDrawnRows(latest.current.planOf(file)),
        latest.current.props.layout,
        STREAM_ROW_HEIGHT_PX,
      );
    const hunkIndex = reviewHunkIndexAtOffset(
      file.hunks.length,
      (index) => geometry.hunks[index],
      offset,
    );
    latest.current.props.onViewportAnchor(fileKey, hunkIndex);
  }, [followReveal, targetTop]);

  // Anchor once scrolling pauses, or at once when a command needs the selection first. Wheel,
  // touch, pointer, and key input also end a reveal's corrections: the reader has taken over.
  const settleTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  // Recompute a deferred anchor when starting a new comment, rather than caching a hunk
  // that could move during later layout or a reload.
  const deferredNote = useRef<string | undefined>(undefined);
  const settle = useCallback(
    (target: "selection" | "viewport" = "selection") => {
      const { review, focusedNoteId } = latest.current.props;
      const deferred =
        deferredNote.current !== undefined && deferredNote.current === review.activeNoteId;
      if (settleTimer.current === undefined && !(target === "viewport" && deferred)) return;
      clearTimeout(settleTimer.current);
      settleTimer.current = undefined;
      deferredNote.current = target === "selection" ? focusedNoteId() : undefined;
      if (deferredNote.current === undefined) anchorToViewport();
    },
    [anchorToViewport],
  );
  const onScroll = useCallback(() => {
    // Read the scroll before the files it brings near mount and move things: a viewport the
    // reader moved ends the reveal's following here.
    followReveal();
    clearTimeout(settleTimer.current);
    settleTimer.current = setTimeout(settle, SCROLL_SETTLE_MS);
  }, [followReveal, settle]);
  useEffect(() => {
    const root = scrollRef.current;
    if (!root) return;
    const takeOver = () => releaseRevealHold(hold.current);
    root.addEventListener("wheel", takeOver, { passive: true });
    root.addEventListener("touchstart", takeOver, { passive: true });
    root.addEventListener("pointerdown", takeOver);
    root.addEventListener("keydown", takeOver);
    return () => {
      clearTimeout(settleTimer.current);
      root.removeEventListener("wheel", takeOver);
      root.removeEventListener("touchstart", takeOver);
      root.removeEventListener("pointerdown", takeOver);
      root.removeEventListener("keydown", takeOver);
    };
  }, []);

  // The page's scroll commands. Each is the reader moving by hand, so a pending reveal ends.
  useEffect(() => {
    const scrollBy = (top: number) => {
      const root = scrollRef.current;
      if (!root) return;
      releaseRevealHold(hold.current);
      // Page keys arrive on the document, not the stream, so they release the reload pin here.
      releasePin.current?.();
      const before = root.scrollTop;
      root.scrollTop += top;
      // The scroll event comes a frame later; a key pressed sooner must still find this move
      // unsettled.
      if (root.scrollTop !== before) onScroll();
    };
    controller.current = {
      element: () => scrollRef.current,
      bodyHeights() {
        const { props: current, filesByKey: files, planOf: plan } = latest.current;
        const result = new Map<string, number>();
        for (const slot of current.slots) {
          const file = files.get(slot.key);
          result.set(
            slot.key,
            current.collapsedFiles?.has(slot.key)
              ? COLLAPSED_BODY_HEIGHT_PX
              : (heights.get(slot.key) ??
                  reservedBodyHeight(file ? plan(file) : undefined, slot.index, current.layout)),
          );
        }
        return result;
      },
      drawnRows(fileKey) {
        const { filesByKey: files, planOf: plan } = latest.current;
        const file = files.get(fileKey);
        return file ? reviewDrawnRows(plan(file)) : undefined;
      },
      subscribeLayout(listener) {
        layoutListeners.current.add(listener);
        return () => {
          layoutListeners.current.delete(listener);
        };
      },
      scrollTo(top) {
        const root = scrollRef.current;
        if (root) scrollBy(top - root.scrollTop);
      },
      settle,
      scroll(direction, unit) {
        const root = scrollRef.current;
        if (!root) return;
        const distance =
          unit === "step"
            ? STREAM_ROW_HEIGHT_PX
            : unit === "half"
              ? Math.floor(root.clientHeight / 2)
              : root.clientHeight - STREAM_HEADER_HEIGHT_PX - STREAM_ROW_HEIGHT_PX;
        scrollBy(direction * Math.max(STREAM_ROW_HEIGHT_PX, distance));
      },
      scrollToEdge(edge) {
        const root = scrollRef.current;
        if (!root) return;
        scrollBy(edge === "top" ? -root.scrollTop : root.scrollHeight - root.scrollTop);
        releasePin.current = holdScrollEdge(root, edge);
      },
      scrollCode(direction, fast) {
        const root = scrollRef.current;
        const { props: current } = latest.current;
        const key = current.review.selection.fileKey;
        const shadow = root && key ? sectionFor(root, key)?.querySelector("diffs-container") : null;
        if (!shadow?.shadowRoot) return;
        const columns = fast ? FAST_CODE_SCROLL_COLUMNS : CODE_SCROLL_COLUMNS;
        // Every code column of the file scrolls together, both sides of a split included.
        for (const code of Array.from(
          shadow.shadowRoot.querySelectorAll<HTMLElement>("[data-code]"),
        )) {
          if (code.scrollWidth > code.clientWidth) {
            code.scrollLeft += direction * columns * current.columnWidth;
          }
        }
      },
    };
    return () => {
      releasePin.current?.();
      controller.current = null;
    };
  }, [controller, onScroll, settle]);

  // Keep the reader's place by file across a document swap.
  const anchor = useRef<{ key: string; offset: number } | undefined>(undefined);
  const topFile = useCallback(() => {
    const root = scrollRef.current;
    const found = root ? sectionAtOffset(root, root.scrollTop) : undefined;
    return found && root
      ? { key: found.dataset.fileKey!, offset: root.scrollTop - found.offsetTop }
      : undefined;
  }, []);
  // Only a new generation swaps content under the reader; a first load growing file by file
  // fills space its index already reserved.
  const generationRef = useRef(props.generation);
  if (generationRef.current !== props.generation) {
    if (generationRef.current !== undefined) anchor.current = topFile();
    generationRef.current = props.generation;
  }
  useLayoutEffect(() => {
    const saved = anchor.current;
    anchor.current = undefined;
    const root = scrollRef.current;
    if (!saved || !root) return;
    // The swap keeps the reader's place by the top file; an earlier reveal stops correcting.
    releaseRevealHold(hold.current);
    // Mounted files re-render and re-highlight after this commit and can change height above
    // the anchor, so the anchor is re-applied each frame for a moment — until the reader
    // takes over by scrolling themselves.
    const pin = () => {
      const section = sectionFor(root, saved.key);
      if (section) root.scrollTop = section.offsetTop + saved.offset;
    };
    let frame = 0;
    const deadline = performance.now() + PIN_AFTER_SWAP_MS;
    const step = () => {
      pin();
      if (performance.now() < deadline) frame = requestAnimationFrame(step);
    };
    const release = () => cancelAnimationFrame(frame);
    // One hold at a time: an edge hold still running (a jump to the end just before the
    // reload) stops before this one takes its place, or it would keep pulling to the edge.
    releasePin.current?.();
    releasePin.current = release;
    pin();
    frame = requestAnimationFrame(step);
    root.addEventListener("wheel", release, { once: true, passive: true });
    root.addEventListener("pointerdown", release, { once: true });
    root.addEventListener("keydown", release, { once: true });
    return () => {
      release();
      root.removeEventListener("wheel", release);
      root.removeEventListener("pointerdown", release);
      root.removeEventListener("keydown", release);
    };
  }, [review.document]);

  // Record mounted bodies' real heights so they keep them when they unmount. Each body is
  // observed from the moment it is created until it is removed (`observeBody`), so a body that
  // collapsing a viewed file destroyed and expanding it re-created is measured like the first.
  // A body that is not mounted only holds its reserved height, which is not a measurement.
  const bodyObserver = useRef<ResizeObserver | undefined>(undefined);
  const observedBodies = useRef(new Set<Element>());
  const observeBody = useCallback(
    (body: HTMLDivElement | null, previous: HTMLDivElement | null) => {
      if (previous) {
        bodyObserver.current?.unobserve(previous);
        observedBodies.current.delete(previous);
      }
      if (!body) return;
      observedBodies.current.add(body);
      bodyObserver.current?.observe(body);
    },
    [],
  );
  useEffect(() => {
    const observer = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const key = (entry.target.parentElement as HTMLElement | null)?.dataset.fileKey;
        if (key && mountedRef.current.has(key) && entry.contentRect.height > 0) {
          heights.set(key, entry.contentRect.height);
        }
      }
      // Bodies around a revealed target changed height; scroll it back to its place before
      // paint.
      followReveal();
      for (const listener of Array.from(layoutListeners.current)) listener();
    });
    bodyObserver.current = observer;
    for (const body of observedBodies.current) observer.observe(body);
    return () => {
      observer.disconnect();
      bodyObserver.current = undefined;
    };
  }, [followReveal]);

  // A file that collapses unmounts its diff view while staying in the mounted window,
  // so its hunk geometry would outlive the drawing it describes.
  useEffect(() => {
    for (const fileKey of props.collapsedFiles ?? NO_COLLAPSED) {
      measurements.current?.dropGeometry(fileKey);
    }
  }, [props.collapsedFiles]);

  // Collapsing or opening a file, wrapping, or a layout switch moves every file below
  // it without a scroll; overviews hear about it here as well as from measured bodies.
  useEffect(() => {
    for (const listener of Array.from(layoutListeners.current)) listener();
  }, [props.collapsedFiles, props.layout, props.wrapLines]);

  return (
    <div
      className="review-stream"
      ref={scrollRef}
      onScroll={onScroll}
      data-testid="review-stream"
      // Focusable so the reader can scroll it with native keys after tabbing to it.
      tabIndex={0}
      role="region"
      aria-label="Review stream"
    >
      {slots.map((slot) => {
        const file = filesByKey.get(slot.key);
        const selected = slot.key === selectedKey;
        return (
          <FileSection
            key={slot.key}
            fileKey={slot.key}
            index={slot.index}
            plan={file ? planOf(file) : undefined}
            mounted={mounted.has(slot.key)}
            measuredHeight={heights.get(slot.key)}
            selected={selected}
            {...(selected ? { selectedHunk } : {})}
            {...(selected && props.viewedKeyHint ? { viewedKeyHint: props.viewedKeyHint } : {})}
            {...(slot.key === activeNoteFileKey ? { activeNoteId } : {})}
            layout={props.layout}
            wrapLines={props.wrapLines}
            showLineNumbers={props.showLineNumbers}
            syntaxTheme={props.syntaxTheme}
            appearance={props.appearance}
            onToggleGap={props.onToggleGap}
            onCollapseGaps={props.onCollapseGaps}
            onSelectHunk={props.onSelectHunk}
            onGeometry={onGeometry}
            liveNotes={review.liveNotes}
            userNotes={review.userNotes}
            showAgentNotes={review.showAgentNotes}
            sidecarNotes={props.sidecarNotes}
            highlights={props.highlights[slot.key] ?? NO_HIGHLIGHTS}
            composers={composersByFile.get(slot.key) ?? NO_COMPOSERS}
            interaction={props.interaction}
            {...(props.viewedStatuses?.get(slot.key)
              ? { viewedStatus: props.viewedStatuses.get(slot.key) }
              : {})}
            collapsed={(props.collapsedFiles ?? NO_COLLAPSED).has(slot.key)}
            {...(props.viewed ? { viewed: props.viewed } : {})}
            observeBody={observeBody}
          />
        );
      })}
      {slots.length === 0 ? (
        <p className="stream-empty">{props.emptyMessage ?? REVIEW_EMPTY_MESSAGE}</p>
      ) : null}
    </div>
  );
}

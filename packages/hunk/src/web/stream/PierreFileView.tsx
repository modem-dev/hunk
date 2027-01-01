/** @jsxImportSource react */
/**
 * Mounts one file's Pierre diff and the page's own gap separators inside it.
 *
 * Pierre's React wrapper cannot host custom hunk separators, and the page needs them: a
 * collapsed gap must expand through the page's store (`expansion/toggle`), not through
 * Pierre's own expansion, so the terminal and the browser agree on what a gap is. So this
 * component drives Pierre's vanilla `FileDiff` and supplies separators as DOM nodes it owns,
 * updating their text in place when a gap starts loading or fails — Pierre only re-creates a
 * separator when its geometry changes.
 *
 * Highlight options are the terminal's (`core/documents/highlightRenderOptions.ts`): word-level
 * `word-alt` emphasis and the same tokenizing bound.
 *
 * Line annotations carry each line's note threads and open composers: threads are plain DOM,
 * and each composer is a React root in a host its annotation provides. A reply or edit composer
 * for a note drawn here sits at the foot of that note's thread; a new-note composer, or one whose
 * note is not drawn, sits below the line's threads. Pierre's gutter utility (the hover
 * affordance) and its line selection report the line or range the reader picked; card buttons
 * report the note action they name. The active note's mark moves in place when it changes.
 *
 * After every Pierre render, bidi controls and invisible characters in the drawn lines are
 * wrapped in visible markers (`../format/RevealedText.tsx`), so a "Trojan Source" line shows in
 * its real logical order in both layouts, highlighted or not. Pierre has no token hook, so the
 * markers go into the drawn DOM: each keeps its real character, which keeps agent highlight
 * offsets and copied text exact.
 */
import {
  FileDiff,
  type DiffLineAnnotation,
  type FileDiffOptions,
  type HunkData,
  type SelectedLineRange,
} from "@pierre/diffs";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
} from "react";
import { createRoot, type Root } from "react-dom/client";
import { createIconElement, Icon } from "../icons/Icon";
import { HIDDEN_CHARACTER_SHADOW_CSS, revealHiddenCharactersIn } from "../format/RevealedText";
import { reviewGapLabel } from "../../core/review/expansion";
import { revealReviewHiddenText } from "../../core/review/hiddenText";
import type { ReviewSide } from "../../core/review/types";
import { pierreHighlightRenderOptions } from "../../core/documents/highlightRenderOptions";
import {
  reviewGapHunkContext,
  reviewGapIdForSeparator,
  type ReviewFileRenderPlan,
  type ReviewGapView,
} from "./fileProjection";
import type { ReviewAgentHighlight } from "../../session/reviewSharedState";
import type { NoteComposer } from "../notes/composerStore";
import {
  markActiveNote,
  renderNoteGroup,
  type WebNoteActionHints,
  type WebNoteCardAction,
} from "../notes/noteCards";
import { highlightStmlCodeIn } from "../notes/stmlCodeHighlight";
import { reviewComposerPlacement, type WebNoteGroup } from "../notes/noteProjection";
import { stabilizeLineAnnotations, type StableAnnotations } from "./stableAnnotations";
import { measureAgentHighlights, type ReviewHighlightBox } from "./highlightGeometry";
import {
  measureReviewFileGeometry,
  reviewHunkAtRow,
  rowIndexOf,
  type ReviewFileGeometry,
} from "./hunkGeometry";

export interface PierreFileViewProps {
  plan: ReviewFileRenderPlan;
  /** The space the stream held for this file, kept from mounting until the first draw. */
  reservedHeight: number;
  layout: "split" | "unified";
  wrapLines: boolean;
  showLineNumbers: boolean;
  syntaxTheme: string;
  appearance: "light" | "dark";
  onToggleGap: (gapId: string) => void;
  /** The selected hunk when this file holds the selection; it gets the accent rail. */
  selectedHunk?: number;
  /** A click on one hunk's rows. */
  onSelectHunk: (hunkIndex: number) => void;
  /** Where this file's hunks and expanded gaps were drawn, after every render or resize. */
  onGeometry: (geometry: ReviewFileGeometry) => void;
  /** Note cards per anchor line, drawn in the diff flow through Pierre's line annotations. */
  noteGroups: readonly WebNoteGroup[];
  /** Agent attention marks on this file's lines. */
  highlights: readonly ReviewAgentHighlight[];
  /** This file's open composers. */
  composers: readonly NoteComposer[];
  /** Draw one composer into its slot. */
  renderComposer: (composer: NoteComposer) => ReactNode;
  /** The reader picked one line, or a range on one side, to write a note about. */
  onPickLines: (side: ReviewSide, start: number, end: number) => void;
  /** A card's action button, or a click on the card itself (`select`). */
  onNoteAction: (action: WebNoteCardAction | "select", noteId: string) => void;
  /** The active note, marked with the accent where it is drawn in this file. */
  activeNoteId?: string | null;
  /** The note actions' shortcuts, for their tooltips and names. */
  actionHints?: WebNoteActionHints;
}

/**
 * Finishes Pierre's change signs inside its shadow root: the "No newline at end of file" row is
 * about the line above, not a change of its own, so it takes no sign; and forced colors, which
 * drop the tint behind changed words, underline those words instead.
 */
const CHANGE_SIGN_SHADOW_CSS = `
[data-indicators="classic"] [data-line-type][data-no-newline]::before {
  content: none;
}
@media (forced-colors: active) {
  [data-diff-span] {
    text-decoration: underline;
    text-underline-offset: 3px;
  }
}
`;

/** What one line annotation carries: the line's note threads and its composers. */
interface WebLineAnnotation {
  key: string;
  group?: WebNoteGroup;
  hints?: WebNoteActionHints;
  /** Composers drawn below the line's threads. */
  composerKeys: readonly string[];
  /** Reply and edit composers drawn at the foot of a thread, by thread id. */
  threadComposerKeys?: Readonly<Record<string, readonly string[]>>;
}

/** One composer's host element and its React root. */
interface ComposerHost {
  element: HTMLDivElement;
  root?: Root;
}

/** Return the host for one composer, creating it on first use. */
function composerHostFor(hosts: Map<string, ComposerHost>, composerKey: string): ComposerHost {
  let host = hosts.get(composerKey);
  if (!host) {
    host = { element: document.createElement("div") };
    host.element.className = "composer-host";
    hosts.set(composerKey, host);
  }
  return host;
}

/** Pierre's side name for one shared-model side, and back. */
function pierreSide(side: ReviewSide) {
  return side === "new" ? ("additions" as const) : ("deletions" as const);
}

/** The shared-model side Pierre's selection names. */
function modelSide(side: SelectedLineRange["side"]): ReviewSide {
  return side === "deletions" ? "old" : "new";
}

/** The words one gap separator shows for its state. */
export function gapSeparatorText(gap: ReviewGapView) {
  const lines = reviewGapLabel(gap.address);
  switch (gap.state) {
    case "loading":
      return `Loading ${lines}…`;
    case "error":
      return `Could not load ${lines}`;
    case "too-large":
      return `Source too large to expand ${lines}`;
    default:
      return lines;
  }
}

/** The words an expanded gap's collapse control shows, as the terminal's row says them. */
export function expandedGapText(gap: ReviewGapView) {
  return `Hide ${reviewGapLabel(gap.address)}`;
}

/**
 * Fill one separator element for the gap it stands for, or as inert context.
 *
 * The expand chevron is an icon node and the `···` (inert) marks are drawn by CSS from
 * `data-gap-state`, so the accessible name stays the words alone. `context` names the function
 * or section the next hunk is in, after the count.
 */
function paintSeparator(
  element: HTMLElement,
  gap: ReviewGapView | undefined,
  context: string | undefined,
) {
  if (element.classList.contains("gap-separator-fill")) {
    element.dataset.gapState = gap?.state ?? "unaddressed";
    return;
  }
  if (!(element instanceof HTMLButtonElement)) return;
  element.dataset.gapState = gap?.state ?? "unaddressed";
  element.disabled = !gap || gap.state === "loading";
  element.textContent = "";
  if (gap?.state === "collapsed") element.append(createIconElement("chevron-down", 14));
  element.append(gap ? gapSeparatorText(gap) : "Unchanged lines");
  const action = gap?.state === "collapsed" ? "Show unchanged lines" : "";
  element.title = action;
  if (!context) return;

  const label = document.createElement("span");
  label.className = "gap-context";
  label.textContent = context;
  revealHiddenCharactersIn(label);
  // The space keeps the count and the name apart in the accessible name and copied text.
  element.append(" ", label);
  // A narrow row cuts the name short; the tooltip has all of it.
  element.title = [revealReviewHiddenText(context), action].filter(Boolean).join("\n");
}

/** Render one file through Pierre. */
export function PierreFileView({
  plan,
  reservedHeight,
  layout,
  wrapLines,
  showLineNumbers,
  syntaxTheme,
  appearance,
  onToggleGap,
  selectedHunk,
  onSelectHunk,
  onGeometry,
  noteGroups,
  highlights,
  composers,
  renderComposer,
  onPickLines,
  onNoteAction,
  activeNoteId,
  actionHints,
}: PierreFileViewProps) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const instanceRef = useRef<FileDiff<WebLineAnnotation> | null>(null);
  const pickRef = useRef(onPickLines);
  pickRef.current = onPickLines;
  // Each open composer's own host element and React root. A host outlives the annotation slot
  // Pierre draws it into: when Pierre redraws or reorders annotations the host is carried
  // into the new slot, so the composer is never remounted by a change that is not its own.
  const composerHostsRef = useRef(new Map<string, ComposerHost>());
  const [, setSlotVersion] = useState(0);
  // Cards built by a later Pierre redraw read the active note from here.
  const activeNoteRef = useRef(activeNoteId);
  activeNoteRef.current = activeNoteId;

  // Composers hang where their line is drawn, or from the owner hunk when it is not.
  const placements = composers.map((composer) => ({
    composer,
    ...reviewComposerPlacement(composer, { hunks: plan.metadata?.hunks ?? [] }),
  }));

  // One annotation per line, carrying its cards and composers. Rebuilt only when cards or
  // composer positions change, so typing in a composer never redraws the diff.
  const composerSignature = placements
    .map(({ composer, side, line }) => `${composer.key}@${side}:${line}`)
    .join("|");
  const stableAnnotationsRef = useRef<StableAnnotations<WebLineAnnotation> | undefined>(undefined);
  const annotations = useMemo(() => {
    const byLine = new Map<string, DiffLineAnnotation<WebLineAnnotation>>();
    const entry = (side: ReviewSide, line: number) => {
      const key = `${side}:${line}`;
      let annotation = byLine.get(key);
      if (!annotation) {
        annotation = {
          side: pierreSide(side),
          lineNumber: line,
          metadata: { key, composerKeys: [] },
        };
        byLine.set(key, annotation);
      }
      return annotation;
    };
    // Which drawn thread, on which line, holds each note.
    const threadOf = new Map<string, { group: WebNoteGroup; threadId: string }>();
    for (const group of noteGroups) {
      const annotation = entry(group.side, group.line);
      annotation.metadata = {
        ...annotation.metadata,
        group,
        ...(actionHints ? { hints: actionHints } : {}),
      };
      for (const card of group.cards) threadOf.set(card.id, { group, threadId: card.threadId });
    }
    for (const { composer, side, line } of placements) {
      const noteId = composer.kind === "new" ? undefined : (composer.parentId ?? composer.noteId);
      const thread = noteId === undefined ? undefined : threadOf.get(noteId);
      if (thread) {
        const annotation = entry(thread.group.side, thread.group.line);
        const keys = annotation.metadata.threadComposerKeys ?? {};
        annotation.metadata = {
          ...annotation.metadata,
          threadComposerKeys: {
            ...keys,
            [thread.threadId]: [...(keys[thread.threadId] ?? []), composer.key],
          },
        };
        continue;
      }
      const annotation = entry(side, line);
      annotation.metadata = {
        ...annotation.metadata,
        composerKeys: [...annotation.metadata.composerKeys, composer.key],
      };
    }
    // Annotations whose content did not change keep their identity, so Pierre leaves them,
    // and the composers inside them, alone.
    const stable = stabilizeLineAnnotations(stableAnnotationsRef.current, [...byLine.values()]);
    stableAnnotationsRef.current = stable;
    return stable.list;
    // The signature stands for the composers' positions; their text is read at render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [noteGroups, composerSignature, actionHints]);
  const separatorsRef = useRef(new Map<string, Set<HTMLElement>>());
  const planRef = useRef(plan);
  const toggleRef = useRef(onToggleGap);
  planRef.current = plan;
  toggleRef.current = onToggleGap;
  const [geometry, setGeometry] = useState<ReviewFileGeometry | undefined>(undefined);
  const geometryRef = useRef(onGeometry);
  geometryRef.current = onGeometry;
  const [highlightBoxes, setHighlightBoxes] = useState<ReviewHighlightBox[]>([]);
  const highlightsRef = useRef(highlights);
  highlightsRef.current = highlights;

  // Re-measure after Pierre draws and whenever the drawing changes size (wrapping, fonts).
  const measure = useCallback(() => {
    const host = hostRef.current;
    if (!host) return;
    const current = planRef.current;
    const next = measureReviewFileGeometry(host, current.file, current.gaps, layout);
    setGeometry(next);
    setHighlightBoxes(measureAgentHighlights(host, highlightsRef.current, layout));
    geometryRef.current(next);
  }, [layout]);

  // Pierre draws in an effect after this mounts, and a slow page can lay out in between. An
  // empty host there would shrink the stream, and the browser would clamp the reader's place.
  // `data-undrawn` also tells the stream that this file is still to change height.
  useLayoutEffect(() => {
    const host = hostRef.current;
    if (!host || !planRef.current.metadata) return;
    host.style.minHeight = `${reservedHeight}px`;
    host.dataset.undrawn = "";
    // Only the height held at mount matters; the first draw replaces it for good.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const options: FileDiffOptions<WebLineAnnotation, undefined> = {
    ...pierreHighlightRenderOptions(syntaxTheme),
    themeType: appearance,
    diffStyle: layout,
    overflow: wrapLines ? "wrap" : "scroll",
    disableLineNumbers: !showLineNumbers,
    disableFileHeader: true,
    // `+` and `-` beside changed lines, as the terminal draws them, so a change never rests on
    // color alone. They are generated content: copied text and character offsets leave them out.
    diffIndicators: "classic",
    // Every gap the shared model addresses stays collapsed until the store expands it.
    collapsedContextThreshold: 0,
    unsafeCSS: HIDDEN_CHARACTER_SHADOW_CSS + CHANGE_SIGN_SHADOW_CSS,
    // Each drawn line is one unit, so a joiner's neighbors are read across token spans; a
    // byte-order mark opening a line is the file's own and stays as Pierre drew it.
    onPostRender: (container: HTMLElement) => {
      const host = hostRef.current;
      if (host?.dataset.undrawn !== undefined) {
        delete host.dataset.undrawn;
        host.style.minHeight = "";
      }
      if (container.shadowRoot) {
        revealHiddenCharactersIn(container.shadowRoot, {
          unitSelector: "[data-line-type]",
          ignoreLeadingBom: true,
        });
      }
      // Pierre also redraws on its own once a grammar arrives, with freshly built note cards.
      highlightStmlCodeIn(container, syntaxTheme);
    },
    renderAnnotation: (annotation: DiffLineAnnotation<WebLineAnnotation>) => {
      const root = document.createElement("div");
      root.className = "line-annotation";
      const { group, hints, composerKeys, threadComposerKeys } = annotation.metadata;
      const hostsOf = (keys: readonly string[]) =>
        keys.map((composerKey) => composerHostFor(composerHostsRef.current, composerKey).element);
      if (group) {
        const threadComposers = new Map(
          Object.entries(threadComposerKeys ?? {}).map(([threadId, keys]) => [
            threadId,
            hostsOf(keys),
          ]),
        );
        root.append(
          renderNoteGroup(group, {
            ...(hints ? { hints } : {}),
            activeNoteId: activeNoteRef.current,
            threadComposers,
          }),
        );
      }
      if (threadComposerKeys && Object.keys(threadComposerKeys).length > 0) {
        queueMicrotask(() => setSlotVersion((version) => version + 1));
      }
      if (composerKeys.length > 0) {
        const slot = document.createElement("div");
        slot.className = "composer-stack";
        for (const composerKey of composerKeys) {
          slot.append(composerHostFor(composerHostsRef.current, composerKey).element);
        }
        root.append(slot);
        // Roots render once their host is attached, which Pierre does right after this returns.
        queueMicrotask(() => setSlotVersion((version) => version + 1));
      }
      return root;
    },
    // Hovering a line offers a gutter button; dragging line numbers selects a range.
    enableGutterUtility: true,
    onGutterUtilityClick: (range: SelectedLineRange) => {
      const side = modelSide(range.side);
      pickRef.current(
        side,
        range.start,
        range.side === range.endSide || !range.endSide ? range.end : range.start,
      );
    },
    enableLineSelection: true,
    onLineSelectionEnd: (range: SelectedLineRange | null) => {
      if (!range) return;
      const side = modelSide(range.side);
      // A range spans one side; one that crossed sides keeps the side it started on.
      const end = range.endSide && range.endSide !== range.side ? range.start : range.end;
      pickRef.current(side, range.start, end);
      instanceRef.current?.setSelectedLines(null);
    },
    hunkSeparators: (hunk: HunkData) => {
      const gapId = reviewGapIdForSeparator(planRef.current.file, hunk.hunkIndex);
      // Split view draws a separator in each column. The deletions column carries the words
      // and the control; the additions column is a matching band that toggles the same gap,
      // so the pair reads as one row with the count stated once.
      const fill = hunk.type === "additions";
      const element = document.createElement(fill ? "div" : "button");
      if (element instanceof HTMLButtonElement) element.type = "button";
      element.className = fill ? "gap-separator-fill" : "gap-separator";
      if (fill) element.setAttribute("aria-hidden", "true");
      else element.dataset.gapId = gapId;
      element.addEventListener("click", () => toggleRef.current(gapId));
      paintSeparator(
        element,
        planRef.current.gaps.find((gap) => gap.gapId === gapId),
        reviewGapHunkContext(planRef.current.file, gapId),
      );
      const group = separatorsRef.current.get(gapId) ?? new Set();
      group.add(element);
      separatorsRef.current.set(gapId, group);
      // The halves of one row hover together, so the pointer lights the whole row.
      element.addEventListener("pointerenter", () => {
        for (const half of group) half.dataset.hover = "";
      });
      element.addEventListener("pointerleave", () => {
        for (const half of group) delete half.dataset.hover;
      });
      return element;
    },
  };

  useEffect(() => {
    const host = hostRef.current;
    if (!host || !plan.metadata) return;
    const lineAnnotations = annotations;
    let instance = instanceRef.current;
    // Pierre may replace the slot a focused composer sits in; moving the node drops focus
    // without an event, so note it now and give it back after the render.
    const focused = document.activeElement;
    const heldFocus =
      focused instanceof HTMLElement &&
      Array.from(composerHostsRef.current.values()).some((host) => host.element.contains(focused))
        ? focused
        : undefined;
    if (!instance) {
      instance = new FileDiff<WebLineAnnotation>(options);
      instanceRef.current = instance;
      instance.render({ fileDiff: plan.metadata, containerWrapper: host, lineAnnotations });
    } else {
      instance.setOptions(options);
      instance.render({ fileDiff: plan.metadata, forceRender: true, lineAnnotations });
    }
    if (heldFocus?.isConnected && document.activeElement !== heldFocus) {
      heldFocus.focus({ preventScroll: true });
    }
    // Separators Pierre kept across this render still show the old state; repaint them.
    for (const [gapId, elements] of separatorsRef.current) {
      for (const element of elements) {
        if (!element.isConnected) {
          elements.delete(element);
          continue;
        }
        paintSeparator(
          element,
          plan.gaps.find((gap) => gap.gapId === gapId),
          reviewGapHunkContext(plan.file, gapId),
        );
      }
    }
    const frame = requestAnimationFrame(measure);
    return () => cancelAnimationFrame(frame);
    // `options` is rebuilt from exactly these inputs, so they are the dependency list.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [plan, layout, wrapLines, showLineNumbers, syntaxTheme, appearance, annotations]);

  // The active note's mark moves in place: no card is rebuilt, so no height changes.
  useLayoutEffect(() => {
    if (hostRef.current) markActiveNote(hostRef.current, activeNoteId);
  }, [activeNoteId]);

  // Two things move the characters under the marks without changing the file's size: scrolling
  // code sideways, and Pierre settling the line-number column. After each drawing it sets the
  // column's width as an inline style, and until then a gap's label can stretch that column.
  useEffect(() => {
    const root = hostRef.current?.querySelector("diffs-container")?.shadowRoot;
    if (!root) return;
    let frame = 0;
    const remeasure = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() =>
        setHighlightBoxes(
          hostRef.current
            ? measureAgentHighlights(hostRef.current, highlightsRef.current, layout)
            : [],
        ),
      );
    };
    root.addEventListener("scroll", remeasure, { capture: true, passive: true });
    const settled = new MutationObserver((records) => {
      if (records.some(({ target }) => (target as Element).matches("[data-code]"))) remeasure();
    });
    settled.observe(root, { subtree: true, attributeFilter: ["style"] });
    return () => {
      cancelAnimationFrame(frame);
      root.removeEventListener("scroll", remeasure, { capture: true });
      settled.disconnect();
    };
  }, [plan, layout]);

  // New marks need no new drawing, only new boxes over the lines already drawn.
  useEffect(() => {
    const frame = requestAnimationFrame(measure);
    return () => cancelAnimationFrame(frame);
  }, [highlights, measure]);

  useLayoutEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const observer = new ResizeObserver(() => measure());
    observer.observe(host);
    return () => observer.disconnect();
  }, [measure]);

  // A click on a hunk's rows selects that hunk without moving the viewport; `[` and `]` are
  // the keyboard path to the same selection. A drag that selected text is the reader copying.
  const onClick = useCallback(
    (event: ReactMouseEvent<HTMLDivElement>) => {
      const path = event.nativeEvent.composedPath();
      for (const target of path) {
        if (!(target instanceof Element)) continue;
        const action = target.getAttribute("data-note-action") as WebNoteCardAction | null;
        const card = target.closest("[data-note-id]");
        if (action && card) {
          onNoteAction(action, card.getAttribute("data-note-id")!);
          return;
        }
        if (target.closest(".note-composer")) return;
        if (target.classList.contains("note-card")) {
          onNoteAction("select", target.getAttribute("data-note-id")!);
          return;
        }
      }
      if (window.getSelection()?.isCollapsed === false) return;
      for (const target of path) {
        if (!(target instanceof Element)) continue;
        if (target.tagName === "BUTTON") return;
        const row = target.hasAttribute("data-line-index") ? rowIndexOf(target, layout) : undefined;
        if (row === undefined) continue;
        const hunk = reviewHunkAtRow(planRef.current.file, layout, row);
        if (hunk !== undefined) onSelectHunk(hunk);
        return;
      }
    },
    [layout, onSelectHunk, onNoteAction],
  );

  useEffect(
    () => () => {
      instanceRef.current?.cleanUp();
      instanceRef.current = null;
    },
    [],
  );

  // Each open composer renders into its own host, one small React root per composer: the
  // hosts live in Pierre's DOM, outside this component's tree. A root starts once its host is
  // attached to the document and lives until the composer closes, however often Pierre
  // redraws the slot around it.
  useLayoutEffect(() => {
    const hosts = composerHostsRef.current;
    for (const composer of composers) {
      const host = hosts.get(composer.key);
      if (!host?.element.isConnected) continue;
      host.root ??= createRoot(host.element);
      host.root.render(renderComposer(composer));
    }
    for (const [key, host] of hosts) {
      if (composers.some((composer) => composer.key === key)) continue;
      hosts.delete(key);
      // A root cannot unmount synchronously while this one commits.
      queueMicrotask(() => host.root?.unmount());
    }
  });
  useEffect(
    () => () => {
      const hosts = Array.from(composerHostsRef.current.values());
      composerHostsRef.current.clear();
      queueMicrotask(() => {
        for (const host of hosts) host.root?.unmount();
      });
    },
    [],
  );

  const { trailingRow } = plan;
  const rail = selectedHunk === undefined ? undefined : geometry?.hunks[selectedHunk];
  return (
    <div className="pierre-frame">
      <div
        className="pierre-host"
        ref={hostRef}
        data-wrap={wrapLines ? "" : undefined}
        onClick={onClick}
      />
      {rail ? (
        <div
          className="hunk-rail"
          data-testid="selected-hunk"
          data-hunk-index={selectedHunk}
          style={{ top: rail.top, height: rail.height }}
          aria-hidden="true"
        />
      ) : null}
      {highlightBoxes.map((box, index) => (
        <div
          key={index}
          className="agent-highlight"
          data-tone={box.tone}
          data-side={box.side}
          data-line={box.line}
          style={{ top: box.top, left: box.left, width: box.width, height: box.height }}
          aria-hidden="true"
        />
      ))}
      {trailingRow ? (
        <button
          type="button"
          className="gap-separator gap-separator-trailing"
          data-gap-id={trailingRow.gapId}
          data-gap-state={trailingRow.state}
          disabled={trailingRow.state === "loading"}
          title={trailingRow.state === "collapsed" ? "Show unchanged lines" : ""}
          onClick={() => onToggleGap(trailingRow.gapId)}
        >
          {trailingRow.state === "collapsed" ? <Icon name="chevron-down" size={14} /> : null}
          {gapSeparatorText(trailingRow)}
        </button>
      ) : null}
      {plan.gaps
        .filter((gap) => gap.state === "expanded")
        .map((gap) => {
          const bounds = geometry?.gaps.get(gap.gapId);
          return bounds ? (
            <button
              key={gap.gapId}
              type="button"
              className="gap-collapse"
              data-gap-id={gap.gapId}
              style={{ top: bounds.top }}
              onClick={() => onToggleGap(gap.gapId)}
            >
              <Icon name="chevron-up" size={12} />
              {expandedGapText(gap)}
            </button>
          ) : null;
        })}
    </div>
  );
}

/** @jsxImportSource react */
/**
 * The read-only browser review: toolbar, files sidebar, the review stream, and the review bar.
 *
 * A terminal Hunk user should recognize it at once — the same regions and the same facts,
 * in the same themes — with web-native chrome. This component composes the page from the
 * running session (`../session/reviewSession.ts`): it subscribes to the mirror, the event
 * stream's connection state, and the local store, owns the per-browser view preferences and
 * theme, and routes the reader's actions to the store as page-local intents. It decides no
 * review semantics; those come from the store and the shared model.
 *
 * It also owns the page's commands (`../commands/`): the keyboard, the toolbar, and clicks
 * reach the same handlers, keyed by the shared catalog's ids. Hunk and file navigation and the
 * gap toggle lower through `lowerAppCommandToReviewIntent` and apply to the local store, so
 * `]` here and `]` in the terminal plan the same move; scrolling, layout, and theme are this
 * page's own. Every command first settles the stream's viewport, so a scroll still inside its
 * quiet period (`g`, Space, the wheel) is the selection the next command reads: keys pressed
 * in a burst land where the same keys pressed slowly do, each applying to the last one's result.
 *
 * The session's shared state (`../mirror/clientSharedStateMirror.ts`) supplies what the page shows
 * beyond files: notes (adopted into the store by the session wiring), sidecar annotations,
 * agent marks, the shared filter, and the presentation defaults — title, theme, view options,
 * and the resolved keymap. This browser's own choices of theme and view options win over the
 * session's defaults and persist locally. An agent's reveal request (a token that only grows)
 * selects and reveals its target here; it is the one thing outside the page that moves it.
 * When the reader's scroll settles or a jump moves the selection, the page reports where it is
 * with a debounced `selection/anchor` action, which a headless session turns into the focus
 * `hunk session context` reports; no other selection action is ever sent.
 */
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type KeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";
import { revealReviewHiddenText } from "../../core/review/hiddenText";
import { selectActiveRevealNoteId, selectReviewFileByKey } from "../../core/review/selectors";
import { activateFirstNoteOfSelection } from "../notes/noteActivation";
import { reviewFileMatchesFilter } from "../../core/review/selectors";
import { planReviewFileRender } from "../stream/fileProjection";
import { REVIEW_FILTER_NO_MATCH_MESSAGE } from "../../core/review/emptyState";
import { lowerAppCommandToReviewIntent } from "../../core/run/commandCatalog";
import { formatKeyChord } from "../../core/run/keyChordLabels";
import { reviewErrorMessage } from "../../session/reviewErrorCatalog";
import type { ReviewAgentReveal, ReviewThemeDefaults } from "../../session/reviewSharedState";
import { countVisibleNotesByFile } from "../notes/noteProjection";
import type { ReviewFileIndexEntry } from "../mirror/fileIndex";
import { defaultWebKeymap, webCommandChords, type WebKeymap } from "../commands/keyboard";
import { useWebKeyboard } from "../commands/useWebKeyboard";
import {
  buildWebCommands,
  type WebCommand,
  type WebCommandHandlers,
  type WebCommandInvocation,
  type WebImplementedCommandId,
} from "../commands/webCommandTable";
import { reviewFailureMessage, type ReviewSession } from "../session/reviewSession";
import { REVIEW_SESSION_ENDED_MESSAGE } from "../session/failureMessages";
import { useFindInDiff } from "../find/useFindInDiff";
import { SessionEndedContext } from "../session/sessionEnded";
import { FileSidebar } from "../sidebar/FileSidebar";
import { formatCount } from "../format/lineCounts";
import { Icon, type IconName } from "../icons/Icon";
import { isLocalReviewIntent } from "../store/clientReviewStore";
import {
  ReviewStream,
  type ReviewRevealPoint,
  type ReviewStreamController,
} from "../stream/ReviewStream";
import {
  applyWebTheme,
  clearStoredThemeId,
  loadWebThemeIndex,
  readStoredThemeId,
  resolveSessionWebTheme,
  sessionThemeId,
  sessionCustomWebTheme,
  storeThemeId,
  type WebThemeIndex,
} from "../theme/themeIndex";
import {
  clampSidebarWidth,
  defaultSidebarOpen,
  readWebViewOverrides,
  resolveWebLayout,
  resolveWebViewPreferences,
  SIDEBAR_MAX_WIDTH,
  SIDEBAR_MIN_WIDTH,
  sidebarWidthForKey,
  storeWebViewOverrides,
  type WebViewOverrides,
  type WebViewPreferences,
} from "../view/viewPreferences";
import { reviewHunkIndexForLine } from "../../core/review/geometry";
import { selectReviewNoteList } from "../../core/review/noteList";
import { formatReviewNotesMarkdown } from "../../core/review/notesMarkdown";
import { Minimap } from "../minimap/Minimap";
import { readMinimapEnabled, storeMinimapEnabled } from "../minimap/minimapPreference";
import {
  isMarkdownPath,
  MarkdownModeStore,
  markdownPreviewSide,
  PreviewContext,
  type PreviewContextValue,
} from "../previews/previewContext";
import { NotesTab } from "../notesPanel/NotesTab";
import { OverviewTab } from "../overview/OverviewTab";
import { SummaryStrip } from "../overview/SummaryStrip";
import { ReviewInfo } from "../reviewInfo/ReviewInfo";
import { reviewTabTitle, reviewToolbarTitle } from "../reviewInfo/reviewTitles";
import { holdShownPresentation, type ShownPresentation } from "../reviewInfo/shownPresentation";
import { selectWebReviewOverview } from "../panel/overviewInput";
import { webLocalKeyCommands, withWebLocalChords } from "../panel/panelCommands";
import {
  WEB_LOCAL_COMMANDS,
  webModChordLabel,
  type WebLocalCommandId,
} from "../commands/webLocalCommands";
import {
  readSidePanelPreferences,
  resolveSidePanelOpen,
  resolveSidePanelTab,
  storeSidePanelPreferences,
  type SidePanelPreferences,
  type SidePanelTab,
} from "../panel/panelPreferences";
import { SidePanel, type SidePanelTool } from "../panel/SidePanel";
import {
  PANE_ELEMENT_IDS,
  paneOverlayCommandEffect,
  usePaneOverlay,
} from "../panel/usePaneOverlay";
import type { ThemeMenuOption } from "./ThemeMenu";
import { AnnouncementRegion, useNavigationAnnouncements } from "../actions/announcer";
import { copySelectedHunk } from "../actions/copyHunk";
import { ToastRegion } from "../actions/toasts";
import { reviewLinkWithCapability, watchReviewCapability } from "../session/capability";
import {
  activeNoteHasVisibleFocus,
  focusReviewStream,
  ReturnFocusOnUnmount,
  REVIEW_MAIN_ID,
  SIDEBAR_TOGGLE_ID,
} from "./focusReturn";
import { FilterField, ReviewActions } from "./ReviewControls";
import { Toolbar } from "./Toolbar";
import { useReviewInteraction } from "./useReviewInteraction";
import { useReviewTools } from "./useReviewTools";
import { useViewedFiles, type ViewedFiles } from "../viewed/useViewedFiles";
import type { ReviewViewedControls } from "../stream/FileSection";
import { nextUnviewedFile } from "../viewed/nextUnviewed";
import { countNoteList } from "../notesPanel/noteFilters";
import { ReviewBar } from "./ReviewBar";
import { reviewBarHints } from "./reviewBarHints";
import { ViewMenu } from "./ViewMenu";

/** Width of one monospace column on this page, measured once the fonts are in place. */
function useColumnWidth() {
  const [width, setWidth] = useState(8);
  useLayoutEffect(() => {
    const probe = document.createElement("span");
    probe.className = "column-probe";
    probe.textContent = "0".repeat(100);
    document.body.appendChild(probe);
    setWidth(probe.getBoundingClientRect().width / 100 || 8);
    probe.remove();
  }, []);
  return width;
}

/**
 * The width of an element, kept current as it resizes.
 *
 * A callback ref, so an element that mounts after the first render (the page shows a
 * connecting message first) is still observed.
 */
function useElementWidth<T extends HTMLElement>() {
  const [element, setElement] = useState<T | null>(null);
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    if (!element) return;
    setWidth(element.getBoundingClientRect().width);
    const observer = new ResizeObserver((entries) => setWidth(entries[0]!.contentRect.width));
    observer.observe(element);
    return () => observer.disconnect();
  }, [element]);
  return [setElement, width] as const;
}

/** The theme-menu option that follows the session's theme instead of a stored choice. */
const SESSION_THEME_OPTION_ID = "hunk:session-theme";

/**
 * The theme index, the active theme, the menu's options, and a setter that remembers the
 * choice. This browser's stored choice wins; without one, the session's theme applies.
 */
function useWebTheme(sessionTheme: ReviewThemeDefaults | undefined) {
  const [index, setIndex] = useState<WebThemeIndex | undefined>(undefined);
  const [themeId, setThemeId] = useState<string | undefined>(() => readStoredThemeId());
  useEffect(() => {
    void loadWebThemeIndex().then(setIndex);
  }, []);
  const prefersDark =
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-color-scheme: dark)").matches;
  const theme = index
    ? resolveSessionWebTheme(index, themeId, sessionTheme, prefersDark)
    : undefined;
  useLayoutEffect(() => {
    if (theme) applyWebTheme(document.documentElement, theme);
  }, [theme]);
  const choose = useCallback((id: string) => {
    if (id === SESSION_THEME_OPTION_ID) {
      setThemeId(undefined);
      clearStoredThemeId();
      return;
    }
    setThemeId(id);
    storeThemeId(id);
  }, []);
  const options = useMemo((): ThemeMenuOption[] => {
    const builtIn = index?.themes ?? [];
    if (!sessionTheme) return builtIn;
    const custom = sessionTheme.kind === "custom" ? sessionCustomWebTheme(sessionTheme) : undefined;
    const sessionId = sessionThemeId(sessionTheme, prefersDark);
    const sessionBuiltIn = builtIn.find((candidate) => candidate.id === sessionId);
    const sessionLabel = custom?.label ?? sessionBuiltIn?.label;
    return [
      {
        id: SESSION_THEME_OPTION_ID,
        label: `Use session theme${sessionLabel ? ` (${sessionLabel})` : ""}`,
        appearance: sessionBuiltIn?.appearance ?? sessionTheme.appearance,
      },
      ...(custom ? [custom] : []),
      ...builtIn,
    ];
  }, [index, sessionTheme, prefersDark]);
  const selectedId =
    themeId !== undefined && options.some((option) => option.id === themeId)
      ? themeId
      : sessionTheme
        ? SESSION_THEME_OPTION_ID
        : theme?.id;
  return { options, selectedId, theme, choose };
}

const NO_HIGHLIGHTS = {};

/** The files sidebar's two modes as icon radios, each named by its old text label. */
const SIDEBAR_MODES: readonly {
  mode: "tree" | "flat";
  label: string;
  title: string;
  icon: IconName;
  command: WebLocalCommandId;
}[] = [
  {
    mode: "tree",
    label: "Tree",
    title: "Show files as a tree",
    icon: "tree",
    command: "hunk.web.filesAsTree",
  },
  {
    mode: "flat",
    label: "Flat",
    title: "Show files as a flat list",
    icon: "list",
    command: "hunk.web.filesAsList",
  },
];

/** Below this viewport or stream width the minimap hides, leaving the room to the diff. */
const MINIMAP_MIN_VIEWPORT = 1000;
const MINIMAP_MIN_STREAM_WIDTH = 560;

/** The minimap's width, as the stylesheet sets it. */
const MINIMAP_WIDTH_PX = 44;

/** How long the viewport must stay put before the page reports its focus to the session. */
const FOCUS_REPORT_DEBOUNCE_MS = 400;

/** The page for one running session. */
export function ReviewApp({ session }: { session: ReviewSession }) {
  const mirror = useSyncExternalStore(session.mirror.subscribe, session.mirror.getSnapshot);
  const connection = useSyncExternalStore(session.connection.subscribe, session.connection.get);
  const review = useSyncExternalStore(
    session.review.store.subscribe,
    session.review.store.getSnapshot,
  );
  useNavigationAnnouncements(session.announcer, review);
  const sharedSnapshot = useSyncExternalStore(session.shared.subscribe, session.shared.getSnapshot);
  const sharedState = sharedSnapshot.body?.state;
  const presentation = sharedState?.presentation;
  const shownPresentationRef = useRef<ShownPresentation | undefined>(undefined);
  shownPresentationRef.current = holdShownPresentation(
    shownPresentationRef.current,
    sharedState,
    mirror.address?.generation,
  );
  // Before any files show there is no older review to confuse this one with.
  const shownPresentation = shownPresentationRef.current?.presentation;
  const titledPresentation =
    shownPresentation ?? (mirror.address === undefined ? presentation : undefined);
  // Names the tab after the review, so several open previews can be told apart.
  const reviewTitle = titledPresentation && reviewTabTitle(titledPresentation);
  useEffect(() => {
    if (reviewTitle) document.title = `${revealReviewHiddenText(reviewTitle)} — Hunk`;
  }, [reviewTitle]);
  // Notes and marks belong to the document they were resolved against.
  const shownShared =
    sharedState && sharedState.generation === mirror.address?.generation ? sharedState : undefined;
  const { options: themeOptions, selectedId, theme, choose } = useWebTheme(presentation?.theme);
  const [overrides, setOverrides] = useState<WebViewOverrides>(() => readWebViewOverrides());
  const preferences: WebViewPreferences = useMemo(
    () => resolveWebViewPreferences(overrides, presentation?.view),
    [overrides, presentation?.view],
  );
  const columnWidth = useColumnWidth();
  const [themeMenuOpen, setThemeMenuOpen] = useState(false);
  const streamController = useRef<ReviewStreamController | null>(null);
  // The host's resolved keymap (`[keybindings]` folded in) once the shared state arrives; the
  // page's defaults until then.
  const keymap: WebKeymap = useMemo(
    () => (presentation ? new Map(Object.entries(presentation.keymap)) : defaultWebKeymap()),
    [presentation],
  );
  const keyHint = useCallback(
    (commandId: WebImplementedCommandId) => {
      const chords = webCommandChords(keymap, commandId);
      return chords.length > 0 ? chords.map(formatKeyChord).join(" / ") : undefined;
    },
    [keymap],
  );
  const [mainRef, mainWidth] = useElementWidth<HTMLDivElement>();

  // A change made here becomes this browser's override of that one option.
  const updatePreferences = useCallback((next: Partial<WebViewPreferences>) => {
    setOverrides((current) => {
      const merged = { ...current, ...next };
      storeWebViewOverrides(merged);
      return merged;
    });
  }, []);

  // A narrow window shows one pane at a time over the stream, and stores nothing about it.
  const panes = usePaneOverlay(streamController);
  const dockedSidebarOpen =
    preferences.sidebarOpen ??
    defaultSidebarOpen(window.innerWidth, columnWidth, presentation?.view.sidebar);
  const sidebarOpen = panes.narrow ? panes.overlay === "sidebar" : dockedSidebarOpen;
  // The side panel's frame is this browser's; its tools are separate modules (`../panel/`).
  const [panel, setPanel] = useState<SidePanelPreferences>(() => readSidePanelPreferences());
  const updatePanel = useCallback((next: Partial<SidePanelPreferences>, store = true) => {
    setPanel((current) => {
      const merged = { ...current, ...next };
      if (store) storeSidePanelPreferences(merged);
      return merged;
    });
  }, []);
  const panelOpen = panes.narrow ? panes.overlay === "panel" : resolveSidePanelOpen(panel);
  const streamWidth = panes.narrow
    ? mainWidth
    : Math.max(
        0,
        mainWidth - (sidebarOpen ? preferences.sidebarWidth : 0) - (panelOpen ? panel.width : 0),
      );
  // The minimap hides when the stream is too narrow to spare it the room.
  // The reader may turn the minimap off (`hunk.web.toggleMinimap`); the choice is per browser.
  const [minimapEnabled, setMinimapEnabled] = useState(() => readMinimapEnabled());
  const showMinimap =
    minimapEnabled &&
    window.innerWidth >= MINIMAP_MIN_VIEWPORT &&
    streamWidth >= MINIMAP_MIN_STREAM_WIDTH;
  const layout = resolveWebLayout(
    preferences.layout,
    streamWidth - (showMinimap ? MINIMAP_WIDTH_PX : 0),
    columnWidth,
  );

  // The shared filter decides the visible stream, as it does in the terminal; the planner
  // reads the same filter from the store.
  const filter = shownShared?.filter ?? "";
  const visibleSlots = useMemo(
    () =>
      filter
        ? mirror.slots.filter((slot) => !slot.index || reviewFileMatchesFilter(slot.index, filter))
        : mirror.slots,
    [mirror.slots, filter],
  );
  const entries = useMemo(
    () => visibleSlots.flatMap((slot): ReviewFileIndexEntry[] => (slot.index ? [slot.index] : [])),
    [visibleSlots],
  );
  const sidecarNotes = useMemo(
    () => shownShared?.notes.filter((entry) => entry.origin === "sidecar") ?? [],
    [shownShared],
  );

  // Viewed marks are shared; hiding viewed files and collapsing them is this page's own
  // choice, so the stream and the sidebar draw from the filter's files less the hidden ones.
  const showViewedError = useCallback(
    (message: string) => session.toasts.show(message, "error"),
    [session],
  );
  const shownFileContentIdentity = useCallback(
    (fileKey: string) =>
      session.mirror.getSnapshot().document.files.find((file) => file.key === fileKey)
        ?.contentIdentity,
    [session],
  );
  const viewed = useViewedFiles({
    sessionId: session.sessionId,
    shared: shownShared,
    files: entries,
    review,
    store: session.review,
    actions: session.actions,
    showError: showViewedError,
    fileContentIdentity: shownFileContentIdentity,
  });
  const viewedRef = useRef<ViewedFiles>(viewed);
  viewedRef.current = viewed;
  const viewedControls = useMemo(
    (): ReviewViewedControls => ({
      toggle: (fileKey) => viewedRef.current.toggleViewed(fileKey),
      expand: (fileKey) => viewedRef.current.expand(fileKey),
      collapse: (fileKey) => viewedRef.current.collapse(fileKey),
    }),
    [],
  );
  const streamSlots = useMemo(
    () =>
      viewed.hidden.size > 0
        ? visibleSlots.filter((slot) => !viewed.hidden.has(slot.key))
        : visibleSlots,
    [visibleSlots, viewed.hidden],
  );
  const sidebarEntries = useMemo(
    () =>
      viewed.hidden.size > 0 ? entries.filter((entry) => !viewed.hidden.has(entry.key)) : entries,
    [entries, viewed.hidden],
  );
  const noteCounts = useMemo(
    () =>
      countVisibleNotesByFile(
        {
          liveNotes: review.liveNotes,
          userNotes: review.userNotes,
          showAgentNotes: review.showAgentNotes,
        },
        sidecarNotes,
      ),
    [review.liveNotes, review.userNotes, review.showAgentNotes, sidecarNotes],
  );
  const totals = useMemo(
    () =>
      entries.reduce(
        (sum, entry) => ({
          additions: sum.additions + entry.stats.additions,
          deletions: sum.deletions + entry.stats.deletions,
        }),
        { additions: 0, deletions: 0 },
      ),
    [entries],
  );

  // The summary strip reads the overview once the review has loaded, panel or not; while files
  // are still arriving only an open panel pays for recomputing it as they land.
  const overviewReady = mirror.status === "ready";
  const overview = useMemo(
    () => (panelOpen || overviewReady ? selectWebReviewOverview(entries, shownShared) : undefined),
    [panelOpen, overviewReady, entries, shownShared],
  );
  // With no tab ever chosen, the panel opens on the tab that fits the review as it was when the
  // panel opened, so a note arriving later does not switch tabs under the reader.
  const autoTabRef = useRef<SidePanelTab | undefined>(undefined);
  if (!panelOpen) autoTabRef.current = undefined;
  else if (overviewReady && overview) {
    const hasNotes = overview.noteTotals.agent + overview.noteTotals.reviewer > 0;
    autoTabRef.current ??= resolveSidePanelTab(panel, hasNotes);
  }
  const panelTab = panel.tab ?? autoTabRef.current ?? "overview";

  // Report where the reader settled, so a headless session's `hunk session context` can say
  // where the reader is. Debounced; a failure is dropped, since the next settle reports again.
  const focusTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(focusTimer.current), []);
  const reportFocus = useCallback(
    (fileKey: string, hunkIndex: number) => {
      clearTimeout(focusTimer.current);
      focusTimer.current = setTimeout(() => {
        // While a newer generation loads, the shown one is already out of date and the
        // session would refuse the report; the next settle after the swap reports instead.
        const shown = session.mirror.getSnapshot();
        const generation = shown.address?.generation;
        if (!generation || shown.updating) return;
        // Best effort: the next settle reports again, so a refusal is not worth a retry.
        void session.actions.send(
          { type: "selection/anchor", fileKey, hunkIndex },
          { stillMeaningful: () => false },
        );
      }, FOCUS_REPORT_DEBOUNCE_MS);
    },
    [session],
  );

  // An edit can shift the viewport while keyboard focus returns to the saved note.
  const focusedNoteId = useCallback(() => {
    const { activeNoteId } = session.review.store.getSnapshot();
    const stream = streamController.current?.element();
    return stream && activeNoteId && activeNoteHasVisibleFocus(stream, activeNoteId)
      ? activeNoteId
      : undefined;
  }, [session]);

  // The reader scrolled and the viewport settled here; adopt it without moving anything.
  const anchorToViewport = useCallback(
    (fileKey: string, hunkIndex: number) => {
      const { document, selection } = session.review.store.getSnapshot();
      if (!document.files.some((file) => file.key === fileKey)) return;
      reportFocus(fileKey, hunkIndex);
      if (selection.fileKey === fileKey && selection.hunkIndex === hunkIndex) return;
      session.review.apply({ type: "selection/anchor", fileKey, hunkIndex });
    },
    [session, reportFocus],
  );

  // A jump — keyboard, sidebar, palette, or click — moves the reader without a scroll the
  // stream would settle on, so the new selection is reported too.
  useEffect(() => {
    if (review.selection.fileKey) reportFocus(review.selection.fileKey, review.selection.hunkIndex);
  }, [review.selection, reportFocus]);

  // An agent's reveal selects and shows its target once per token. The token in the first
  // shared state the page receives is history, not a request made to this page; any later one
  // is revealed, waiting for the document if it arrives before the page finished loading.
  // A point belongs to the one hunk reveal set right after it (an agent's or a deep link's),
  // which takes the next hunk token; a later `]`, `[`, or other hunk reveal has its own token
  // and lands on its hunk, not on the old target.
  const [revealPoint, setRevealPointState] = useState<
    (ReviewRevealPoint & { hunkToken: number }) | undefined
  >(undefined);
  const setRevealPoint = useCallback(
    (point: ReviewRevealPoint | undefined) =>
      setRevealPointState(
        point && { ...point, hunkToken: session.review.store.getSnapshot().reveal.hunkToken + 1 },
      ),
    [session],
  );
  const lastAgentReveal = useRef<number | undefined>(undefined);
  const agentReveal: ReviewAgentReveal | null | undefined = shownShared?.agentReveal;
  useEffect(() => {
    if (agentReveal === undefined) return;
    const token = agentReveal?.token ?? 0;
    if (lastAgentReveal.current === undefined) {
      lastAgentReveal.current = token;
      return;
    }
    if (!agentReveal || token <= lastAgentReveal.current) return;
    // A target file still loading is loaded next and handled once it arrives: the effect runs
    // again as files land.
    const { document } = session.review.store.getSnapshot();
    if (!document.files.some((file) => file.key === agentReveal.fileKey)) {
      session.mirror.prioritize("target", [agentReveal.fileKey]);
      return;
    }
    lastAgentReveal.current = token;
    setRevealPoint({
      fileKey: agentReveal.fileKey,
      ...(agentReveal.side !== undefined ? { side: agentReveal.side } : {}),
      ...(agentReveal.line !== undefined ? { line: agentReveal.line } : {}),
      ...(agentReveal.noteId !== undefined ? { noteId: agentReveal.noteId } : {}),
    });
    session.review.apply({
      type: "selection/select",
      fileKey: agentReveal.fileKey,
      hunkIndex: agentReveal.hunkIndex,
      reveal: { anchor: "hunk", scrollToNote: agentReveal.noteId !== undefined },
      ...(agentReveal.noteId !== undefined ? { activeNoteId: agentReveal.noteId } : {}),
    });
  }, [agentReveal, review.document, session, setRevealPoint]);
  // The files the stream is about to draw load ahead of the rest of a long review.
  const prioritizeViewport = useCallback(
    (fileKeys: readonly string[]) => session.mirror.prioritize("viewport", fileKeys),
    [session],
  );
  // A note the selection asks to show is where its hunk reveal lands, when nothing more exact
  // (an agent's line) is pending for that file.
  const noteToReveal = review.reveal.scrollToNote ? selectActiveRevealNoteId(review) : undefined;
  const streamRevealPoint: ReviewRevealPoint | undefined =
    revealPoint &&
    revealPoint.fileKey === review.selection.fileKey &&
    revealPoint.hunkToken === review.reveal.hunkToken
      ? revealPoint
      : noteToReveal && review.selection.fileKey
        ? { fileKey: review.selection.fileKey, noteId: noteToReveal }
        : undefined;
  // The Notes tab lists every visible note by the shared order; choosing one selects it here and
  // reveals its card, the way an agent's reveal does, and never reaches the session.
  const noteList = useMemo(
    () => (panelOpen && panelTab === "notes" ? selectReviewNoteList(review, sidecarNotes) : []),
    [panelOpen, panelTab, review, sidecarNotes],
  );
  const selectNote = useCallback(
    (
      thread: { fileKey: string; hunkIndex: number },
      entry: { note: { id: string }; stored: boolean },
    ) => {
      panes.close("stream");
      setRevealPoint({ fileKey: thread.fileKey, noteId: entry.note.id });
      session.review.apply({
        type: "selection/select",
        fileKey: thread.fileKey,
        hunkIndex: thread.hunkIndex,
        reveal: { anchor: "hunk", scrollToNote: true },
        ...(entry.stored ? { activeNoteId: entry.note.id } : {}),
      });
    },
    [session, panes.close, setRevealPoint],
  );
  // Rich previews read the shown generation's resources through the page's API client.
  const [markdownModes] = useState(() => new MarkdownModeStore());
  const previews = useMemo((): PreviewContextValue => {
    const byFile = new Map<string, NonNullable<typeof mirror.catalog>["resources"][number][]>();
    for (const resource of mirror.catalog?.resources ?? []) {
      const list = byFile.get(resource.fileKey) ?? [];
      list.push(resource);
      byFile.set(resource.fileKey, list);
    }
    return {
      resources: (fileKey) => byFile.get(fileKey) ?? [],
      read: (descriptor, signal) => session.client.readResource(descriptor, signal),
      markdownModes,
    };
  }, [mirror.catalog, session, markdownModes]);
  const previewsRef = useRef(previews);
  previewsRef.current = previews;
  // A hunk reveal (`]`, a note jump, an agent's navigation, a deep link) into a file shown as
  // rendered Markdown shows its diff again, since the hunk and its notes exist only there.
  useLayoutEffect(() => {
    if (review.reveal.hunkToken === 0 || !review.selection.fileKey) return;
    markdownModes.showDiff(review.selection.fileKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [review.reveal.hunkToken]);

  // The minimap's marks, by file key.
  const minimapFiles = useMemo(
    () => new Map(review.document.files.map((file) => [file.key, file] as const)),
    [review.document],
  );
  // Every visible note as threads by file: the minimap's pips, the review bar's count, and the
  // text "Copy notes for agent" writes.
  const allNotes = useMemo(
    () => selectReviewNoteList(review, sidecarNotes),
    [review, sidecarNotes],
  );
  const noteTotal = useMemo(() => countNoteList(allNotes), [allNotes]);
  const minimapNotes = useMemo(() => {
    const byFile = new Map<string, number[]>();
    if (!showMinimap) return byFile;
    for (const file of allNotes) {
      byFile.set(
        file.fileKey,
        file.threads.map((thread) => thread.hunkIndex),
      );
    }
    return byFile;
  }, [showMinimap, allNotes]);
  const minimapHighlights = useMemo(() => {
    const byFile = new Map<string, number[]>();
    for (const [fileKey, marks] of Object.entries(shownShared?.agentHighlights ?? {})) {
      const file = minimapFiles.get(fileKey);
      if (!file) continue;
      byFile.set(
        fileKey,
        marks.map((mark) => Math.max(0, reviewHunkIndexForLine(file.hunks, mark.side, mark.line))),
      );
    }
    return byFile;
  }, [shownShared, minimapFiles]);
  const minimapViewed = useMemo(
    () =>
      new Set(
        Array.from(viewed.statuses)
          .filter(([, status]) => status === "viewed")
          .map(([key]) => key),
      ),
    [viewed.statuses],
  );
  const minimapSelected = useMemo(
    () =>
      review.selection.fileKey
        ? { fileKey: review.selection.fileKey, hunkIndex: review.selection.hunkIndex }
        : undefined,
    [review.selection.fileKey, review.selection.hunkIndex],
  );

  // A click on a hunk selects it where it is; the viewport stays put.
  const selectHunk = useCallback(
    (fileKey: string, hunkIndex: number) => {
      session.review.apply({
        type: "selection/select",
        fileKey,
        hunkIndex,
        reveal: { anchor: "none", scrollToNote: false },
      });
    },
    [session],
  );
  const toggleGap = useCallback(
    (fileKey: string, gapId: string) => {
      session.review.apply({ type: "expansion/toggle", fileKey, gapId });
    },
    [session],
  );
  const collapseGaps = useCallback(
    (fileKey: string) => {
      const state = session.review.store.getSnapshot();
      const file = selectReviewFileByKey(state, fileKey);
      if (!file) return;
      // Only gaps the file still shows: loaded source can prove that an expanded rest of file
      // holds nothing, and a gap that is gone cannot be toggled.
      for (const gap of planReviewFileRender(file, state).gaps) {
        if (gap.state !== "collapsed") {
          session.review.apply({ type: "expansion/toggle", fileKey, gapId: gap.gapId });
        }
      }
    },
    [session],
  );

  // What the page does for each catalogued command it implements. Toggles read the current
  // preferences through a ref so the table is built once per session.
  const viewRef = useRef({ preferences, sidebarOpen, panelOpen, panes });
  viewRef.current = { preferences, sidebarOpen, panelOpen, panes };
  /** Open or close the files sidebar: docked and remembered, or over a narrow window's stream. */
  const toggleSidebar = useCallback(() => {
    const view = viewRef.current;
    if (!view.panes.narrow) updatePreferences({ sidebarOpen: !view.sidebarOpen });
    else if (view.sidebarOpen) view.panes.close("opener");
    else view.panes.open("sidebar");
  }, [updatePreferences]);
  /** Open the side panel, on one tab when named; a chosen tab is remembered either way. */
  const openPanel = useCallback(
    (tab?: SidePanelTab) => {
      const { panes } = viewRef.current;
      if (panes.narrow) {
        if (tab) updatePanel({ tab });
        panes.open("panel");
      } else updatePanel({ open: true, ...(tab ? { tab } : {}) });
    },
    [updatePanel],
  );
  const closePanel = useCallback(() => {
    const { panes } = viewRef.current;
    if (panes.narrow) panes.close("opener");
    else updatePanel({ open: false });
  }, [updatePanel]);
  const togglePanel = useCallback(() => {
    if (viewRef.current.panelOpen) closePanel();
    else openPanel();
  }, [closePanel, openPanel]);
  /** Uncover the stream a jump is about to move. */
  const uncoverStream = useCallback(() => viewRef.current.panes.close("stream"), []);
  /** Hand focus from a control outside the panes to the review, closing a pane that covers it. */
  const goToReview = useCallback(
    (from: HTMLElement) => {
      // A covered review takes no focus yet; closing the pane hands it what the control let go.
      from.blur();
      uncoverStream();
      focusReviewStream();
    },
    [uncoverStream],
  );
  // The session's process exited: the page keeps the review readable but stops writing to it.
  const sessionEnded = connection.kind === "ended";
  // A composer renders only in the diff: show it again for a Markdown file shown rendered, and
  // open a collapsed viewed file.
  const showFileDiff = useCallback(
    (fileKey: string) => {
      markdownModes.showDiff(fileKey);
      viewedRef.current.openForHunk(fileKey);
    },
    [markdownModes],
  );
  const interactive = useReviewInteraction(
    session,
    shownShared,
    sessionEnded,
    showFileDiff,
    keyHint,
    { controller: streamController, layout },
  );
  const find = useFindInDiff({
    session,
    slots: streamSlots,
    files: minimapFiles,
    layout,
    loading: mirror.status === "loading",
    stream: streamController,
    setRevealPoint,
    agentHighlights: shownShared?.agentHighlights ?? NO_HIGHLIGHTS,
    onViewportFiles: prioritizeViewport,
  });
  const interactiveRef = useRef(interactive);
  interactiveRef.current = interactive;
  const filterRef = useRef<HTMLInputElement | null>(null);
  const composers = useSyncExternalStore(
    session.composers.subscribe,
    session.composers.getSnapshot,
  );
  // A link pasted into this tab navigates within the page; its access key leaves the address
  // as it does on first load.
  useEffect(() => {
    let storage: Storage | undefined;
    try {
      storage = window.sessionStorage;
    } catch {
      storage = undefined;
    }
    return watchReviewCapability({
      sessionId: session.sessionId,
      target: window,
      history: window.history,
      ...(storage ? { storage } : {}),
    });
  }, [session.sessionId]);
  const copyLink = useCallback(async () => {
    try {
      await navigator.clipboard.writeText(
        reviewLinkWithCapability(window.location, session.capability),
      );
      return true;
    } catch {
      return false;
    }
  }, [session]);
  const commands = useMemo(() => {
    const semantic = ({ entry, count }: WebCommandInvocation) => {
      const intent = lowerAppCommandToReviewIntent(entry, {
        count,
        state: session.review.store.getSnapshot(),
      });
      if (!intent || !isLocalReviewIntent(intent)) return;
      const outcome = session.review.apply(intent);
      // Hunk navigation that enters a collapsed viewed file opens it, so the selected hunk is
      // drawn; crossing files reveals the file's top, which the viewed workflow cannot tell
      // apart from file navigation on its own.
      if (
        intent.type === "selection/move" &&
        (intent.scope === "hunk" || intent.scope === "annotated-hunk") &&
        outcome?.type === "selection/changed"
      ) {
        viewedRef.current.openForHunk(outcome.fileKey);
      }
      // Annotated navigation lands on a hunk's first stored note, so `E`, `R`, and `D` have a
      // note to act on without a click.
      if (intent.type === "selection/move" && intent.scope === "annotated-hunk") {
        activateFirstNoteOfSelection(session.review);
      }
    };
    const stream = () => streamController.current;
    const handlers: WebCommandHandlers = {
      "hunk.review.previousHunk": semantic,
      "hunk.review.nextHunk": semantic,
      "hunk.review.previousFile": semantic,
      "hunk.review.nextFile": semantic,
      "hunk.review.toggleHunkGap": semantic,
      "hunk.review.previousAnnotatedHunk": semantic,
      "hunk.review.nextAnnotatedHunk": semantic,
      "hunk.review.previousAnnotatedFile": semantic,
      "hunk.review.nextAnnotatedFile": semantic,
      // Note navigation walks the shared note order through the planner's `note` scope; the
      // catalog declares only its direction.
      "hunk.review.previousNote": ({ entry, count }) =>
        session.review.apply({
          type: "selection/move",
          scope: "note",
          delta: (entry.verticalDirection ?? -1) * count,
        }),
      "hunk.review.nextNote": ({ entry, count }) =>
        session.review.apply({
          type: "selection/move",
          scope: "note",
          delta: (entry.verticalDirection ?? 1) * count,
        }),
      "hunk.review.jumpToTop": () => stream()?.scrollToEdge("top"),
      "hunk.review.jumpToBottom": () => stream()?.scrollToEdge("bottom"),
      "hunk.review.pageDown": () => stream()?.scroll(1, "page"),
      "hunk.review.pageUp": () => stream()?.scroll(-1, "page"),
      "hunk.review.halfPageDown": () => stream()?.scroll(1, "half"),
      "hunk.review.halfPageUp": () => stream()?.scroll(-1, "half"),
      "hunk.review.stepDown": () => stream()?.scroll(1, "step"),
      "hunk.review.stepUp": () => stream()?.scroll(-1, "step"),
      "hunk.review.scrollCodeLeft": ({ shift }) => stream()?.scrollCode(-1, shift),
      "hunk.review.scrollCodeRight": ({ shift }) => stream()?.scrollCode(1, shift),
      "hunk.view.layoutSplit": () => updatePreferences({ layout: "split" }),
      "hunk.view.layoutUnified": () => updatePreferences({ layout: "unified" }),
      "hunk.view.layoutAuto": () => updatePreferences({ layout: "auto" }),
      "hunk.view.toggleFilesPane": toggleSidebar,
      "hunk.view.toggleLineNumbers": () =>
        updatePreferences({ showLineNumbers: !viewRef.current.preferences.showLineNumbers }),
      "hunk.view.toggleLineWrap": () =>
        updatePreferences({ wrapLines: !viewRef.current.preferences.wrapLines }),
      "hunk.view.openThemeSelector": () => setThemeMenuOpen(true),
      // Writing: notes, the shared toggles, and refresh (`./useReviewInteraction.tsx`).
      "hunk.review.startNote": () => interactiveRef.current.openOnSelection(),
      "hunk.review.editActiveNote": ({ entry }) => interactiveRef.current.noteCommand(entry),
      "hunk.review.replyToActiveNote": ({ entry }) => interactiveRef.current.noteCommand(entry),
      "hunk.review.deleteActiveNote": ({ entry }) => interactiveRef.current.noteCommand(entry),
      "hunk.review.copySelectedHunk": async () => {
        const { message, tone } = await copySelectedHunk(
          session.review.store.getSnapshot(),
          (text) => navigator.clipboard.writeText(text),
        );
        session.toasts.show(message, tone);
      },
      "hunk.review.saveNote": () => interactiveRef.current.saveFocused(),
      "hunk.view.toggleAgentNotes": () => void interactiveRef.current.toggleAgentNotes(),
      "hunk.review.focusFilter": () => filterRef.current?.focus(),
      "hunk.app.refresh": () => void interactiveRef.current.refresh(),
      // Finding: help (`./useReviewTools.tsx`, with the palette and go-to-file).
      "hunk.app.toggleHelp": () => toolsRef.current?.toggleHelp(),
    };
    return buildWebCommands(handlers).map(
      (command): WebCommand => ({
        ...command,
        run: (invocation) => {
          const { panes } = viewRef.current;
          const effect = panes.overlay ? paneOverlayCommandEffect(command.entry) : "keep";
          if (effect === "ignore") return;
          if (effect === "close") panes.close("stream");
          // New comments target the viewport, not the note that still owns keyboard focus.
          stream()?.settle(command.entry.id === "hunk.review.startNote" ? "viewport" : "selection");
          command.run(invocation);
        },
      }),
    );
  }, [session, toggleSidebar, updatePreferences]);
  // The page's own commands (`hunk.web.*`, declared in `core/run/webLocalCommandCatalog.ts`)
  // join the catalogued ones on the keyboard; the palette and help list them from the same
  // declaration. These handlers cover the ones this component owns state for.
  const panelHandlers = useMemo(
    (): Partial<Record<WebLocalCommandId, () => void>> => ({
      "hunk.web.toggleSidePanel": togglePanel,
      "hunk.web.showOverview": () => openPanel("overview"),
      "hunk.web.showNotes": () => openPanel("notes"),
      "hunk.web.togglePreview": () => {
        // Markdown is the one file kind with a rendered view; the selected file decides.
        const fileKey = session.review.store.getSnapshot().selection.fileKey;
        const file = fileKey
          ? session.review.store.getSnapshot().document.files.find((entry) => entry.key === fileKey)
          : undefined;
        const side = file ? markdownPreviewSide(file.changeKind) : "new";
        const available =
          file !== undefined &&
          isMarkdownPath(file.path) &&
          previewsRef.current
            .resources(file.key)
            .some((resource) => resource.kind === "source" && resource.side === side);
        if (available) markdownModes.toggle(file.key);
        else session.toasts.show("The selected file has no rendered view.", "info");
      },
      "hunk.web.toggleViewed": () => {
        const fileKey = session.review.store.getSnapshot().selection.fileKey;
        if (fileKey) viewedRef.current.toggleViewed(fileKey);
      },
      "hunk.web.findInDiff": () => {
        // The bar is in the review, which takes no focus while a pane covers it.
        uncoverStream();
        find.open();
      },
      "hunk.web.toggleHideViewed": () => viewedRef.current.toggleHideViewed(),
      "hunk.web.toggleMinimap": () =>
        setMinimapEnabled((current) => {
          storeMinimapEnabled(!current);
          return !current;
        }),
    }),
    [openPanel, togglePanel, uncoverStream, find.open],
  );
  // A key runs a page command the way the palette does, so one the user gave a chord (a copy
  // link, the minimap) reaches its handler in the tools hook as well as the ones above.
  const pageCommands = useMemo(
    () => [
      ...commands,
      ...webLocalKeyCommands((id) => {
        streamController.current?.settle();
        toolsRef.current?.runLocal(id);
      }),
    ],
    [commands],
  );
  const pageKeymap = useMemo(() => withWebLocalChords(keymap), [keymap]);
  useWebKeyboard(pageCommands, pageKeymap);
  const tools = useReviewTools({
    session,
    commands,
    keymap,
    entries,
    setRevealPoint,
    onJump: uncoverStream,
    copyReviewLink: copyLink,
    chooseSessionTheme: () => choose(SESSION_THEME_OPTION_ID),
    setSidebarMode: (sidebarMode) => updatePreferences({ sidebarMode }),
    localHandlers: panelHandlers,
    leaveChordToBrowser: find.leaveChordToBrowser,
    expandFile: viewedControls.expand,
  });
  const toolsRef = useRef<typeof tools | undefined>(undefined);
  toolsRef.current = tools;
  const pageHint = (commandId: WebLocalCommandId) =>
    webCommandChords(pageKeymap, commandId).map(formatKeyChord).join(" / ") || undefined;
  const panelHint = pageHint("hunk.web.toggleSidePanel");
  // The review bar shows one key per command, the first the keymap gives it, as hints do.
  const firstChordHint = (commandId: string) => {
    const chord = webCommandChords(pageKeymap, commandId)[0];
    return chord ? formatKeyChord(chord) : undefined;
  };
  const barHints = reviewBarHints(firstChordHint);
  const nextUnviewed = nextUnviewedFile(entries, review.selection.fileKey, viewed.statuses);
  // The next file opens through the sidebar's path, unfolded if the reader had folded it.
  const openNextUnviewed = (fileKey: string) => {
    viewedControls.expand(fileKey);
    tools.jumpToFile(fileKey);
  };
  const copyNotes = async () => {
    try {
      await navigator.clipboard.writeText(
        formatReviewNotesMarkdown(allNotes, { agentNotesHidden: !review.showAgentNotes }),
      );
      return true;
    } catch {
      return false;
    }
  };

  // Arrow keys move the choice within the sidebar mode group, as in any radio group.
  const onSidebarModeKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[event.key];
    if (step === undefined) return;
    event.preventDefault();
    const index = SIDEBAR_MODES.findIndex(({ mode }) => mode === preferences.sidebarMode);
    const next = SIDEBAR_MODES[(index + step + SIDEBAR_MODES.length) % SIDEBAR_MODES.length]!;
    updatePreferences({ sidebarMode: next.mode });
    event.currentTarget.querySelector<HTMLElement>(`[data-mode="${next.mode}"]`)?.focus();
  };
  // The palette's chord is a page-only Ctrl/Cmd chord, so it is read from the page's command
  // table rather than the keymap; the Commands button never names a key of its own.
  const paletteCommand = WEB_LOCAL_COMMANDS.find(
    (command) => command.id === "hunk.web.commandPalette",
  );
  const commandsHint =
    paletteCommand && "modKey" in paletteCommand
      ? webModChordLabel(paletteCommand.modKey)
      : undefined;
  const viewMenuHints = {
    layout: {
      auto: keyHint("hunk.view.layoutAuto"),
      split: keyHint("hunk.view.layoutSplit"),
      unified: keyHint("hunk.view.layoutUnified"),
    },
    refresh: keyHint("hunk.app.refresh"),
    commands: commandsHint,
    wrap: keyHint("hunk.view.toggleLineWrap"),
    lineNumbers: keyHint("hunk.view.toggleLineNumbers"),
    agentNotes: keyHint("hunk.view.toggleAgentNotes"),
    hideViewed: pageHint("hunk.web.toggleHideViewed"),
    theme: keyHint("hunk.view.openThemeSelector"),
  };
  const panelTools: SidePanelTool[] = overview
    ? [
        {
          id: "overview",
          label: "Overview",
          render: () => <OverviewTab overview={overview} onSelectFile={tools.jumpToFile} />,
        },
        {
          id: "notes",
          label: "Notes",
          render: () => (
            <NotesTab
              files={noteList}
              activeNoteId={review.activeNoteId}
              agentNotesHidden={!review.showAgentNotes}
              onSelectNote={selectNote}
            />
          ),
        },
      ]
    : [];

  // Dragging the divider resizes the sidebar; the width is stored when the drag ends.
  const startResize = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      const startX = event.clientX;
      const startWidth = preferences.sidebarWidth;
      const target = event.currentTarget;
      target.setPointerCapture(event.pointerId);
      const move = (moveEvent: PointerEvent) =>
        setOverrides((current) => ({
          ...current,
          sidebarWidth: clampSidebarWidth(startWidth + moveEvent.clientX - startX),
        }));
      const end = () => {
        target.removeEventListener("pointermove", move);
        target.removeEventListener("pointerup", end);
        setOverrides((current) => {
          storeWebViewOverrides(current);
          return current;
        });
      };
      target.addEventListener("pointermove", move);
      target.addEventListener("pointerup", end);
    },
    [preferences.sidebarWidth],
  );

  // The window-splitter pattern, as the side panel's edge has it: arrows move, Home and End jump.
  const onSidebarResizeKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const width = sidebarWidthForKey(event.key, preferences.sidebarWidth);
    if (width === undefined) return;
    event.preventDefault();
    updatePreferences({ sidebarWidth: width });
  };

  if (connection.kind === "ended" && connection.reason === "refused") {
    return (
      <p className="status page-message" data-state="failed" role="alert">
        {reviewErrorMessage(connection.code === "unauthorized" ? "unauthorized" : "no-publication")}
      </p>
    );
  }
  if (mirror.status === "failed") {
    return (
      <p className="status page-message" data-state="failed" role="alert">
        {reviewFailureMessage(mirror.error)}
      </p>
    );
  }
  if (mirror.status === "waiting") {
    return (
      <p className="status page-message" data-state="loading" role="status">
        Connecting to the Hunk session…
      </p>
    );
  }

  const status =
    connection.kind === "reconnecting"
      ? ({ label: "Reconnecting…", state: "reconnecting" } as const)
      : connection.kind === "ended"
        ? ({ label: "Session ended", state: "failed" } as const)
        : mirror.updating
          ? ({ label: "Updating…", state: "loading" } as const)
          : ({ label: "Connected", state: "connected" } as const);

  // An empty stream says why, in the terminal's order and words: a review with no files gets the
  // stream's default message, a filter matching nothing says so, and "Hide viewed" hiding
  // everything the filter left is this page's own case. The last two offer their way back.
  let streamEmptyMessage: ReactNode | undefined;
  if (mirror.slots.length > 0 && visibleSlots.length === 0) {
    streamEmptyMessage = (
      <>
        {`${REVIEW_FILTER_NO_MATCH_MESSAGE} `}
        <button
          type="button"
          className="header-action"
          disabled={sessionEnded}
          onClick={() => interactive.changeFilter("")}
        >
          Clear filter
        </button>
      </>
    );
  } else if (visibleSlots.length > 0 && streamSlots.length === 0) {
    streamEmptyMessage = (
      <>
        {"Every file here is viewed and hidden. "}
        <button type="button" className="header-action" onClick={viewed.toggleHideViewed}>
          Show viewed files
        </button>
      </>
    );
  }

  return (
    <div
      className="review-app"
      data-layout={layout}
      data-session-ended={sessionEnded ? "" : undefined}
      data-generation={mirror.address?.generation}
      style={
        {
          "--sidebar-width": `${preferences.sidebarWidth}px`,
          "--side-panel-width": `${panel.width}px`,
        } as CSSProperties
      }
    >
      <a
        className="skip-link"
        href={`#${REVIEW_MAIN_ID}`}
        onClick={(event) => {
          // The address's fragment is the review link, so the jump must not replace it.
          event.preventDefault();
          goToReview(event.currentTarget);
        }}
      >
        Skip to review
      </a>
      <Toolbar
        title={(titledPresentation && reviewToolbarTitle(titledPresentation)) || "Hunk review"}
        {...(titledPresentation?.sourceLabel
          ? { sourceLabel: titledPresentation.sourceLabel }
          : {})}
        {...(filter ? { filter } : {})}
        {...(shownShared?.omittedSidecarNotes
          ? { omittedNotes: shownShared.omittedSidecarNotes }
          : {})}
        fileCount={visibleSlots.length}
        additions={totals.additions}
        deletions={totals.deletions}
        status={status}
        progress={
          mirror.status === "loading"
            ? `Loading ${mirror.loadedFiles} of ${mirror.totalFiles}`
            : undefined
        }
        layout={preferences.layout}
        onLayout={(next) => updatePreferences({ layout: next })}
        sidebarOpen={sidebarOpen}
        resolvedLayout={layout}
        keyHint={keyHint}
        onToggleSidebar={toggleSidebar}
        filterField={
          <FilterField
            ref={filterRef}
            filterText={interactive.filterText}
            onFilterChange={interactive.changeFilter}
            onLeave={goToReview}
            {...(keyHint("hunk.review.focusFilter")
              ? { filterKeyHint: keyHint("hunk.review.focusFilter") }
              : {})}
            sessionEnded={sessionEnded}
          />
        }
        viewMenu={
          <ViewMenu
            layout={preferences.layout}
            onLayout={(next) => updatePreferences({ layout: next })}
            refreshing={interactive.refreshing}
            onRefresh={() => void interactive.refresh()}
            onCopyLink={copyLink}
            onOpenCommands={tools.openPalette}
            wrapLines={preferences.wrapLines}
            showLineNumbers={preferences.showLineNumbers}
            onPreferences={updatePreferences}
            agentNotesVisible={review.showAgentNotes}
            onToggleAgentNotes={() => void interactive.toggleAgentNotes()}
            hideViewed={viewed.hideViewed}
            onToggleHideViewed={viewed.toggleHideViewed}
            sessionEnded={sessionEnded}
            themes={themeOptions}
            themeId={selectedId}
            {...(theme ? { themeLabel: theme.label } : {})}
            themeMenuOpen={themeMenuOpen}
            onThemeMenuOpen={setThemeMenuOpen}
            onTheme={choose}
            hints={viewMenuHints}
          />
        }
        reviewActions={
          <ReviewActions
            refreshing={interactive.refreshing}
            onRefresh={() => void interactive.refresh()}
            {...(keyHint("hunk.app.refresh")
              ? { refreshKeyHint: keyHint("hunk.app.refresh") }
              : {})}
            onCopyLink={copyLink}
            sessionEnded={sessionEnded}
          />
        }
        onOpenCommands={tools.openPalette}
        {...(commandsHint ? { commandsHint } : {})}
        panelOpen={panelOpen}
        {...(panelHint ? { panelHint } : {})}
        onTogglePanel={togglePanel}
      />
      {sessionEnded ? (
        <p className="session-ended-banner" role="status" data-testid="session-ended">
          {/* The sentence marks its commands with backticks; odd segments are those commands. */}
          {REVIEW_SESSION_ENDED_MESSAGE.split("`").map((part, index) =>
            index % 2 === 1 ? <code key={index}>{part}</code> : part,
          )}
        </p>
      ) : null}
      <SessionEndedContext.Provider value={sessionEnded}>
        <PreviewContext.Provider value={previews}>
          <div className="review-main" ref={mainRef} data-overlay={panes.overlay}>
            {sidebarOpen ? (
              <nav className="pane-landmark" aria-label="Files sidebar">
                {panes.narrow ? null : (
                  <ReturnFocusOnUnmount
                    within=".sidebar, .sidebar-resizer"
                    toId={SIDEBAR_TOGGLE_ID}
                  />
                )}
                <div
                  id={PANE_ELEMENT_IDS.sidebar}
                  className="sidebar"
                  {...(panes.narrow ? { tabIndex: -1 } : {})}
                >
                  <div className="sidebar-header">
                    <span className="sidebar-title">Files</span>
                    <span className="sidebar-count">{formatCount(sidebarEntries.length)}</span>
                    <div
                      className="segmented icon-segmented sidebar-mode"
                      role="radiogroup"
                      aria-label="Sidebar mode"
                      onKeyDown={onSidebarModeKeyDown}
                    >
                      {SIDEBAR_MODES.map(({ mode, label, title, icon, command }) => {
                        const hint = pageHint(command);
                        return (
                          <button
                            key={mode}
                            type="button"
                            role="radio"
                            aria-checked={preferences.sidebarMode === mode}
                            aria-label={label}
                            tabIndex={preferences.sidebarMode === mode ? 0 : -1}
                            data-mode={mode}
                            title={hint ? `${title} (${hint})` : title}
                            onClick={() => updatePreferences({ sidebarMode: mode })}
                          >
                            <Icon name={icon} size={14} />
                          </button>
                        );
                      })}
                    </div>
                  </div>
                  <FileSidebar
                    entries={sidebarEntries}
                    noteCounts={noteCounts}
                    selectedKey={review.selection.fileKey}
                    mode={preferences.sidebarMode}
                    onSelectFile={tools.jumpToFile}
                    viewedStatuses={viewed.statuses}
                    onToggleViewed={viewedControls.toggle}
                  />
                </div>
                {panes.narrow ? null : (
                  <div
                    className="sidebar-resizer"
                    role="separator"
                    aria-orientation="vertical"
                    aria-label="Resize files sidebar"
                    aria-valuenow={preferences.sidebarWidth}
                    aria-valuemin={SIDEBAR_MIN_WIDTH}
                    aria-valuemax={SIDEBAR_MAX_WIDTH}
                    aria-controls={PANE_ELEMENT_IDS.sidebar}
                    tabIndex={0}
                    data-testid="sidebar-resizer"
                    onPointerDown={startResize}
                    onKeyDown={onSidebarResizeKeyDown}
                  />
                )}
              </nav>
            ) : null}
            {/* The code under an open pane cannot be used, by pointer or keyboard, until it closes. */}
            <main id={REVIEW_MAIN_ID} className="review-column" inert={panes.overlay !== undefined}>
              {find.bar}
              {shownPresentation?.review ? <ReviewInfo review={shownPresentation.review} /> : null}
              <SummaryStrip
                overview={overviewReady ? overview : undefined}
                {...(filter
                  ? {
                      filter: {
                        text: filter,
                        shown: visibleSlots.length,
                        total: mirror.slots.length,
                      },
                    }
                  : {})}
                onOpenOverview={() => openPanel("overview")}
                {...(pageHint("hunk.web.showOverview")
                  ? { overviewHint: pageHint("hunk.web.showOverview") }
                  : {})}
              />
              <div className="review-column-body">
                <ReviewStream
                  slots={streamSlots}
                  review={review}
                  layout={layout}
                  wrapLines={preferences.wrapLines}
                  showLineNumbers={preferences.showLineNumbers}
                  syntaxTheme={theme?.syntaxTheme ?? "github-dark-default"}
                  appearance={theme?.appearance ?? "dark"}
                  onToggleGap={toggleGap}
                  onCollapseGaps={collapseGaps}
                  onSelectHunk={selectHunk}
                  focusedNoteId={focusedNoteId}
                  onViewportAnchor={anchorToViewport}
                  controller={streamController}
                  columnWidth={columnWidth}
                  generation={mirror.address?.generation}
                  sidecarNotes={sidecarNotes}
                  highlights={find.highlights}
                  {...(streamRevealPoint ? { revealPoint: streamRevealPoint } : {})}
                  composers={composers}
                  interaction={interactive.interaction}
                  onViewportFiles={find.onViewportFiles}
                  loading={mirror.status === "loading"}
                  viewedStatuses={viewed.statuses}
                  collapsedFiles={viewed.collapsed}
                  viewed={viewedControls}
                  {...(pageHint("hunk.web.toggleViewed")
                    ? { viewedKeyHint: pageHint("hunk.web.toggleViewed") }
                    : {})}
                  {...(streamEmptyMessage ? { emptyMessage: streamEmptyMessage } : {})}
                />
                {showMinimap ? (
                  <Minimap
                    slots={streamSlots}
                    files={minimapFiles}
                    layout={layout}
                    noteHunks={minimapNotes}
                    highlightHunks={minimapHighlights}
                    viewed={minimapViewed}
                    {...(minimapSelected ? { selected: minimapSelected } : {})}
                    controller={streamController}
                    themeKey={theme?.id}
                  />
                ) : null}
              </div>
            </main>
            {panes.overlay ? (
              <div
                className="pane-scrim"
                data-testid="pane-scrim"
                onClick={() => panes.close("opener")}
              />
            ) : null}
            {panelOpen && panelTools.length > 0 ? (
              <SidePanel
                tools={panelTools}
                tab={panelTab}
                width={panel.width}
                onTab={(tab) => updatePanel({ tab })}
                onWidth={(width, commit) => updatePanel({ width }, commit)}
                onClose={closePanel}
                overlaid={panes.narrow}
                {...(panelHint ? { closeHint: panelHint } : {})}
              />
            ) : null}
          </div>
        </PreviewContext.Provider>
      </SessionEndedContext.Provider>
      <ReviewBar
        progress={viewed.progress}
        {...(nextUnviewed
          ? {
              next: {
                path: nextUnviewed.path,
                onOpen: () => openNextUnviewed(nextUnviewed.key),
              },
            }
          : {})}
        hints={barHints}
        onOpenShortcuts={() => tools.toggleHelp()}
        {...(firstChordHint("hunk.app.toggleHelp")
          ? { shortcutsHint: firstChordHint("hunk.app.toggleHelp") }
          : {})}
        noteCount={noteTotal}
        onOpenNotes={() => panelHandlers["hunk.web.showNotes"]?.()}
        {...(pageHint("hunk.web.showNotes") ? { notesHint: pageHint("hunk.web.showNotes") } : {})}
        onCopyNotes={copyNotes}
        agentNotesHidden={!review.showAgentNotes}
      />
      <ToastRegion toasts={session.toasts} />
      <AnnouncementRegion announcer={session.announcer} />
      {tools.overlay}
    </div>
  );
}

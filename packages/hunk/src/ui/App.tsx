import type {
  BoxRenderable,
  MouseEvent as TuiMouseEvent,
  ScrollBoxRenderable,
} from "@opentui/core";
import { MouseButton } from "@opentui/core";
import { useRenderer, useTerminalDimensions } from "@opentui/react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { claimJobControlInterrupt } from "../core/process/jobControl";
import type { PersistedViewPreferences } from "../core/run/config";
import { STATUS_COMMAND_NAMES } from "../core/run/statusCommandCatalog";
import { HISTORY_COMMAND_NAMES } from "../core/run/historyCommandCatalog";
import { DOCUMENT_COMMAND_NAMES } from "../core/run/documentCommandCatalog";
import {
  WEB_LOCAL_COMMAND_NAMES,
  WEB_LOCAL_FIXED_COMMAND_NAMES,
} from "../core/run/webLocalCommandCatalog";
import type {
  ExtensionCanonicalResolvedLayout,
  ExtensionReviewReloadResult,
} from "../extension-api/types";
import { experimentalFeatureEnabled, resolveExperimentalDiffFiles } from "../core/run/experimental";
import { DEFAULT_FILE_GAP, DEFAULT_HUNK_GAP } from "../core/run/reviewGap";
import { DEFAULT_TAB_WIDTH } from "../core/run/tabWidth";
import { extractHunk } from "../core/patch/hunk";
import { isVcsReviewInput } from "../core/vcs";
import type { AppBootstrap } from "../core/bootstrap";
import { REVIEW_EMPTY_MESSAGE, REVIEW_FILTER_NO_MATCH_MESSAGE } from "../core/review/emptyState";
import { reviewNoteDiffExcerpt } from "../core/review/noteExcerpt";
import { selectReviewerNoteThreads } from "../core/review/noteList";
import { formatReviewNotesMarkdown } from "../core/review/notesMarkdown";
import {
  selectActiveEditableReviewNoteId,
  selectActiveRemovableReviewNote,
  selectActiveReplyableReviewNoteId,
  selectActiveStoredReviewNote,
} from "../core/review/selectors";
import type { CliInput, CursorLine, LayoutMode } from "../core/run/commandInputs";
import { sanitizeTerminalLine } from "../lib/terminalText";
import { resolveExtensionKeyboardModes, resolveExtensionSessionOptions } from "../extensions/apply";
import { projectExtensionReviewNotes } from "../extensions/reviewSnapshot";
import type { ExtensionNotifyType, ExtensionLoadResult } from "../extensions/types";
import type { ReviewProducer } from "../app/review/producer";
import { buildReviewPresentationDefaults, buildReviewSharedState } from "../app/review/sharedState";
import type { HunkSessionBrokerClient } from "../session/broker/brokerClient";
import type { ReviewRefreshResult } from "../session/reviewProtocol";
import { reviewErrorMessage } from "../session/reviewErrorCatalog";
import type { ReloadedSessionResult, ReloadSessionOptions } from "../session/types";
// Keep every dialog synchronous: a first-use lazy import suspends, and React then holds the
// loaded dialog back for its 300 ms Suspense fallback/retry throttle.
import { AGENT_SKILL_PROMPT, AgentSkillDialog } from "./components/chrome/AgentSkillDialog";
import { FeedbackDialog } from "./components/chrome/FeedbackDialog";
import { HelpDialog } from "./components/chrome/HelpDialog";
import { ThemeSelectorDialog } from "./components/chrome/ThemeSelectorDialog";
import { MenuDropdown } from "./components/chrome/MenuDropdown";
import { MenuBar } from "./components/chrome/MenuBar";
import { responsiveActiveMenuSpec, responsiveMenuSpecs } from "./components/chrome/menu";
import { ConfirmDialog, confirmDialogHeight } from "./components/chrome/ConfirmDialog";
import { ExtensionDialog } from "./components/chrome/ExtensionDialog";
import { ViewPreferenceQuitDialog } from "./components/chrome/ViewPreferenceQuitDialog";
import { ExtensionToast } from "./components/chrome/ExtensionToast";
import { DiffPane, type ReviewSelectionActionsHandle } from "./components/panes/DiffPane";
import { ExtensionPaneHost } from "./components/panes/ExtensionPane";
import { PaneDivider } from "./components/panes/PaneDivider";
import {
  findMaxLineNumber,
  maxFileCodeLineWidth,
  resolveCodeViewportWidth,
} from "./diff/codeColumns";
import { useAppKeyboardShortcuts } from "./hooks/useAppKeyboardShortcuts";
import { useIntermediateRenderAfterMount } from "./hooks/useIntermediateRenderAfterMount";
import { useCurrentReviewRefreshController } from "./hooks/useCurrentReviewRefreshController";
import { useExtensionCommandRunner } from "./hooks/useExtensionCommandRunner";
import { useExtensionDialogController } from "./hooks/useExtensionDialogController";
import { useExtensionEventContextProvider } from "./hooks/useExtensionEventContextProvider";
import { useExtensionNotifications } from "./hooks/useExtensionNotifications";
import { useExtensionPaneController } from "./hooks/useExtensionPaneController";
import { useExtensionPresentationScope } from "./hooks/useExtensionPresentationScope";
import { useExtensionReviewEvents } from "./hooks/useExtensionReviewEvents";
import {
  useExtensionRuntimeBindings,
  useExtensionRuntimeBridge,
} from "./hooks/useExtensionRuntimeBridge";
import { useExtensionTrustController } from "./hooks/useExtensionTrustController";
import {
  useExtensionWorkspaceControls,
  type WorkspaceFileWriter,
  type WorkspaceWriteRunner,
} from "./hooks/useExtensionWorkspaceControls";
import { useHunkSessionBridge } from "./hooks/useHunkSessionBridge";
import { openSessionReview, type ReviewUrlOpener } from "../app/session/openReview";
import { useMenuController } from "./hooks/useMenuController";
import { usePaneSlideAnimation } from "./hooks/usePaneSlideAnimation";
import { useThemeSelectorController } from "./hooks/useThemeSelectorController";
import {
  useFeedbackFormController,
  type SendFeedbackImpl,
} from "./hooks/useFeedbackFormController";
import { useTimedNotice } from "./hooks/useTimedNotice";
import { useUserNoteComposer } from "./hooks/useUserNoteComposer";
import { useTerminalReview, type AgentNoteGeometrySnapshot } from "./hooks/useTerminalReview";
import { useViewPreferenceQuitController } from "./hooks/useViewPreferenceQuitController";
import type { WatchedInputRuntime } from "./hooks/useWatchedInput";
import { agentNoteMarkupWidth } from "./lib/agentNoteGeometry";
import {
  buildAppCommands,
  builtinCommandKeyDefaults,
  builtinCommandMatchProbes,
  findAppCommandById,
  observeAppCommandDispatch,
} from "./lib/appCommands";
import { buildAppMenus } from "./lib/appMenus";
import { buildExtensionAppCommands, extensionCommandKeyDefaults } from "./lib/extensionCommands";
import { createExtensionReviewReloadControls } from "./lib/extensionReviewReload";
import {
  buildSessionCommands,
  buildSessionFileViews,
  buildSessionLineHighlighters,
  isBundledExtensionId,
} from "./lib/sessionRegistrations";
import type { CurrentLineAlignment } from "./lib/hunkScroll";
import { EMPTY_LINE_CURSORS } from "./lib/lineCursors";
import { EMPTY_REVIEW_VERTICAL_STOPS } from "./lib/reviewVerticalStops";
import { useFilePresentationController } from "./fileViews/useFilePresentationController";
import { useFilePresentationRendering } from "./fileViews/useFilePresentationRendering";
import { mergeLineHighlightMaps } from "./highlights/merge";
import { useLineHighlights } from "./highlights/useLineHighlights";
import { useLineHighlightsController } from "./highlights/useLineHighlightsController";
import { useKeyboardModeController } from "./keyboardModes/useKeyboardModeController";
import { createExtensionPaneKeybindings, resolveCommandKeys } from "./lib/keymap";
import {
  EXTENSION_PANE_DIVIDER_SIZE,
  MIN_EXTENSION_REVIEW_HEIGHT,
  type PlannedPane,
} from "./lib/extensionPanes";
import { HUNK_FILES_PANE_KEY } from "../extensions/extensionIds";
import { maxFileHeaderStatsWidth } from "./lib/fileHeader";
import { setMouseCapture } from "./lib/mouseCapture";
import type { ReviewResumeBinding } from "../app/session/programResumeSession";
import { openSelectedFileInEditor } from "./lib/openInEditor";
import { resolveResponsiveLayout, resolveResponsiveViewport } from "./lib/responsive";
import type { WorkspaceRefreshRequest } from "./currentReviewRefresh";
import { useActivePaneController } from "./hooks/useActivePaneController";
import { ThemeController } from "./theme/controller";
import {
  createExtensionPromptControls,
  createExtensionStatusLineControls,
  isExtensionStatusItemId,
} from "./statusLine/extensionControls";
import { StatusLine, statusLineHasContent } from "./statusLine/StatusLine";
import type { StatusItem, StatusLineSnapshot } from "./statusLine/types";
import { useStatusLine } from "./statusLine/useStatusLine";

/**
 * Who owns review keys: the file stream, the host filter prompt on the status line, or the
 * inline note draft. The filter member is derived from the status-line prompt rather than
 * stored, so focus and the visible input can never disagree.
 */
type FocusArea = "files" | "filter" | "note";
type StoredFocusArea = Exclude<FocusArea, "filter">;

const FAST_CODE_HORIZONTAL_SCROLL_COLUMNS = 8;

/** Clamp a value into an inclusive range. */
function clamp(value: number, min: number, max: number) {
  return Math.min(Math.max(value, min), max);
}

/** Orchestrate global app state, layout, navigation, and pane coordination. */
export function App({
  bootstrap,
  canReloadExtensions = true,
  hostClient,
  noticeText,
  onQuit = () => process.exit(0),
  onFirstFrameReady,
  onViewPreferencesChange,
  onRegisterWorkspaceRefreshRequest,
  onReloadSession,
  onRefreshReview,
  onRequestExtensionReviewReload,
  onWorkspaceWriteCompleted,
  reviewProducer,
  resume,
  runWorkspaceWrite,
  themeController,
  initialFilePath,
  returnToSurface = process.env.HUNK_RETURN_TO_HISTORY === "1" ? "history" : undefined,
  watchRuntime,
  workspaceFileWriter,
  sendFeedback,
  openReviewUrl,
}: {
  bootstrap: AppBootstrap;
  /** Whether this surface may replace the session-owned extension registry. */
  canReloadExtensions?: boolean;
  hostClient?: HunkSessionBrokerClient;
  noticeText?: string | null;
  onQuit?: () => void;
  /** Report once OpenTUI has committed the review's first requested frame. */
  onFirstFrameReady?: () => void;
  /** Publish the complete live preference snapshot to a routed session owner. */
  onViewPreferencesChange?: (preferences: PersistedViewPreferences) => void;
  /** Register the mounted review descriptor AppHost should reconcile after a completed write. */
  onRegisterWorkspaceRefreshRequest: (request: WorkspaceRefreshRequest) => () => void;
  onReloadSession: (
    nextInput: CliInput,
    options?: ReloadSessionOptions,
  ) => Promise<ReloadedSessionResult>;
  /** Reload the current input for a browser's refresh, coalesced by the reload coordinator. */
  onRefreshReview?: () => Promise<ReviewRefreshResult>;
  /** Queue a coalesced reload against the review current when host execution begins. */
  onRequestExtensionReviewReload: (
    reviewGeneration: AppBootstrap,
  ) => Promise<ExtensionReviewReloadResult>;
  /** Reconcile the currently mounted review after a consented filesystem write succeeds. */
  onWorkspaceWriteCompleted: () => void;
  /** The producer publishing this review's generations, when the host mounted one. */
  reviewProducer?: ReviewProducer;
  /** Resume bookkeeping for a session a terminal can restart; restores and reports review state. */
  resume?: ReviewResumeBinding;
  /** Start and track one irreversible write, or refuse it once graceful shutdown begins. */
  runWorkspaceWrite: WorkspaceWriteRunner;
  /** Session-owned committed theme state shared across routed surfaces. */
  themeController?: ThemeController;
  /** Present quit as returning to the owning status or history surface. */
  returnToSurface?: "history" | "status";
  /** Reveal a launch-selected path within the full comparison, only on first mount. */
  initialFilePath?: string;
  watchRuntime?: WatchedInputRuntime;
  workspaceFileWriter?: WorkspaceFileWriter;
  /** Send a confirmed feedback submission. Tests inject one; the default loads the real sender. */
  sendFeedback?: SendFeedbackImpl;
  /** Open a review URL in a browser. Tests inject a recorder; the default launches one. */
  openReviewUrl?: ReviewUrlOpener;
}) {
  const SIDEBAR_MIN_WIDTH = 22;
  const DIFF_MIN_WIDTH = 48;
  const BODY_PADDING = 2;

  const pagerMode = Boolean(bootstrap.input.options.pager);
  const tabWidth = bootstrap.initialTabWidth ?? DEFAULT_TAB_WIDTH;
  const fileGap = bootstrap.initialFileGap ?? DEFAULT_FILE_GAP;
  const hunkGap = bootstrap.initialHunkGap ?? DEFAULT_HUNK_GAP;
  const stmlEnabled = experimentalFeatureEnabled(bootstrap.input.options, "stml");
  const reviewFiles = useMemo(
    () => resolveExperimentalDiffFiles(bootstrap.changeset.files, bootstrap.input.options),
    [bootstrap.changeset.files, bootstrap.input.options.experimental],
  );
  const extensions = bootstrap.extensions as ExtensionLoadResult | undefined;
  // App computes layout geometry below this hook call, so the controller reads
  // the current values through a ref instead of a render-time parameter.
  const noteGeometryRef = useRef<AgentNoteGeometrySnapshot | null>(null);
  const [cursorLine, setCursorLine] = useState<CursorLine>(bootstrap.initialCursorLine ?? "row");
  const [lineCursors, setLineCursors] = useState(EMPTY_LINE_CURSORS);
  const [reviewVerticalStops, setReviewVerticalStops] = useState(EMPTY_REVIEW_VERTICAL_STOPS);
  const getReviewGeneration = useCallback(
    () => reviewProducer?.getPositionedReviewState()?.generation ?? null,
    [reviewProducer],
  );
  const presentationScope = useExtensionPresentationScope({
    extensions,
    files: reviewFiles,
    getGeneration: getReviewGeneration,
  });
  const review = useTerminalReview({
    files: reviewFiles,
    initialShowAgentNotes: bootstrap.initialShowAgentNotes ?? false,
    lineCursors: cursorLine === "off" ? EMPTY_LINE_CURSORS : lineCursors,
    revealableLineCursors: lineCursors,
    reviewVerticalStops,
    noteGeometry: noteGeometryRef,
    presentationScope: presentationScope.scope,
    reviewProducer,
    sourceLabel: bootstrap.changeset.sourceLabel,
    stmlEnabled,
  });
  const initialNavigationApplied = useRef(false);
  useEffect(() => {
    if (initialNavigationApplied.current) return;
    initialNavigationApplied.current = true;
    const file = reviewFiles.find((file) => file.path === initialFilePath);
    if (file) review.selectFile(file.id, { alignFileHeaderTop: true });
  }, [initialFilePath, reviewFiles, review.selectFile]);
  // A session a terminal resumed gets its saved selection and notes back in the first review that
  // mounts. Every mounted review then reports its state, so the next restart restores it too. The
  // restore runs before the subscription, so the saved state is never replaced by an empty one.
  useEffect(() => {
    if (!resume) return;
    const host = review.host;
    const restored = resume.takeRestoredReview();
    if (restored) host.restoreResumeState(restored);
    const report = () => resume.recordReview(() => host.captureResumeState());
    report();
    return host.store.subscribe(report);
  }, [resume, review.host]);
  // The producer plans brokered actions against the store this controller owns, so a
  // remote action and a key press reach the same state through the same intent path.
  // The reload coordinator detaches the previous store while committing a reload; this child layout
  // effect installs the matching store before parent lifecycle handlers can use it.
  // The producer serves this review's shared state to browsers from the same host; the
  // presentation defaults are resolved lazily, once per bootstrap, on the first state read.
  useLayoutEffect(() => {
    let presentation: ReturnType<typeof buildReviewPresentationDefaults> | undefined;
    const host = review.host;
    reviewProducer?.attachStore(review.store, {
      getSharedStateRevision: () => host.getSharedStateRevision(),
      recordAgentReveal: (target) => host.recordAgentReveal(target),
      build: (generation) =>
        buildReviewSharedState(host, {
          generation,
          presentation: (presentation ??= buildReviewPresentationDefaults(bootstrap)),
        }),
    });
  }, [bootstrap, review.host, review.store, reviewProducer]);
  // Note-layer visibility is shared review state, so it lives in the review store
  // alongside the notes it governs rather than in local app state.
  const showAgentNotes = review.showAgentNotes;
  const renderer = useRenderer();
  const terminal = useTerminalDimensions();
  const diffScrollRef = useRef<ScrollBoxRenderable | null>(null);
  const paneResizeCaptureRef = useRef<BoxRenderable | null>(null);
  const wrapToggleScrollTopRef = useRef<number | null>(null);
  const layoutToggleScrollTopRef = useRef<number | null>(null);
  const cancelCopySelectionRef = useRef<(() => void) | null>(null);
  const selectionActionsRef = useRef<ReviewSelectionActionsHandle | null>(null);
  // The menu controller is built after the command table, so the toggle command reaches it here.
  const toggleMenuCommandRef = useRef<() => void>(() => {});
  // A VTE terminal sends its Ctrl-Shift-C copy shortcut as Ctrl-C, so copy a held selection
  // instead of ending the session and its notes. Clearing it leaves the next Ctrl-C to quit.
  useEffect(
    () =>
      claimJobControlInterrupt(renderer, () => {
        const selection = selectionActionsRef.current;
        if (!selection?.copy()) return false;
        selection.clear();
        return true;
      }),
    [renderer],
  );
  const [layoutToggleRequestId, setLayoutToggleRequestId] = useState(0);
  const [scrollEdgeRequest, setScrollEdgeRequest] = useState<{
    id: number;
    edge: "top" | "bottom";
  }>({ id: 0, edge: "top" });
  const { text: transientNoticeText, show: showTransientNotice } = useTimedNotice(3_000);

  // The terminal's "Open in browser" command and `hunk session open` share one opener; both
  // need the daemon registration, so a session without a broker client offers neither.
  const openReview = useMemo(
    () =>
      hostClient
        ? ({ open }: { open: boolean }) =>
            openSessionReview(hostClient.getRegistration().sessionId, {
              open,
              openUrl: openReviewUrl,
            })
        : undefined,
    [hostClient, openReviewUrl],
  );
  const openInBrowser = useMemo(
    () =>
      openReview
        ? () => {
            void openReview({ open: true }).then((result) =>
              showTransientNotice(
                result.opened
                  ? "Opened the review in your browser"
                  : (result.failure ?? "Could not open a browser"),
              ),
            );
          }
        : undefined,
    [openReview, showTransientNotice],
  );
  const [layoutMode, setLayoutMode] = useState<LayoutMode>(bootstrap.initialMode);
  const [showLineNumbers, setShowLineNumbers] = useState(bootstrap.initialShowLineNumbers ?? true);
  const [wrapLines, setWrapLines] = useState(bootstrap.initialWrapLines ?? false);
  const [copyDecorations, setCopyDecorations] = useState(bootstrap.initialCopyDecorations ?? false);
  const [codeHorizontalOffset, setCodeHorizontalOffset] = useState(0);
  const [lineCursorAlignmentRequest, setLineCursorAlignmentRequest] = useState<{
    id: number;
    alignment: CurrentLineAlignment;
  }>({ id: 0, alignment: "center" });
  const [showHunkHeaders, setShowHunkHeaders] = useState(bootstrap.initialShowHunkHeaders ?? true);
  const [showMenuBar, setShowMenuBar] = useState(bootstrap.initialShowMenuBar ?? true);
  const [showHelp, setShowHelp] = useState(false);
  const [showAgentSkill, setShowAgentSkill] = useState(false);
  const feedbackEnabled = bootstrap.feedbackEnabled ?? true;
  const feedback = useFeedbackFormController({ enabled: feedbackEnabled, sendFeedback });
  const [reviewQuitConfirmOpen, setReviewQuitConfirmOpen] = useState(false);
  const [storedFocusArea, setFocusArea] = useState<StoredFocusArea>("files");
  // Bumped when printable input is held for a draft editor that has not mounted
  // yet, so the flush retries after every commit that could have mounted it.
  const [draftInputRevision, setDraftInputRevision] = useState(0);
  const { text: sessionNoticeText, show: showSessionNotice } = useTimedNotice(4_000);
  // Keep an incompatible-daemon notice until the broker reconnects; timed notices must not clear it.
  const [daemonNoticeText, setDaemonNoticeText] = useState<string | null>(null);
  const { store: statusLineStore, snapshot: statusLineState } = useStatusLine({
    reviewGeneration: bootstrap,
  });
  // The host filter's own prompt, so focus changes can submit it and a repeat request is a no-op.
  // Set synchronously with the store, so a render always sees both or neither.
  const filterPromptIdRef = useRef<number | null>(null);
  const filterPromptOpen =
    statusLineState.prompt !== null && statusLineState.prompt.id === filterPromptIdRef.current;
  const focusArea: FocusArea = filterPromptOpen ? "filter" : storedFocusArea;
  const pendingTrustRepoRoot = extensions?.pendingTrustRepoRoot;
  const extensionToast = useExtensionNotifications(extensions?.notifications);
  const [ownedThemeController] = useState(
    () =>
      new ThemeController({
        initialTheme: bootstrap.initialTheme,
        initialThemeMode: bootstrap.initialThemeMode ?? renderer.themeMode,
        customThemes: bootstrap.customThemes,
      }),
  );
  const activeThemeController = themeController ?? ownedThemeController;

  const {
    activeTheme,
    adjacentThemes,
    baseTheme,
    themeId,
    themeSelectorItems,
    themeSelectorOpen,
    themeSelectorSelectedIndex,
    acceptThemeSelector,
    acceptThemeSelectorItem,
    closeThemeSelector,
    moveThemeSelector,
    openThemeSelector,
    previewThemeSelectorItem,
  } = useThemeSelectorController({
    onTransientNotice: showTransientNotice,
    themeController: activeThemeController,
    transparentBackground: bootstrap.input.options.transparentBackground ?? false,
  });
  const currentViewPreferences = useMemo<PersistedViewPreferences>(
    () => ({
      mode: layoutMode,
      theme: themeId,
      showLineNumbers,
      wrapLines,
      showHunkHeaders,
      showMenuBar,
      showAgentNotes,
      copyDecorations,
      cursorLine,
    }),
    [
      copyDecorations,
      cursorLine,
      layoutMode,
      showAgentNotes,
      showHunkHeaders,
      showLineNumbers,
      showMenuBar,
      themeId,
      wrapLines,
    ],
  );
  const currentViewPreferencesRef = useRef(currentViewPreferences);
  currentViewPreferencesRef.current = currentViewPreferences;
  const publishViewPreferenceChanges = useCallback(
    (changes: Partial<PersistedViewPreferences>) => {
      const preferences = { ...currentViewPreferencesRef.current, ...changes };
      currentViewPreferencesRef.current = preferences;
      onViewPreferencesChange?.(preferences);
    },
    [onViewPreferencesChange],
  );
  useLayoutEffect(() => {
    currentViewPreferencesRef.current = currentViewPreferences;
    onViewPreferencesChange?.(currentViewPreferences);
  }, [currentViewPreferences, onViewPreferencesChange]);
  const filteredFiles = review.visibleFiles;
  const semanticFileIdentities = useMemo(
    () =>
      filteredFiles.map(
        (file) => review.semanticFileIdentityByFileId.get(file.id) ?? `runtime:${file.id}`,
      ),
    [filteredFiles, review.semanticFileIdentityByFileId],
  );
  const selectedFile = review.selectedFile;
  const selectedHunkIndex = review.selectedHunkIndex;
  const selectedFileId = selectedFile?.id ?? null;
  /** The review stream's current line, or null when line-level navigation is off. */
  const activeLineCursor = useMemo(
    () => (cursorLine === "off" ? null : review.lineCursor),
    [cursorLine, review.lineCursor],
  );
  // Bundled file views compose ahead of the user registry's, so Hunk's own image preview is
  // offered under `--no-extensions` too.
  const sessionFileViews = useMemo(() => buildSessionFileViews(extensions?.registry), [extensions]);
  const sessionKeyboardModes = useMemo(
    () => (extensions ? resolveExtensionKeyboardModes(extensions.registry).modes : []),
    [extensions],
  );
  // Bundled highlighters and commands compose ahead of the user registry's, so
  // Hunk's own search marks and keys are present under `--no-extensions` too.
  const sessionLineHighlighters = useMemo(
    () => buildSessionLineHighlighters(extensions?.registry),
    [extensions],
  );
  const extensionSessionOptions = useMemo(
    () =>
      extensions
        ? resolveExtensionSessionOptions(extensions.registry)
        : { transientViewPreferences: false },
    [extensions],
  );
  const getActiveExtensionLineCursor = useCallback(
    () => (cursorLine === "off" ? null : review.getLineCursor()),
    [cursorLine, review.getLineCursor],
  );
  const resolvedLayoutRef = useRef<ExtensionCanonicalResolvedLayout>("unified");
  const getResolvedLayout = useCallback(() => resolvedLayoutRef.current, []);
  const extensionRuntime = useExtensionRuntimeBridge({
    extensions,
    files: filteredFiles,
    getActiveLineCursor: getActiveExtensionLineCursor,
    getSelection: review.getSelection,
    getLayout: getResolvedLayout,
    reviewGeneration: bootstrap,
    reviewProducer,
    createPresentationControls: presentationScope.createControls,
  });
  const {
    commandControls: extensionCommandControls,
    createNavigation: createExtensionNavigation,
    createReviewCapabilityLease,
    createPresentationControls: createExtensionPresentationControls,
    createReviewControls: createExtensionReviewControls,
    getCommittedFileViews: getExtensionFileViews,
    getRenderFileViews: getRenderExtensionFileViews,
    getRenderSelection: getRenderExtensionSelection,
    getSelectedFileId,
    getSelection: getExtensionSelection,
  } = extensionRuntime;
  const jumpToFile = useCallback(
    (fileId: string, options?: { alignFileHeaderTop?: boolean }) => {
      review.selectVisibleFile(fileId, { alignFileHeaderTop: options?.alignFileHeaderTop });
    },
    [review.selectVisibleFile],
  );

  const openAgentNotes = useCallback(() => {
    publishViewPreferenceChanges({ showAgentNotes: true });
    review.setShowAgentNotes(true);
  }, [publishViewPreferenceChanges, review.setShowAgentNotes]);

  /** Close the modal keyboard help overlay. */
  const closeHelp = useCallback(() => {
    setShowHelp(false);
  }, []);
  const viewPreferenceQuit = useViewPreferenceQuitController({
    currentPreferences: currentViewPreferences,
    initialPreferences: {
      ...currentViewPreferences,
      theme: activeThemeController.initialThemeId,
    },
    configPath: bootstrap.viewPreferencesConfigPath,
    pagerMode,
    promptSaveViewPreferences:
      bootstrap.input.options.promptSaveViewPreferences !== false && !returnToSurface,
    transientViewPreferences: extensionSessionOptions.transientViewPreferences,
    onQuit,
    showNotice: showSessionNotice,
    showError: showSessionNotice,
    closeHelp,
    homeDirectory: process.env.HOME,
  });
  const {
    saveConfigPromptOpen,
    requestQuit: requestViewPreferenceQuit,
    saveViewPreferencesAndQuit,
    discardViewPreferencesAndQuit,
    neverAskToSaveViewPreferencesAndQuit,
    closeSaveConfigPrompt,
  } = viewPreferenceQuit;
  /** Human notes, live comments, and open drafts exist only in memory and vanish on quit. */
  const hasReviewWorkToLose = review.storedNoteCount > 0 || review.draftNote !== null;

  /** Ask before quitting when in-memory review work would be lost, then continue the quit flow. */
  const requestQuit = useCallback(() => {
    if (hasReviewWorkToLose) {
      closeHelp();
      setReviewQuitConfirmOpen(true);
      return;
    }

    requestViewPreferenceQuit();
  }, [closeHelp, hasReviewWorkToLose, requestViewPreferenceQuit]);

  /** Discard in-memory review work and continue into the view-preference quit flow. */
  const confirmReviewQuit = useCallback(() => {
    setReviewQuitConfirmOpen(false);
    requestViewPreferenceQuit();
  }, [requestViewPreferenceQuit]);

  /** Keep the current review open after an accidental quit shortcut. */
  const cancelReviewQuit = useCallback(() => {
    setReviewQuitConfirmOpen(false);
  }, []);
  const notifyExtensionMode = useCallback(
    (message: string, type?: ExtensionNotifyType) => extensions?.context.notify(message, type),
    [extensions],
  );
  const { epochs: lineHighlightEpochs, createControls: createLineHighlightControls } =
    useLineHighlightsController({
      files: reviewFiles,
      highlighters: sessionLineHighlighters,
      showNotice: showSessionNotice,
    });
  const {
    activeModeTitle: keyboardModeTitle,
    createControls: createKeyboardModeControls,
    exitMode: exitKeyboardMode,
    isModeActive: isKeyboardModeActive,
    modeStatusHint: keyboardModeHint,
    sendModeKey: sendKeyboardModeKey,
  } = useKeyboardModeController({
    commands: extensionCommandControls,
    createHighlightControls: createLineHighlightControls,
    createStatusLineControls: (extensionId) =>
      createExtensionStatusLineControls(statusLineStore, extensionId),
    cwd: extensions?.context.cwd ?? process.cwd(),
    modes: sessionKeyboardModes,
    notify: notifyExtensionMode,
    registry: extensions?.registry,
    showNotice: showSessionNotice,
  });

  const {
    applyBulkTarget: applyFilePresentationToAllMatching,
    availableSelections: availableFileViewSelectionState,
    epochs: fileViewEpochs,
    bulkTarget: selectedFileViewBulkTarget,
    createControls: createFileViewControls,
    menuEntries: selectedFileViewEntries,
    isModeActive: isFileViewModeActive,
    modeStatusHint: fileViewModeHint,
    exitMode: exitFileViewMode,
    sendModeKey: sendFileViewModeKey,
  } = useFilePresentationController({
    files: reviewFiles,
    visibleFiles: filteredFiles,
    selectedFile,
    draftFileId: review.draftNote?.fileId ?? null,
    views: sessionFileViews,
    getVisibleFileViews: getExtensionFileViews,
    getSelectedFileId,
    getExtensionSelection,
    showNotice: showSessionNotice,
    cwd: extensions?.context.cwd ?? process.cwd(),
    notify: notifyExtensionMode,
    reviewGeneration: bootstrap,
  });

  const bodyPadding = pagerMode ? 0 : BODY_PADDING;
  const bodyWidth = Math.max(0, terminal.width - bodyPadding);
  const responsiveShowsSidebar = resolveResponsiveViewport(terminal.width) !== "tight";
  const canForceShowSidebar =
    bodyWidth >= SIDEBAR_MIN_WIDTH + EXTENSION_PANE_DIVIDER_SIZE + DIFF_MIN_WIDTH;
  // Derive host contributions from current state so filters and notices cannot go stale.
  const statusNoticeText =
    sessionNoticeText ?? transientNoticeText ?? noticeText ?? fileViewModeHint ?? null;
  const statusLineSnapshot = useMemo<StatusLineSnapshot>(() => {
    const hostItems: StatusItem[] = [];
    if (review.filter.length > 0) {
      hostItems.push({
        id: "host:filter",
        spans: [{ text: `filter=${review.filter}`, tone: "muted" }],
        priority: 1,
      });
    }
    if (statusNoticeText) {
      hostItems.push({ id: "host:notice", spans: [{ text: statusNoticeText, tone: "muted" }] });
    }
    if (daemonNoticeText) {
      // Preserve the persistent connection warning ahead of transient notices when the row overflows.
      hostItems.push({
        id: "host:daemon",
        spans: [{ text: daemonNoticeText, tone: "muted" }],
        priority: 2,
      });
    }
    return { items: [...hostItems, ...statusLineState.items], prompt: statusLineState.prompt };
  }, [daemonNoticeText, review.filter, statusLineState, statusNoticeText]);
  const statusBarVisible = statusLineHasContent(statusLineSnapshot, keyboardModeHint ?? null);
  const bodyHeight = Math.max(
    0,
    terminal.height - (showMenuBar ? 1 : 0) - (extensionToast ? 1 : 0) - (statusBarVisible ? 1 : 0),
  );
  const showPaneWarning = useCallback(
    (message: string) => extensions?.context.notify(message, "warning"),
    [extensions],
  );
  // Ask `available` about the same public selection the pane renders: null once a filter hides it.
  const paneSelection = getRenderExtensionSelection();
  const {
    acceptedPanes,
    beginPaneResize,
    createPaneControls,
    currentLinePaint,
    currentLinePaintRequested,
    endPaneResize,
    filesPaneVisible,
    onCurrentLinePaintChange,
    paneAvailabilityAnswers,
    paneAvailabilityRound,
    paneLayout,
    paneLayoutSettled,
    reportPaneRenderFailure,
    renderSidebar,
    resizingPaneKey,
    toggleFilesPane,
    updatePaneResize,
  } = useExtensionPaneController({
    availabilityContext: {
      review: bootstrap.review ?? null,
      files: getRenderExtensionFileViews(),
      selectedFileId: paneSelection.file?.id ?? null,
      selectedHunkIndex: paneSelection.hunkIndex,
    },
    bodyHeight,
    bodyWidth,
    canForceShowSidebar,
    createReviewCapabilityLease,
    currentLineCursor: review.lineCursor,
    extensions,
    initialSidebar: bootstrap.initialSidebar,
    minReviewHeight: MIN_EXTENSION_REVIEW_HEIGHT,
    minReviewWidth: DIFF_MIN_WIDTH,
    notifyWarning: showPaneWarning,
    pagerMode,
    responsiveShowsSidebar,
  });

  const { animating: paneLayoutAnimating, layout: presentedPaneLayout } = usePaneSlideAnimation({
    bodyHeight,
    bodyWidth,
    enabled: bootstrap.input.options.animations !== false,
    paneAvailabilityRound,
    paneLayout,
    paneLayoutSettled,
    resizing: resizingPaneKey !== null,
  });

  const visiblePaneKeys = useMemo(
    () => paneLayout.panes.map(({ pane }) => pane.key),
    [paneLayout.panes],
  );
  const { activePaneKey, activatePane, activateReview, paneSurfaceRef, reviewSurfaceRef } =
    useActivePaneController({ paneLayoutSettled, renderer, visiblePaneKeys });

  useEffect(() => {
    if (resizingPaneKey === null) {
      setMouseCapture(renderer, undefined);
    }
  }, [renderer, resizingPaneKey]);

  const {
    accept: acceptExtensionDialog,
    cancel: cancelExtensionDialog,
    createDialogs: createQueuedExtensionDialogs,
    inputValue: extensionDialogInputValue,
    moveSelection: moveExtensionDialogSelection,
    pickOption: setExtensionDialogSelectedIndex,
    request: extensionDialog,
    selectedIndex: extensionDialogSelectedIndex,
    updateInput: setExtensionDialogInputValue,
  } = useExtensionDialogController({ reviewGeneration: bootstrap });

  /** Report whether an extension id names Hunk's own bundled tier, which needs no attribution. */
  const isBundledExtension = useCallback(
    (extensionId: string) => isBundledExtensionId(extensionId, extensions?.registry),
    [extensions],
  );

  /** Keep third-party dialog attribution while presenting bundled extensions as native Hunk UI. */
  const createExtensionDialogs = useCallback(
    (extensionId: string) => {
      const lease = createReviewCapabilityLease();
      return createQueuedExtensionDialogs(extensionId, {
        isLive: lease.isLive,
        showAttribution: !isBundledExtension(extensionId),
      });
    },
    [createQueuedExtensionDialogs, createReviewCapabilityLease, isBundledExtension],
  );

  /** Status-line items scoped to one extension while this review generation holds authority. */
  const createExtensionStatusLine = useCallback(
    (extensionId: string) => {
      const lease = createReviewCapabilityLease();
      return createExtensionStatusLineControls(statusLineStore, extensionId, lease.isLive);
    },
    [createReviewCapabilityLease, statusLineStore],
  );

  /** Inline prompts scoped and attributed exactly like dialogs. */
  const createExtensionPrompts = useCallback(
    (extensionId: string) => {
      const lease = createReviewCapabilityLease();
      return createExtensionPromptControls(statusLineStore, extensionId, {
        isLive: lease.isLive,
        showAttribution: !isBundledExtension(extensionId),
        warn: (message) => extensions?.context.notify(message, "warning"),
      });
    },
    [createReviewCapabilityLease, extensions, isBundledExtension, statusLineStore],
  );

  // Extension items belong to the registry that set them: a replacement (extension reload,
  // trust grant) clears them, while ordinary content reloads keep the same registry and items.
  useLayoutEffect(() => {
    return () => statusLineStore.clearItems(isExtensionStatusItemId);
  }, [extensions?.registry, statusLineStore]);

  const extensionWorkspaceController = useExtensionWorkspaceControls({
    createExtensionDialogs,
    createReviewCapabilityLease,
    files: reviewFiles,
    input: bootstrap.input,
    onWorkspaceWriteCompleted,
    root: bootstrap.reloadContext.repoRoot ?? bootstrap.reloadContext.cwd,
    runWorkspaceWrite,
    workspaceFileWriter,
  });

  const createEventReviewReloadControls = useCallback(() => {
    const lease = createReviewCapabilityLease();
    return createExtensionReviewReloadControls({
      isLive: lease.isLive,
      requestReload: () => onRequestExtensionReviewReload(bootstrap),
    });
  }, [bootstrap, createReviewCapabilityLease, onRequestExtensionReviewReload]);

  useExtensionEventContextProvider({
    createDialogs: createExtensionDialogs,
    createNavigation: createExtensionNavigation,
    createPaneControls,
    createReviewReloadControls: createEventReviewReloadControls,
    createStatusLineControls: createExtensionStatusLine,
    extensions,
  });

  const runExtensionCommand = useExtensionCommandRunner({
    commandControls: extensionCommandControls,
    createDialogs: createExtensionDialogs,
    createFileViewControls,
    createKeyboardModeControls,
    createLineHighlightControls,
    createNavigation: createExtensionNavigation,
    createPaneControls,
    createPromptControls: createExtensionPrompts,
    createReviewControls: createExtensionReviewControls,
    createStatusLineControls: createExtensionStatusLine,
    createWorkspaceControls: extensionWorkspaceController.createWorkspaceControls,
    extensions,
    getSelection: getExtensionSelection,
  });

  const registeredExtensionCommands = useMemo(
    () => buildSessionCommands(extensions?.registry),
    [extensions],
  );
  // The session keymap: every bindable command's defaults folded against the
  // user's `[keybindings]` table, once. Matchers, key labels, and extension
  // conflict detection all read this one answer, so nothing downstream has to
  // know whether a key came from a default or from config.
  const keymap = useMemo(
    () =>
      resolveCommandKeys({
        defaults: [
          ...builtinCommandKeyDefaults(),
          ...extensionCommandKeyDefaults(registeredExtensionCommands),
        ],
        inactiveCommandNames: new Set([
          ...HISTORY_COMMAND_NAMES,
          ...DOCUMENT_COMMAND_NAMES,
          ...STATUS_COMMAND_NAMES,
          ...WEB_LOCAL_COMMAND_NAMES,
        ]),
        fixedCommandNames: WEB_LOCAL_FIXED_COMMAND_NAMES,
        userBindings: bootstrap.keybindings,
      }),
    [bootstrap.keybindings, registeredExtensionCommands],
  );
  const resolvedCommandKeys = keymap.keys;
  const extensionAppCommands = useMemo(
    () =>
      buildExtensionAppCommands({
        registered: registeredExtensionCommands,
        builtins: builtinCommandMatchProbes(resolvedCommandKeys),
        resolvedKeys: resolvedCommandKeys,
        runCommand: runExtensionCommand,
      }),
    [registeredExtensionCommands, resolvedCommandKeys, runExtensionCommand],
  );
  // Pane views receive the dispatcher’s effective keys, including command
  // conflicts, rather than independently resolving their default bindings.
  const paneKeybindings = useMemo(() => {
    const effectiveKeys = new Map(resolvedCommandKeys);
    for (const command of extensionAppCommands.commands) {
      effectiveKeys.set(command.id, command.keys);
    }
    return createExtensionPaneKeybindings(effectiveKeys);
  }, [extensionAppCommands.commands, resolvedCommandKeys]);
  const reportedCommandConflictsRef = useRef(new Set<string>());
  useEffect(() => {
    for (const conflict of extensionAppCommands.conflicts) {
      // One command can lose one chord and keep another, so a conflict is
      // reported per refused chord rather than per command.
      const reportKey = `${conflict.fullId}:${conflict.key}`;
      if (reportedCommandConflictsRef.current.has(reportKey)) {
        continue;
      }

      reportedCommandConflictsRef.current.add(reportKey);
      extensions?.context.notify(
        `Extension ${conflict.extensionId} key "${conflict.key}" is taken by ${conflict.conflictingId} • ` +
          `command "${conflict.fullId}" left unbound`,
        "warning",
      );
    }
  }, [extensionAppCommands, extensions]);

  const reportedKeymapIssuesRef = useRef(new Set<string>());
  useEffect(() => {
    // A bad `[keybindings]` entry is a typo in the user's own config, not a
    // reason to refuse the session: the rest of the keymap still applies and
    // the problem is reported on the notice row. The notice row shows one
    // message at a time, so a burst is summarized rather than overwritten.
    const unreported = keymap.issues.filter(
      (issue) => !reportedKeymapIssuesRef.current.has(issue.message),
    );
    const first = unreported[0];
    if (!first) {
      return;
    }

    for (const issue of unreported) {
      reportedKeymapIssuesRef.current.add(issue.message);
    }

    const remaining = unreported.length - 1;
    showSessionNotice(
      sanitizeTerminalLine(
        remaining > 0
          ? `${first.message} (+${remaining} more keybinding issue${remaining === 1 ? "" : "s"})`
          : first.message,
      ),
    );
  }, [keymap, showSessionNotice]);

  const diffPaneWidth = presentedPaneLayout.reviewBounds.width;
  const diffPaneHeight = presentedPaneLayout.reviewBounds.height;
  // Diff content leaves two outer columns: the first carries the annotation range rail and the
  // second remains safety space beside the pane edge. Neither belongs to copy or wrap geometry.
  const diffContentWidth = Math.max(0, diffPaneWidth - 2);
  // Use the presented bounds so pane toggles, drags, and animations share rendering geometry.
  const resolvedLayout = resolveResponsiveLayout(
    layoutMode,
    diffContentWidth,
    bootstrap.input.options.autoSplitMinWidth,
  );
  resolvedLayoutRef.current = resolvedLayout;

  const reviewNotes = useMemo(
    () => projectExtensionReviewNotes(review.store.getSnapshot()),
    [review.stateRevision, review.store],
  );
  const { publishCommandExecuted, publishNoteEvent, publishWatchReloadPending } =
    useExtensionReviewEvents({
      extensions,
      filter: review.filter,
      layoutMode,
      resolvedLayout,
      reviewGeneration: bootstrap.changeset.id,
      reviewNotes,
      selectedFile,
      selectedFileId,
      selectedHunkIndex,
      themeId,
    });
  // Publish the live note geometry for daemon-driven markup validation; the
  // note markup width mirrors what AgentInlineNote lays STML out at.
  noteGeometryRef.current = { layout: resolvedLayout, width: diffContentWidth };
  const noteMarkupWidth = agentNoteMarkupWidth({
    anchorSide: "new",
    layout: resolvedLayout,
    width: diffContentWidth,
  });
  const showFileViewWarning = useCallback(
    (message: string) => extensions?.context.notify(message, "warning"),
    [extensions],
  );
  const { layouts: fileViewLayouts, reportRowFailure: reportFileViewRowFailure } =
    useFilePresentationRendering({
      files: filteredFiles,
      selections: availableFileViewSelectionState,
      epochs: fileViewEpochs,
      views: sessionFileViews,
      width: diffContentWidth,
      onIssue: showSessionNotice,
      onWarning: showFileViewWarning,
    });

  const extensionLineHighlights = useLineHighlights({
    files: filteredFiles,
    highlighters: sessionLineHighlighters,
    epochs: lineHighlightEpochs,
    onIssue: showFileViewWarning,
  });

  // Extension marks and agent attention marks paint through one pipeline: the
  // merged map is the only mark source the diff pane sees.
  const paintedLineHighlights = useMemo(
    () => mergeLineHighlightMaps(extensionLineHighlights, review.agentLineHighlightsByFileId),
    [extensionLineHighlights, review.agentLineHighlightsByFileId],
  );

  useHunkSessionBridge({
    onConnectionNotice: setDaemonNoticeText,
    addAgentLineHighlight: review.addAgentLineHighlight,
    addLiveComment: review.addLiveComment,
    addLiveCommentBatch: review.addLiveCommentBatch,
    clearAgentLineHighlights: review.clearAgentLineHighlights,
    clearLiveComments: review.clearLiveComments,
    editLiveComment: review.editLiveComment,
    hostClient,
    liveCommentCount: review.liveCommentCount,
    liveCommentSummaries: review.liveCommentSummaries,
    navigateToLocation: review.navigateToLocation,
    noteMarkupWidth: stmlEnabled ? noteMarkupWidth : undefined,
    openAgentNotes,
    openReview,
    reloadSession: onReloadSession,
    refreshReview: onRefreshReview,
    removeLiveComment: review.removeLiveComment,
    reviewProducer,
    reviewNoteCount: review.reviewNoteCount,
    reviewNoteSummaries: review.reviewNoteSummaries,
    reviewStateRevision: review.stateRevision,
    reviewSharedStateRevision: review.sharedStateRevision,
    selectedFile,
    selectedHunk: review.selectedHunk,
    selectedHunkIndex,
    showAgentNotes,
  });
  const maxVisibleLineNumber = useMemo(
    () =>
      filteredFiles.reduce(
        (maxLineNumber, file) => Math.max(maxLineNumber, findMaxLineNumber(file)),
        1,
      ),
    [filteredFiles],
  );
  const maxLineNumberDigits = String(maxVisibleLineNumber).length;
  const codeViewportWidth = useMemo(
    () =>
      resolveCodeViewportWidth(
        resolvedLayout,
        diffContentWidth,
        maxLineNumberDigits,
        showLineNumbers,
      ),
    [diffContentWidth, maxLineNumberDigits, resolvedLayout, showLineNumbers],
  );
  // Redraw subsequent geometry changes without clearing a review mounted into an existing root.
  useIntermediateRenderAfterMount(
    renderer,
    [renderSidebar, resolvedLayout, terminal.height, terminal.width, wrapLines],
    Boolean(onFirstFrameReady),
  );
  const firstFrameReportedRef = useRef(false);
  useEffect(() => {
    if (!onFirstFrameReady || firstFrameReportedRef.current) return;
    let active = true;
    renderer.requestRender();
    void renderer.idle().then(() => {
      if (active && !firstFrameReportedRef.current) {
        firstFrameReportedRef.current = true;
        onFirstFrameReady();
      }
    });
    return () => {
      active = false;
    };
  }, [onFirstFrameReady, renderer]);

  /** Scroll the main review pane by line steps, viewport fractions, or whole-content jumps. */
  const scrollDiff = (
    delta: number,
    unit: "step" | "viewport" | "content" | "half" = "viewport",
  ) => {
    if (unit === "content") {
      if (delta !== 0) {
        setScrollEdgeRequest((current) => ({
          id: current.id + 1,
          edge: delta > 0 ? "bottom" : "top",
        }));
      }
      return;
    }
    if (unit === "half") {
      const scrollBox = diffScrollRef.current;
      if (!scrollBox) return;

      // Calculate half the viewport height
      const viewportHeight = scrollBox.viewport?.height ?? 20;
      const scrollAmount = Math.floor(viewportHeight / 2);

      // Use scrollTo with current position + delta * amount
      const currentScroll = scrollBox.scrollTop;
      scrollBox.scrollTo(currentScroll + delta * scrollAmount);
      return;
    }
    diffScrollRef.current?.scrollBy(delta, unit);
  };

  /** Ask DiffPane to align the current rendered line using its authoritative row geometry. */
  const alignCurrentLine = useCallback((alignment: CurrentLineAlignment) => {
    setLineCursorAlignmentRequest((current) => ({
      id: current.id + 1,
      alignment,
    }));
  }, []);

  /** Step one line: move the current line, or scroll the viewport when there is no marker. */
  const stepDiffLine = (delta: number) => {
    if (selectionActionsRef.current?.move(delta)) return;
    if (cursorLine === "off") {
      scrollDiff(delta, "step");
      return;
    }

    review.moveLineCursor(delta);
  };

  const maxCodeHorizontalOffset = useMemo(() => {
    // Wrapped rows never consume the horizontal offset. Avoid scanning every code line—especially
    // long Unicode lines—until nowrap mode actually needs a global horizontal extent.
    if (wrapLines) {
      return 0;
    }

    return Math.max(
      0,
      filteredFiles.reduce(
        (maxWidth, file) => Math.max(maxWidth, maxFileCodeLineWidth(file, tabWidth)),
        0,
      ) - codeViewportWidth,
    );
  }, [codeViewportWidth, filteredFiles, tabWidth, wrapLines]);

  useEffect(() => {
    setCodeHorizontalOffset((current) => clamp(current, 0, maxCodeHorizontalOffset));
  }, [maxCodeHorizontalOffset]);

  /** Shift the visible code columns horizontally without moving gutters or headers. */
  const scrollCodeHorizontally = useCallback(
    (delta: number) => {
      if (wrapLines || delta === 0 || maxCodeHorizontalOffset <= 0) {
        return;
      }

      setCodeHorizontalOffset((current) => clamp(current + delta, 0, maxCodeHorizontalOffset));
    },
    [maxCodeHorizontalOffset, wrapLines],
  );

  /** Preserve the current review position before changing the active diff layout. */
  const selectLayoutMode = useCallback(
    (mode: LayoutMode) => {
      layoutToggleScrollTopRef.current = diffScrollRef.current?.scrollTop ?? 0;
      publishViewPreferenceChanges({ mode });
      setLayoutToggleRequestId((current) => current + 1);
      setLayoutMode(mode);
    },
    [publishViewPreferenceChanges],
  );

  /** Select one current-line presentation before coalesced quit input can unmount the review. */
  const selectCursorLine = useCallback(
    (nextCursorLine: CursorLine) => {
      publishViewPreferenceChanges({ cursorLine: nextCursorLine });
      setCursorLine(nextCursorLine);
    },
    [publishViewPreferenceChanges],
  );

  /** Toggle the global agent note layer on or off. */
  const toggleAgentNotes = () => {
    const nextShowAgentNotes = !currentViewPreferencesRef.current.showAgentNotes;
    publishViewPreferenceChanges({ showAgentNotes: nextShowAgentNotes });
    review.setShowAgentNotes(nextShowAgentNotes);
  };

  /** Toggle line-number gutters without changing the diff content itself. */
  const toggleLineNumbers = () => {
    const nextShowLineNumbers = !currentViewPreferencesRef.current.showLineNumbers;
    publishViewPreferenceChanges({ showLineNumbers: nextShowLineNumbers });
    setShowLineNumbers(nextShowLineNumbers);
  };

  /** Toggle whether mouse selection copies review decorations or only file content. */
  const toggleCopyDecorations = () => {
    const nextCopyDecorations = !currentViewPreferencesRef.current.copyDecorations;
    publishViewPreferenceChanges({ copyDecorations: nextCopyDecorations });
    setCopyDecorations(nextCopyDecorations);
  };

  /** Toggle whether diff code rows wrap instead of truncating to one terminal row. */
  const toggleLineWrap = () => {
    // Capture the pre-toggle viewport position synchronously so DiffPane can restore the same
    // top-most source row after wrapped row heights change.
    wrapToggleScrollTopRef.current = diffScrollRef.current?.scrollTop ?? 0;
    const nextWrapLines = !currentViewPreferencesRef.current.wrapLines;
    publishViewPreferenceChanges({ wrapLines: nextWrapLines });
    setCodeHorizontalOffset(0);
    setWrapLines(nextWrapLines);
  };

  /** Toggle visibility of hunk metadata rows without changing the actual diff lines. */
  const toggleHunkHeaders = () => {
    const nextShowHunkHeaders = !currentViewPreferencesRef.current.showHunkHeaders;
    publishViewPreferenceChanges({ showHunkHeaders: nextShowHunkHeaders });
    setShowHunkHeaders(nextShowHunkHeaders);
  };

  /** Toggle the top menu bar while keeping F10 menu navigation available. */
  const toggleMenuBar = () => {
    const nextShowMenuBar = !currentViewPreferencesRef.current.showMenuBar;
    publishViewPreferenceChanges({ showMenuBar: nextShowMenuBar });
    setShowMenuBar(nextShowMenuBar);
  };

  const { canRefreshCurrentInput, refreshCurrentInput, triggerRefreshCurrentInput } =
    useCurrentReviewRefreshController({
      input: bootstrap.input,
      editingNote: review.draftNote !== null,
      isEditingNote: () => review.store.getSnapshot().draftNote !== null,
      onRegisterWorkspaceRefreshRequest,
      onReloadSession,
      onWatchReloadPending: publishWatchReloadPending,
      reloadContext: bootstrap.reloadContext,
      sourceLabel: bootstrap.changeset.sourceLabel,
      view: {
        layoutMode,
        themeId,
        showAgentNotes,
        showHunkHeaders,
        showLineNumbers,
        showMenuBar,
        wrapLines,
      },
      watchRuntime,
    });

  const {
    closeExtensionTrustPrompt,
    denyRepoExtensions,
    extensionTrustPromptOpen,
    extensionTrustPromptRoot,
    trustRepoExtensions,
  } = useExtensionTrustController({
    canRefreshCurrentInput: canRefreshCurrentInput && canReloadExtensions,
    pagerMode,
    pendingRepoRoot: pendingTrustRepoRoot,
    refreshCurrentInput,
    showNotice: showSessionNotice,
  });

  const triggerEditSelectedFile = useCallback(async () => {
    const basePath = isVcsReviewInput(bootstrap.input)
      ? bootstrap.changeset.sourceLabel
      : undefined;
    const message = await openSelectedFileInEditor({
      basePath,
      file: selectedFile,
      lineCursor: activeLineCursor,
      renderer,
      selectedHunk: review.selectedHunk,
    });

    if (renderer.isDestroyed) return;

    if (message) {
      showSessionNotice(message);
      return;
    }

    if (canRefreshCurrentInput) {
      triggerRefreshCurrentInput();
    }
  }, [
    activeLineCursor,
    bootstrap.changeset.sourceLabel,
    bootstrap.input.kind,
    canRefreshCurrentInput,
    renderer,
    review.selectedHunk,
    selectedFile,
    showSessionNotice,
    triggerRefreshCurrentInput,
  ]);

  /** Close the agent skill setup overlay. */
  const closeAgentSkill = useCallback(() => {
    setShowAgentSkill(false);
  }, []);

  /** Open the agent skill setup overlay. */
  const openAgentSkill = useCallback(() => {
    setShowAgentSkill(true);
  }, []);

  /** Copy text through the terminal clipboard integration and report whether it could. */
  const copyToClipboard = useCallback(
    (text: string, copiedNotice: string) => {
      if (renderer.isOsc52Supported?.() && typeof renderer.copyToClipboardOSC52 === "function") {
        renderer.copyToClipboardOSC52(text);
        showTransientNotice(copiedNotice);
        return;
      }

      showTransientNotice("Clipboard copy unsupported in this terminal (enable OSC 52)");
    },
    [renderer, showTransientNotice],
  );

  /** Copy the agent skill prompt. */
  const copyAgentSkillPrompt = useCallback(() => {
    copyToClipboard(AGENT_SKILL_PROMPT, "Copied agent skill prompt to clipboard");
  }, [copyToClipboard]);

  const selectedHunkText = useMemo(
    () => (selectedFile ? extractHunk(selectedFile.patch, selectedHunkIndex) : undefined),
    [selectedFile, selectedHunkIndex],
  );

  /**
   * Copy the selected hunk's raw diff text to the clipboard.
   *
   * Reads the selection from the store at invocation because navigation commits synchronously:
   * `]Y` arriving in one stdin chunk must copy the hunk `]` selected, not the last render's.
   */
  const copySelectedHunk = useCallback(() => {
    const { fileId, hunkIndex } = review.getSelection();
    const file = fileId ? review.allFiles.find((entry) => entry.id === fileId) : undefined;
    const hunkText = file && hunkIndex !== null ? extractHunk(file.patch, hunkIndex) : undefined;
    if (hunkText) copyToClipboard(hunkText, "Copied hunk to clipboard");
  }, [copyToClipboard, review.allFiles, review.getSelection]);

  /** Copy the threads the reviewer took part in as Markdown, read from the store at invocation. */
  const copyReviewerNotes = useCallback(() => {
    const state = review.store.getSnapshot();
    const files = selectReviewerNoteThreads(state);
    if (files.length === 0) {
      showTransientNotice("You have no saved notes to copy");
      return;
    }

    const markdown = formatReviewNotesMarkdown(files, {
      omitOwnAuthor: true,
      excerptFor: (note) => reviewNoteDiffExcerpt(state, note),
    });
    // Notes and code are untrusted and may be pasted into a shell. Each line is cleaned alone, so
    // an unterminated escape sequence in one note cannot swallow the notes after it.
    const safeMarkdown = markdown.split("\n").map(sanitizeTerminalLine).join("\n");
    copyToClipboard(safeMarkdown, "Copied your notes to clipboard");
  }, [copyToClipboard, review.store, showTransientNotice]);

  /** Toggle the modal keyboard help overlay. */
  const toggleHelp = useCallback(() => {
    setShowHelp((current) => !current);
  }, []);

  /** Focus the file list/sidebar navigation area, submitting an open filter prompt. */
  const focusFiles = useCallback(() => {
    const promptId = filterPromptIdRef.current;
    if (promptId !== null) {
      statusLineStore.submitPrompt(promptId);
    }
    setFocusArea("files");
  }, [statusLineStore]);

  /**
   * Open the file filter as the host's own status-line prompt.
   *
   * The filter reacts while typing through `onChange` and keeps its value and focus across
   * content reloads. Submitting or escaping returns keyboard ownership to the review.
   */
  const focusFilter = useCallback(() => {
    if (filterPromptIdRef.current !== null) return;
    const { id, answer } = statusLineStore.openPrompt(
      {
        prefix: "filter:",
        placeholder: "type to filter files",
        initial: review.filter,
        onChange: review.setFilter,
      },
      { surviveReload: true },
    );
    if (id === null) return;
    filterPromptIdRef.current = id;
    void answer.then(() => {
      if (filterPromptIdRef.current === id) filterPromptIdRef.current = null;
    });
  }, [review.filter, review.setFilter, statusLineStore]);

  const extensionNavigationBindings = useMemo(
    () => ({
      onSelectFile: (fileId: string) => {
        focusFiles();
        jumpToFile(fileId, { alignFileHeaderTop: true });
      },
      onSelectHunk: (fileId: string, hunkIndex: number) => {
        focusFiles();
        review.selectVisibleHunk(fileId, hunkIndex);
      },
      onRevealLine: (fileId: string, side: "old" | "new", line: number) => {
        focusFiles();
        return review.revealLine(fileId, side, line);
      },
    }),
    [focusFiles, jumpToFile, review.revealLine, review.selectVisibleHunk],
  );

  /** Report whether the host filter prompt owns typing, read live from the store. */
  const isFilterPromptOpen = useCallback(() => {
    const promptId = filterPromptIdRef.current;
    return promptId !== null && statusLineStore.getSnapshot().prompt?.id === promptId;
  }, [statusLineStore]);

  /** Append printable input to the filter prompt's value before its input has mounted. */
  const queueFilterInput = useCallback(
    (text: string) => {
      const prompt = statusLineStore.getSnapshot().prompt;
      if (!prompt || prompt.id !== filterPromptIdRef.current) return;
      statusLineStore.updatePromptValue(prompt.id, prompt.value + text);
    },
    [statusLineStore],
  );

  /** Toggle keyboard focus between the file list and the file filter. */
  const toggleFocusArea = useCallback(() => {
    if (filterPromptIdRef.current !== null) {
      focusFiles();
    } else {
      focusFilter();
    }
  }, [focusFiles, focusFilter]);

  /** Move keyboard ownership into the draft note editor, closing an open filter prompt first. */
  const focusDraftNoteEditor = useCallback(() => {
    const promptId = filterPromptIdRef.current;
    if (promptId !== null) statusLineStore.submitPrompt(promptId);
    setFocusArea("note");
  }, [statusLineStore]);
  /** Return keyboard ownership from note composition to review navigation. */
  const focusReviewAfterDraft = useCallback(() => setFocusArea("files"), []);
  /** Leave note focus only when the draft editor still owns it. */
  const blurDraftNoteEditor = useCallback(
    () => setFocusArea((current) => (current === "note" ? "files" : current)),
    [],
  );

  /** Explain a refused note save in the shared catalog's words; the draft stays open. */
  const showSaveRefusal = useCallback(
    (code: Parameters<typeof reviewErrorMessage>[0]) =>
      showTransientNotice(reviewErrorMessage(code)),
    [showTransientNotice],
  );

  const {
    blurDraftNote,
    cancelDraftNote,
    focusDraftNote,
    isDraftFocusPending,
    onActiveAddNoteAffordanceChange,
    queueDraftInput,
    saveDraftNote,
    startUserNote,
    startUserNoteEdit,
    startUserNoteReply,
    takePendingDraftInput,
    updateDraftNote,
  } = useUserNoteComposer({
    draftNote: review.draftNote,
    keyboardCursorEnabled: cursorLine !== "off",
    getLineCursor: review.getLineCursor,
    getActiveNoteTarget: review.getActiveNoteTarget,
    startDraft: review.startUserNote,
    startEdit: review.startUserNoteEdit,
    startReply: review.startUserNoteReply,
    updateDraft: review.updateDraftNote,
    saveDraft: review.saveDraftNote,
    onSaveRefused: showSaveRefusal,
    cancelDraft: review.cancelDraftNote,
    focus: {
      draft: focusDraftNoteEditor,
      review: focusReviewAfterDraft,
      blurDraft: blurDraftNoteEditor,
    },
    publishEvent: publishNoteEvent,
  });

  /**
   * Deliver printable input held while the draft editor was still mounting.
   *
   * Nothing happens until the note editor owns the keyboard: the held input
   * belongs at the caret, so it is inserted there and the editor's own
   * content-change path keeps the semantic draft and its listeners in step.
   */
  const flushPendingDraftInput = useCallback(() => {
    if (focusArea !== "note") return;
    const editor = renderer.currentFocusedEditor;
    if (!editor) return;
    const pendingInput = takePendingDraftInput();
    if (pendingInput.length > 0) {
      editor.editBuffer.insertText(pendingInput);
    }
  }, [focusArea, renderer, takePendingDraftInput]);

  /** Hand the keyboard to the mounted draft editor after delivering held input. */
  const focusMountedDraftNote = useCallback(() => {
    flushPendingDraftInput();
    focusDraftNote();
  }, [flushPendingDraftInput, focusDraftNote]);

  /** Hold one printable character for the mounting editor, retrying after its commit. */
  const queuePendingDraftInput = useCallback(
    (text: string) => {
      queueDraftInput(text);
      setDraftInputRevision((revision) => revision + 1);
    },
    [queueDraftInput],
  );

  useEffect(() => {
    if (draftInputRevision === 0) return;
    flushPendingDraftInput();
  }, [draftInputRevision, flushPendingDraftInput]);

  const reviewSnapshot = review.store.getSnapshot();
  const activeNoteId = selectActiveStoredReviewNote(reviewSnapshot)?.note.id;
  const activeEditableNoteId = selectActiveEditableReviewNoteId(reviewSnapshot);
  const activeReplyableNoteId = selectActiveReplyableReviewNoteId(reviewSnapshot);
  const activeRemovableNote = selectActiveRemovableReviewNote(reviewSnapshot);

  // The current line owns implicit comment targeting. A hover affordance armed at an
  // earlier pointer position retires whenever the cursor moves, so stepping or scrolling
  // cannot leave a stale hover target between the visible highlight and the next note.
  useEffect(() => {
    onActiveAddNoteAffordanceChange(null);
  }, [onActiveAddNoteAffordanceChange, review.lineCursor]);

  // One dispatch table for every app-level shortcut: the built-in commands
  // over App's live callbacks, then extension commands, so built-ins always
  // win a key and extension order follows load order.
  const appCommands = observeAppCommandDispatch(
    [
      ...buildAppCommands({
        canAlignCurrentLine: cursorLine !== "off" && review.lineCursor !== null,
        canApplyFilePresentationToAllMatching: selectedFileViewBulkTarget !== null,
        canDeleteActiveNote: activeRemovableNote !== undefined && review.draftNote === null,
        canEditActiveNote: activeEditableNoteId !== undefined && review.draftNote === null,
        canReplyToActiveNote: activeReplyableNoteId !== undefined && review.draftNote === null,
        get canSaveDraftNote() {
          // Same-chunk saves can arrive before React commits the new draft.
          return review.draftNote !== null || isDraftFocusPending();
        },
        canRefreshCurrentInput,
        alignCurrentLine,
        applyFilePresentationToAllMatching,
        focusFilter,
        deleteActiveNote: () => {
          if (!activeRemovableNote) return;
          if (activeRemovableNote.source === "user") {
            review.removeUserNote(activeRemovableNote.noteId);
          } else {
            review.removeLiveComment(activeRemovableNote.noteId);
          }
        },
        editActiveNote: () => {
          if (activeEditableNoteId) startUserNoteEdit(activeEditableNoteId);
        },
        replyToActiveNote: () => {
          if (activeReplyableNoteId) startUserNoteReply(activeReplyableNoteId);
        },
        moveSelection: review.moveSelection,
        moveNoteCursor: review.moveNoteCursor,
        openAgentSkill,
        openFeedback: feedbackEnabled ? feedback.open : undefined,
        openInBrowser,
        openThemeSelector,
        requestQuit,
        resolvedKeys: resolvedCommandKeys,
        scrollCodeHorizontally,
        scrollDiff,
        stepDiffLine,
        selectCursorLine,
        selectLayoutMode,
        hasVisualSelection: () => selectionActionsRef.current?.hasSelection() ?? false,
        startVisualSelection: () => selectionActionsRef.current?.beginKeyboardSelection(),
        copySelection: () => selectionActionsRef.current?.copy(),
        canCopySelectedHunk: selectedHunkText !== undefined,
        copySelectedHunk,
        copyReviewerNotes,
        clearSelection: () => selectionActionsRef.current?.clear(),
        startUserNote: () => {
          if (!selectionActionsRef.current?.comment()) startUserNote();
        },
        saveDraftNote: () => saveDraftNote(renderer.currentFocusedEditor?.plainText),
        toggleAgentNotes,
        toggleCopyDecorations,
        toggleFocusArea,
        toggleGapForSelectedHunk: review.toggleSelectedHunkGap,
        toggleHelp,
        toggleHunkHeaders,
        toggleLineNumbers,
        toggleLineWrap,
        toggleMenuBar,
        toggleMenu: () => toggleMenuCommandRef.current(),
        toggleFilesPane,
        triggerEditSelectedFile,
        triggerRefreshCurrentInput,
      }).map((command) =>
        returnToSurface && command.id === "hunk.app.quit"
          ? { ...command, title: `Back to ${returnToSurface}` }
          : command,
      ),
      ...extensionAppCommands.commands,
    ],
    publishCommandExecuted,
  );
  const selectionCommentKeyLabel = findAppCommandById(appCommands, "hunk.review.startNote")
    ?.keyLabels[0];
  const selectionCopyKeyLabel = findAppCommandById(appCommands, "hunk.review.copySelection")
    ?.keyLabels[0];
  const deleteNoteKeyLabel =
    findAppCommandById(appCommands, "hunk.review.deleteActiveNote")?.keyLabels[0] ?? "";
  const editNoteKeyLabel =
    findAppCommandById(appCommands, "hunk.review.editActiveNote")?.keyLabels[0] ?? "";
  const replyNoteKeyLabel =
    findAppCommandById(appCommands, "hunk.review.replyToActiveNote")?.keyLabels[0] ?? "";
  const noteActionKeyLabels = useMemo(
    () => ({ delete: deleteNoteKeyLabel, edit: editNoteKeyLabel, reply: replyNoteKeyLabel }),
    [deleteNoteKeyLabel, editNoteKeyLabel, replyNoteKeyLabel],
  );
  const draftSaveKeyLabel = findAppCommandById(appCommands, "hunk.review.saveNote")?.keyLabels[0];
  const menuToggleKeyLabel = findAppCommandById(appCommands, "hunk.app.toggleMenu")?.keyLabels[0];
  useExtensionRuntimeBindings({
    commands: appCommands,
    navigation: extensionNavigationBindings,
    runtime: extensionRuntime,
  });

  // Menus name commands rather than repeating them: every item's key hint and
  // action come from the table above, so a remapped shortcut shows its new key
  // and a menu item can never drift from the command it claims to run. Built
  // fresh each render — construction is a handful of lookups, and both the
  // hints and the checkbox state have to stay live.
  const menus = buildAppMenus({
    commands: appCommands,
    cursorLine,
    extensionCommands: extensionAppCommands.commands,
    fileViewEntries: selectedFileViewEntries,
    fileViewApplyAllLabel: selectedFileViewBulkTarget
      ? `Apply “${selectedFileViewBulkTarget.title}” to all matching files`
      : undefined,
    keyboardModeExitEntry: keyboardModeTitle
      ? {
          kind: "item",
          label: `Exit ${keyboardModeTitle}`,
          commandId: "hunk.extensions.exitKeyboardMode",
          action: exitKeyboardMode,
        }
      : undefined,
    copyDecorations,
    layoutMode,
    filesPaneVisible,
    showAgentNotes,
    showHelp,
    showHunkHeaders,
    showLineNumbers,
    showMenuBar,
    wrapLines,
  });

  const {
    activeMenuEntries,
    activeMenuId,
    activeMenuItemIndex,
    activeMenuWidth,
    activateCurrentMenuItem,
    closeMenu,
    getActiveMenuId,
    menuSpecs,
    moveMenuItem,
    openMenu,
    setActiveMenuItemIndex,
    switchMenu,
    toggleMenu,
  } = useMenuController(menus);

  toggleMenuCommandRef.current = () => {
    if (getActiveMenuId()) {
      closeMenu();
    } else {
      openMenu("file");
    }
  };

  useAppKeyboardShortcuts({
    activeMenuId,
    activateCurrentMenuItem,
    closeAgentSkill,
    closeHelp,
    closeMenu,
    handleFeedbackKey: feedback.handleKey,
    acceptThemeSelector,
    cancelDraftNote,
    closeThemeSelector,
    closeExtensionTrustPrompt,
    commands: appCommands,
    clearVisualSelection: () => selectionActionsRef.current?.clear() ?? false,
    denyRepoExtensions,
    extensionDialog,
    acceptExtensionDialog,
    cancelExtensionDialog,
    moveExtensionDialogSelection,
    extensionTrustPromptOpen,
    trustRepoExtensions,
    isFileViewModeActive,
    exitFileViewMode,
    sendFileViewModeKey,
    isKeyboardModeActive,
    isDraftFocusPending,
    queueDraftInput: queuePendingDraftInput,
    flushDraftInput: flushPendingDraftInput,
    exitKeyboardMode,
    sendKeyboardModeKey,
    focusArea,
    isFilterPromptOpen,
    queueFilterInput,
    promptActive: statusLineState.prompt !== null,
    moveMenuItem,
    moveThemeSelector,
    reviewQuitConfirmOpen,
    confirmReviewQuit,
    cancelReviewQuit,
    saveConfigPromptOpen,
    saveViewPreferencesAndQuit,
    discardViewPreferencesAndQuit,
    neverAskToSaveViewPreferencesAndQuit,
    closeSaveConfigPrompt,
    showAgentSkill,
    showHelp,
    switchMenu,
    toggleFocusArea,
    themeSelectorOpen,
  });

  const changedFileCount = bootstrap.changeset.files.length;
  const changedFileLabel = changedFileCount === 1 ? "file" : "files";
  const totalAdditions = bootstrap.changeset.files.reduce(
    (sum, file) => sum + file.stats.additions,
    0,
  );
  const totalDeletions = bootstrap.changeset.files.reduce(
    (sum, file) => sum + file.stats.deletions,
    0,
  );
  const topTitle = `${bootstrap.changeset.title}  ${changedFileCount} ${changedFileLabel}  +${totalAdditions}  -${totalDeletions}`;
  const responsiveMenuLayout = responsiveMenuSpecs(menuSpecs, terminal.width, topTitle);
  const activeMenuSpec = activeMenuId
    ? responsiveActiveMenuSpec(responsiveMenuLayout, activeMenuId)
    : undefined;
  const diffHeaderStatsWidth = maxFileHeaderStatsWidth(filteredFiles);
  const diffHeaderLabelWidth = Math.max(0, diffContentWidth - diffHeaderStatsWidth - 1);
  const diffSeparatorWidth = Math.max(0, diffContentWidth - 2);
  const diffPaneScreenTop = (showMenuBar ? 1 : 0) + presentedPaneLayout.reviewBounds.y;

  /** Render one pane from its presented rectangle, which can outlast its place in the plan. */
  const renderPane = (planned: PlannedPane) => {
    const selection = getRenderExtensionSelection();
    const { bounds, pane } = planned;
    return (
      <box
        key={pane.key}
        ref={paneSurfaceRef(pane.key)}
        style={{
          position: "absolute",
          left: bodyPadding / 2 + bounds.x,
          top: bounds.y,
          width: bounds.width,
          height: bounds.height,
        }}
      >
        <ExtensionPaneHost
          accepted={acceptedPanes.has(pane.registered)}
          availabilityAnswers={paneAvailabilityAnswers}
          availabilityRound={paneAvailabilityRound}
          registered={pane.registered}
          review={bootstrap.review ?? null}
          reviewGeneration={getReviewGeneration()}
          files={filteredFiles}
          fileViews={getRenderExtensionFileViews()}
          selectedFileId={selection.file?.id ?? null}
          selectedHunkIndex={selection.hunkIndex}
          placement={pane.placement}
          theme={activeTheme}
          width={bounds.width}
          height={bounds.height}
          currentLine={pane.registered.pane.currentLine ? currentLinePaint : null}
          showTopChrome={showMenuBar}
          keybindings={paneKeybindings}
          notify={(message, type) => extensions?.context.notify(message, type)}
          presentation={createExtensionPresentationControls(pane.registered.extensionId)}
          onCopyText={(text) => {
            if (
              !renderer.isOsc52Supported?.() ||
              typeof renderer.copyToClipboardOSC52 !== "function"
            ) {
              showTransientNotice("Clipboard is unavailable in this terminal.");
              return false;
            }
            renderer.copyToClipboardOSC52(text);
            showTransientNotice("Copied text to clipboard");
            return true;
          }}
          onSelectFile={(fileId) => {
            focusFiles();
            jumpToFile(fileId, { alignFileHeaderTop: true });
          }}
          onSelectHunk={(fileId, hunkIndex) => {
            focusFiles();
            review.selectVisibleHunk(fileId, hunkIndex);
          }}
          onRevealLine={(fileId, side, line) => {
            focusFiles();
            return review.revealLine(fileId, side, line);
          }}
          onActivateSurface={activatePane}
          onRenderFailure={
            pane.key === HUNK_FILES_PANE_KEY
              ? undefined
              : () => {
                  presentationScope.clearExtensionScope(pane.registered.extensionId);
                  reportPaneRenderFailure(pane);
                }
          }
        />
      </box>
    );
  };

  // OpenTUI normally chooses a drag target only after the pointer first moves. Capture on press
  // so a fast motion or a sidebar projection swap cannot transfer the gesture to a transient row.
  const beginCapturedPaneResize = (planned: PlannedPane, event: TuiMouseEvent) => {
    if (!beginPaneResize(planned, event)) return;
    activatePane(planned.pane.key);
    if (paneResizeCaptureRef.current) {
      setMouseCapture(renderer, paneResizeCaptureRef.current);
    }
    closeMenu();
  };

  const renderDivider = (planned: PlannedPane) =>
    !paneLayoutAnimating ? (
      <box
        key={`${planned.pane.key}:divider`}
        style={{
          position: "absolute",
          left: bodyPadding / 2 + planned.divider.x,
          top: planned.divider.y,
          width: planned.divider.width,
          height: planned.divider.height,
        }}
      >
        <PaneDivider
          orientation={planned.divider.width === 1 ? "vertical" : "horizontal"}
          width={planned.divider.width}
          height={planned.divider.height}
          isActive={activePaneKey === planned.pane.key}
          isResizing={resizingPaneKey === planned.pane.key}
          resizable={planned.resizable}
          theme={activeTheme}
          onMouseDown={(event) => beginCapturedPaneResize(planned, event)}
          onMouseDrag={updatePaneResize}
          onMouseDragEnd={endPaneResize}
          onMouseUp={endPaneResize}
        />
      </box>
    ) : null;

  return (
    <box
      style={{
        width: "100%",
        height: "100%",
        flexDirection: "column",
        backgroundColor: activeTheme.background,
      }}
    >
      {showMenuBar ? (
        <MenuBar
          activeMenuId={activeMenuId}
          menuSpecs={menuSpecs}
          terminalWidth={terminal.width}
          theme={activeTheme}
          topTitle={topTitle}
          menuToggleKeyLabel={menuToggleKeyLabel}
          onHoverMenu={(menuId) => {
            if (activeMenuId) {
              openMenu(menuId);
            }
          }}
          onToggleMenu={toggleMenu}
        />
      ) : null}

      <box
        ref={paneResizeCaptureRef}
        style={{
          width: bodyWidth,
          height: bodyHeight,
          flexShrink: 0,
          paddingLeft: bodyPadding / 2,
          paddingRight: bodyPadding / 2,
          position: "relative",
        }}
        onMouseDrag={updatePaneResize}
        onMouseDragEnd={(event) => {
          endPaneResize(event);
          cancelCopySelectionRef.current?.();
        }}
        onMouseUp={(event) => {
          endPaneResize(event);
          closeMenu();
          cancelCopySelectionRef.current?.();
          const reviewLeft = bodyPadding / 2 + presentedPaneLayout.reviewBounds.x;
          const outsideReview =
            event.x < reviewLeft ||
            event.x >= reviewLeft + diffPaneWidth ||
            event.y < diffPaneScreenTop ||
            event.y >= diffPaneScreenTop + diffPaneHeight;
          if (outsideReview) selectionActionsRef.current?.clear();
        }}
      >
        {presentedPaneLayout.panes.map(renderPane)}
        {presentedPaneLayout.panes.map(renderDivider)}
        <box
          ref={reviewSurfaceRef}
          onMouseDown={(event) => {
            if (event.button === MouseButton.LEFT) activateReview();
          }}
          style={{
            position: "absolute",
            left: bodyPadding / 2 + presentedPaneLayout.reviewBounds.x,
            top: presentedPaneLayout.reviewBounds.y,
            width: diffPaneWidth,
            height: diffPaneHeight,
          }}
        >
          <DiffPane
            cancelCopySelectionRef={cancelCopySelectionRef}
            selectionActionsRef={selectionActionsRef}
            selectionCommentKeyLabel={selectionCommentKeyLabel}
            selectionCopyKeyLabel={selectionCopyKeyLabel}
            codeHorizontalOffset={codeHorizontalOffset}
            copyDecorations={copyDecorations}
            diffContentWidth={diffContentWidth}
            expandedGapsByFileId={review.expandedGapsByFileId}
            fileViews={fileViewLayouts}
            files={filteredFiles}
            emptyStateMessage={
              reviewFiles.length === 0 ? REVIEW_EMPTY_MESSAGE : REVIEW_FILTER_NO_MATCH_MESSAGE
            }
            visibleHunkIndexesByFileId={review.visibleHunkIndexesByFileId}
            semanticFileIdentities={semanticFileIdentities}
            lineHighlights={paintedLineHighlights}
            pagerMode={pagerMode}
            scrollFocused={pagerMode && focusArea === "files"}
            screenTop={diffPaneScreenTop}
            showTopChrome={showMenuBar}
            // A top pane's planned divider already separates it from the review stream.
            showTopBorder={presentedPaneLayout.reviewBounds.y === 0}
            skipInitialIntermediateRender={Boolean(onFirstFrameReady)}
            headerLabelWidth={diffHeaderLabelWidth}
            headerStatsWidth={diffHeaderStatsWidth}
            layout={resolvedLayout}
            scrollRef={diffScrollRef}
            selectedFileId={selectedFile?.id}
            selectedHunkIndex={selectedHunkIndex}
            activeNoteId={activeNoteId}
            noteActionKeyLabels={noteActionKeyLabels}
            scrollToNote={review.scrollToNote}
            draftNote={review.draftNote}
            draftNoteFocused={focusArea === "note"}
            separatorWidth={diffSeparatorWidth}
            showAgentNotes={showAgentNotes}
            showLineNumbers={showLineNumbers}
            showHunkHeaders={showHunkHeaders}
            sourceStatusByFileId={review.sourceStatusByFileId}
            tabWidth={tabWidth}
            fileGap={fileGap}
            hunkGap={hunkGap}
            scrollOff={bootstrap.initialScrollOff}
            wheelScrollLines={bootstrap.initialWheelScrollLines}
            wrapLines={wrapLines}
            wrapToggleScrollTop={wrapToggleScrollTopRef.current}
            layoutToggleScrollTop={layoutToggleScrollTopRef.current}
            layoutToggleRequestId={layoutToggleRequestId}
            scrollEdgeRequest={scrollEdgeRequest}
            selectedFileTopAlignRequestId={review.selectedFileTopAlignRequestId}
            selectedHunkRevealRequestId={review.selectedHunkRevealRequestId}
            cursorLine={cursorLine}
            lineCursor={review.lineCursor}
            lineCursorRevealRequest={review.lineCursorRevealRequest}
            lineCursorAlignmentRequest={lineCursorAlignmentRequest}
            theme={activeTheme}
            adjacentThemes={adjacentThemes}
            width={diffPaneWidth}
            height={diffPaneHeight}
            onActiveAddNoteAffordanceChange={onActiveAddNoteAffordanceChange}
            onActivateNote={review.activateNote}
            onEditUserNote={startUserNoteEdit}
            onReplyToNote={startUserNoteReply}
            onRemoveLiveNote={review.removeLiveComment}
            onRemoveUserNote={review.removeUserNote}
            onSaveDraftNote={saveDraftNote}
            draftSaveKeyLabel={draftSaveKeyLabel}
            onStartUserNoteAtHunk={startUserNote}
            onUpdateDraftNote={updateDraftNote}
            onBlurDraftNote={blurDraftNote}
            onCancelDraftNote={cancelDraftNote}
            onFocusDraftNote={focusMountedDraftNote}
            onScrollCodeHorizontally={(delta) => {
              scrollCodeHorizontally(delta * FAST_CODE_HORIZONTAL_SCROLL_COLUMNS);
            }}
            onCopyFeedback={showTransientNotice}
            onActivateSurface={activateReview}
            onFileViewRowFailure={reportFileViewRowFailure}
            onSelectFile={jumpToFile}
            onToggleGap={review.toggleGap}
            onViewportCenteredHunkChange={(fileId, hunkIndex) =>
              review.anchorSelection(fileId, hunkIndex)
            }
            onLineCursorsChange={setLineCursors}
            onReviewVerticalStopsChange={setReviewVerticalStops}
            currentLinePaintRequested={currentLinePaintRequested}
            onCurrentLinePaintChange={onCurrentLinePaintChange}
            onViewportLineCursorChange={review.anchorLineCursor}
          />
        </box>
      </box>

      {extensionToast ? (
        <ExtensionToast
          notification={extensionToast}
          terminalWidth={terminal.width}
          theme={activeTheme}
        />
      ) : null}

      {statusBarVisible ? (
        <StatusLine
          badge={keyboardModeHint ?? null}
          promptCovered={showHelp || feedback.isOpen}
          snapshot={statusLineSnapshot}
          terminalWidth={terminal.width}
          theme={activeTheme}
          onCloseMenu={closeMenu}
          onExitMode={exitKeyboardMode}
          onPromptCancel={statusLineStore.cancelPrompt}
          onPromptInput={statusLineStore.updatePromptValue}
          onPromptSubmit={statusLineStore.submitPrompt}
        />
      ) : null}

      {activeMenuId && activeMenuSpec ? (
        <MenuDropdown
          activeMenuId={activeMenuId}
          activeMenuEntries={activeMenuEntries}
          activeMenuItemIndex={activeMenuItemIndex}
          activeMenuSpec={activeMenuSpec}
          activeMenuWidth={activeMenuWidth}
          top={showMenuBar ? 1 : 0}
          terminalHeight={terminal.height}
          terminalWidth={terminal.width}
          theme={baseTheme}
          onHoverItem={setActiveMenuItemIndex}
          onSelectItem={(entry) => {
            entry.action();
            closeMenu();
          }}
        />
      ) : null}

      {showAgentSkill ? (
        <AgentSkillDialog
          copySupported={renderer.isOsc52Supported?.() ?? false}
          terminalHeight={terminal.height}
          terminalWidth={terminal.width}
          theme={baseTheme}
          onClose={closeAgentSkill}
          onCopyPrompt={copyAgentSkillPrompt}
        />
      ) : null}

      {feedback.isOpen ? (
        <FeedbackDialog
          controller={feedback}
          terminalHeight={terminal.height}
          terminalWidth={terminal.width}
          theme={baseTheme}
        />
      ) : null}

      {showHelp ? (
        <HelpDialog
          commands={appCommands}
          terminalHeight={terminal.height}
          terminalWidth={terminal.width}
          theme={baseTheme}
          onClose={closeHelp}
        />
      ) : null}

      {extensionDialog ? (
        <ExtensionDialog
          inputValue={extensionDialogInputValue}
          request={extensionDialog}
          selectedIndex={extensionDialogSelectedIndex}
          terminalHeight={terminal.height}
          terminalWidth={terminal.width}
          theme={baseTheme}
          onAccept={acceptExtensionDialog}
          onCancel={cancelExtensionDialog}
          onChangeInput={setExtensionDialogInputValue}
          onPickOption={setExtensionDialogSelectedIndex}
        />
      ) : null}

      {reviewQuitConfirmOpen ? (
        <ConfirmDialog
          actions={[
            { keyLabel: "enter/y", label: "quit", run: confirmReviewQuit },
            { keyLabel: "esc/n", label: "keep reviewing", run: cancelReviewQuit },
          ]}
          height={confirmDialogHeight(2)}
          terminalHeight={terminal.height}
          terminalWidth={terminal.width}
          theme={baseTheme}
          title="Quit review?"
          width={64}
          onClose={cancelReviewQuit}
        >
          <box style={{ width: "100%", height: 1 }}>
            <text fg={baseTheme.muted}>This review has comments or notes that are not saved.</text>
          </box>
          <box style={{ width: "100%", height: 1 }}>
            <text fg={baseTheme.muted}>Quitting now will discard them.</text>
          </box>
        </ConfirmDialog>
      ) : null}

      {saveConfigPromptOpen ? (
        <ViewPreferenceQuitDialog
          controller={viewPreferenceQuit}
          terminalHeight={terminal.height}
          terminalWidth={terminal.width}
          theme={baseTheme}
        />
      ) : null}

      {extensionTrustPromptOpen && extensionTrustPromptRoot ? (
        <ConfirmDialog
          actions={[
            { keyLabel: "enter/t", label: "trust", run: trustRepoExtensions },
            { keyLabel: "esc", label: "not now", run: closeExtensionTrustPrompt },
            { keyLabel: "n", label: "never", run: denyRepoExtensions },
          ]}
          height={confirmDialogHeight(5)}
          terminalHeight={terminal.height}
          terminalWidth={terminal.width}
          theme={baseTheme}
          title="Run this repository's extensions?"
          width={72}
          onClose={closeExtensionTrustPrompt}
        >
          <box style={{ width: "100%", height: 1 }}>
            <text fg={baseTheme.muted}>
              This repository contains extensions in .hunk/extensions.
            </text>
          </box>
          <box style={{ width: "100%", height: 1 }}>
            <text fg={baseTheme.muted}>Extensions run with your user permissions.</text>
          </box>
          <box style={{ width: "100%", height: 1 }} />
          <box style={{ width: "100%", height: 1 }}>
            <text fg={baseTheme.badgeNeutral}>{extensionTrustPromptRoot}</text>
          </box>
          <box style={{ width: "100%", height: 1 }}>
            <text fg={baseTheme.muted}>
              Trust runs them now and remembers this repo; never won't ask again.
            </text>
          </box>
        </ConfirmDialog>
      ) : null}

      {themeSelectorOpen ? (
        <ThemeSelectorDialog
          items={themeSelectorItems}
          selectedIndex={themeSelectorSelectedIndex}
          terminalHeight={terminal.height}
          terminalWidth={terminal.width}
          theme={baseTheme}
          onAcceptItem={acceptThemeSelectorItem}
          onClose={closeThemeSelector}
          onPreviewItem={previewThemeSelectorItem}
        />
      ) : null}
    </box>
  );
}

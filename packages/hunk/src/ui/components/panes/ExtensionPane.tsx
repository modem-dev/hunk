import { MouseButton, type MouseEvent as TuiMouseEvent } from "@opentui/core";
import {
  Component,
  memo,
  useLayoutEffect,
  useMemo,
  useRef,
  useSyncExternalStore,
  type ReactNode,
  type RefObject,
} from "react";
import type {
  ExtensionDiffFile,
  ExtensionNotifyType,
  ExtensionPaneActions,
  ExtensionPaneKeybindings,
  ExtensionReviewPresentationControls,
  ExtensionReviewPresentationScope,
  ExtensionPaneProps,
  ExtensionCurrentLinePaint,
} from "../../../extension-api/types";
import type { DiffFile } from "../../../core/changeset/model";
import { paneKey } from "../../../extensions/apply";
import { FlexFileSidebar } from "../../../extensions/default/ui/sidebar";
import { HUNK_FILES_PANE_KEY } from "../../../extensions/extensionIds";
import type { ExtensionNotifySink, RegisteredPane } from "../../../extensions/types";
import { createGuardedReviewNavigation } from "../../lib/extensionNavigation";
import { toExtensionPaintTheme } from "../../lib/extensionPaintTheme";
import type { PaneAvailabilityAnswers } from "../../lib/paneAvailabilityAnswers";
import type { AppTheme } from "../../themes";

function describeError(error: unknown) {
  return error instanceof Error ? error.message || error.name : String(error);
}

/** Run a pane activation without allowing extension failures to escape into mouse routing. */
function activatePane(registered: RegisteredPane, notify: ExtensionNotifySink) {
  const onActivate = registered.pane.onActivate;
  if (!onActivate) return;

  const report = (error: unknown) =>
    notify(
      `Extension ${registered.extensionId} pane "${registered.pane.id}" activation failed • ${describeError(error)}`,
      "warning",
    );
  try {
    const result = (onActivate as () => unknown)();
    if (
      result !== null &&
      (typeof result === "object" || typeof result === "function") &&
      typeof (result as PromiseLike<unknown>).then === "function"
    ) {
      void Promise.resolve(result).catch(report);
    }
  } catch (error) {
    report(error);
  }
}

/** Contain render failures to one registration identity. */
class ExtensionPaneErrorBoundary extends Component<
  {
    registered: RegisteredPane;
    fallback: ReactNode;
    onError: (error: unknown) => void;
    children: ReactNode;
  },
  { failed: boolean; registered: RegisteredPane | null }
> {
  override state = { failed: false, registered: null as RegisteredPane | null };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  static getDerivedStateFromProps(
    props: { registered: RegisteredPane },
    state: { failed: boolean; registered: RegisteredPane | null },
  ) {
    return props.registered !== state.registered
      ? { registered: props.registered, failed: false }
      : null;
  }
  override componentDidCatch(error: unknown) {
    this.props.onError(error);
  }
  override render() {
    return this.state.failed ? this.props.fallback : this.props.children;
  }
}

const EMPTY_PRESENTATION_CONTROLS: ExtensionReviewPresentationControls = {
  setPresentationScope: () => false,
  clearPresentationScope: () => undefined,
};

export interface ExtensionPaneHostProps {
  registered: RegisteredPane;
  review?: ExtensionPaneProps["review"];
  reviewGeneration?: ExtensionPaneProps["reviewGeneration"];
  files: DiffFile[];
  fileViews: ExtensionDiffFile[];
  selectedFileId: string | null;
  selectedHunkIndex: number | null;
  placement: ExtensionPaneProps["placement"];
  theme: AppTheme;
  width: number;
  height: number;
  currentLine: ExtensionCurrentLinePaint | null;
  showTopChrome?: boolean;
  keybindings: ExtensionPaneKeybindings;
  notify: ExtensionNotifySink;
  onCopyText?: (text: string) => boolean;
  onSelectFile: (fileId: string) => void;
  onSelectHunk: (fileId: string, hunkIndex: number) => void;
  onRevealLine: (fileId: string, side: "old" | "new", line: number) => "line" | "hunk" | "none";
  presentation?: ExtensionReviewPresentationControls;
  onActivateSurface?: (paneKey: string) => void;
  onRenderFailure?: () => void;
}

/** What a pane's public actions call, kept current by the host without rendering the pane again. */
type PaneActionTargets = Pick<
  ExtensionPaneHostProps,
  "files" | "notify" | "onCopyText" | "onSelectFile" | "onSelectHunk" | "onRevealLine"
> & { presentation: ExtensionReviewPresentationControls };

type ExtensionPaneHostViewProps = Omit<
  ExtensionPaneHostProps,
  Exclude<keyof PaneActionTargets, "presentation">
> & {
  actionTargetsRef: RefObject<PaneActionTargets>;
};

/** Review facts one pane render reads together, and `available` accepts or turns down together. */
type PaneReviewFacts = Pick<
  ExtensionPaneHostProps,
  | "registered"
  | "review"
  | "reviewGeneration"
  | "fileViews"
  | "selectedFileId"
  | "selectedHunkIndex"
  | "placement"
  | "currentLine"
>;

/** Return the current facts once accepted, otherwise the last ones that committed as accepted. */
function useAcceptedReviewFacts(
  accepted: boolean,
  current: PaneReviewFacts,
): PaneReviewFacts | null {
  const lastAcceptedRef = useRef<PaneReviewFacts | null>(null);

  useLayoutEffect(() => {
    if (accepted) lastAcceptedRef.current = current;
  });

  return accepted ? current : lastAcceptedRef.current;
}

/** Watch nothing, for a pane mounted without availability answers. */
const subscribeToNothing = () => () => undefined;

/** Return whether a pane has accepted this round, and render again once its answer arrives. */
function useAnsweredAvailability(
  registered: RegisteredPane,
  answers: PaneAvailabilityAnswers | undefined,
  round: object | undefined,
): boolean {
  return useSyncExternalStore(
    answers?.subscribe ?? subscribeToNothing,
    () => !answers || !round || !registered.pane.available || answers.accepts(registered, round),
  );
}

/** Mount a public pane component inside the exact rectangle planned by the host. */
function ExtensionPaneHostView({
  actionTargetsRef,
  registered,
  review = null,
  reviewGeneration = null,
  fileViews,
  selectedFileId,
  selectedHunkIndex,
  placement,
  theme,
  width,
  height,
  currentLine,
  showTopChrome = false,
  keybindings,
  onActivateSurface,
  onRenderFailure,
}: ExtensionPaneHostViewProps) {
  const { extensionId } = registered;
  const publicTheme = useMemo(() => toExtensionPaintTheme(theme), [theme]);
  // Selection rerenders the pane host, but it does not replace the capabilities these callbacks
  // represent. Keep the public actions stable so memoized extension rows do not all repaint when
  // only the selected file changed; ref indirection still invokes the latest host generation.
  const actions = useMemo<ExtensionPaneActions>(
    () =>
      Object.freeze({
        ...createGuardedReviewNavigation({
          extensionId,
          getFiles: () => actionTargetsRef.current.files,
          notify: (message, type) => actionTargetsRef.current.notify(message, type),
          onSelectFile: (fileId) => actionTargetsRef.current.onSelectFile(fileId),
          onSelectHunk: (fileId, hunkIndex) =>
            actionTargetsRef.current.onSelectHunk(fileId, hunkIndex),
          onRevealLine: (fileId, side, line) =>
            actionTargetsRef.current.onRevealLine(fileId, side, line),
        }),
        copyText(text: string) {
          return actionTargetsRef.current.onCopyText?.(text) ?? false;
        },
        notify(message: string, type: ExtensionNotifyType = "info") {
          actionTargetsRef.current.notify(`${extensionId}: ${message}`, type);
        },
        setPresentationScope(scope: ExtensionReviewPresentationScope) {
          return actionTargetsRef.current.presentation.setPresentationScope(scope);
        },
        clearPresentationScope() {
          actionTargetsRef.current.presentation.clearPresentationScope();
        },
      }),
    [actionTargetsRef, extensionId],
  );
  const View = registered.pane.component as (props: ExtensionPaneProps) => ReactNode;
  const viewProps: ExtensionPaneProps = {
    review,
    reviewGeneration,
    files: fileViews,
    selectedFileId,
    selectedHunkIndex,
    placement,
    width,
    height,
    theme: publicTheme,
    keybindings,
    actions,
    currentLine: registered.pane.currentLine ? currentLine : null,
  };
  const filesChrome = paneKey(registered) === HUNK_FILES_PANE_KEY;
  const onMouseDown = (event: TuiMouseEvent) => {
    if (event.button !== MouseButton.LEFT) return;
    onActivateSurface?.(paneKey(registered));
    activatePane(registered, actionTargetsRef.current.notify);
  };
  const box = (children: ReactNode) => (
    <box
      onMouseDown={onMouseDown}
      style={{
        width,
        height,
        flexShrink: 0,
        overflow: "hidden",
        flexDirection: "column",
        backgroundColor: theme.panel,
        ...(filesChrome
          ? {
              border: showTopChrome ? (["top"] as const) : [],
              borderColor: theme.border,
              ...(showTopChrome ? { paddingTop: 1, paddingBottom: 1 } : { paddingBottom: 1 }),
            }
          : {}),
      }}
    >
      {children}
    </box>
  );
  const fallback = onRenderFailure
    ? null
    : filesChrome
      ? box(<text fg={publicTheme.muted}>Files pane unavailable</text>)
      : box(<FlexFileSidebar {...viewProps} />);
  return (
    <ExtensionPaneErrorBoundary
      registered={registered}
      fallback={fallback}
      onError={(error) => {
        const fallbackNotice =
          onRenderFailure || filesChrome ? "" : " • using the built-in files pane";
        actionTargetsRef.current.notify(
          `Extension ${extensionId} pane "${registered.pane.id}" failed rendering • ${describeError(error)}${fallbackNotice}`,
          "warning",
        );
        onRenderFailure?.();
      }}
    >
      {box(<View {...viewProps} />)}
    </ExtensionPaneErrorBoundary>
  );
}

/**
 * Avoid repainting panes that did not opt into current-line updates.
 *
 * Callbacks are left out on purpose: the pane reads them through `actionTargetsRef`. Presentation
 * controls go the same way, but are compared because new ones mean a new extension registry.
 */
const MemoizedExtensionPaneHostView = memo(
  ExtensionPaneHostView,
  (previous, next) =>
    previous.registered === next.registered &&
    previous.review === next.review &&
    previous.reviewGeneration === next.reviewGeneration &&
    previous.fileViews.length === next.fileViews.length &&
    previous.fileViews.every((fileView, index) => fileView === next.fileViews[index]) &&
    previous.presentation === next.presentation &&
    previous.selectedFileId === next.selectedFileId &&
    previous.selectedHunkIndex === next.selectedHunkIndex &&
    previous.placement === next.placement &&
    previous.theme === next.theme &&
    previous.width === next.width &&
    previous.height === next.height &&
    previous.showTopChrome === next.showTopChrome &&
    previous.keybindings === next.keybindings &&
    previous.onActivateSurface === next.onActivateSurface &&
    (!next.registered.pane.currentLine || previous.currentLine === next.currentLine),
);

/**
 * Mounts a pane on the last review facts its `available` accepted.
 *
 * A pane outlives its answer while Hunk asks `available` about a new selection, while current-line
 * paint is pending, and through its exit slide. Those renders keep local state and may move the
 * pane, but the component can rely on its own `available`, so facts it has not accepted never reach
 * it: a throw there would quarantine a pane that did nothing wrong. Bounds, theme, and host actions
 * stay live throughout.
 */
export function ExtensionPaneHost({
  accepted = true,
  availabilityAnswers,
  availabilityRound,
  registered,
  review,
  reviewGeneration,
  fileViews,
  selectedFileId,
  selectedHunkIndex,
  placement,
  currentLine,
  files,
  notify,
  onCopyText,
  onSelectFile,
  onSelectHunk,
  onRevealLine,
  presentation = EMPTY_PRESENTATION_CONTROLS,
  ...host
}: ExtensionPaneHostProps & {
  /** False while the pane awaits, or has lost, acceptance of the current review facts. */
  accepted?: boolean;
  /** With the round, holds a pane that has an `available` until it answers for these facts. */
  availabilityAnswers?: PaneAvailabilityAnswers;
  availabilityRound?: object;
}) {
  const answered = useAnsweredAvailability(registered, availabilityAnswers, availabilityRound);
  const facts = useAcceptedReviewFacts(accepted && answered, {
    registered,
    review,
    reviewGeneration,
    fileViews,
    selectedFileId,
    selectedHunkIndex,
    placement,
    currentLine,
  });

  // Written on every host render, so an action never calls a callback from before the last one, even
  // when nothing the pane shows has changed and its view is skipped.
  const actionTargets: PaneActionTargets = {
    files,
    notify,
    onCopyText,
    onSelectFile,
    onSelectHunk,
    onRevealLine,
    presentation,
  };
  const actionTargetsRef = useRef(actionTargets);
  actionTargetsRef.current = actionTargets;

  return facts ? (
    <MemoizedExtensionPaneHostView
      {...host}
      {...facts}
      presentation={presentation}
      actionTargetsRef={actionTargetsRef}
    />
  ) : null;
}

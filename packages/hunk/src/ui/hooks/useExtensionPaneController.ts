/**
 * Coordinates extension panes as users open, resize, hide, and recover them around the review.
 *
 * Extension commands and the built-in files toggle share logical open choices, while responsive
 * layout only controls whether side panes can occupy terminal space. The controller probes
 * extension availability after commit, quarantines callback or render failures by registration
 * identity, restores the built-in files pane after a failed replacement, and retains current-line
 * panes while the review renderer prepares fresh paint.
 *
 * App supplies terminal geometry, review facts, and capability leases and retains pane rendering.
 * The controller owns pane state and exact layout; it never recreates extension authority or
 * invokes extension code while React renders.
 */

import { MouseButton, type MouseEvent as TuiMouseEvent } from "@opentui/core";
import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { SidebarVisibility } from "../../core/run/commandInputs";
import type {
  ExtensionCurrentLinePaint,
  ExtensionPaneAvailabilityContext,
  ExtensionPaneControls,
} from "../../extension-api/types";
import { HUNK_FILES_PANE_KEY } from "../../extensions/extensionIds";
import { extensionPaneSize } from "../../extensions/panes";
import type { ExtensionLoadResult, RegisteredPane } from "../../extensions/types";
import type { ExtensionCapabilityLease } from "../lib/extensionCapabilityLease";
import {
  applyExtensionCurrentLinePaintUpdate,
  extensionCurrentLinePaintMatchesCursor,
  type ExtensionCurrentLinePaintState,
  type ExtensionCurrentLinePaintUpdate,
} from "../lib/extensionCurrentLine";
import {
  buildSessionPanes,
  initialPaneOpenState,
  planExtensionPanes,
  probeExtensionPaneAvailability,
  reconcilePaneOpenState,
  resolvePaneKey,
  resolvePaneSlotKey,
  type ExtensionPaneLayoutPlan,
  type PaneOpenState,
  type PlannedPane,
  type SessionPane,
} from "../lib/extensionPanes";
import {
  createPaneAvailabilityAnswers,
  type PaneAvailabilityAnswers,
} from "../lib/paneAvailabilityAnswers";
import { resizeSidebarWidth } from "../lib/sidebar";
import { useDistinctState } from "./useDistinctState";

type PaneResizeAxis = "width" | "height";

interface PaneSizeOverride {
  axis: PaneResizeAxis;
  size: number;
}

interface PaneResizeState {
  key: string;
  registered: RegisteredPane;
  placement: SessionPane["placement"];
  origin: number;
  startSize: number;
  maxSize: number;
  minSize: number;
}

interface AvailabilityRequest {
  panes: readonly SessionPane[];
  context: Omit<ExtensionPaneAvailabilityContext, "placement" | "currentLine">;
  currentLine: ExtensionCurrentLinePaint | null;
  retainCurrentLineRegistrations?: ReadonlySet<RegisteredPane>;
  retainedPreferredSizes?: ReadonlyMap<RegisteredPane, number>;
}

/**
 * What the panes last answered. Rendering keeps using these answers while a newer request is being
 * probed, so moving through the review re-renders only when a pane changes its mind. A pane keeps the
 * facts it last accepted until then, which `PaneAvailabilityAnswers` tells it directly.
 */
interface AvailabilitySnapshot {
  /** Panes asked in the last round, or null before the first one. */
  asked: ReadonlySet<RegisteredPane> | null;
  available: ReadonlySet<RegisteredPane>;
  preferredSizes: ReadonlyMap<RegisteredPane, number>;
}

export interface ExtensionPaneController {
  /** Planned registrations free to render the current review facts; others keep their last ones. */
  acceptedPanes: ReadonlySet<RegisteredPane>;
  beginPaneResize: (planned: PlannedPane, event: TuiMouseEvent) => boolean;
  createPaneControls: (extensionId: string) => ExtensionPaneControls;
  currentLinePaint: ExtensionCurrentLinePaint | null;
  currentLinePaintRequested: boolean;
  endPaneResize: (event?: TuiMouseEvent) => void;
  filesPaneVisible: boolean;
  onCurrentLinePaintChange: (update: ExtensionCurrentLinePaintUpdate) => void;
  paneAvailabilityAnswers: PaneAvailabilityAnswers;
  /** Identifies one round of asking the panes whether they are available; each is a new object. */
  paneAvailabilityRound: object;
  paneLayout: ExtensionPaneLayoutPlan;
  paneLayoutSettled: boolean;
  reportPaneRenderFailure: (pane: SessionPane) => void;
  renderSidebar: boolean;
  resizingPaneKey: string | null;
  toggleFilesPane: () => void;
  updatePaneResize: (event: TuiMouseEvent) => void;
}

/** Initialize pane choices while applying the launch-time files-pane and review-info preferences. */
function initialOpenState(
  panes: readonly SessionPane[],
  initialSidebar: SidebarVisibility | undefined,
  initialReviewInfo: boolean | undefined,
): PaneOpenState {
  const initial = initialPaneOpenState(panes);
  const closedKeys = new Set<string>();
  if (initialSidebar === false) {
    closedKeys.add(
      resolvePaneSlotKey({
        panes,
        slotKey: HUNK_FILES_PANE_KEY,
        openKeys: initial.open,
      }),
    );
  }
  // Both review info keys close together: the single-commit summary and the multi-commit list.
  if (initialReviewInfo === false) {
    for (const key of REVIEW_INFO_PANE_KEYS) closedKeys.add(key);
  }
  if (closedKeys.size === 0) return initial;
  return { ...initial, open: initial.open.filter((key) => !closedKeys.has(key)) };
}

/** Bundled review info pane keys that `review_info = false` starts closed. */
const REVIEW_INFO_PANE_KEYS = ["hunk:review-info", "hunk:comparison-review-info"] as const;

/** Return whether one captured drag still owns the exact committed divider. */
function activeResizePane(
  resize: PaneResizeState,
  layout: ExtensionPaneLayoutPlan,
): PlannedPane | undefined {
  return layout.panes.find(
    (planned) =>
      planned.pane.key === resize.key &&
      planned.pane.registered === resize.registered &&
      planned.pane.placement === resize.placement &&
      planned.resizable,
  );
}

/** Format one contained availability failure for the extension warning channel. */
function availabilityFailureMessage(pane: SessionPane, error: unknown): string {
  return `Extension ${pane.registered.extensionId} pane "${pane.registered.pane.id}" availability failed • ${error instanceof Error ? error.message : String(error)}`;
}

/** Return whether two probes accepted the same panes at the same preferred sizes. */
function sameAvailabilityAnswers(
  left: Pick<AvailabilitySnapshot, "available" | "preferredSizes">,
  right: Pick<AvailabilitySnapshot, "available" | "preferredSizes">,
): boolean {
  return (
    left.available.size === right.available.size &&
    left.preferredSizes.size === right.preferredSizes.size &&
    [...left.available].every((registered) => right.available.has(registered)) &&
    [...left.preferredSizes].every(
      ([registered, size]) => right.preferredSizes.get(registered) === size,
    )
  );
}

/** Own pane preferences, availability, recovery, responsive reveal, and resize transitions. */
export function useExtensionPaneController({
  availabilityContext,
  bodyHeight,
  bodyWidth,
  canForceShowSidebar,
  createReviewCapabilityLease,
  currentLineCursor,
  extensions,
  initialReviewInfo,
  initialSidebar,
  minReviewHeight,
  minReviewWidth,
  notifyWarning,
  pagerMode,
  responsiveShowsSidebar,
}: {
  availabilityContext: Omit<ExtensionPaneAvailabilityContext, "placement" | "currentLine">;
  bodyHeight: number;
  bodyWidth: number;
  canForceShowSidebar: boolean;
  createReviewCapabilityLease: () => ExtensionCapabilityLease;
  currentLineCursor: { fileId: string; stableKey: string } | null;
  extensions: ExtensionLoadResult | undefined;
  initialReviewInfo?: boolean;
  initialSidebar: SidebarVisibility | undefined;
  minReviewHeight: number;
  minReviewWidth: number;
  notifyWarning: (message: string) => void;
  pagerMode: boolean;
  responsiveShowsSidebar: boolean;
}): ExtensionPaneController {
  const sessionPanes = useMemo(() => buildSessionPanes(extensions), [extensions]);
  const [paneOpenState, setPaneOpenState] = useState(() =>
    initialOpenState(sessionPanes, initialSidebar, initialReviewInfo),
  );
  const [paneSizeOverrides, setPaneSizeOverrides] = useState<Record<string, PaneSizeOverride>>({});
  const [paneResize, setPaneResize] = useState<PaneResizeState | null>(null);
  const [revealedEdges, setRevealedEdges] = useState(() => {
    const filesKey = resolvePaneSlotKey({
      panes: sessionPanes,
      slotKey: HUNK_FILES_PANE_KEY,
      openKeys: initialOpenState(sessionPanes, initialSidebar, initialReviewInfo).open,
    });
    const edge = sessionPanes.find((pane) => pane.key === filesKey)?.placement;
    const revealFiles = !pagerMode && initialSidebar === true;
    return { left: revealFiles && edge === "left", right: revealFiles && edge === "right" };
  });
  const [currentLinePaintState, setCurrentLinePaintState] =
    useDistinctState<ExtensionCurrentLinePaintState>({
      status: "unavailable",
      fileId: null,
      cursorKey: null,
      paint: null,
    });
  const [paneFailureEpoch, setPaneFailureEpoch] = useState(0);
  const [availabilitySnapshot, setAvailabilitySnapshot] = useDistinctState<AvailabilitySnapshot>({
    asked: null,
    available: new Set(),
    preferredSizes: new Map(),
  });

  const sessionPanesRef = useRef(sessionPanes);
  const paneOpenStateRef = useRef(paneOpenState);
  const paneLayoutRef = useRef<ExtensionPaneLayoutPlan | null>(null);
  const paneResizeRef = useRef<PaneResizeState | null>(null);
  const responsiveRef = useRef({ canForceShowSidebar, responsiveShowsSidebar });
  const retainedCurrentLinePaneRegistrationsRef = useRef<ReadonlySet<RegisteredPane>>(new Set());
  const quarantinedRef = useRef(new WeakSet<RegisteredPane>());
  const renderFailedFilesReplacementRef = useRef<RegisteredPane | null>(null);
  const reportedAvailabilityFailuresRef = useRef(new WeakSet<RegisteredPane>());
  const [availabilityAnswers] = useState(createPaneAvailabilityAnswers);
  const lastAvailabilityProbeRef = useRef<{
    request: AvailabilityRequest;
    available: ReadonlySet<RegisteredPane>;
    preferredSizes: ReadonlyMap<RegisteredPane, number>;
  } | null>(null);

  // Reconcile registrations before committed controls can observe the new pane set.
  const committedPaneOpenState = useMemo(
    () => reconcilePaneOpenState(sessionPanes, paneOpenState),
    [paneOpenState, sessionPanes],
  );

  // Publish pane and responsive facts only after the matching render commits.
  useLayoutEffect(() => {
    sessionPanesRef.current = sessionPanes;
    paneOpenStateRef.current = committedPaneOpenState;
    responsiveRef.current = { canForceShowSidebar, responsiveShowsSidebar };
    if (committedPaneOpenState !== paneOpenState) setPaneOpenState(committedPaneOpenState);
  }, [
    canForceShowSidebar,
    committedPaneOpenState,
    paneOpenState,
    responsiveShowsSidebar,
    sessionPanes,
  ]);

  const currentLinePaintMatchesCursor = extensionCurrentLinePaintMatchesCursor(
    currentLinePaintState,
    currentLineCursor,
  );
  const currentLinePaint = currentLinePaintMatchesCursor ? currentLinePaintState.paint : null;
  const currentLinePaintPending =
    currentLinePaintState.status === "pending" ||
    (currentLinePaintState.status === "ready" && !currentLinePaintMatchesCursor);
  const currentLinePaintRequested = sessionPanes.some(
    (pane) =>
      committedPaneOpenState.open.includes(pane.key) && pane.registered.pane.currentLine === true,
  );

  const onCurrentLinePaintChange = useCallback((update: ExtensionCurrentLinePaintUpdate) => {
    setCurrentLinePaintState((current) => applyExtensionCurrentLinePaintUpdate(current, update));
  }, []);

  // Reveal only the requested edge; the opposite edge retains its responsive preference.
  const revealSidebarEdge = useCallback(
    (edge: "left" | "right") => {
      if (!pagerMode && responsiveRef.current.responsiveShowsSidebar) return;
      setRevealedEdges((current) => (current[edge] ? current : { ...current, [edge]: true }));
    },
    [pagerMode],
  );

  const cancelResize = useCallback((key?: string) => {
    const active = paneResizeRef.current;
    if (!active || (key && active.key !== key)) return;
    paneResizeRef.current = null;
    setPaneResize(null);
  }, []);

  // Update logical open state and cancel any drag owned by a pane being closed.
  const setPaneOpen = useCallback(
    (key: string, nextOpen: boolean | "toggle") => {
      const committedOpen = paneOpenStateRef.current.open.includes(key);
      const committedNext = nextOpen === "toggle" ? !committedOpen : nextOpen;
      if (!committedNext) cancelResize(key);
      setPaneOpenState((current) => {
        const reconciled = reconcilePaneOpenState(sessionPanesRef.current, current);
        const isOpen = reconciled.open.includes(key);
        const resolved = nextOpen === "toggle" ? !isOpen : nextOpen;
        if (resolved === isOpen) return reconciled;
        return {
          known: reconciled.known,
          open: resolved
            ? [...reconciled.open, key]
            : reconciled.open.filter((open) => open !== key),
        };
      });
    },
    [cancelResize],
  );

  // Give each extension controls scoped to its own panes and current review lease.
  const createPaneControls = useCallback(
    (extensionId: string): ExtensionPaneControls => {
      const lease = createReviewCapabilityLease();
      const hasAuthority = (method: string) => {
        if (lease.isLive()) return true;
        notifyWarning(
          `Extension ${extensionId} ${method} ignored — the review session was reloaded`,
        );
        return false;
      };
      const resolve = (method: string, id: string) => {
        const key = resolvePaneKey(sessionPanesRef.current, extensionId, id);
        if (!key) {
          notifyWarning(`Extension ${extensionId} ${method} targeted unknown pane "${id}"`);
        }
        return key;
      };
      const revealIfSide = (key: string) => {
        const pane = sessionPanesRef.current.find((entry) => entry.key === key);
        if (pane?.placement === "left" || pane?.placement === "right") {
          revealSidebarEdge(pane.placement);
        }
      };
      return {
        open(id) {
          if (!hasAuthority("panes.open")) return;
          const key = resolve("panes.open", id);
          if (!key) return;
          setPaneOpen(key, true);
          revealIfSide(key);
        },
        close(id) {
          if (!hasAuthority("panes.close")) return;
          const key = resolve("panes.close", id);
          if (key) setPaneOpen(key, false);
        },
        toggle(id) {
          if (!hasAuthority("panes.toggle")) return;
          const key = resolve("panes.toggle", id);
          if (!key) return;
          const opens = !paneOpenStateRef.current.open.includes(key);
          setPaneOpen(key, "toggle");
          if (opens) revealIfSide(key);
        },
        isOpen(id) {
          if (!lease.isLive()) return false;
          const key = resolvePaneKey(sessionPanesRef.current, extensionId, id);
          return key !== undefined && paneOpenStateRef.current.open.includes(key);
        },
        isVisible(id) {
          if (!lease.isLive()) return false;
          const key = resolvePaneKey(sessionPanesRef.current, extensionId, id);
          return (
            key !== undefined &&
            (paneLayoutRef.current?.panes.some(({ pane }) => pane.key === key) ?? false)
          );
        },
      };
    },
    [createReviewCapabilityLease, notifyWarning, revealSidebarEdge, setPaneOpen],
  );

  /** Apply responsive visibility and explicit reveal independently to each side edge. */
  const edgeVisible = (edge: "left" | "right") =>
    (!pagerMode && responsiveShowsSidebar) || (revealedEdges[edge] && canForceShowSidebar);
  const failedFilesReplacement = sessionPanes.find(
    (pane) =>
      (committedPaneOpenState.open.includes(pane.key) ||
        (pane.registered === renderFailedFilesReplacementRef.current &&
          committedPaneOpenState.open.includes(HUNK_FILES_PANE_KEY))) &&
      pane.registered.pane.replaces === HUNK_FILES_PANE_KEY &&
      quarantinedRef.current.has(pane.registered),
  );
  const effectiveOpenPaneKeys = committedPaneOpenState.open.filter((key) => {
    const pane = sessionPanes.find((entry) => entry.key === key);
    return pane?.placement === "left" || pane?.placement === "right"
      ? edgeVisible(pane.placement)
      : true;
  });
  // Restore the failed files role without revealing other panes on the fallback edge.
  if (
    failedFilesReplacement &&
    (failedFilesReplacement.placement === "left" || failedFilesReplacement.placement === "right"
      ? edgeVisible(failedFilesReplacement.placement)
      : true) &&
    !effectiveOpenPaneKeys.includes(HUNK_FILES_PANE_KEY)
  ) {
    effectiveOpenPaneKeys.push(HUNK_FILES_PANE_KEY);
  }

  const candidatePanes = sessionPanes.filter(
    (pane) =>
      effectiveOpenPaneKeys.includes(pane.key) && !quarantinedRef.current.has(pane.registered),
  );
  const availabilityRequest = useMemo<AvailabilityRequest>(
    () => ({
      panes: candidatePanes,
      context: availabilityContext,
      currentLine: currentLinePaint,
      ...(currentLinePaintPending
        ? {
            retainCurrentLineRegistrations: retainedCurrentLinePaneRegistrationsRef.current,
            retainedPreferredSizes: lastAvailabilityProbeRef.current?.preferredSizes,
          }
        : {}),
    }),
    [
      availabilityContext.review,
      availabilityContext.files,
      availabilityContext.selectedFileId,
      availabilityContext.selectedHunkIndex,
      currentLinePaint,
      currentLinePaintPending,
      effectiveOpenPaneKeys.join("\0"),
      paneFailureEpoch,
      sessionPanes,
    ],
  );

  // Probe availability after commit and quarantine callbacks that throw.
  useLayoutEffect(() => {
    let available: ReadonlySet<RegisteredPane>;
    let preferredSizes: ReadonlyMap<RegisteredPane, number>;
    let quarantined = false;
    const cached = lastAvailabilityProbeRef.current;
    if (cached?.request === availabilityRequest) {
      available = cached.available;
      preferredSizes = cached.preferredSizes;
    } else {
      const probe = probeExtensionPaneAvailability(availabilityRequest);
      available = probe.available;
      preferredSizes = probe.preferredSizes;
      quarantined = probe.failures.length > 0;
      for (const failure of probe.failures) {
        quarantinedRef.current.add(failure.pane.registered);
        if (!reportedAvailabilityFailuresRef.current.has(failure.pane.registered)) {
          reportedAvailabilityFailuresRef.current.add(failure.pane.registered);
          notifyWarning(availabilityFailureMessage(failure.pane, failure.error));
        }
      }
      lastAvailabilityProbeRef.current = {
        request: availabilityRequest,
        available,
        preferredSizes,
      };
    }
    availabilityAnswers.publish(availabilityRequest, available);
    setAvailabilitySnapshot((current) =>
      !quarantined &&
      current.asked?.size === availabilityRequest.panes.length &&
      availabilityRequest.panes.every(({ registered }) => current.asked?.has(registered)) &&
      sameAvailabilityAnswers(current, { available, preferredSizes })
        ? current
        : {
            asked: new Set(availabilityRequest.panes.map(({ registered }) => registered)),
            available,
            preferredSizes,
          },
    );
  }, [availabilityAnswers, availabilityRequest, notifyWarning]);

  /** Report whether a pane stays planned for pending paint without a fresh `available` answer. */
  const retainedForPendingPaint = (registered: RegisteredPane) =>
    currentLinePaintPending && retainedCurrentLinePaneRegistrationsRef.current.has(registered);

  // Keep accepted current-line panes mounted while fresh paint is being prepared.
  const acceptedOpenPaneKeys = effectiveOpenPaneKeys.filter((key) => {
    const pane = sessionPanes.find((entry) => entry.key === key);
    if (!pane || quarantinedRef.current.has(pane.registered)) return false;
    if (retainedForPendingPaint(pane.registered)) return true;
    if (!pane.registered.pane.available) return true;
    return availabilitySnapshot.available.has(pane.registered);
  });

  // A pane that was never asked is planned as absent, or at its default size. That plan must not
  // count as one the user has seen: the plan that follows its answer would slide the pane in after a
  // resize or reload instead of just showing it, or cut its slide short to correct the size.
  const paneLayoutSettled =
    availabilitySnapshot.asked !== null &&
    candidatePanes.every(
      ({ registered }) =>
        (!registered.pane.available && !registered.pane.preferredSize) ||
        availabilitySnapshot.asked?.has(registered) === true,
    );

  // A same-key reload may move a pane between axes; never reinterpret columns as rows.
  const paneSizes = useMemo(() => {
    const sizes: Record<string, number> = {};
    for (const pane of sessionPanes) {
      const override = paneSizeOverrides[pane.key];
      const axis: PaneResizeAxis =
        pane.placement === "left" || pane.placement === "right" ? "width" : "height";
      if (override?.axis === axis) sizes[pane.key] = override.size;
    }
    return sizes;
  }, [paneSizeOverrides, sessionPanes]);

  // Opening or closing a pane asks the panes again, and that round's answers arrive as a new map even
  // when they say the same. Compare the sizes the plan reads: a new plan would end the slide that the
  // same key press started.
  const plannedPreferredSizes = sessionPanes
    .filter(({ key }) => acceptedOpenPaneKeys.includes(key))
    .map(({ registered }) => availabilitySnapshot.preferredSizes.get(registered) ?? "")
    .join(",");

  // Compute geometry from accepted panes only; extension callbacks never run here.
  const paneLayout = useMemo(
    () =>
      planExtensionPanes({
        panes: sessionPanes,
        openKeys: acceptedOpenPaneKeys,
        sizes: paneSizes,
        preferredSizes: availabilitySnapshot.preferredSizes,
        bodyWidth,
        bodyHeight,
        minReviewWidth,
        minReviewHeight,
      }),
    [
      acceptedOpenPaneKeys.join("\0"),
      bodyHeight,
      bodyWidth,
      minReviewHeight,
      minReviewWidth,
      paneSizes,
      plannedPreferredSizes,
      sessionPanes,
    ],
  );

  // A pane retained for pending paint keeps its rectangle, but `available` has not been asked about
  // these facts, so its component must stay on the ones it last accepted.
  const acceptedPanes = new Set(
    paneLayout.panes
      .map(({ pane }) => pane.registered)
      .filter((registered) => !registered.pane.available || !retainedForPendingPaint(registered)),
  );

  useLayoutEffect(() => {
    paneLayoutRef.current = paneLayout;
    paneResizeRef.current = paneResize;
    if (paneResize && !activeResizePane(paneResize, paneLayout)) cancelResize();
  }, [cancelResize, paneLayout, paneResize]);

  useLayoutEffect(() => {
    if (currentLinePaintPending) return;
    retainedCurrentLinePaneRegistrationsRef.current = new Set(
      paneLayout.panes
        .filter(({ pane }) => pane.registered.pane.currentLine === true)
        .map(({ pane }) => pane.registered),
    );
  }, [currentLinePaintPending, paneLayout]);

  // Toggle the active files slot, including the built-in fallback for a failed replacement.
  const toggleFilesPane = useCallback(() => {
    const panes = sessionPanesRef.current;
    const logicalOpenKeys = paneOpenStateRef.current.open;
    const visibleKeys = paneLayoutRef.current?.panes.map(({ pane }) => pane.key) ?? [];
    const visibleFilesPaneKey = resolvePaneSlotKey({
      panes,
      slotKey: HUNK_FILES_PANE_KEY,
      openKeys: visibleKeys,
      quarantined: quarantinedRef.current,
    });
    if (visibleKeys.includes(visibleFilesPaneKey) && visibleFilesPaneKey === HUNK_FILES_PANE_KEY) {
      if (logicalOpenKeys.includes(HUNK_FILES_PANE_KEY)) {
        setPaneOpen(HUNK_FILES_PANE_KEY, false);
        return;
      }
      const failedReplacement = panes.find(
        (pane) =>
          logicalOpenKeys.includes(pane.key) &&
          pane.registered.pane.replaces === HUNK_FILES_PANE_KEY &&
          quarantinedRef.current.has(pane.registered),
      );
      if (failedReplacement) {
        setPaneOpen(failedReplacement.key, false);
        return;
      }
    }

    const filesPaneKey = resolvePaneSlotKey({
      panes,
      slotKey: HUNK_FILES_PANE_KEY,
      openKeys: logicalOpenKeys,
      quarantined: quarantinedRef.current,
    });
    const filesPane = panes.find((pane) => pane.key === filesPaneKey);
    const usesSidebarArea = filesPane?.placement === "left" || filesPane?.placement === "right";
    const responsive = responsiveRef.current;
    const edge = filesPane?.placement === "right" ? "right" : "left";
    const areaVisible =
      (!pagerMode && responsive.responsiveShowsSidebar) ||
      (revealedEdges[edge] && responsive.canForceShowSidebar);
    if (usesSidebarArea && !areaVisible) {
      setPaneOpen(filesPaneKey, true);
      revealSidebarEdge(edge);
      return;
    }
    setPaneOpen(filesPaneKey, "toggle");
  }, [pagerMode, revealedEdges, revealSidebarEdge, setPaneOpen]);

  // Quarantine a pane that failed to render and restore the built-in files pane if needed.
  const reportPaneRenderFailure = useCallback(
    (pane: SessionPane) => {
      quarantinedRef.current.add(pane.registered);
      cancelResize(pane.key);
      if (pane.registered.pane.replaces === HUNK_FILES_PANE_KEY) {
        // Keep recovery tied to this registration and its edge, not every left pane.
        renderFailedFilesReplacementRef.current = pane.registered;
        setPaneOpen(pane.key, false);
        setPaneOpen(HUNK_FILES_PANE_KEY, true);
      }
      setPaneFailureEpoch((value) => value + 1);
    },
    [cancelResize, setPaneOpen],
  );

  // Start a drag only for the divider still owned by this exact pane registration.
  const beginPaneResize = useCallback(
    (planned: PlannedPane, event: TuiMouseEvent): boolean => {
      if (event.button !== MouseButton.LEFT || !planned.resizable) return false;
      const committed = paneLayoutRef.current?.panes.find(
        (entry) =>
          entry.pane.key === planned.pane.key &&
          entry.pane.registered === planned.pane.registered &&
          entry.pane.placement === planned.pane.placement &&
          entry.resizable,
      );
      if (!committed) return false;
      const vertical = committed.pane.placement === "left" || committed.pane.placement === "right";
      const spec = extensionPaneSize(committed.pane.registered.pane, committed.pane.placement);
      const currentSize = vertical ? committed.bounds.width : committed.bounds.height;
      const layout = paneLayoutRef.current!;
      const resize: PaneResizeState = {
        key: committed.pane.key,
        registered: committed.pane.registered,
        placement: committed.pane.placement,
        origin: vertical ? event.x : event.y,
        startSize: currentSize,
        maxSize: Math.min(
          spec.max ?? Number.MAX_SAFE_INTEGER,
          currentSize +
            Math.max(
              0,
              vertical
                ? layout.reviewBounds.width - minReviewWidth
                : layout.reviewBounds.height - minReviewHeight,
            ),
        ),
        minSize: spec.min ?? 1,
      };
      paneResizeRef.current = resize;
      setPaneResize(resize);
      event.preventDefault();
      event.stopPropagation();
      return true;
    },
    [minReviewHeight, minReviewWidth],
  );

  // Resize along the pane's axis while preserving the review's minimum bounds.
  const updatePaneResize = useCallback(
    (event: TuiMouseEvent) => {
      const resize = paneResizeRef.current;
      const layout = paneLayoutRef.current;
      if (!resize || !layout) return;
      const planned = activeResizePane(resize, layout);
      if (!planned) {
        cancelResize();
        return;
      }
      const vertical = resize.placement === "left" || resize.placement === "right";
      const currentSize = vertical ? planned.bounds.width : planned.bounds.height;
      const currentMax =
        currentSize +
        Math.max(
          0,
          vertical
            ? layout.reviewBounds.width - minReviewWidth
            : layout.reviewBounds.height - minReviewHeight,
        );
      const position = vertical ? event.x : event.y;
      const inverted = resize.placement === "right" || resize.placement === "bottom";
      const next = inverted
        ? resizeSidebarWidth(
            resize.startSize,
            position,
            resize.origin,
            resize.minSize,
            Math.min(resize.maxSize, currentMax),
          )
        : resizeSidebarWidth(
            resize.startSize,
            resize.origin,
            position,
            resize.minSize,
            Math.min(resize.maxSize, currentMax),
          );
      const axis: PaneResizeAxis = vertical ? "width" : "height";
      setPaneSizeOverrides((current) => {
        const previous = current[resize.key];
        return previous?.axis === axis && previous.size === next
          ? current
          : { ...current, [resize.key]: { axis, size: next } };
      });
      event.preventDefault();
      event.stopPropagation();
    },
    [cancelResize, minReviewHeight, minReviewWidth],
  );

  // End the active drag and release mouse event ownership.
  const endPaneResize = useCallback((event?: TuiMouseEvent) => {
    if (!paneResizeRef.current) return;
    paneResizeRef.current = null;
    setPaneResize(null);
    event?.preventDefault();
    event?.stopPropagation();
  }, []);

  const visiblePaneKeys = paneLayout.panes.map(({ pane }) => pane.key);
  const visibleFilesPaneKey = resolvePaneSlotKey({
    panes: sessionPanes,
    slotKey: HUNK_FILES_PANE_KEY,
    openKeys: visiblePaneKeys,
    quarantined: quarantinedRef.current,
  });

  return {
    acceptedPanes,
    beginPaneResize,
    createPaneControls,
    currentLinePaint,
    currentLinePaintRequested,
    endPaneResize,
    filesPaneVisible: visiblePaneKeys.includes(visibleFilesPaneKey),
    onCurrentLinePaintChange,
    paneAvailabilityAnswers: availabilityAnswers,
    paneAvailabilityRound: availabilityRequest,
    paneLayout,
    paneLayoutSettled,
    reportPaneRenderFailure,
    renderSidebar: paneLayout.panes.some(
      ({ pane }) => pane.placement === "left" || pane.placement === "right",
    ),
    resizingPaneKey: paneResize?.key ?? null,
    toggleFilesPane,
    updatePaneResize,
  };
}

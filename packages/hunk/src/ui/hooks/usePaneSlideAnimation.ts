/**
 * Animates one pane visibility change while semantic pane planning remains immediate.
 *
 * The hook retains an exiting pane only in its presentation projection and moves the other panes
 * and review geometry in the same timeline. Terminal resize, pane resize, broader registration
 * changes, and the first mounted layout snap directly to the semantic plan: they present it in the
 * render that receives it, so only a slide costs renders of its own. Asking the panes again whether
 * they are available, as every selection change does, ends a running slide the same way.
 */

import { useTimeline } from "@opentui/react";
import { useLayoutEffect, useReducer, useRef } from "react";
import type { ExtensionPaneLayoutPlan } from "../lib/extensionPanes";
import {
  interpolatePaneLayout,
  paneLayoutGeometryEqual,
  paneSlideAnimationDuration,
  paneSlideFrameDue,
  paneVisibilityTransitionKey,
} from "../lib/paneSlide";

interface PaneSlideAnimationOptions {
  bodyHeight: number;
  bodyWidth: number;
  enabled: boolean;
  paneAvailabilityRound: object;
  paneLayout: ExtensionPaneLayoutPlan;
  paneLayoutSettled: boolean;
  resizing: boolean;
}

interface LayoutSnapshot {
  bodyHeight: number;
  bodyWidth: number;
  paneAvailabilityRound: object;
  paneLayout: ExtensionPaneLayoutPlan;
}

interface ActiveTransition {
  from: ExtensionPaneLayoutPlan;
  to: ExtensionPaneLayoutPlan;
  paneKey: string;
}

interface PaneSlidePresentation {
  animating: boolean;
  layout: ExtensionPaneLayoutPlan;
}

/** Return the pane that slides between two committed plans, or null when the change snaps. */
function slidingPaneKey(
  previous: LayoutSnapshot | null,
  next: LayoutSnapshot,
  active: ActiveTransition | null,
  canSlide: boolean,
): string | null {
  if (
    !canSlide ||
    previous === null ||
    previous.bodyHeight !== next.bodyHeight ||
    previous.bodyWidth !== next.bodyWidth
  ) {
    return null;
  }

  const paneKey = paneVisibilityTransitionKey(previous.paneLayout, next.paneLayout);
  const interruptsAnotherPane =
    active !== null &&
    active.paneKey !== paneKey &&
    previous.paneAvailabilityRound === next.paneAvailabilityRound;
  return interruptsAnotherPane ? null : paneKey;
}

/** Return the presentation pane plan and whether its geometry is still moving. */
export function usePaneSlideAnimation({
  bodyHeight,
  bodyWidth,
  enabled,
  paneAvailabilityRound,
  paneLayout,
  paneLayoutSettled,
  resizing,
}: PaneSlideAnimationOptions): PaneSlidePresentation {
  const duration = paneSlideAnimationDuration(enabled);
  const timeline = useTimeline({
    autoplay: false,
    duration: Math.max(1, duration),
  });
  const [, presentSlide] = useReducer((frame: number) => frame + 1, 0);
  const presentedLayoutRef = useRef(paneLayout);
  const semanticSnapshotRef = useRef<LayoutSnapshot | null>(null);
  const activeTransitionRef = useRef<ActiveTransition | null>(null);
  const lastPresentedAtRef = useRef(Number.NEGATIVE_INFINITY);
  const timelineConfiguredRef = useRef(false);

  useLayoutEffect(() => {
    if (timelineConfiguredRef.current) return;
    timelineConfiguredRef.current = true;
    timeline.add(
      { progress: 0 },
      {
        progress: 1,
        duration,
        ease: "outQuad",
        onUpdate: (animation) => {
          const transition = activeTransitionRef.current;
          if (!transition) return;
          const now = performance.now();
          if (!paneSlideFrameDue(lastPresentedAtRef.current, now)) return;
          lastPresentedAtRef.current = now;
          const nextLayout = interpolatePaneLayout(
            transition.from,
            transition.to,
            transition.paneKey,
            animation.progress,
          );
          if (paneLayoutGeometryEqual(presentedLayoutRef.current, nextLayout)) return;
          presentedLayoutRef.current = nextLayout;
          presentSlide();
        },
        onComplete: () => {
          const transition = activeTransitionRef.current;
          if (!transition) return;
          activeTransitionRef.current = null;
          presentedLayoutRef.current = transition.to;
          presentSlide();
        },
      },
    );
  }, [duration, timeline]);

  const canSlide = duration > 0 && !resizing;

  useLayoutEffect(() => {
    if (!paneLayoutSettled) {
      activeTransitionRef.current = null;
      timeline.pause();
      if (semanticSnapshotRef.current === null) presentedLayoutRef.current = paneLayout;
      return;
    }

    const next = { bodyHeight, bodyWidth, paneAvailabilityRound, paneLayout };
    const paneKey = slidingPaneKey(
      semanticSnapshotRef.current,
      next,
      activeTransitionRef.current,
      canSlide,
    );
    semanticSnapshotRef.current = next;

    if (paneKey === null) {
      const interrupted = activeTransitionRef.current !== null;
      activeTransitionRef.current = null;
      timeline.pause();
      presentedLayoutRef.current = paneLayout;
      // This render still described the slide it ends as moving.
      if (interrupted) presentSlide();
      return;
    }

    activeTransitionRef.current = { from: presentedLayoutRef.current, to: paneLayout, paneKey };
    lastPresentedAtRef.current = Number.NEGATIVE_INFINITY;
    timeline.restart();
  }, [
    bodyHeight,
    bodyWidth,
    canSlide,
    paneAvailabilityRound,
    paneLayout,
    paneLayoutSettled,
    timeline,
  ]);

  // Decide here what the effect above will do with this plan, so a plan that snaps is presented now
  // and a plan that slides keeps the layout it slides away from.
  const committed = semanticSnapshotRef.current;
  const planChanged =
    committed === null ||
    committed.paneLayout !== paneLayout ||
    committed.paneAvailabilityRound !== paneAvailabilityRound ||
    committed.bodyHeight !== bodyHeight ||
    committed.bodyWidth !== bodyWidth;
  const sliding = planChanged
    ? slidingPaneKey(
        committed,
        { bodyHeight, bodyWidth, paneAvailabilityRound, paneLayout },
        activeTransitionRef.current,
        canSlide,
      ) !== null
    : activeTransitionRef.current !== null;
  const awaitingPlan = !paneLayoutSettled && committed !== null;

  return {
    animating: activeTransitionRef.current !== null,
    layout: sliding || awaitingPlan ? presentedLayoutRef.current : paneLayout,
  };
}

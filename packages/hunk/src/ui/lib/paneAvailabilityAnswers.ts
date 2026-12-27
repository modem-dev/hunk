import type { RegisteredPane } from "../../extensions/types";

/**
 * Tells mounted panes which review facts their `available` has accepted.
 *
 * Hunk asks every pane again after each selection change. Most answers stay the same, so nothing
 * above the panes needs to render, but a pane must not show the new facts before it has answered.
 * Each mounted pane therefore watches its own answer here.
 */
export interface PaneAvailabilityAnswers {
  /** Return whether a pane accepted the facts of exactly this round. */
  accepts: (registered: RegisteredPane, round: object) => boolean;
  /** Record the panes that accepted one round of facts. */
  publish: (round: object, available: ReadonlySet<RegisteredPane>) => void;
  subscribe: (listener: () => void) => () => void;
}

/** Create the answers for one pane workspace, with no round answered yet. */
export function createPaneAvailabilityAnswers(): PaneAvailabilityAnswers {
  const listeners = new Set<() => void>();
  let answeredRound: object | null = null;
  let accepted: ReadonlySet<RegisteredPane> = new Set();

  return {
    accepts: (registered, round) => round === answeredRound && accepted.has(registered),
    publish(round, available) {
      answeredRound = round;
      accepted = available;
      for (const listener of listeners) listener();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

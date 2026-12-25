/**
 * Watches one reloadable review input and asks for a refresh when its content changes.
 *
 * The terminal's watch hook and a headless review session both arm this for the input they
 * currently show, and arm it again after every reload with the watch they already hold. It
 * resolves the input's watch plan, starts the observer and the debounced signature controller,
 * and reports refresh failures without stopping the watch. A reload whose plan is unchanged keeps
 * the running observer: every saved edit reloads, and observing a large tree again means
 * scanning all of it. It renders nothing and owns no reload logic: `refresh` is the caller's
 * route into its reload coordinator.
 */
import { isDeepStrictEqual } from "node:util";
import {
  createWatchController,
  type WatchControllerClock,
  type WatchEventSourceCallbacks,
} from "./controller";
import { createWatchEventSource } from "./observer";
import { resolveWatchPlan, type WatchPlan } from "./plan";
import { computeWatchSignature } from "./signature";
import type { CliInput } from "../run/commandInputs";
import type { VcsCatalog } from "../vcs/types";

/** Where a watched input was loaded, as the review's reload context records it. */
export interface WatchedInputContext {
  cwd: string;
  repoRoot?: string;
  initialWatchSignature?: string;
  vcsCatalog?: VcsCatalog;
}

/** Injectable watch dependencies; tests replace the clock, signatures, plans, and observers. */
export interface WatchedInputRuntime {
  clock?: WatchControllerClock;
  getSignature?: (
    input: CliInput,
    context: WatchedInputContext & { signal?: AbortSignal },
  ) => string | Promise<string>;
  resolvePlan?: (input: CliInput, context: WatchedInputContext) => WatchPlan | null;
  createEventSource?: (plan: WatchPlan, callbacks: WatchEventSourceCallbacks) => { close(): void };
}

const DIRECT_FILE_WATCH_SAFETY_CHECK_MS = 2_000;

/** Return whether a watch plan needs the short file-stat safety check. */
function hasDirectFileContent(plan: WatchPlan) {
  return plan.targets.some(
    (target) => target.kind === "directory-entries" && target.sources.includes("content"),
  );
}

export interface InputWatchOptions {
  input: CliInput;
  reloadContext: WatchedInputContext;
  onReloadPending?: () => void;
  refresh: () => void | Promise<void>;
  runtime?: WatchedInputRuntime;
}

/** One running input watch, owned by the caller until it closes it or re-arms it. */
export interface InputWatch {
  close(): void;
  /** Follow a reload in place when it needs the same observer; returns false when it does not. */
  adopt(plan: WatchPlan, options: InputWatchOptions): boolean;
}

/** Start the observer and controller for one resolved plan. */
function createInputWatch(plan: WatchPlan, initialOptions: InputWatchOptions): InputWatch {
  // Callbacks read the options of the latest reload, not of the one that started the observer.
  let current = initialOptions;
  const runtime = initialOptions.runtime ?? {};
  const eventSourceFactory = runtime.createEventSource
    ? (callbacks: WatchEventSourceCallbacks) => runtime.createEventSource!(plan, callbacks)
    : createWatchEventSource(plan);
  const controller = createWatchController({
    clock: runtime.clock,
    createEventSource: eventSourceFactory,
    getSignature: (signal) =>
      (runtime.getSignature ?? computeWatchSignature)(current.input, {
        ...current.reloadContext,
        signal,
      }),
    healthyCheckMs: hasDirectFileContent(plan) ? DIRECT_FILE_WATCH_SAFETY_CHECK_MS : undefined,
    initialSignature: initialOptions.reloadContext.initialWatchSignature,
    onReloadPending: () => current.onReloadPending?.(),
    pollOnly: plan.coverage === "poll-only",
    refresh: () => current.refresh(),
    reportError: (error) => console.error("Failed to auto-reload the current diff.", error),
  });

  return {
    close: () => controller.close(),
    adopt(nextPlan, nextOptions) {
      if (nextOptions.runtime !== initialOptions.runtime) return false;
      if (!isDeepStrictEqual(nextPlan, plan)) return false;
      const previous = current;
      // Rebasing can start a check at once, which must read the reloaded input.
      current = nextOptions;
      if (controller.rebase(nextOptions.reloadContext.initialWatchSignature)) return true;
      current = previous;
      return false;
    },
  };
}

/**
 * Watch one input, continuing `previous` when the reload it follows left the watch plan unchanged
 * and closing it otherwise. Returns nothing when the input has no watch plan or the plan could not
 * be resolved (reported, not thrown).
 */
export function startInputWatch(
  options: InputWatchOptions,
  previous?: InputWatch,
): InputWatch | undefined {
  let plan: WatchPlan | null;
  try {
    plan = (options.runtime?.resolvePlan ?? resolveWatchPlan)(options.input, options.reloadContext);
  } catch (error) {
    previous?.close();
    console.error("Failed to initialize watch mode.", error);
    return undefined;
  }
  if (plan && previous?.adopt(plan, options)) return previous;
  previous?.close();
  return plan ? createInputWatch(plan, options) : undefined;
}

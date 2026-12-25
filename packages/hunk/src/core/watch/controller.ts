export type WatchControllerPhase =
  | "starting"
  | "idle"
  | "debouncing"
  | "checking"
  | "refreshing"
  | "closed";

export interface WatchControllerClock {
  now(): number;
  setTimeout(callback: () => void, delayMs: number): unknown;
  clearTimeout(handle: unknown): void;
}

export interface WatchEventSource {
  close(): void;
}

export interface WatchEventSourceCallbacks {
  onEvent(): void;
  onError(error: unknown): void;
  onReady?(): void;
  /**
   * Report that startup is still advancing (for example one more directory registered) so a
   * large tree keeps its watcher instead of timing out on total startup duration. Progress only
   * matters while the source is still starting; readiness is still signalled once via onReady.
   */
  onProgress?(): void;
}

export const DEFAULT_WATCH_EVENT_SOURCE_STARTUP_TIMEOUT_MS = 2_000;
export const WATCH_EVENT_SOURCE_STARTUP_TIMEOUT_CODE = "HUNK_WATCH_EVENT_SOURCE_STARTUP_TIMEOUT";

export interface WatchControllerOptions {
  /** Baseline captured before content loading; if absent, the first check must refresh. */
  initialSignature?: string;
  getSignature: (signal: AbortSignal) => string | Promise<string>;
  refresh: () => void | Promise<void>;
  /** A source event arrived and a debounced signature check is now pending. */
  onReloadPending?: () => void;
  clock?: WatchControllerClock;
  createEventSource?: (callbacks: WatchEventSourceCallbacks) => WatchEventSource;
  pollOnly?: boolean;
  reportError?: (error: unknown) => void;
  quietDelayMs?: number;
  maximumDelayMs?: number;
  healthyCheckMs?: number;
  degradedCheckMs?: number;
  duplicateErrorIntervalMs?: number;
  startupTimeoutMs?: number;
}

export interface WatchControllerState {
  phase: WatchControllerPhase;
  dirty: boolean;
  degraded: boolean;
  appliedSignature: string | undefined;
}

export interface WatchController {
  close(): void;
  /**
   * Continue watching after the same targets were reloaded, comparing later checks with the
   * signature that reload captured before it read its content. Returns false when the caller
   * should start a new controller instead: this one is closed, or degraded and a new one may
   * recover its event source.
   */
  rebase(initialSignature: string | undefined): boolean;
  getState(): Readonly<WatchControllerState>;
}

const defaultClock: WatchControllerClock = {
  now: () => Date.now(),
  setTimeout: (callback, delayMs) => setTimeout(callback, delayMs),
  clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

/** Read an error code without relying on a particular watcher error class. */
function getErrorCode(error: unknown) {
  if (typeof error !== "object" || error === null || !("code" in error)) return undefined;
  return String(error.code);
}

/** Produce a stable key used to suppress repeated reports from a noisy event source. */
function getErrorKey(error: unknown) {
  const code = getErrorCode(error);
  if (code) return `code:${code}`;
  if (error instanceof Error) return `${error.name}:${error.message}`;
  return String(error);
}

/**
 * Build the stable diagnostic reported when an event source stops making startup progress.
 * The deadline measures the gap since the last progress report, not total startup duration.
 */
function createEventSourceStartupTimeoutError(timeoutMs: number) {
  return Object.assign(
    new Error(
      `The watch event source made no startup progress for ${timeoutMs} ms and did not become ready.`,
    ),
    {
      code: WATCH_EVENT_SOURCE_STARTUP_TIMEOUT_CODE,
      name: "WatchEventSourceStartupTimeoutError",
    },
  );
}

/** Coordinate event hints and periodic checks without coupling to a watcher backend. */
export function createWatchController(options: WatchControllerOptions): WatchController {
  const clock = options.clock ?? defaultClock;
  const quietDelayMs = options.quietDelayMs ?? 200;
  const maximumDelayMs = options.maximumDelayMs ?? 1_000;
  const healthyCheckMs = options.healthyCheckMs ?? 10_000;
  const degradedCheckMs = options.degradedCheckMs ?? 2_000;
  const duplicateErrorIntervalMs = options.duplicateErrorIntervalMs ?? 10_000;
  const startupTimeoutMs =
    options.startupTimeoutMs ?? DEFAULT_WATCH_EVENT_SOURCE_STARTUP_TIMEOUT_MS;

  const state: WatchControllerState = {
    phase: "starting",
    dirty: false,
    degraded: Boolean(options.pollOnly),
    appliedSignature: options.initialSignature,
  };
  let eventSource: WatchEventSource | undefined;
  let sourceStatus: "none" | "starting" | "ready" | "closed" = "none";
  let timer: unknown;
  let timerDeadline: number | undefined;
  let startupDeadline: number | undefined;
  let quietDeadline: number | undefined;
  let maximumDeadline: number | undefined;
  let safetyDeadline: number | undefined;
  /** Counts rebases, so a refresh can tell whether its own reload already set the baseline. */
  let rebaseCount = 0;
  const reportedAt = new Map<string, number>();
  const signatureAbort = new AbortController();

  /** Report an error at most once per configured interval for the same error key. */
  const reportError = (error: unknown) => {
    const key = getErrorKey(error);
    const now = clock.now();
    const previous = reportedAt.get(key);
    if (previous !== undefined && now - previous < duplicateErrorIntervalMs) return;
    reportedAt.set(key, now);
    options.reportError?.(error);
  };

  const safetyInterval = () => (state.degraded ? degradedCheckMs : healthyCheckMs);

  /** Clear the one active chained timeout. */
  const clearTimer = () => {
    if (timer !== undefined) clock.clearTimeout(timer);
    timer = undefined;
    timerDeadline = undefined;
  };

  /** Schedule only the earliest outstanding deadline. */
  const schedule = () => {
    if (state.phase === "closed" || state.phase === "checking" || state.phase === "refreshing") {
      return;
    }
    const deadlines = [startupDeadline, quietDeadline, maximumDeadline, safetyDeadline].filter(
      (deadline): deadline is number => deadline !== undefined,
    );
    if (deadlines.length === 0) return;
    const deadline = Math.min(...deadlines);
    if (timerDeadline === deadline) return;
    clearTimer();
    timerDeadline = deadline;
    timer = clock.setTimeout(onTimer, Math.max(0, deadline - clock.now()));
  };

  /** Test closure across async boundaries without relying on narrowed phase state. */
  const isClosed = () => state.phase === "closed";

  /** Test source closure after construction callbacks that TypeScript cannot observe. */
  const isSourceClosed = () => sourceStatus === "closed";

  /** Close the current source once and invalidate all of its later callbacks. */
  const closeEventSource = () => {
    if (sourceStatus === "none" || sourceStatus === "closed") return;
    sourceStatus = "closed";
    startupDeadline = undefined;
    const source = eventSource;
    eventSource = undefined;
    source?.close();
  };

  /** Finish work and honor all in-flight hints as one trailing check. */
  const finishCheck = () => {
    if (isClosed()) return;
    safetyDeadline = clock.now() + safetyInterval();
    state.phase = "idle";
    if (state.dirty) {
      state.dirty = false;
      void beginCheck();
      return;
    }
    schedule();
  };

  /** Run one serialized signature check and refresh changed or unverified content. */
  const beginCheck = async () => {
    if (state.phase === "closed" || state.phase === "checking" || state.phase === "refreshing") {
      return;
    }
    clearTimer();
    quietDeadline = undefined;
    maximumDeadline = undefined;
    safetyDeadline = undefined;
    state.phase = "checking";

    let signature: string;
    try {
      signature = await options.getSignature(signatureAbort.signal);
    } catch (error) {
      if (isClosed()) return;
      reportError(error);
      finishCheck();
      return;
    }
    if (isClosed()) return;
    // Without a pre-load baseline, readiness cannot attest that the loaded content is current.
    if (signature === state.appliedSignature) {
      finishCheck();
      return;
    }

    state.phase = "refreshing";
    const rebasesBeforeRefresh = rebaseCount;
    try {
      await options.refresh();
    } catch (error) {
      if (isClosed()) return;
      reportError(error);
      finishCheck();
      return;
    }
    if (isClosed()) return;
    // The reload's own baseline is newer than the signature that asked for it.
    if (rebaseCount === rebasesBeforeRefresh) state.appliedSignature = signature;
    finishCheck();
  };

  /** Degrade one source that failed to establish readiness before its deadline. */
  const degradeStalledSource = () => {
    if (sourceStatus !== "starting") return;
    closeEventSource();
    state.degraded = true;
    state.phase = "idle";
    quietDeadline = undefined;
    maximumDeadline = undefined;
    safetyDeadline = clock.now() + degradedCheckMs;
    reportError(createEventSourceStartupTimeoutError(startupTimeoutMs));
    schedule();
  };

  /** Consume a due startup, debounce, maximum-delay, or safety deadline as one check. */
  function onTimer() {
    timer = undefined;
    timerDeadline = undefined;
    if (state.phase === "closed") return;
    const now = clock.now();
    if (startupDeadline !== undefined && startupDeadline <= now) {
      degradeStalledSource();
      return;
    }
    const eventDue =
      (quietDeadline !== undefined && quietDeadline <= now) ||
      (maximumDeadline !== undefined && maximumDeadline <= now);
    const safetyDue = safetyDeadline !== undefined && safetyDeadline <= now;
    if (eventDue || safetyDue) {
      void beginCheck();
    } else {
      schedule();
    }
  }

  /** Treat an event as a hint and retain the first event's maximum deadline. */
  const onEvent = () => {
    if (state.phase === "closed" || (sourceStatus !== "starting" && sourceStatus !== "ready")) {
      return;
    }
    if (state.phase === "checking" || state.phase === "refreshing") {
      state.dirty = true;
      return;
    }
    const now = clock.now();
    // Report one pending reload per debounce window, not once per noisy file event.
    if (state.phase !== "debouncing") {
      options.onReloadPending?.();
    }
    quietDeadline = now + quietDelayMs;
    maximumDeadline ??= now + maximumDelayMs;
    state.phase = "debouncing";
    schedule();
  };

  /** Close the startup scan race with an immediate signature check after watcher readiness. */
  const onSourceReady = () => {
    if (state.phase === "closed" || sourceStatus !== "starting") return;
    sourceStatus = "ready";
    startupDeadline = undefined;
    if (state.phase === "checking" || state.phase === "refreshing") {
      state.dirty = true;
      return;
    }
    void beginCheck();
  };

  /**
   * Extend the startup deadline while the source is still registering.
   * Progress after readiness, closure, or degradation cannot revive a settled source, and it
   * never substitutes for the single onReady signal that ends startup.
   */
  const onSourceProgress = () => {
    if (state.phase === "closed" || sourceStatus !== "starting") return;
    startupDeadline = clock.now() + startupTimeoutMs;
    schedule();
  };

  /** Degrade only for watcher resource exhaustion; other source errors stay nonfatal. */
  const onSourceError = (error: unknown) => {
    if (state.phase === "closed" || sourceStatus === "closed") return;
    const code = getErrorCode(error);
    if (code === "ENOSPC" || code === "EMFILE") {
      state.degraded = true;
      closeEventSource();
      safetyDeadline = Math.min(
        safetyDeadline ?? Number.POSITIVE_INFINITY,
        clock.now() + degradedCheckMs,
      );
      schedule();
    }
    reportError(error);
  };

  state.phase = "idle";
  safetyDeadline = clock.now() + safetyInterval();
  if (options.createEventSource && !options.pollOnly) {
    sourceStatus = "starting";
    // The deadline bounds silence, not total startup: each onProgress report pushes it forward so
    // a deep tree that keeps registering directories is never mistaken for a stalled watcher.
    startupDeadline = clock.now() + startupTimeoutMs;
    // This JS timer is a secondary guard: FSEvents lock contention can also delay timers, so
    // bounded native registration remains the primary macOS protection.
    schedule();
    try {
      const createdSource = options.createEventSource({
        onEvent,
        onError: onSourceError,
        onReady: onSourceReady,
        onProgress: onSourceProgress,
      });
      if (isSourceClosed()) createdSource.close();
      else eventSource = createdSource;
    } catch (error) {
      sourceStatus = "closed";
      startupDeadline = undefined;
      state.degraded = true;
      safetyDeadline = clock.now() + degradedCheckMs;
      reportError(error);
    }
  }
  schedule();

  return {
    /** Stop observation and ignore any later asynchronous completion. */
    close() {
      if (state.phase === "closed") return;
      state.phase = "closed";
      signatureAbort.abort();
      state.dirty = false;
      quietDeadline = undefined;
      maximumDeadline = undefined;
      safetyDeadline = undefined;
      clearTimer();
      closeEventSource();
    },
    /** Adopt a reload's baseline while keeping the event source and any pending check. */
    rebase(initialSignature) {
      if (isClosed() || state.degraded) return false;
      if (initialSignature !== undefined) {
        state.appliedSignature = initialSignature;
        rebaseCount++;
        return true;
      }
      // While refreshing, the signature that asked for this reload predates its content and still
      // attests it. Any other reload without a baseline is unverified, so check it at once.
      if (state.phase === "refreshing") return true;
      state.appliedSignature = undefined;
      if (state.phase === "checking") state.dirty = true;
      else if (sourceStatus !== "starting") void beginCheck();
      return true;
    },
    /** Expose a snapshot for diagnostics without allowing state mutation. */
    getState() {
      return { ...state };
    },
  };
}

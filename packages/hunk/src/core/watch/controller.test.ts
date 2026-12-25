import { describe, expect, test } from "bun:test";

import {
  createWatchController,
  WATCH_EVENT_SOURCE_STARTUP_TIMEOUT_CODE,
  type WatchControllerClock,
  type WatchEventSourceCallbacks,
} from "./controller";

class FakeWatchClock implements WatchControllerClock {
  nowMs = 0;
  nextId = 1;
  timers = new Map<number, { at: number; callback: () => void }>();
  scheduledDelays: number[] = [];

  /** Return deterministic virtual time. */
  now() {
    return this.nowMs;
  }

  /** Record one virtual timeout. */
  setTimeout(callback: () => void, delayMs: number) {
    const id = this.nextId++;
    this.scheduledDelays.push(delayMs);
    this.timers.set(id, { at: this.nowMs + delayMs, callback });
    return id;
  }

  /** Cancel one virtual timeout. */
  clearTimeout(handle: unknown) {
    this.timers.delete(handle as number);
  }

  /** Advance through every timeout due in the requested interval. */
  advance(ms: number) {
    const target = this.nowMs + ms;
    while (true) {
      const due = [...this.timers.entries()]
        .filter(([, timer]) => timer.at <= target)
        .sort((left, right) => left[1].at - right[1].at || left[0] - right[0])[0];
      if (!due) break;
      this.nowMs = due[1].at;
      this.timers.delete(due[0]);
      due[1].callback();
    }
    this.nowMs = target;
  }
}

interface Deferred<T> {
  promise: Promise<T>;
  resolve(value: T): void;
  reject(error: unknown): void;
}

/** Create an externally controlled promise for backpressure tests. */
function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/** Drain the bounded promise chain used by one controller transition. */
async function settle() {
  for (let index = 0; index < 8; index += 1) await Promise.resolve();
}

/** Capture a backend-neutral event source's callbacks. */
function fakeSource() {
  let callbacks!: WatchEventSourceCallbacks;
  let closes = 0;
  return {
    create(nextCallbacks: WatchEventSourceCallbacks) {
      callbacks = nextCallbacks;
      return { close: () => closes++ };
    },
    event() {
      callbacks.onEvent();
    },
    error(error: unknown) {
      callbacks.onError(error);
    },
    ready() {
      callbacks.onReady?.();
    },
    /** Report one chunk of startup progress from a still-registering source. */
    progress() {
      callbacks.onProgress?.();
    },
    get closes() {
      return closes;
    },
  };
}

describe("createWatchController", () => {
  test("debounces a hint without installing a 250 ms recurring timer", async () => {
    const clock = new FakeWatchClock();
    const source = fakeSource();
    let checks = 0;
    createWatchController({
      initialSignature: "same",
      clock,
      createEventSource: source.create,
      getSignature: () => {
        checks++;
        return "same";
      },
      refresh: () => {},
    });

    source.event();
    clock.advance(199);
    expect(checks).toBe(0);
    clock.advance(1);
    await settle();
    expect(checks).toBe(1);
    expect(clock.scheduledDelays).not.toContain(250);
  });

  test("reports one pending reload for a burst of watcher hints", () => {
    const clock = new FakeWatchClock();
    const source = fakeSource();
    let pending = 0;
    createWatchController({
      initialSignature: "same",
      clock,
      createEventSource: source.create,
      getSignature: () => "same",
      refresh: () => {},
      onReloadPending: () => pending++,
    });

    source.event();
    source.event();
    source.event();

    expect(pending).toBe(1);
  });

  test("uses signatures to distinguish changed and unchanged hints", async () => {
    const clock = new FakeWatchClock();
    const source = fakeSource();
    const signatures = ["same", "changed"];
    let refreshes = 0;
    const controller = createWatchController({
      initialSignature: "same",
      clock,
      createEventSource: source.create,
      getSignature: () => signatures.shift()!,
      refresh: () => {
        refreshes++;
      },
    });

    source.event();
    clock.advance(200);
    await settle();
    source.event();
    clock.advance(200);
    await settle();
    expect(refreshes).toBe(1);
    expect(controller.getState().appliedSignature).toBe("changed");
  });

  test("coalesces an event burst behind the quiet debounce", async () => {
    const clock = new FakeWatchClock();
    const source = fakeSource();
    let checks = 0;
    createWatchController({
      initialSignature: "same",
      clock,
      createEventSource: source.create,
      getSignature: () => (++checks, "same"),
      refresh: () => {},
    });

    source.event();
    clock.advance(100);
    source.event();
    clock.advance(100);
    source.event();
    clock.advance(199);
    expect(checks).toBe(0);
    clock.advance(1);
    await settle();
    expect(checks).toBe(1);
  });

  test("forces continuous event noise to progress at the maximum delay", async () => {
    const clock = new FakeWatchClock();
    const source = fakeSource();
    let checks = 0;
    createWatchController({
      initialSignature: "same",
      clock,
      createEventSource: source.create,
      getSignature: () => (++checks, "same"),
      refresh: () => {},
    });

    source.event();
    for (let elapsed = 100; elapsed < 1_000; elapsed += 100) {
      clock.advance(100);
      source.event();
    }
    clock.advance(100);
    await settle();
    expect(checks).toBe(1);
  });

  test("serializes refreshes and performs one changed trailing check", async () => {
    const clock = new FakeWatchClock();
    const source = fakeSource();
    const firstRefresh = deferred<void>();
    const signatures = ["one", "two"];
    let activeRefreshes = 0;
    let maximumRefreshes = 0;
    let refreshes = 0;
    createWatchController({
      initialSignature: "zero",
      clock,
      createEventSource: source.create,
      getSignature: () => signatures.shift()!,
      refresh: async () => {
        refreshes++;
        activeRefreshes++;
        maximumRefreshes = Math.max(maximumRefreshes, activeRefreshes);
        if (refreshes === 1) await firstRefresh.promise;
        activeRefreshes--;
      },
    });

    source.event();
    clock.advance(200);
    await settle();
    source.event();
    source.event();
    firstRefresh.resolve();
    await settle();
    expect(refreshes).toBe(2);
    expect(maximumRefreshes).toBe(1);
  });

  test("coalesces multiple refresh-time events into one unchanged trailing check", async () => {
    const clock = new FakeWatchClock();
    const source = fakeSource();
    const pending = deferred<void>();
    const signatures = ["changed", "changed"];
    let checks = 0;
    let refreshes = 0;
    createWatchController({
      initialSignature: "old",
      clock,
      createEventSource: source.create,
      getSignature: () => (++checks, signatures.shift()!),
      refresh: () => {
        refreshes++;
        return pending.promise;
      },
    });

    source.event();
    clock.advance(200);
    await settle();
    source.event();
    source.event();
    source.event();
    pending.resolve();
    await settle();
    expect(checks).toBe(2);
    expect(refreshes).toBe(1);
  });

  test("retains the old baseline after refresh rejection and retries", async () => {
    const clock = new FakeWatchClock();
    const source = fakeSource();
    const errors: unknown[] = [];
    let attempts = 0;
    const controller = createWatchController({
      initialSignature: "old",
      clock,
      createEventSource: source.create,
      getSignature: () => "new",
      refresh: () => {
        attempts++;
        if (attempts === 1) throw new Error("reload failed");
      },
      reportError: (error) => errors.push(error),
    });

    source.event();
    clock.advance(200);
    await settle();
    expect(controller.getState().appliedSignature).toBe("old");
    source.event();
    clock.advance(200);
    await settle();
    expect(attempts).toBe(2);
    expect(controller.getState().appliedSignature).toBe("new");
    expect(errors).toHaveLength(1);
  });

  test("keeps a signature exception retryable", async () => {
    const clock = new FakeWatchClock();
    const source = fakeSource();
    let checks = 0;
    let refreshes = 0;
    createWatchController({
      initialSignature: "old",
      clock,
      createEventSource: source.create,
      getSignature: () => {
        checks++;
        if (checks === 1) throw new Error("stat failed");
        return "new";
      },
      refresh: () => {
        refreshes++;
      },
    });

    source.event();
    clock.advance(200);
    await settle();
    source.event();
    clock.advance(200);
    await settle();
    expect(checks).toBe(2);
    expect(refreshes).toBe(1);
  });

  test("checks an unchanged bootstrap signature on readiness without refreshing", async () => {
    const clock = new FakeWatchClock();
    const source = fakeSource();
    let checks = 0;
    let refreshes = 0;
    const controller = createWatchController({
      initialSignature: "same",
      clock,
      createEventSource: source.create,
      getSignature: () => (++checks, "same"),
      refresh: () => {
        refreshes++;
      },
    });

    source.ready();
    await settle();
    expect(checks).toBe(1);
    expect(refreshes).toBe(0);
    expect(controller.getState().appliedSignature).toBe("same");
    controller.close();
  });

  test("degrades a stalled source after the default startup deadline", async () => {
    const clock = new FakeWatchClock();
    const source = fakeSource();
    const errors: unknown[] = [];
    let checks = 0;
    const controller = createWatchController({
      initialSignature: "same",
      clock,
      createEventSource: source.create,
      getSignature: () => (++checks, "same"),
      refresh: () => {},
      reportError: (error) => errors.push(error),
    });

    clock.advance(1_999);
    expect(controller.getState().degraded).toBe(false);
    expect(source.closes).toBe(0);
    clock.advance(1);
    expect(controller.getState().degraded).toBe(true);
    expect(source.closes).toBe(1);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatchObject({ code: WATCH_EVENT_SOURCE_STARTUP_TIMEOUT_CODE });

    clock.advance(1_999);
    expect(checks).toBe(0);
    clock.advance(1);
    await settle();
    expect(checks).toBe(1);
    clock.advance(2_000);
    await settle();
    expect(checks).toBe(2);
  });

  test("extends the startup deadline while a slow source keeps reporting progress", async () => {
    const clock = new FakeWatchClock();
    const source = fakeSource();
    const errors: unknown[] = [];
    let checks = 0;
    const controller = createWatchController({
      initialSignature: "same",
      clock,
      createEventSource: source.create,
      getSignature: () => (++checks, "same"),
      refresh: () => {},
      reportError: (error) => errors.push(error),
    });

    // Six 1.5 s gaps carry startup past the original 2 s deadline without ever going silent.
    for (let chunk = 0; chunk < 6; chunk += 1) {
      clock.advance(1_500);
      source.progress();
      expect(controller.getState().degraded).toBe(false);
      expect(source.closes).toBe(0);
    }
    expect(clock.now()).toBeGreaterThan(2_000);
    expect(errors).toEqual([]);

    source.ready();
    await settle();
    expect(checks).toBe(1);
    clock.advance(2_000);
    await settle();
    expect(controller.getState().degraded).toBe(false);
    expect(source.closes).toBe(0);
    // Readiness stays a single signal even after a long progress-extended startup.
    expect(checks).toBe(1);
  });

  test("degrades two seconds after the last startup progress report", async () => {
    const clock = new FakeWatchClock();
    const source = fakeSource();
    const errors: unknown[] = [];
    const controller = createWatchController({
      initialSignature: "same",
      clock,
      createEventSource: source.create,
      getSignature: () => "same",
      refresh: () => {},
      reportError: (error) => errors.push(error),
    });

    clock.advance(1_500);
    source.progress();
    clock.advance(1_500);
    source.progress();
    const stalledAt = clock.now();

    clock.advance(1_999);
    expect(controller.getState().degraded).toBe(false);
    expect(source.closes).toBe(0);
    clock.advance(1);
    expect(clock.now()).toBe(stalledAt + 2_000);
    expect(controller.getState().degraded).toBe(true);
    expect(source.closes).toBe(1);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatchObject({ code: WATCH_EVENT_SOURCE_STARTUP_TIMEOUT_CODE });
  });

  test("does not let ordinary filesystem events extend the startup deadline", async () => {
    const clock = new FakeWatchClock();
    const source = fakeSource();
    const errors: unknown[] = [];
    const controller = createWatchController({
      initialSignature: "same",
      clock,
      createEventSource: source.create,
      getSignature: () => "same",
      refresh: () => {},
      reportError: (error) => errors.push(error),
    });

    // Events are change hints, not evidence that registration is still advancing.
    clock.advance(500);
    source.event();
    clock.advance(500);
    source.event();
    clock.advance(999);
    await settle();
    expect(controller.getState().degraded).toBe(false);
    clock.advance(1);
    await settle();
    expect(clock.now()).toBe(2_000);
    expect(controller.getState().degraded).toBe(true);
    expect(source.closes).toBe(1);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatchObject({ code: WATCH_EVENT_SOURCE_STARTUP_TIMEOUT_CODE });
  });

  test("ignores progress reported after degradation, readiness, or close", async () => {
    const clock = new FakeWatchClock();
    const degradedSource = fakeSource();
    const degradedErrors: unknown[] = [];
    const degraded = createWatchController({
      initialSignature: "same",
      clock,
      createEventSource: degradedSource.create,
      getSignature: () => "same",
      refresh: () => {},
      reportError: (error) => degradedErrors.push(error),
      startupTimeoutMs: 500,
    });

    clock.advance(500);
    expect(degraded.getState().degraded).toBe(true);
    degradedSource.progress();
    degradedSource.ready();
    clock.advance(10_000);
    await settle();
    // Late progress cannot revive the closed source or clear the degraded fallback.
    expect(degraded.getState().degraded).toBe(true);
    expect(degradedSource.closes).toBe(1);
    expect(degradedErrors).toHaveLength(1);
    degraded.close();

    const readyClock = new FakeWatchClock();
    const readySource = fakeSource();
    let readyChecks = 0;
    const ready = createWatchController({
      initialSignature: "same",
      clock: readyClock,
      createEventSource: readySource.create,
      getSignature: () => (++readyChecks, "same"),
      refresh: () => {},
      startupTimeoutMs: 500,
    });

    readySource.ready();
    await settle();
    expect(readyChecks).toBe(1);
    readySource.progress();
    readyClock.advance(9_999);
    await settle();
    // Progress after readiness neither reopens startup nor forces an extra check.
    expect(readyChecks).toBe(1);
    expect(ready.getState().degraded).toBe(false);
    expect(readySource.closes).toBe(0);
    ready.close();

    const closedClock = new FakeWatchClock();
    const closedSource = fakeSource();
    const closedErrors: unknown[] = [];
    const closed = createWatchController({
      initialSignature: "same",
      clock: closedClock,
      createEventSource: closedSource.create,
      getSignature: () => "same",
      refresh: () => {},
      reportError: (error) => closedErrors.push(error),
      startupTimeoutMs: 500,
    });

    closed.close();
    closedSource.progress();
    closedClock.advance(10_000);
    await settle();
    expect(closedErrors).toEqual([]);
    expect(closedSource.closes).toBe(1);
    expect(closedClock.timers.size).toBe(0);
  });

  test("accepts readiness just before an injected startup deadline", async () => {
    const clock = new FakeWatchClock();
    const source = fakeSource();
    let checks = 0;
    const controller = createWatchController({
      initialSignature: "same",
      clock,
      createEventSource: source.create,
      getSignature: () => (++checks, "same"),
      refresh: () => {},
      startupTimeoutMs: 500,
    });

    clock.advance(499);
    source.ready();
    await settle();
    clock.advance(1);
    expect(checks).toBe(1);
    expect(source.closes).toBe(0);
    expect(controller.getState().degraded).toBe(false);
  });

  test("ignores readiness, events, and duplicate errors after startup degradation", async () => {
    const clock = new FakeWatchClock();
    const source = fakeSource();
    const errors: unknown[] = [];
    let checks = 0;
    const controller = createWatchController({
      initialSignature: "same",
      clock,
      createEventSource: source.create,
      getSignature: () => (++checks, "same"),
      refresh: () => {},
      reportError: (error) => errors.push(error),
      startupTimeoutMs: 500,
    });

    clock.advance(500);
    source.ready();
    source.event();
    source.error(Object.assign(new Error("late resource error"), { code: "ENOSPC" }));
    source.error(Object.assign(new Error("duplicate late error"), { code: "ENOSPC" }));
    clock.advance(1_999);
    await settle();
    expect(checks).toBe(0);
    expect(source.closes).toBe(1);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatchObject({ code: WATCH_EVENT_SOURCE_STARTUP_TIMEOUT_CODE });
    expect(controller.getState().degraded).toBe(true);

    clock.advance(1);
    await settle();
    expect(checks).toBe(1);
  });

  test("closing during startup cancels the deadline and closes the source once", () => {
    const clock = new FakeWatchClock();
    const source = fakeSource();
    const errors: unknown[] = [];
    const controller = createWatchController({
      initialSignature: "same",
      clock,
      createEventSource: source.create,
      getSignature: () => "same",
      refresh: () => {},
      reportError: (error) => errors.push(error),
      startupTimeoutMs: 500,
    });

    controller.close();
    source.ready();
    source.event();
    source.error(new Error("late"));
    clock.advance(10_000);
    expect(source.closes).toBe(1);
    expect(errors).toEqual([]);
    expect(clock.timers.size).toBe(0);
  });

  test("runs a healthy safety check without an event", async () => {
    const clock = new FakeWatchClock();
    let checks = 0;
    createWatchController({
      initialSignature: "same",
      clock,
      getSignature: () => (++checks, "same"),
      refresh: () => {},
    });

    clock.advance(9_999);
    expect(checks).toBe(0);
    clock.advance(1);
    await settle();
    expect(checks).toBe(1);
  });

  test("coalesces an event and safety deadline collision", async () => {
    const clock = new FakeWatchClock();
    const source = fakeSource();
    let checks = 0;
    createWatchController({
      initialSignature: "same",
      clock,
      createEventSource: source.create,
      getSignature: () => (++checks, "same"),
      refresh: () => {},
    });

    clock.advance(9_800);
    source.event();
    clock.advance(200);
    await settle();
    expect(checks).toBe(1);
  });

  test("falls back to degraded polling when watcher startup fails", async () => {
    const clock = new FakeWatchClock();
    const failure = new Error("watcher unavailable");
    const errors: unknown[] = [];
    let checks = 0;
    const controller = createWatchController({
      initialSignature: "same",
      clock,
      createEventSource: () => {
        throw failure;
      },
      getSignature: () => (++checks, "same"),
      refresh: () => {},
      reportError: (error) => errors.push(error),
    });

    expect(controller.getState().degraded).toBe(true);
    clock.advance(2_000);
    await settle();
    expect(checks).toBe(1);
    expect(errors).toEqual([failure]);
  });

  test("classifies ENOSPC and EMFILE by code and rate-limits duplicate reports", () => {
    for (const code of ["ENOSPC", "EMFILE"]) {
      const clock = new FakeWatchClock();
      const source = fakeSource();
      const errors: unknown[] = [];
      const controller = createWatchController({
        initialSignature: "same",
        clock,
        createEventSource: source.create,
        getSignature: () => "same",
        refresh: () => {},
        reportError: (error) => errors.push(error),
      });
      source.error(Object.assign(new Error("resource limit"), { code }));
      source.error(Object.assign(new Error("resource limit again"), { code }));
      expect(controller.getState().degraded).toBe(true);
      expect(source.closes).toBe(1);
      expect(errors).toHaveLength(1);
    }
  });

  test("reports unknown source errors without degrading", () => {
    const clock = new FakeWatchClock();
    const source = fakeSource();
    const errors: unknown[] = [];
    const failure = Object.assign(new Error("temporary"), { code: "EACCES" });
    const controller = createWatchController({
      initialSignature: "same",
      clock,
      createEventSource: source.create,
      getSignature: () => "same",
      refresh: () => {},
      reportError: (error) => errors.push(error),
    });

    source.error(failure);
    expect(controller.getState().degraded).toBe(false);
    expect(errors).toEqual([failure]);
  });

  test("supports poll-only plans on the degraded interval", async () => {
    const clock = new FakeWatchClock();
    let checks = 0;
    createWatchController({
      initialSignature: "same",
      clock,
      pollOnly: true,
      getSignature: () => (++checks, "same"),
      refresh: () => {},
    });
    clock.advance(2_000);
    await settle();
    expect(checks).toBe(1);
  });

  test("refreshes a change before readiness when the bootstrap baseline is missing", async () => {
    const clock = new FakeWatchClock();
    const source = fakeSource();
    const pendingRefresh = deferred<void>();
    let signature = "initial";
    let refreshes = 0;
    const controller = createWatchController({
      // A failed bootstrap probe leaves the loaded content without a baseline.
      initialSignature: undefined,
      clock,
      createEventSource: source.create,
      getSignature: async () => signature,
      refresh: () => {
        refreshes++;
        return pendingRefresh.promise;
      },
    });
    signature = "changed";
    source.ready();
    await settle();
    expect(refreshes).toBe(1);
    expect(controller.getState().appliedSignature).toBeUndefined();
    expect(controller.getState().phase).toBe("refreshing");

    pendingRefresh.resolve();
    await settle();
    expect(controller.getState().appliedSignature).toBe("changed");
    source.event();
    clock.advance(200);
    await settle();
    clock.advance(10_000);
    await settle();
    expect(refreshes).toBe(1);
    controller.close();
  });

  test("retries a missing baseline after the readiness refresh rejects", async () => {
    const clock = new FakeWatchClock();
    const source = fakeSource();
    const failure = new Error("reload failed");
    const errors: unknown[] = [];
    let attempts = 0;
    const controller = createWatchController({
      clock,
      createEventSource: source.create,
      getSignature: async () => "changed",
      refresh: async () => {
        if (++attempts === 1) throw failure;
      },
      reportError: (error) => errors.push(error),
    });

    source.ready();
    await settle();
    expect(attempts).toBe(1);
    expect(controller.getState().appliedSignature).toBeUndefined();
    expect(errors).toEqual([failure]);

    clock.advance(10_000);
    await settle();
    expect(attempts).toBe(2);
    expect(controller.getState().appliedSignature).toBe("changed");
    controller.close();
  });

  test.each(["resolve", "reject"] as const)(
    "close aborts an in-flight signature and ignores late %s",
    async (completion) => {
      const clock = new FakeWatchClock();
      const source = fakeSource();
      const pending = deferred<string>();
      let signal: AbortSignal | undefined;
      let refreshes = 0;
      const errors: unknown[] = [];
      const controller = createWatchController({
        initialSignature: "old",
        clock,
        createEventSource: source.create,
        getSignature: (nextSignal) => {
          signal = nextSignal;
          return pending.promise;
        },
        refresh: () => {
          refreshes++;
        },
        reportError: (error) => errors.push(error),
      });
      source.ready();
      expect(signal?.aborted).toBe(false);
      controller.close();
      expect(signal?.aborted).toBe(true);
      if (completion === "resolve") pending.resolve("new");
      else pending.reject(signal?.reason);
      await settle();
      expect(refreshes).toBe(0);
      expect(errors).toEqual([]);
      expect(clock.timers.size).toBe(0);
      expect(controller.getState().appliedSignature).toBe("old");
    },
  );

  test("close is idempotent, cancels timers, and ignores late completion", async () => {
    const clock = new FakeWatchClock();
    const source = fakeSource();
    const signature = deferred<string>();
    let refreshes = 0;
    const controller = createWatchController({
      initialSignature: "old",
      clock,
      createEventSource: source.create,
      getSignature: () => signature.promise,
      refresh: () => {
        refreshes++;
      },
    });

    source.event();
    clock.advance(200);
    controller.close();
    controller.close();
    signature.resolve("new");
    await settle();
    clock.advance(20_000);
    expect(controller.getState().phase).toBe("closed");
    expect(refreshes).toBe(0);
    expect(source.closes).toBe(1);
    expect(clock.timers.size).toBe(0);
  });

  test("replacing a controller isolates the old input from the new one", async () => {
    const clock = new FakeWatchClock();
    const oldSource = fakeSource();
    const newSource = fakeSource();
    const errors: unknown[] = [];
    let oldChecks = 0;
    let newChecks = 0;
    const oldController = createWatchController({
      initialSignature: "old",
      clock,
      createEventSource: oldSource.create,
      getSignature: () => (++oldChecks, "old"),
      refresh: () => {},
      reportError: (error) => errors.push(error),
      startupTimeoutMs: 500,
    });
    oldController.close();
    createWatchController({
      initialSignature: "new",
      clock,
      createEventSource: newSource.create,
      getSignature: () => (++newChecks, "new"),
      refresh: () => {},
      startupTimeoutMs: 500,
    });

    oldSource.ready();
    oldSource.event();
    newSource.ready();
    await settle();
    clock.advance(500);
    await settle();
    expect(oldChecks).toBe(0);
    expect(newChecks).toBe(1);
    expect(oldSource.closes).toBe(1);
    expect(newSource.closes).toBe(0);
    expect(errors).toEqual([]);
  });

  test("compares later checks with the baseline a refresh's own reload captured", async () => {
    const clock = new FakeWatchClock();
    const source = fakeSource();
    const signatures = ["edit-1", "edit-2"];
    let refreshes = 0;
    const controller = createWatchController({
      initialSignature: "old",
      clock,
      createEventSource: source.create,
      getSignature: () => signatures.shift()!,
      refresh: () => {
        refreshes++;
        // A second edit landed before this reload read its content.
        expect(controller.rebase("edit-2")).toBe(true);
      },
    });

    source.event();
    clock.advance(200);
    await settle();
    expect(controller.getState().appliedSignature).toBe("edit-2");

    source.event();
    clock.advance(200);
    await settle();
    expect(refreshes).toBe(1);
    expect(source.closes).toBe(0);
  });

  test("keeps the requesting signature when a refresh's reload captured no baseline", async () => {
    const clock = new FakeWatchClock();
    const source = fakeSource();
    let checks = 0;
    const controller = createWatchController({
      initialSignature: "old",
      clock,
      createEventSource: source.create,
      getSignature: () => (++checks, "new"),
      refresh: () => {
        controller.rebase(undefined);
      },
    });

    source.event();
    clock.advance(200);
    await settle();
    expect(checks).toBe(1);
    expect(controller.getState().appliedSignature).toBe("new");
  });

  test("checks an unrequested reload without a baseline at once", async () => {
    const clock = new FakeWatchClock();
    const source = fakeSource();
    let refreshes = 0;
    const controller = createWatchController({
      initialSignature: "same",
      clock,
      createEventSource: source.create,
      getSignature: () => "same",
      refresh: () => {
        refreshes++;
      },
    });
    source.ready();
    await settle();

    expect(controller.rebase(undefined)).toBe(true);
    await settle();
    expect(refreshes).toBe(1);
  });

  test("refuses to continue a degraded or closed watch", () => {
    const clock = new FakeWatchClock();
    const source = fakeSource();
    const controller = createWatchController({
      initialSignature: "same",
      clock,
      createEventSource: source.create,
      getSignature: () => "same",
      refresh: () => {},
    });

    source.error(Object.assign(new Error("no watches left"), { code: "ENOSPC" }));
    expect(controller.rebase("same")).toBe(false);
    controller.close();
    expect(controller.rebase("same")).toBe(false);
  });
});

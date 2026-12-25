import { expect, test } from "bun:test";
import { createHighlightWorker, startHighlightWorker } from "./highlightWorkerClient";

test("hands the worker startup began to the first client only", () => {
  const originalWorker = globalThis.Worker;
  const constructed: unknown[] = [];
  /** Stand in for the real thread, which would outlive this test. */
  class TestWorker {
    onerror: (() => void) | null = null;

    constructor() {
      constructed.push(this);
    }

    unref() {}
  }
  globalThis.Worker = TestWorker as unknown as typeof Worker;

  try {
    startHighlightWorker();
    startHighlightWorker();
    expect(constructed).toHaveLength(1);

    expect(createHighlightWorker()).toBe(constructed[0] as Worker);
    expect(createHighlightWorker()).toBe(constructed[1] as Worker);

    // One that failed before anybody took it is never handed out.
    startHighlightWorker();
    (constructed[2] as TestWorker).onerror?.();
    expect(createHighlightWorker()).toBe(constructed[3] as Worker);
  } finally {
    globalThis.Worker = originalWorker;
  }
});

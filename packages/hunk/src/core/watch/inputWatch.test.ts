import { describe, expect, test } from "bun:test";
import { createWatchTestRuntime } from "../../../../../test/helpers/watchTest";
import { startInputWatch, type InputWatchOptions } from "./inputWatch";
import type { WatchPlan } from "./plan";

const TREE_PLAN: WatchPlan = {
  coverage: "hybrid",
  targets: [
    {
      kind: "directory-tree",
      directory: "/repo",
      ignoredRoots: ["/repo/.git", "/repo/dist"],
      sources: ["worktree"],
    },
  ],
};

/** Build watch options for one load of a test review. */
function createTestWatchOptions(
  watch: ReturnType<typeof createWatchTestRuntime>,
  { ref, signature, refresh = () => {} }: { ref: string; signature: string; refresh?: () => void },
): InputWatchOptions {
  return {
    input: { kind: "show", ref, options: { watch: true } },
    reloadContext: { cwd: "/repo", initialWatchSignature: signature },
    refresh,
    runtime: watch.runtime,
  };
}

/** Let one signature check and the refresh it asks for settle. */
async function settle() {
  for (let index = 0; index < 8; index += 1) await Promise.resolve();
}

describe("startInputWatch", () => {
  test("keeps the observer across a reload whose plan is unchanged", async () => {
    const watch = createWatchTestRuntime();
    watch.setPlan(TREE_PLAN);
    const checkedRefs: unknown[] = [];
    watch.runtime.getSignature = (input) => {
      checkedRefs.push("ref" in input ? input.ref : undefined);
      return "signature:2";
    };
    let staleRefreshes = 0;
    let refreshes = 0;
    const first = startInputWatch(
      createTestWatchOptions(watch, {
        ref: "one",
        signature: "signature:0",
        refresh: () => void staleRefreshes++,
      }),
    );
    const second = startInputWatch(
      createTestWatchOptions(watch, {
        ref: "two",
        signature: "signature:1",
        refresh: () => void refreshes++,
      }),
      first,
    );

    expect(second).toBe(first!);
    expect(watch.sources).toHaveLength(1);

    // The kept observer drives checks and refreshes for the reloaded input, not the first one.
    watch.emit();
    watch.advanceBy(200);
    await settle();
    expect(checkedRefs).toEqual(["two"]);
    expect([staleRefreshes, refreshes]).toEqual([0, 1]);
    second?.close();
    expect(watch.sources[0]?.closeCount).toBe(1);
  });

  test("observes again when a reload changes which directories are ignored", () => {
    const watch = createWatchTestRuntime();
    watch.setPlan(TREE_PLAN);
    const first = startInputWatch(
      createTestWatchOptions(watch, { ref: "one", signature: "signature:0" }),
    );
    watch.setPlan({
      coverage: "hybrid",
      targets: [
        {
          kind: "directory-tree",
          directory: "/repo",
          ignoredRoots: ["/repo/.git"],
          sources: ["worktree"],
        },
      ],
    });
    const second = startInputWatch(
      createTestWatchOptions(watch, { ref: "one", signature: "signature:0" }),
      first,
    );

    expect(second).not.toBe(first);
    expect(watch.sources.map((source) => source.closeCount)).toEqual([1, 0]);
    second?.close();
  });

  test("closes the previous watch when the reloaded input cannot be watched", () => {
    const watch = createWatchTestRuntime();
    const options = createTestWatchOptions(watch, { ref: "one", signature: "signature:0" });
    const first = startInputWatch(options);
    watch.runtime.resolvePlan = () => null;

    expect(startInputWatch(options, first)).toBeUndefined();
    expect(watch.sources[0]?.closeCount).toBe(1);
  });
});

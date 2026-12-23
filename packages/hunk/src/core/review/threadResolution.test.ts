import { describe, expect, test } from "bun:test";
import {
  createTestReviewState,
  createTestStoredNote,
} from "../../../../../test/helpers/review-store-helpers";
import { applyReviewIntent, ReviewIntentPlanningError } from "./intents";
import { reviewResolvedThreadLabel } from "./noteLabels";
import { reduceReviewState } from "./reducer";
import {
  selectReviewThreadResolvedMark,
  selectVisibleThreadedStoredReviewNotes,
} from "./selectors";
import type { ReviewState } from "./state";
import { createReviewStore } from "./store";

const RESOLVED_AT = "2026-12-14T10:00:00.000Z";

/** A store showing one agent thread: a root with two replies, and a second lone note. */
function createTestThreadStore() {
  const state = createTestReviewState();
  const store = createReviewStore(state.document);
  store.dispatch({
    type: "notes/add-live",
    notes: [
      createTestStoredNote({ id: "live:root", fileKey: "alpha", line: 2 }),
      createTestStoredNote({
        id: "live:reply-1",
        fileKey: "alpha",
        line: 2,
        parentId: "live:root",
      }),
      createTestStoredNote({
        id: "live:reply-2",
        fileKey: "alpha",
        line: 2,
        parentId: "live:reply-1",
      }),
      createTestStoredNote({ id: "live:other", fileKey: "alpha", line: 4 }),
    ],
  });
  store.dispatch({ type: "notes/set-visibility", visible: true });
  return store;
}

/** Visible note ids, in stream order. */
function visibleIds(state: ReviewState) {
  return selectVisibleThreadedStoredReviewNotes(state).map((item) => item.entry.note.id);
}

describe("threads/set-resolved", () => {
  test("marks the thread root whichever note is named, and collapses its replies", () => {
    const store = createTestThreadStore();
    const outcome = applyReviewIntent(
      store,
      { type: "threads/set-resolved", noteId: "live:reply-2", resolved: true, resolvedBy: "Ana" },
      { timestamp: RESOLVED_AT },
    );

    expect(outcome).toEqual({ type: "threads/resolution", rootId: "live:root", resolved: true });
    const state = store.getSnapshot();
    expect(state.resolvedThreads).toEqual({
      "live:root": { resolvedAt: RESOLVED_AT, resolvedBy: "Ana" },
    });
    expect(visibleIds(state)).toEqual(["live:root", "live:other"]);
    const [top] = selectVisibleThreadedStoredReviewNotes(state);
    expect(top?.threadResolved?.resolvedBy).toBe("Ana");
    expect(top?.collapsedReplyCount).toBe(2);
  });

  test("keeps every note in state, so reopening restores the discussion", () => {
    const store = createTestThreadStore();
    applyReviewIntent(
      store,
      { type: "threads/set-resolved", noteId: "live:root", resolved: true },
      { timestamp: RESOLVED_AT },
    );
    expect(store.getSnapshot().liveNotes).toHaveLength(4);

    applyReviewIntent(store, {
      type: "threads/set-resolved",
      noteId: "live:root",
      resolved: false,
    });
    const state = store.getSnapshot();
    expect(state.resolvedThreads ?? {}).toEqual({});
    expect(visibleIds(state)).toEqual(["live:root", "live:reply-1", "live:reply-2", "live:other"]);
  });

  test("shows resolved replies when the visibility toggle is on", () => {
    const store = createTestThreadStore();
    applyReviewIntent(
      store,
      { type: "threads/set-resolved", noteId: "live:root", resolved: true },
      { timestamp: RESOLVED_AT },
    );
    applyReviewIntent(store, { type: "threads/set-visibility", visible: true });

    const visible = selectVisibleThreadedStoredReviewNotes(store.getSnapshot());
    expect(visible.map((item) => item.entry.note.id)).toEqual([
      "live:root",
      "live:reply-1",
      "live:reply-2",
      "live:other",
    ]);
    expect(visible.every((item) => item.collapsedReplyCount === undefined)).toBe(true);
    expect(visible[1]?.threadResolved?.resolvedAt).toBe(RESOLVED_AT);
  });

  test("keeps the first mark when resolved again, and reopening an open thread is a no-op", () => {
    const store = createTestThreadStore();
    applyReviewIntent(
      store,
      { type: "threads/set-resolved", noteId: "live:root", resolved: true, resolvedBy: "Ana" },
      { timestamp: RESOLVED_AT },
    );
    applyReviewIntent(
      store,
      { type: "threads/set-resolved", noteId: "live:reply-1", resolved: true, resolvedBy: "Bo" },
      { timestamp: "2026-12-14T11:00:00.000Z" },
    );
    expect(selectReviewThreadResolvedMark(store.getSnapshot(), "live:reply-1")).toEqual({
      resolvedAt: RESOLVED_AT,
      resolvedBy: "Ana",
    });

    const before = store.getSnapshot();
    applyReviewIntent(store, {
      type: "threads/set-resolved",
      noteId: "live:other",
      resolved: false,
    });
    expect(store.getSnapshot()).toBe(before);
  });

  test("moves focus from a reply the resolution hides to the thread root", () => {
    const store = createTestThreadStore();
    store.dispatch({
      type: "selection/select",
      fileKey: "alpha",
      hunkIndex: 0,
      activeNoteId: "live:reply-2",
    });
    applyReviewIntent(
      store,
      { type: "threads/set-resolved", noteId: "live:reply-2", resolved: true },
      { timestamp: RESOLVED_AT },
    );
    expect(store.getSnapshot().activeNoteId).toBe("live:root");
  });

  test("refuses an unknown note and a resolve without a timestamp", () => {
    const store = createTestThreadStore();
    expect(() =>
      applyReviewIntent(store, {
        type: "threads/set-resolved",
        noteId: "live:nope",
        resolved: true,
      }),
    ).toThrow(ReviewIntentPlanningError);
    expect(() =>
      applyReviewIntent(store, {
        type: "threads/set-resolved",
        noteId: "live:root",
        resolved: true,
      }),
    ).toThrow(ReviewIntentPlanningError);
  });
});

describe("resolved thread reconciliation", () => {
  test("a new reply reopens the thread", () => {
    const store = createTestThreadStore();
    applyReviewIntent(
      store,
      { type: "threads/set-resolved", noteId: "live:root", resolved: true },
      { timestamp: RESOLVED_AT },
    );
    applyReviewIntent(
      store,
      {
        type: "notes/add-user",
        fileKey: "alpha",
        hunkIndex: 0,
        parentId: "live:reply-2",
        body: "Not yet",
      },
      { noteId: "user:reply-3", timestamp: "2026-12-14T12:00:00.000Z" },
    );
    expect(store.getSnapshot().resolvedThreads ?? {}).toEqual({});
  });

  test("drops the mark when its root note is removed", () => {
    const store = createTestThreadStore();
    applyReviewIntent(
      store,
      { type: "threads/set-resolved", noteId: "live:other", resolved: true },
      { timestamp: RESOLVED_AT },
    );
    expect(store.getSnapshot().resolvedThreads).toHaveProperty("live:other");
    store.dispatch({ type: "notes/remove-live", noteId: "live:other" });
    expect(store.getSnapshot().resolvedThreads ?? {}).toEqual({});
  });

  test("ignores a mark for a note that is not a thread root", () => {
    const store = createTestThreadStore();
    const next = reduceReviewState(store.getSnapshot(), {
      type: "threads/set-resolved",
      rootId: "live:reply-1",
      mark: { resolvedAt: RESOLVED_AT },
    });
    expect(next.resolvedThreads ?? {}).toEqual({});
  });
});

describe("reviewResolvedThreadLabel", () => {
  test("names the resolver and counts hidden replies", () => {
    expect(reviewResolvedThreadLabel({ resolvedBy: "Ana" }, 2)).toBe(
      "Resolved by Ana · 2 replies hidden",
    );
    expect(reviewResolvedThreadLabel({}, 1)).toBe("Resolved · 1 reply hidden");
    expect(reviewResolvedThreadLabel({ resolvedBy: " " })).toBe("Resolved");
  });
});

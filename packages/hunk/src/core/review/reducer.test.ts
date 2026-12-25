import { describe, expect, test } from "bun:test";
import {
  createTestReviewDocument,
  createTestReviewHunk,
  createTestReviewState,
  createTestStoredNote,
} from "../../../../../test/helpers/review-store-helpers";
import { reduceReviewState } from "./reducer";
import { isRenderableStoredReviewNote, type ReviewState } from "./state";

/** Apply several actions in order, as one dispatch batch would. */
function reduceAll(state: ReviewState, ...actions: Parameters<typeof reduceReviewState>[1][]) {
  return actions.reduce(reduceReviewState, state);
}

/** Build a draft whose line is backed by full-source authority rather than a patch row. */
function createExpandedLineDraftState() {
  return reduceReviewState(
    createTestReviewState([
      { key: "alpha", sourceIdentity: "source:alpha", sourceAttested: true },
      { key: "beta" },
    ]),
    {
      type: "draft/start",
      draft: {
        id: "draft-gap",
        fileKey: "alpha",
        hunkIndex: 1,
        side: "new",
        line: 7,
        targetKind: "line",
        expandedLineSource: {
          sourceIdentity: "source:alpha",
          sourceAttested: true,
        },
        anchor: {
          newRange: [7, 7],
          preferred: { side: "new", line: 7 },
          intersectingHunkIndices: [],
          ownerHunkIndex: 1,
        },
        body: "gap feedback",
      },
    },
  );
}

describe("selection", () => {
  test("clamps the hunk index into the addressed file", () => {
    const next = reduceReviewState(createTestReviewState([{ key: "alpha", hunkCount: 2 }]), {
      type: "selection/select",
      fileKey: "alpha",
      hunkIndex: 7,
    });

    expect(next.selection).toEqual({ fileKey: "alpha", hunkIndex: 1 });
  });

  test("keeps a file with no hunks selectable", () => {
    const next = reduceReviewState(createTestReviewState([{ key: "alpha", hunkCount: 0 }]), {
      type: "selection/select",
      fileKey: "alpha",
      hunkIndex: 3,
    });

    expect(next.selection).toEqual({ fileKey: "alpha", hunkIndex: 0 });
  });

  test("ignores a selection of a file the review does not contain", () => {
    const state = createTestReviewState();

    expect(
      reduceReviewState(state, {
        type: "selection/select",
        fileKey: "missing",
        hunkIndex: 0,
      }),
    ).toBe(state);
  });

  test("advances only the reveal counter the requested anchor belongs to", () => {
    const state = createTestReviewState();
    const hunkRevealed = reduceReviewState(state, {
      type: "selection/select",
      fileKey: "beta",
      hunkIndex: 0,
      reveal: { anchor: "hunk", scrollToNote: false },
    });
    const fileRevealed = reduceReviewState(hunkRevealed, {
      type: "selection/select",
      fileKey: "alpha",
      hunkIndex: 0,
      reveal: { anchor: "file-top", scrollToNote: false },
    });

    expect(hunkRevealed.reveal).toEqual({ fileTopToken: 0, hunkToken: 1, scrollToNote: false });
    expect(fileRevealed.reveal).toEqual({ fileTopToken: 1, hunkToken: 1, scrollToNote: false });
  });

  test("re-reveals the same target so a repeated request still scrolls", () => {
    const state = createTestReviewState();
    const first = reduceReviewState(state, {
      type: "selection/select",
      fileKey: "alpha",
      hunkIndex: 0,
      reveal: { anchor: "hunk", scrollToNote: false },
    });
    const second = reduceReviewState(first, {
      type: "selection/select",
      fileKey: "alpha",
      hunkIndex: 0,
      reveal: { anchor: "hunk", scrollToNote: false },
    });

    expect(second.reveal.hunkToken).toBe(first.reveal.hunkToken + 1);
  });

  test("leaves the viewport alone when no reveal anchor is named", () => {
    const state = createTestReviewState();
    const next = reduceReviewState(state, {
      type: "selection/select",
      fileKey: "beta",
      hunkIndex: 1,
      reveal: { anchor: "none", scrollToNote: false },
    });

    expect(next.selection).toEqual({ fileKey: "beta", hunkIndex: 1 });
    expect(next.reveal).toEqual(state.reveal);
  });

  test("commits exact note focus with selection and clears it on ordinary selection", () => {
    const noteSelected = reduceReviewState(createTestReviewState(), {
      type: "selection/select",
      fileKey: "beta",
      hunkIndex: 1,
      activeNoteId: "note-2",
      reveal: { anchor: "hunk", scrollToNote: true },
    });
    expect(noteSelected.activeNoteId).toBe("note-2");
    expect(noteSelected.selection).toEqual({ fileKey: "beta", hunkIndex: 1 });

    const ordinarySelection = reduceReviewState(noteSelected, {
      type: "selection/select",
      fileKey: "beta",
      hunkIndex: 0,
    });
    expect(ordinarySelection.activeNoteId).toBeNull();
  });

  test("retires a note-scroll request even when the selection is unchanged", () => {
    const noteSelected = reduceReviewState(createTestReviewState(), {
      type: "selection/select",
      fileKey: "alpha",
      hunkIndex: 0,
      reveal: { anchor: "hunk", scrollToNote: true },
    });
    const anchored = reduceReviewState(noteSelected, {
      type: "selection/select",
      fileKey: "alpha",
      hunkIndex: 0,
      reveal: { anchor: "none", scrollToNote: false },
    });

    expect(anchored.reveal.scrollToNote).toBe(false);
    expect(anchored.reveal.hunkToken).toBe(noteSelected.reveal.hunkToken);
  });
});

describe("document reconciliation", () => {
  test("drops expansion and loaded source for a file whose source identity changed", () => {
    const state = reduceAll(
      createTestReviewState([
        { key: "alpha", sourceIdentity: "source-1", sourceAttested: true },
        { key: "beta", sourceIdentity: "source-1", sourceAttested: true },
      ]),
      { type: "expansion/toggle", fileKey: "alpha", gapId: "before:1", expanded: true },
      { type: "expansion/toggle", fileKey: "beta", gapId: "before:1", expanded: true },
      {
        type: "expansion/set-source-status",
        fileKey: "alpha",
        status: { kind: "loaded", text: "a" },
      },
      {
        type: "expansion/set-source-status",
        fileKey: "beta",
        status: { kind: "loaded", text: "b" },
      },
    );

    const next = reduceReviewState(state, {
      type: "document/reconcile",
      document: createTestReviewDocument([
        { key: "alpha", sourceIdentity: "source-2", sourceAttested: true },
        { key: "beta", sourceIdentity: "source-1", sourceAttested: true },
      ]),
    });

    expect(next.expandedGaps).toEqual([{ fileKey: "beta", gapId: "before:1", expanded: true }]);
    expect(next.sourceStatusByFileKey).toEqual({ beta: { kind: "loaded", text: "b" } });
  });

  test("drops unattested loaded source on reconcile while keeping the gap open", () => {
    const state = reduceAll(
      createTestReviewState([{ key: "alpha", sourceIdentity: "source-1" }]),
      { type: "expansion/toggle", fileKey: "alpha", gapId: "before:1", expanded: true },
      {
        type: "expansion/set-source-status",
        fileKey: "alpha",
        status: { kind: "loaded", text: "a" },
      },
    );

    // Same identity, but no reader attestation: the diff not moving proves nothing about
    // the full source behind it, so the cached text goes and the open gap refetches.
    const next = reduceReviewState(state, {
      type: "document/reconcile",
      document: createTestReviewDocument([{ key: "alpha", sourceIdentity: "source-1" }]),
    });

    expect(next.expandedGaps).toEqual([{ fileKey: "alpha", gapId: "before:1", expanded: true }]);
    expect(next.sourceStatusByFileKey).toEqual({});
  });

  test("drops file-scoped state for a file the new document retired", () => {
    const state = reduceReviewState(createTestReviewState(["alpha", "beta"]), {
      type: "expansion/toggle",
      fileKey: "beta",
      gapId: "before:1",
      expanded: true,
    });

    const next = reduceReviewState(state, {
      type: "document/reconcile",
      document: createTestReviewDocument(["alpha"]),
    });

    expect(next.expandedGaps).toEqual([]);
  });

  test("keeps a note renderable and active when a reload drops the hunk it hangs from", () => {
    const state = reduceReviewState(
      createTestReviewState([{ key: "alpha", hunkCount: 3, contentIdentity: "content:1" }]),
      {
        type: "notes/add-live",
        notes: [createTestStoredNote({ id: "late", fileKey: "alpha", hunkIndex: 2, line: 22 })],
      },
    );
    const selected = reduceReviewState(state, {
      type: "selection/select",
      fileKey: "alpha",
      hunkIndex: 0,
      activeNoteId: "late",
    });

    const next = reduceReviewState(selected, {
      type: "document/reconcile",
      document: createTestReviewDocument([
        { key: "alpha", hunkCount: 1, contentIdentity: "content:2" },
      ]),
    });

    const [entry] = next.liveNotes;
    expect(entry && isRenderableStoredReviewNote(entry)).toBe(true);
    expect(entry?.resolution).not.toBe("orphaned");
    expect(entry?.note.id).toBe("late");
    expect(next.activeNoteId).toBe("late");
  });

  test("preserves and re-resolves an unchanged expanded-gap line draft", () => {
    const next = reduceReviewState(createExpandedLineDraftState(), {
      type: "document/reconcile",
      document: createTestReviewDocument([
        { key: "alpha", sourceIdentity: "source:alpha", sourceAttested: true },
        { key: "beta" },
      ]),
    });

    expect(next.draftNote).toMatchObject({
      id: "draft-gap",
      hunkIndex: 1,
      side: "new",
      line: 7,
      targetKind: "line",
      expandedLineSource: {
        sourceIdentity: "source:alpha",
        sourceAttested: true,
      },
      body: "gap feedback",
      anchor: {
        newRange: [7, 7],
        preferred: { side: "new", line: 7 },
        intersectingHunkIndices: [],
        ownerHunkIndex: 1,
      },
    });
  });

  test("retires an expanded-gap line draft when source identity or attestation changes", () => {
    const changedIdentity = reduceReviewState(createExpandedLineDraftState(), {
      type: "document/reconcile",
      document: createTestReviewDocument([
        { key: "alpha", sourceIdentity: "source:changed", sourceAttested: true },
        { key: "beta" },
      ]),
    });
    const changedAttestation = reduceReviewState(createExpandedLineDraftState(), {
      type: "document/reconcile",
      document: createTestReviewDocument([
        { key: "alpha", sourceIdentity: "source:alpha", sourceAttested: false },
        { key: "beta" },
      ]),
    });

    expect(changedIdentity.draftNote).toBeNull();
    expect(changedAttestation.draftNote).toBeNull();
  });

  test("retires a zero-count-side draft when its source authority changes", () => {
    const state = createTestReviewState([
      { key: "alpha", sourceIdentity: "source:one", sourceAttested: true },
    ]);
    const hunk = { ...createTestReviewHunk(0), deletionCount: 0, deletionLines: 0 };
    state.document.files[0]!.hunks = [hunk];
    const withDraft = reduceReviewState(state, {
      type: "draft/start",
      draft: {
        id: "draft-zero-side",
        fileKey: "alpha",
        hunkIndex: 0,
        side: "old",
        line: hunk.deletionStart,
        targetKind: "line",
        expandedLineSource: { sourceIdentity: "source:one", sourceAttested: true },
        body: "source-backed",
      },
    });
    const replacement = createTestReviewDocument([
      { key: "alpha", sourceIdentity: "source:two", sourceAttested: true },
    ]);
    replacement.files[0]!.hunks = [hunk];

    expect(
      reduceReviewState(withDraft, { type: "document/reconcile", document: replacement }).draftNote,
    ).toBeNull();
  });

  test("keeps ordinary patch-line and range drafts when only source authority changes", () => {
    const state = reduceReviewState(
      createTestReviewState([
        { key: "alpha", sourceIdentity: "source:one", sourceAttested: true },
        { key: "beta" },
      ]),
      {
        type: "draft/start",
        draft: {
          id: "draft-patch",
          fileKey: "alpha",
          hunkIndex: 0,
          side: "new",
          line: 2,
          targetKind: "line",
          body: "patch feedback",
        },
      },
    );

    const replacementDocument = createTestReviewDocument([
      { key: "alpha", sourceIdentity: "source:two", sourceAttested: false },
      { key: "beta" },
    ]);
    const next = reduceReviewState(state, {
      type: "document/reconcile",
      document: replacementDocument,
    });
    const rangeState = reduceReviewState(
      createTestReviewState([
        { key: "alpha", sourceIdentity: "source:one", sourceAttested: true },
        { key: "beta" },
      ]),
      {
        type: "draft/start",
        draft: {
          id: "draft-range",
          fileKey: "alpha",
          hunkIndex: 0,
          side: "new",
          line: 2,
          targetKind: "range",
          anchor: {
            newRange: [1, 3],
            preferred: { side: "new", line: 2 },
            intersectingHunkIndices: [0],
            ownerHunkIndex: 0,
          },
          body: "range feedback",
        },
      },
    );
    const rangeNext = reduceReviewState(rangeState, {
      type: "document/reconcile",
      document: replacementDocument,
    });

    expect(next.draftNote).toMatchObject({ id: "draft-patch", body: "patch feedback" });
    expect(rangeNext.draftNote).toMatchObject({ id: "draft-range", body: "range feedback" });
  });

  test("keeps notes and the active draft across a reload", () => {
    const state = reduceAll(
      createTestReviewState(),
      { type: "notes/add-live", notes: [createTestStoredNote({ id: "live-1", fileKey: "alpha" })] },
      {
        type: "draft/start",
        draft: {
          id: "draft-1",
          fileKey: "alpha",
          hunkIndex: 0,
          side: "new",
          line: 2,
          body: "wip",
        },
      },
    );

    const next = reduceReviewState(state, {
      type: "document/reconcile",
      document: createTestReviewDocument(["alpha", "beta"]),
    });

    expect(next.liveNotes).toHaveLength(1);
    expect(next.draftNote).toMatchObject({
      body: "wip",
      targetKind: "line",
      hunkIndex: 0,
      anchor: {
        newRange: [2, 2],
        preferred: { side: "new", line: 2 },
        ownerHunkIndex: 0,
      },
    });
  });
});

describe("notes", () => {
  test("appends live notes in arrival order and removes them by id", () => {
    const added = reduceReviewState(createTestReviewState(), {
      type: "notes/add-live",
      notes: [
        createTestStoredNote({ id: "live-1", fileKey: "alpha" }),
        createTestStoredNote({ id: "live-2", fileKey: "beta" }),
      ],
    });
    const removed = reduceReviewState(added, { type: "notes/remove-live", noteId: "live-1" });

    expect(added.liveNotes.map((entry) => entry.note.id)).toEqual(["live-1", "live-2"]);
    expect(removed.liveNotes.map((entry) => entry.note.id)).toEqual(["live-2"]);
  });

  test("ignores removal of an unknown note", () => {
    const state = createTestReviewState();

    expect(reduceReviewState(state, { type: "notes/remove-live", noteId: "nope" })).toBe(state);
  });

  test("selects the parent note when deleting an active reply", () => {
    const withThread = reduceAll(
      createTestReviewState(),
      {
        type: "notes/add-user",
        note: createTestStoredNote({ id: "user:root", fileKey: "alpha", source: "user" }),
      },
      {
        type: "notes/add-user",
        note: createTestStoredNote({
          id: "user:reply",
          fileKey: "alpha",
          parentId: "user:root",
          source: "user",
        }),
      },
      { type: "selection/select", fileKey: "alpha", hunkIndex: 0, activeNoteId: "user:reply" },
    );

    const afterReplyRemoved = reduceReviewState(withThread, {
      type: "notes/remove-user",
      noteId: "user:reply",
    });
    expect(afterReplyRemoved.activeNoteId).toBe("user:root");

    const afterRootRemoved = reduceReviewState(afterReplyRemoved, {
      type: "notes/remove-user",
      noteId: "user:root",
    });
    expect(afterRootRemoved.activeNoteId).toBeNull();
  });

  test("does not select a hidden agent parent when deleting an active user reply", () => {
    const state = reduceAll(
      createTestReviewState(),
      {
        type: "notes/add-live",
        notes: [createTestStoredNote({ id: "agent:root", fileKey: "alpha", source: "agent" })],
      },
      {
        type: "notes/add-user",
        note: createTestStoredNote({
          id: "user:reply",
          fileKey: "alpha",
          parentId: "agent:root",
          source: "user",
        }),
      },
      { type: "notes/set-visibility", visible: false },
      { type: "selection/select", fileKey: "alpha", hunkIndex: 0, activeNoteId: "user:reply" },
    );

    const removed = reduceReviewState(state, { type: "notes/remove-user", noteId: "user:reply" });
    expect(removed.activeNoteId).toBeNull();
  });

  test("does not select an orphaned agent parent when deleting an active user reply", () => {
    const state = reduceAll(
      createTestReviewState(),
      {
        type: "notes/add-live",
        notes: [
          {
            ...createTestStoredNote({ id: "agent:root", fileKey: "alpha", source: "agent" }),
            resolution: "orphaned",
          },
        ],
      },
      {
        type: "notes/add-user",
        note: createTestStoredNote({
          id: "user:reply",
          fileKey: "alpha",
          parentId: "agent:root",
          source: "user",
        }),
      },
      { type: "notes/set-visibility", visible: true },
      { type: "selection/select", fileKey: "alpha", hunkIndex: 0, activeNoteId: "user:reply" },
    );

    const removed = reduceReviewState(state, { type: "notes/remove-user", noteId: "user:reply" });
    expect(removed.activeNoteId).toBeNull();
  });

  test("selects the visible parent note when deleting an active live reply", () => {
    const state = reduceAll(
      createTestReviewState(),
      { type: "notes/set-visibility", visible: true },
      {
        type: "notes/add-live",
        notes: [
          createTestStoredNote({ id: "agent:root", fileKey: "alpha", source: "agent" }),
          createTestStoredNote({
            id: "agent:reply",
            fileKey: "alpha",
            parentId: "agent:root",
            source: "agent",
          }),
        ],
      },
      { type: "selection/select", fileKey: "alpha", hunkIndex: 0, activeNoteId: "agent:reply" },
    );

    const removed = reduceReviewState(state, { type: "notes/remove-live", noteId: "agent:reply" });
    expect(removed.activeNoteId).toBe("agent:root");
  });

  test("clears one file's live notes while leaving user notes alone", () => {
    const state = reduceAll(
      createTestReviewState(),
      {
        type: "notes/add-live",
        notes: [
          createTestStoredNote({ id: "live-1", fileKey: "alpha" }),
          createTestStoredNote({ id: "live-2", fileKey: "beta" }),
        ],
      },
      {
        type: "draft/start",
        draft: { id: "d", fileKey: "alpha", hunkIndex: 0, side: "new", line: 1, body: "x" },
      },
      {
        type: "draft/save",
        note: createTestStoredNote({ id: "user-1", fileKey: "alpha", source: "user" }),
      },
    );

    const cleared = reduceReviewState(state, { type: "notes/clear", fileKey: "alpha" });

    expect(cleared.liveNotes.map((entry) => entry.note.id)).toEqual(["live-2"]);
    expect(cleared.userNotes.map((entry) => entry.note.id)).toEqual(["user-1"]);
  });

  test("clears user notes too when the caller asks for them", () => {
    const state = reduceAll(
      createTestReviewState(),
      { type: "notes/add-live", notes: [createTestStoredNote({ id: "live-1", fileKey: "alpha" })] },
      {
        type: "draft/start",
        draft: { id: "d", fileKey: "alpha", hunkIndex: 0, side: "new", line: 1, body: "x" },
      },
      {
        type: "draft/save",
        note: createTestStoredNote({ id: "user-1", fileKey: "alpha", source: "user" }),
      },
    );

    const cleared = reduceReviewState(state, { type: "notes/clear", includeUser: true });

    expect(cleared.liveNotes).toEqual([]);
    expect(cleared.userNotes).toEqual([]);
  });
});

describe("drafts", () => {
  const draft = {
    id: "draft-1",
    fileKey: "alpha",
    hunkIndex: 0,
    side: "new" as const,
    line: 4,
    newRange: [4, 4] as [number, number],
    body: "",
  };

  test("edits and cancels the active draft", () => {
    const started = reduceReviewState(createTestReviewState(), { type: "draft/start", draft });
    const edited = reduceReviewState(started, { type: "draft/update", body: "hello" });
    const cancelled = reduceReviewState(edited, { type: "draft/cancel" });

    expect(edited.draftNote?.body).toBe("hello");
    expect(cancelled.draftNote).toBeNull();
  });

  test("ignores edits with no draft in progress", () => {
    const state = createTestReviewState();

    expect(reduceReviewState(state, { type: "draft/update", body: "hello" })).toBe(state);
    expect(reduceReviewState(state, { type: "draft/cancel" })).toBe(state);
  });

  test("saving retires the draft and appends one user note", () => {
    const started = reduceReviewState(createTestReviewState(), { type: "draft/start", draft });
    const saved = reduceReviewState(started, {
      type: "draft/save",
      note: createTestStoredNote({ id: "user-1", fileKey: "alpha", source: "user" }),
    });

    expect(saved.draftNote).toBeNull();
    expect(saved.userNotes.map((entry) => entry.note.id)).toEqual(["user-1"]);
    expect(saved.activeNoteId).toBe("user-1");
  });

  test("saving an edit replaces the note in place", () => {
    const original = createTestStoredNote({ id: "user-1", fileKey: "alpha", source: "user" });
    const state = {
      ...createTestReviewState(),
      userNotes: [
        original,
        createTestStoredNote({ id: "user-2", fileKey: "alpha", source: "user" }),
      ],
      draftNote: { ...draft, kind: "edit" as const, targetNoteId: "user-1" },
    };
    const replacement = { ...original, note: { ...original.note, summary: "updated" } };
    const saved = reduceReviewState(state, { type: "draft/save-edit", note: replacement });

    expect(saved.draftNote).toBeNull();
    expect(saved.userNotes.map(({ note }) => [note.id, note.summary])).toEqual([
      ["user-1", "updated"],
      ["user-2", "note user-2"],
    ]);
    expect(saved.activeNoteId).toBe("user-1");
  });
});

describe("expansion", () => {
  test("collapses a gap without forgetting the other gaps of the file", () => {
    const state = reduceAll(
      createTestReviewState(),
      { type: "expansion/toggle", fileKey: "alpha", gapId: "before:1", expanded: true },
      { type: "expansion/toggle", fileKey: "alpha", gapId: "before:2", expanded: true },
      { type: "expansion/toggle", fileKey: "alpha", gapId: "before:1", expanded: false },
    );

    expect(state.expandedGaps).toEqual([
      { fileKey: "alpha", gapId: "before:1", expanded: false },
      { fileKey: "alpha", gapId: "before:2", expanded: true },
    ]);
  });

  test("ignores a toggle that repeats the current expansion", () => {
    const state = reduceReviewState(createTestReviewState(), {
      type: "expansion/toggle",
      fileKey: "alpha",
      gapId: "before:1",
      expanded: true,
    });

    expect(
      reduceReviewState(state, {
        type: "expansion/toggle",
        fileKey: "alpha",
        gapId: "before:1",
        expanded: true,
      }),
    ).toBe(state);
  });

  test("compares source status by value so a repeated load does not re-render", () => {
    const state = reduceReviewState(createTestReviewState(), {
      type: "expansion/set-source-status",
      fileKey: "alpha",
      status: { kind: "loaded", text: "source" },
    });

    expect(
      reduceReviewState(state, {
        type: "expansion/set-source-status",
        fileKey: "alpha",
        status: { kind: "loaded", text: "source" },
      }),
    ).toBe(state);
    expect(
      reduceReviewState(state, {
        type: "expansion/set-source-status",
        fileKey: "alpha",
        status: { kind: "loaded", text: "changed" },
      }),
    ).not.toBe(state);
  });
});

describe("filter and note visibility", () => {
  test("sets the shared filter without touching selection", () => {
    const state = createTestReviewState();
    const next = reduceReviewState(state, { type: "filter/set", filter: "alpha" });

    expect(next.filter).toBe("alpha");
    expect(next.selection).toEqual(state.selection);
  });

  test("clears an active agent note when hiding the agent-note layer", () => {
    const state = {
      ...createTestReviewState([], { showAgentNotes: true }),
      activeNoteId: "agent-1",
      liveNotes: [createTestStoredNote({ id: "agent-1", fileKey: "alpha" })],
    };

    const next = reduceReviewState(state, { type: "notes/set-visibility", visible: false });

    expect(next.showAgentNotes).toBe(false);
    expect(next.activeNoteId).toBeNull();
  });

  test("ignores a repeated filter or visibility value", () => {
    const state = createTestReviewState();

    expect(reduceReviewState(state, { type: "filter/set", filter: "" })).toBe(state);
    expect(reduceReviewState(state, { type: "notes/set-visibility", visible: false })).toBe(state);
    expect(
      reduceReviewState(state, { type: "notes/set-visibility", visible: true }).showAgentNotes,
    ).toBe(true);
  });
});

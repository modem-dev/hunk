import { describe, expect, spyOn, test } from "bun:test";
import { SourceTextTooLargeError } from "../../core/changeset/fileSource";
import type { DiffFile } from "../../core/changeset/model";
import { MAX_REVIEW_NOTE_BYTES, MAX_REVIEW_NOTES } from "../../core/review/noteSize";
import { STML_REFERENCE_WIDTH } from "../../core/stml/layout";
import {
  createTestDeferred,
  createTestDiffFile,
  createTestPartialDiffFile,
  createTestSourceFetcher,
  lines,
} from "../../../../../test/helpers/diff-helpers";
import { ReviewSessionHost, type RevealLineFn } from "./reviewSessionHost";

const FIXED_NOW = 1_700_000_000_000;

/** Build twelve numbered lines with one changed line, so the file has one hunk and two gaps. */
function createTestNumberedFile(
  options: {
    id?: string;
    path?: string;
    changedValue?: number;
    sourceFetcher?: DiffFile["sourceFetcher"];
    agent?: DiffFile["agent"];
  } = {},
) {
  const before = Array.from(
    { length: 12 },
    (_unused, index) => `export const value${index + 1} = ${index + 1};`,
  );
  const after = [...before];
  after[7] = `export const value8 = ${options.changedValue ?? 800};`;
  return createTestDiffFile({
    after: lines(...after),
    agent: options.agent ?? null,
    before: lines(...before),
    context: 3,
    id: options.id ?? "alpha",
    path: options.path ?? "alpha.ts",
    sourceFetcher: options.sourceFetcher,
  });
}

/** Build one file with two hunks far enough apart to stay separate. */
function createTestTwoHunkFile(id = "beta", path = "beta.ts") {
  const before = Array.from(
    { length: 20 },
    (_unused, index) => `export const line${index + 1} = ${index + 1};`,
  );
  const after = [...before];
  after[0] = "export const line1 = 100;";
  after[19] = "export const line20 = 2000;";
  return createTestDiffFile({
    after: lines(...after),
    before: lines(...before),
    context: 3,
    id,
    path,
  });
}

/** Create a host over the given files with a fixed clock. */
function createTestHost(files: DiffFile[], options: { stmlEnabled?: boolean } = {}) {
  return new ReviewSessionHost({
    files,
    sourceLabel: "test",
    now: () => FIXED_NOW,
    ...options,
  });
}

/** Let settled fetcher promises deliver their status dispatches. */
async function flushTestMicrotasks() {
  for (let index = 0; index < 5; index += 1) {
    await Promise.resolve();
  }
}

describe("ReviewSessionHost live comments", () => {
  test("adds, summarizes, removes, and clears live comments without a renderer", () => {
    const host = createTestHost([createTestNumberedFile(), createTestTwoHunkFile()]);

    const applied = host.addLiveComment(
      { filePath: "beta.ts", hunkIndex: 1, summary: "Second hunk", author: "agent" },
      "mcp:1",
      { reveal: true },
    );
    expect(applied).toMatchObject({ commentId: "mcp:1", fileId: "beta", hunkIndex: 1 });
    expect(host.getSelection()).toEqual({ fileId: "beta", hunkIndex: 1 });

    host.addLiveComment({ filePath: "alpha.ts", side: "new", line: 8, summary: "Line" }, "mcp:2");
    expect(host.getLiveCommentSummaries()).toEqual([
      {
        commentId: "mcp:2",
        filePath: "alpha.ts",
        hunkIndex: 0,
        side: "new",
        line: 8,
        summary: "Line",
        rationale: undefined,
        author: undefined,
        createdAt: new Date(FIXED_NOW).toISOString(),
      },
      expect.objectContaining({ commentId: "mcp:1", filePath: "beta.ts", hunkIndex: 1 }),
    ]);
    expect(host.getReviewNoteSummaries().map((note) => [note.noteId, note.source])).toEqual([
      ["mcp:2", "agent"],
      ["mcp:1", "agent"],
    ]);

    expect(host.removeLiveComment("mcp:2")).toEqual({
      commentId: "mcp:2",
      removed: true,
      remainingCommentCount: 1,
      source: "agent",
    });
    expect(() => host.removeLiveComment("mcp:2")).toThrow("No live comment matches id mcp:2.");

    expect(host.clearLiveComments("beta.ts")).toMatchObject({
      removedCount: 1,
      remainingCommentCount: 0,
      filePath: "beta.ts",
    });
    expect(() => host.clearLiveComments("missing.ts")).toThrow("missing.ts");
  });

  test("edits one live comment in place, keeping its identity, position, and replies", () => {
    let now = FIXED_NOW;
    const host = new ReviewSessionHost({ files: [createTestNumberedFile()], now: () => now });
    const target = { filePath: "alpha.ts", side: "new", line: 8 } as const;
    host.addLiveComment(
      { ...target, summary: "Frist", rationale: "Because", author: "agent" },
      "mcp:1",
    );
    host.addLiveComment({ ...target, summary: "Second" }, "mcp:2");
    host.addLiveComment({ replyTo: "mcp:1", summary: "Reply" }, "mcp:3");
    const before = host.getSnapshot();
    const original = before.liveNotes[0]!;

    now += 60_000;
    const updatedAt = new Date(now).toISOString();
    expect(host.editLiveComment({ commentId: "mcp:1", summary: "First" })).toEqual({
      commentId: "mcp:1",
      updatedAt,
    });
    const after = host.getSnapshot();
    expect(after.liveNotes).toEqual([
      { ...original, note: { ...original.note, summary: "First", updatedAt } },
      ...before.liveNotes.slice(1),
    ]);
    expect(after.selection).toEqual(before.selection);
    expect(after.reveal).toEqual(before.reveal);

    // An empty optional field clears it; replies are editable like any other live comment.
    host.editLiveComment({ commentId: "mcp:1", rationale: "", author: "" });
    host.editLiveComment({ commentId: "mcp:3", summary: "Edited reply" });
    const [root, , reply] = host.getSnapshot().liveNotes.map((entry) => entry.note);
    expect(root).toMatchObject({ summary: "First", createdAt: original.note.createdAt });
    expect(root?.rationale).toBeUndefined();
    expect(root?.author).toBeUndefined();
    expect(reply).toMatchObject({ summary: "Edited reply", parentId: "mcp:1" });
  });

  test("refuses edits to unknown comments and to the reviewer's own notes", () => {
    const host = createTestHost([createTestNumberedFile()]);
    host.startUserNote({ fileId: "alpha", hunkIndex: 0 });
    host.updateDraftNote("My question");
    const userNoteId = host.saveDraftNote()!.note.id;
    host.addLiveComment({ filePath: "alpha.ts", side: "new", line: 8, summary: "Line" }, "mcp:1");
    const before = host.getSnapshot();

    expect(() => host.editLiveComment({ commentId: "mcp:9", summary: "x" })).toThrow(
      "No live comment matches id mcp:9.",
    );
    expect(() => host.editLiveComment({ commentId: userNoteId, summary: "x" })).toThrow(
      `Cannot edit ${userNoteId}: it is the reviewer's own note.`,
    );
    expect(() => host.editLiveComment({ commentId: "mcp:1", summary: " " })).toThrow(
      "An edited review note cannot be blank",
    );
    expect(() => host.editLiveComment({ commentId: "mcp:1", markup: "<b>x</b>" })).toThrow(
      "STML markup is disabled for this session.",
    );
    expect(host.getSnapshot()).toBe(before);
  });

  test("leaves the reviewer's open composer alone when a comment is edited", () => {
    const host = createTestHost([createTestNumberedFile()]);
    host.addLiveComment({ filePath: "alpha.ts", side: "new", line: 8, summary: "Line" }, "mcp:1");
    host.startUserNote({ fileId: "alpha", hunkIndex: 0 });
    host.updateDraftNote("Half a thought");
    const draft = host.getSnapshot().draftNote;

    host.editLiveComment({ commentId: "mcp:1", summary: "Clearer" });
    expect(host.getSnapshot().draftNote).toBe(draft);
  });

  test("validates a whole batch before applying any of it", () => {
    const host = createTestHost([createTestNumberedFile()]);

    expect(() =>
      host.addLiveCommentBatch(
        [
          { filePath: "alpha.ts", hunkIndex: 0, summary: "ok" },
          { filePath: "alpha.ts", hunkIndex: 4, summary: "bad hunk" },
        ],
        "batch",
      ),
    ).toThrow();
    expect(host.getSnapshot().liveNotes).toEqual([]);

    const result = host.addLiveCommentBatch(
      [
        { filePath: "alpha.ts", hunkIndex: 0, summary: "first" },
        { filePath: "alpha.ts", hunkIndex: 0, summary: "second" },
      ],
      "batch",
      { revealMode: "first" },
    );
    expect(result.applied.map((entry) => entry.commentId)).toEqual(["mcp:batch:0", "mcp:batch:1"]);
    expect(host.getSnapshot().liveNotes).toHaveLength(2);
  });

  test("refuses agent comments past the stored-note bound, single or batched, all or nothing", () => {
    const host = createTestHost([createTestNumberedFile()]);
    host.addLiveCommentBatch(
      Array.from({ length: MAX_REVIEW_NOTES - 1 }, () => ({
        filePath: "alpha.ts",
        hunkIndex: 0,
        summary: "n",
      })),
      "fill",
    );

    expect(() =>
      host.addLiveCommentBatch(
        [
          { filePath: "alpha.ts", hunkIndex: 0, summary: "fits" },
          { filePath: "alpha.ts", hunkIndex: 0, summary: "does not" },
        ],
        "over",
      ),
    ).toThrow(expect.objectContaining({ code: "too-many-notes" }));
    expect(host.getSnapshot().liveNotes).toHaveLength(MAX_REVIEW_NOTES - 1);

    host.addLiveComment({ filePath: "alpha.ts", hunkIndex: 0, summary: "last" }, "mcp:last");
    expect(() =>
      host.addLiveComment({ filePath: "alpha.ts", hunkIndex: 0, summary: "one more" }, "mcp:x"),
    ).toThrow(expect.objectContaining({ code: "too-many-notes" }));
    expect(() =>
      host.addLiveComment({ replyTo: "mcp:last", summary: "reply" }, "mcp:reply"),
    ).toThrow(expect.objectContaining({ code: "too-many-notes" }));
    expect(host.getSnapshot().liveNotes).toHaveLength(MAX_REVIEW_NOTES);
  });

  test("refuses a live comment larger than one note may be, and the batch holding it", () => {
    const host = createTestHost([createTestNumberedFile()]);
    const half = "x".repeat(MAX_REVIEW_NOTE_BYTES / 2);
    const comment = { filePath: "alpha.ts", hunkIndex: 0, summary: half };

    // Each field is within the bound; the note they add up to is not.
    const oversized = { ...comment, rationale: half };
    expect(() => host.addLiveComment(oversized, "mcp:over")).toThrow(
      expect.objectContaining({ code: "note-too-large" }),
    );
    expect(() => host.addLiveCommentBatch([comment, oversized], "over")).toThrow(
      expect.objectContaining({ code: "note-too-large" }),
    );
    expect(host.getSnapshot().liveNotes).toEqual([]);

    host.addLiveComment(comment, "mcp:fits");
    expect(host.getSnapshot().liveNotes).toHaveLength(1);
  });

  test("refuses markup unless STML is enabled, and reports the caller's measurement", () => {
    const disabled = createTestHost([createTestNumberedFile()]);
    expect(() =>
      disabled.addLiveComment(
        { filePath: "alpha.ts", hunkIndex: 0, summary: "s", markup: "<b>x</b>" },
        "mcp:1",
      ),
    ).toThrow("STML markup is disabled");
    expect(disabled.getSnapshot().liveNotes).toEqual([]);

    const enabled = createTestHost([createTestNumberedFile()], { stmlEnabled: true });
    const unmeasured = enabled.addLiveComment(
      { filePath: "alpha.ts", hunkIndex: 0, summary: "s", markup: "<b>x</b>" },
      "mcp:2",
    );
    // Without a surface measure, markup is validated at the nominal note width.
    expect(unmeasured.markupWidth).toBe(STML_REFERENCE_WIDTH);
    expect(enabled.getSessionSnapshotState().noteMarkupWidth).toBe(STML_REFERENCE_WIDTH);
    expect(disabled.getSessionSnapshotState().noteMarkupWidth).toBeUndefined();

    const measured = enabled.addLiveComment(
      { filePath: "alpha.ts", hunkIndex: 0, summary: "s", markup: "<b>x</b>" },
      "mcp:3",
      { measureMarkup: (_markup, side) => ({ markupWidth: side === "new" ? 42 : 0 }) },
    );
    expect(measured.markupWidth).toBe(42);
  });
});

describe("ReviewSessionHost user notes", () => {
  test("starts, saves, edits, replies to, and removes a reviewer note through intents", () => {
    const host = createTestHost([createTestNumberedFile()]);

    const started = host.startUserNote({ fileId: "alpha", hunkIndex: 0 });
    expect(started?.draft.id).toBe(`draft:alpha:0:${FIXED_NOW}-1`);
    expect(host.updateDraftNote("Ignored", "draft:other")).toBe(false);
    expect(host.updateDraftNote("Looks right.", started?.draft.id)).toBe(true);

    const saved = host.saveDraftNote();
    expect(saved?.note).toMatchObject({ id: `user:${FIXED_NOW}-1`, summary: "Looks right." });
    expect(host.saveDraftNote()).toBeNull();
    expect(host.getReviewNoteSummaries()).toEqual([
      expect.objectContaining({
        noteId: `user:${FIXED_NOW}-1`,
        source: "user",
        author: "user",
        editable: true,
        body: "Looks right.",
      }),
    ]);

    const noteId = `user:${FIXED_NOW}-1`;
    const edit = host.startUserNoteEdit(noteId);
    expect(edit.file?.id).toBe("alpha");
    host.updateDraftNote("Edited.");
    expect(host.saveDraftNote()?.note.summary).toBe("Edited.");

    host.startUserNoteReply(noteId);
    host.updateDraftNote("A reply.");
    const reply = host.saveDraftNote();
    expect(reply?.note.parentId).toBe(noteId);

    host.removeUserNote(reply!.note.id);
    expect(() => host.removeUserNote("user:missing")).toThrow(
      "No user note matches id user:missing.",
    );
    expect(host.clearLiveComments(undefined, { includeUser: true })).toMatchObject({
      removedUserNoteCount: 1,
      remainingUserNoteCount: 0,
    });
  });

  test("refuses a draft for a file or hunk the review does not hold", () => {
    const host = createTestHost([createTestNumberedFile()]);
    expect(host.startUserNote({ fileId: "missing", hunkIndex: 0 })).toBeNull();
    expect(host.startUserNote({ fileId: "alpha", hunkIndex: 3 })).toBeNull();
    expect(host.getSnapshot().draftNote).toBeNull();
  });
});

describe("ReviewSessionHost navigation", () => {
  test("selects absolute targets and lands line targets only through a supplied reveal", () => {
    const host = createTestHost([createTestNumberedFile(), createTestTwoHunkFile()]);

    expect(host.navigateToLocation({ filePath: "beta.ts", hunkIndex: 1 })).toMatchObject({
      fileId: "beta",
      hunkIndex: 1,
      selectedHunk: { index: 1 },
    });
    expect(host.getSelection()).toEqual({ fileId: "beta", hunkIndex: 1 });

    // With no surface measuring rows, the line's hunk is what gets revealed.
    const headless = host.navigateToLocation({ filePath: "alpha.ts", side: "new", line: 8 });
    expect(headless).toMatchObject({ hunkIndex: 0, revealed: "hunk", side: "new", line: 8 });
    expect(host.getSelection()).toEqual({ fileId: "alpha", hunkIndex: 0 });

    const revealLine: RevealLineFn = () => "line";
    expect(
      host.navigateToLocation({ filePath: "beta.ts", side: "new", line: 20 }, { revealLine }),
    ).toMatchObject({ fileId: "beta", hunkIndex: 1, revealed: "line", side: "new", line: 20 });

    expect(() => host.navigateToLocation({ filePath: "missing.ts", hunkIndex: 0 })).toThrow(
      "missing.ts",
    );
  });

  test("reveals a focused comment's own line, and its hunk only without a measuring surface", () => {
    const host = createTestHost([createTestNumberedFile(), createTestTwoHunkFile()]);
    const revealed: Array<Parameters<RevealLineFn>> = [];
    const revealLine: RevealLineFn = (...target) => {
      revealed.push(target);
      return "line";
    };

    const beta = { filePath: "beta.ts", side: "new" as const, line: 20 };
    host.addLiveComment({ ...beta, summary: "quiet" }, "mcp:quiet", { revealLine });
    expect(revealed).toEqual([]);

    host.addLiveComment({ ...beta, summary: "one" }, "mcp:one", { reveal: true, revealLine });
    host.addLiveCommentBatch(
      [
        { filePath: "alpha.ts", side: "new", line: 8, summary: "first" },
        { ...beta, summary: "second" },
      ],
      "batch",
      { revealMode: "first", revealLine },
    );
    expect(revealed).toEqual([
      ["beta", "new", 20],
      ["alpha", "new", 8],
    ]);
    expect(host.getAgentReveal()).toMatchObject({ noteId: "mcp:batch:0" });

    host.addLiveComment({ ...beta, summary: "headless" }, "mcp:headless", { reveal: true });
    expect(host.getSelection()).toEqual({ fileId: "beta", hunkIndex: 1 });
  });

  test("walks annotated hunks from the notes the host holds", () => {
    const host = createTestHost([createTestNumberedFile(), createTestTwoHunkFile()]);
    expect(() => host.navigateToLocation({ commentDirection: "next" })).toThrow(
      "No annotated hunks found in the current review.",
    );

    host.addLiveComment({ filePath: "beta.ts", hunkIndex: 1, summary: "here" }, "mcp:1");
    expect(host.navigateToLocation({ commentDirection: "next" })).toMatchObject({
      fileId: "beta",
      hunkIndex: 1,
    });
    expect(host.getSelection()).toEqual({ fileId: "beta", hunkIndex: 1 });
  });
});

describe("ReviewSessionHost agent highlights", () => {
  test("adds, reveals, and clears attention marks with honest counts", () => {
    const host = createTestHost([createTestNumberedFile(), createTestTwoHunkFile()]);
    let notifications = 0;
    const unsubscribe = host.subscribeAgentLineHighlights(() => {
      notifications += 1;
    });

    const added = host.addAgentLineHighlight({
      filePath: "beta.ts",
      side: "new",
      line: 20,
      start: 0,
      end: 6,
      reveal: true,
    });
    expect(added).toMatchObject({ fileId: "beta", hunkIndex: 1, fileMarkCount: 1 });
    // No measured row was supplied, so the reveal lands on the hunk.
    expect(added.revealed).toBe("hunk");
    expect(host.getSelection()).toEqual({ fileId: "beta", hunkIndex: 1 });

    host.addAgentLineHighlight({ filePath: "alpha.ts", side: "new", line: 8, start: 0, end: 1 });
    expect(host.getAgentLineHighlights().get("alpha")).toHaveLength(1);
    expect(notifications).toBe(2);

    expect(() =>
      host.addAgentLineHighlight({ filePath: "alpha.ts", side: "new", line: 8, start: 3, end: 3 }),
    ).toThrow("is not a valid [start, end) character range");
    expect(() =>
      host.addAgentLineHighlight({ filePath: "alpha.ts", side: "new", line: 1, start: 0, end: 1 }),
    ).toThrow("No new diff hunk in alpha.ts covers line 1.");

    expect(host.clearAgentLineHighlights("alpha.ts")).toEqual({
      removedCount: 1,
      remainingCount: 1,
      filePath: "alpha.ts",
    });
    expect(host.clearAgentLineHighlights()).toEqual({ removedCount: 1, remainingCount: 0 });
    expect(host.getAgentLineHighlights().size).toBe(0);
    unsubscribe();
  });
});

describe("ReviewSessionHost gap expansion", () => {
  test("moves source status from loading to loaded and caches the text", async () => {
    const deferred = createTestDeferred<string | null>();
    const fetcher = createTestSourceFetcher(() => deferred.promise);
    const host = createTestHost([createTestNumberedFile({ sourceFetcher: fetcher })]);

    const toggled = host.toggleGap("alpha", "before:0");
    expect(toggled).toMatchObject({ fileId: "alpha", gapId: "before:0", expanded: true });
    expect(host.getSnapshot().sourceStatusByFileKey).toEqual({
      [host.fileKeyFor("alpha")!]: { kind: "loading" },
    });

    deferred.resolve("full source\n");
    await flushTestMicrotasks();
    expect(Object.values(host.getSnapshot().sourceStatusByFileKey)).toEqual([
      { kind: "loaded", text: "full source\n" },
    ]);

    expect(host.toggleGap("alpha", "before:0")?.expanded).toBe(false);
    expect(host.toggleGap("alpha", "before:0")?.expanded).toBe(true);
    expect(fetcher.calls).toEqual(["new"]);
  });

  test("reports a null source as an error and an over-limit source as too large", async () => {
    const nullHost = createTestHost([
      createTestNumberedFile({ sourceFetcher: createTestSourceFetcher(() => null) }),
    ]);
    nullHost.toggleGap("alpha", "before:0");
    await flushTestMicrotasks();
    expect(Object.values(nullHost.getSnapshot().sourceStatusByFileKey)).toEqual([
      { kind: "error" },
    ]);

    const largeHost = createTestHost([
      createTestNumberedFile({
        sourceFetcher: createTestSourceFetcher(() => {
          throw new SourceTextTooLargeError(1024);
        }),
      }),
    ]);
    largeHost.toggleGap("alpha", "before:0");
    await flushTestMicrotasks();
    expect(Object.values(largeHost.getSnapshot().sourceStatusByFileKey)).toEqual([
      { kind: "error", reason: "too-large" },
    ]);
  });

  // Intent: a file that grew after its diff was taken is noticed from the old side's length, and
  // an old side that cannot be read costs the expansion nothing.
  test("loads the old side's length for a patch that does not say where its file ends", async () => {
    const before = Array.from({ length: 20 }, (_unused, index) => `line ${index + 1}\n`).join("");
    const after = before.replace("line 5\n", "changed\n");
    const grown = `${after}appended\n`;
    for (const [old, oldLineCount] of [
      [() => before, 20],
      [() => Promise.reject(new Error("gone")), undefined],
    ] as const) {
      const file = {
        ...createTestPartialDiffFile({ before, after }),
        sourceFetcher: createTestSourceFetcher((side) => (side === "old" ? old() : grown)),
      };
      const host = createTestHost([file]);
      host.toggleGap(file.id, "trailing:0");
      await Bun.sleep(0);
      expect(Object.values(host.getSnapshot().sourceStatusByFileKey)).toEqual([
        { kind: "loaded", text: grown, ...(oldLineCount ? { oldLineCount } : {}) },
      ]);
    }
  });

  test("logs and reports a failed source load", async () => {
    const consoleError = spyOn(console, "error").mockImplementation(() => {});
    try {
      const host = createTestHost([
        createTestNumberedFile({
          sourceFetcher: createTestSourceFetcher(() => Promise.reject(new Error("disk"))),
        }),
      ]);
      host.toggleGap("alpha", "before:0");
      await flushTestMicrotasks();
      expect(Object.values(host.getSnapshot().sourceStatusByFileKey)).toEqual([
        { kind: "error", reason: undefined },
      ]);
      expect(String(consoleError.mock.calls[0]?.[0])).toContain("failed to load new source");
    } finally {
      consoleError.mockRestore();
    }
  });

  test("does nothing for a file without a source fetcher", () => {
    const host = createTestHost([createTestNumberedFile()]);
    expect(host.toggleGap("alpha", "before:0")).toBeUndefined();
    expect(host.getSnapshot().expandedGaps).toEqual([]);
  });
});

describe("ReviewSessionHost file replacement", () => {
  test("keeps notes and expansion on unchanged files and retires state on changed ones", async () => {
    const host = createTestHost([
      createTestNumberedFile({ sourceFetcher: createTestSourceFetcher(() => "alpha\n") }),
      createTestTwoHunkFile(),
    ]);
    host.toggleGap("alpha", "before:0");
    await flushTestMicrotasks();
    host.addLiveComment({ filePath: "beta.ts", hunkIndex: 0, summary: "kept" }, "mcp:1");
    host.addAgentLineHighlight({ filePath: "beta.ts", side: "new", line: 1, start: 0, end: 1 });
    host.addAgentLineHighlight({ filePath: "alpha.ts", side: "new", line: 8, start: 0, end: 1 });
    const alphaKey = host.fileKeyFor("alpha")!;

    // Identical content keeps the expansion open; unattested source text is refetched.
    expect([
      ...host.replaceFiles([
        createTestNumberedFile({ sourceFetcher: createTestSourceFetcher(() => "alpha\n") }),
        createTestTwoHunkFile(),
      ]),
    ]).toEqual([]);
    await flushTestMicrotasks();
    expect(host.getSnapshot().sourceStatusByFileKey[alphaKey]?.kind).toBe("loaded");
    expect(host.getSnapshot().expandedGaps).toEqual([
      { fileKey: alphaKey, gapId: "before:0", expanded: true },
    ]);
    expect(host.getAgentLineHighlights().size).toBe(2);

    // Changed content retires alpha's expansion, source, and marks; beta keeps its note.
    const retired = host.replaceFiles([
      createTestNumberedFile({
        changedValue: 900,
        sourceFetcher: createTestSourceFetcher(() => "changed\n"),
      }),
      createTestTwoHunkFile(),
    ]);
    expect([...retired]).toEqual([alphaKey]);
    expect(host.getSnapshot().sourceStatusByFileKey[alphaKey]).toBeUndefined();
    expect(host.getSnapshot().expandedGaps.filter((gap) => gap.fileKey === alphaKey)).toEqual([]);
    expect([...host.getAgentLineHighlights().keys()]).toEqual(["beta"]);
    expect(host.getLiveCommentSummaries().map((note) => note.commentId)).toEqual(["mcp:1"]);
  });

  test("a pending source load cannot repopulate state after its content was replaced", async () => {
    const pending = createTestDeferred<string | null>();
    const host = createTestHost([
      createTestNumberedFile({ sourceFetcher: createTestSourceFetcher(() => pending.promise) }),
    ]);
    host.toggleGap("alpha", "before:0");

    host.replaceFiles([
      createTestNumberedFile({
        changedValue: 900,
        sourceFetcher: createTestSourceFetcher(() => "second\n"),
      }),
    ]);
    pending.resolve("first\n");
    await flushTestMicrotasks();
    expect(host.getSnapshot().sourceStatusByFileKey).toEqual({});
  });

  test("a reload that drops a note's hunk keeps the note in every terminal projection", () => {
    const host = createTestHost([createTestTwoHunkFile()]);
    host.addLiveComment({ filePath: "beta.ts", hunkIndex: 1, summary: "second hunk" }, "mcp:1");
    host.setShowAgentNotes(true);

    host.replaceFiles([createTestNumberedFile({ id: "beta", path: "beta.ts" })]);

    expect(host.getLiveCommentSummaries().map((note) => note.commentId)).toEqual(["mcp:1"]);
    expect(host.getReviewNoteSummaries().map((note) => note.noteId)).toEqual(["mcp:1"]);
    expect(host.getSessionSnapshotState({ publicationGeneration: "g1" }).liveCommentCount).toBe(1);
    expect(host.getAnnotationIndex().annotatedFileKeys.has(host.fileKeyFor("beta")!)).toBe(true);
  });

  test("a thread follows its shifted line on every reload until that line changes", () => {
    /** Build a new file whose noted line has the given lines above it. */
    const createTestVersion = (above: string[], noted = "function applyInterest() {}") =>
      createTestDiffFile({
        before: "",
        after: lines(...above, "function getBalance() {}", noted),
        id: "account",
        path: "account.ts",
      });
    const host = createTestHost([createTestVersion([])]);
    host.addLiveComment({ filePath: "account.ts", side: "new", line: 2, summary: "why?" }, "mcp:1");
    host.addLiveComment({ replyTo: "mcp:1", summary: "because" }, "mcp:2");
    const placements = () =>
      host
        .getSnapshot()
        .liveNotes.map(({ note, resolution }) => [note.anchor.newRange?.[0], resolution]);

    host.replaceFiles([createTestVersion(["// one", "// two"])]);
    expect(placements()).toEqual([
      [4, "active"],
      [4, "active"],
    ]);
    host.replaceFiles([createTestVersion(["// one", "// two", "// three"])]);
    expect(placements()).toEqual([
      [5, "active"],
      [5, "active"],
    ]);

    // Once the line itself changes, the note stays put for good instead of adopting its
    // new neighbour as the line it was written on.
    host.replaceFiles([createTestVersion(["// one"], "function addInterest() {}")]);
    host.replaceFiles([createTestVersion([], "function addInterest() {}")]);
    expect(placements()).toEqual([
      [5, "stale"],
      [5, "stale"],
    ]);
  });

  test("drops notes on a file a reload removed from the published summaries", () => {
    const host = createTestHost([createTestNumberedFile(), createTestTwoHunkFile()]);
    host.addLiveComment({ filePath: "beta.ts", hunkIndex: 0, summary: "on beta" }, "mcp:1");

    host.replaceFiles([createTestNumberedFile()]);
    const state = host.getSessionSnapshotState({ publicationGeneration: "g1" });
    expect(state.liveCommentCount).toBe(0);
    expect(state.liveComments).toEqual([]);
    expect(state.selectedFileId).toBe("alpha");
    expect(state.reviewPublication).toEqual({
      generation: "g1",
      stateRevision: host.getSnapshot().stateRevision,
    });
  });
});

describe("ReviewSessionHost selection repair", () => {
  test("a reload that drops the selected file repairs the stored selection without a reveal", () => {
    const host = createTestHost([createTestNumberedFile(), createTestTwoHunkFile()]);
    host.selectHunk("beta", 1);
    const revealBefore = host.getSnapshot().reveal;

    host.replaceFiles([createTestNumberedFile()]);
    expect(host.getSnapshot().selection).toEqual({
      fileKey: host.fileKeyFor("alpha")!,
      hunkIndex: 0,
    });
    expect(host.getSnapshot().reveal.hunkToken).toBe(revealBefore.hunkToken);
  });

  test("a filter that hides the selected file keeps the selection", () => {
    const host = createTestHost([createTestNumberedFile(), createTestTwoHunkFile()]);
    host.selectHunk("beta", 1);
    host.setFilter("alpha");
    host.repairSelection();
    expect(host.getSelection()).toEqual({ fileId: "beta", hunkIndex: 1 });
  });
});

describe("ReviewSessionHost dismissed sidecar notes", () => {
  /** Build a reload's worth of fresh files, with the first note worded as given. */
  function createTestAnnotatedFiles(firstSummary = "First") {
    return [
      createTestNumberedFile({
        agent: {
          path: "alpha.ts",
          annotations: [
            { newRange: [8, 8], summary: firstSummary },
            { newRange: [9, 9], summary: "Second" },
          ],
        },
      }),
      createTestTwoHunkFile(),
    ];
  }

  /** List the note bodies an agent reads from the session export. */
  function exportedTestBodies(host: ReviewSessionHost) {
    return host.getReviewNoteSummaries().map((note) => note.body);
  }

  test("stay hidden across reloads until their text changes", () => {
    const host = createTestHost(createTestAnnotatedFiles());
    const [first] = host.getSnapshot().sidecarNotes!;
    const revision = host.getSharedStateRevision();

    host.dismissNote(first!.id);

    expect(exportedTestBodies(host)).toEqual(["Second"]);
    expect(host.getSharedStateRevision()).toBeGreaterThan(revision);

    host.replaceFiles(createTestAnnotatedFiles());
    expect(exportedTestBodies(host)).toEqual(["Second"]);

    // The sidecar may be gone for one reload while its writer replaces it.
    host.replaceFiles([createTestNumberedFile(), createTestTwoHunkFile()]);
    host.replaceFiles(createTestAnnotatedFiles());
    expect(exportedTestBodies(host)).toEqual(["Second"]);

    host.replaceFiles(createTestAnnotatedFiles("First, reworded"));
    expect(exportedTestBodies(host)).toEqual(["First, reworded", "Second"]);
  });

  /** Build a reload whose first file carries id-less notes on one line, worded as given. */
  function createTestSameLineFiles(...summaries: string[]) {
    return [
      createTestNumberedFile({
        agent: {
          path: "alpha.ts",
          annotations: summaries.map((summary) => ({
            newRange: [8, 8] as [number, number],
            summary,
          })),
        },
      }),
      createTestTwoHunkFile(),
    ];
  }

  test("never hide an identical note the reviewer did not dismiss", () => {
    const host = createTestHost(createTestSameLineFiles("Same", "Same"));
    host.dismissNote(host.getSnapshot().sidecarNotes![0]!.id);
    expect(exportedTestBodies(host)).toEqual(["Same"]);

    // An unchanged sidecar keeps the dismissal; rewording the dismissed note ends it.
    host.replaceFiles(createTestSameLineFiles("Same", "Same"));
    expect(exportedTestBodies(host)).toEqual(["Same"]);
    host.replaceFiles(createTestSameLineFiles("Reworded", "Same"));
    expect(exportedTestBodies(host)).toEqual(["Reworded", "Same"]);

    // The old list coming back holds the untouched note first now, so nothing is hidden.
    host.replaceFiles(createTestSameLineFiles("Same", "Same"));
    expect(exportedTestBodies(host)).toEqual(["Same", "Same"]);
  });

  test("end a dismissal once an identical note joins it", () => {
    const host = createTestHost(createTestSameLineFiles("Same"));
    host.dismissNote(host.getSnapshot().sidecarNotes![0]!.id);

    host.replaceFiles(createTestSameLineFiles("Same", "Same"));
    expect(exportedTestBodies(host)).toEqual(["Same", "Same"]);

    host.replaceFiles(createTestSameLineFiles("Reworded", "Same"));
    expect(exportedTestBodies(host)).toEqual(["Reworded", "Same"]);
  });

  test("keep the ids session exports gave the notes after them", () => {
    const host = createTestHost(createTestAnnotatedFiles());
    const before = host.getReviewNoteSummaries()[1]!.noteId;

    host.dismissNote(host.getSnapshot().sidecarNotes![0]!.id);

    expect(host.getReviewNoteSummaries()[0]!.noteId).toBe(before);
  });

  test("leave annotated-hunk navigation once a hunk has no other note", () => {
    const host = createTestHost(createTestAnnotatedFiles());
    const [first, second] = host.getSnapshot().sidecarNotes!;
    host.selectHunk("beta", 0);

    host.dismissNote(first!.id);
    expect(host.moveSelection("annotated-hunk", -1)).toMatchObject({ hunkIndex: 0 });

    host.selectHunk("beta", 0);
    host.dismissNote(second!.id);
    expect(host.moveSelection("annotated-hunk", -1)).toBeUndefined();
  });

  test("come back one at a time, latest first, with focus", () => {
    const host = createTestHost(createTestAnnotatedFiles());
    host.setShowAgentNotes(true);
    const [first, second] = host.getSnapshot().sidecarNotes!;
    host.dismissNote(first!.id);
    host.dismissNote(second!.id);
    host.selectHunk("beta", 1);

    host.restoreDismissedNote();
    expect(exportedTestBodies(host)).toEqual(["Second"]);
    expect(host.getSnapshot().activeNoteId).toBe(second!.id);
    expect(host.getSelection()).toEqual({ fileId: "alpha", hunkIndex: 0 });

    host.restoreDismissedNote();
    expect(exportedTestBodies(host)).toEqual(["First", "Second"]);

    const settled = host.getSnapshot();
    host.restoreDismissedNote();
    expect(host.getSnapshot()).toBe(settled);
  });

  test("restoring skips a dismissed note the review no longer carries", () => {
    const host = createTestHost(createTestAnnotatedFiles());
    const [first, second] = host.getSnapshot().sidecarNotes!;
    host.dismissNote(second!.id);
    host.dismissNote(first!.id);
    host.replaceFiles(createTestAnnotatedFiles("First, reworded"));

    host.restoreDismissedNote();

    expect(exportedTestBodies(host)).toEqual(["First, reworded", "Second"]);
  });

  test("accept only notes the review was loaded with", () => {
    const host = createTestHost(createTestAnnotatedFiles());
    host.addLiveComment({ filePath: "alpha.ts", hunkIndex: 0, summary: "Live" }, "mcp:1");

    expect(() => host.dismissNote("mcp:1")).toThrow("No agent-context note matches id mcp:1.");
  });

  test("clearing live comments keeps focus on a sidecar note", () => {
    const host = createTestHost(createTestAnnotatedFiles());
    host.setShowAgentNotes(true);
    host.addLiveComment({ filePath: "alpha.ts", hunkIndex: 0, summary: "Live" }, "mcp:1");
    host.moveSelection("note", 1);
    const focused = host.getSnapshot().activeNoteId;
    expect(focused).toBe(host.getSnapshot().sidecarNotes![0]!.id);

    host.clearLiveComments();

    expect(host.getSnapshot().activeNoteId).toBe(focused);
  });
});

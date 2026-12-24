import { describe, expect, test } from "bun:test";
import type { DiffFile } from "../../core/changeset/model";
import { MAX_REVIEW_NOTES } from "../../core/review/noteSize";
import { createTestDiffFile, lines } from "../../../../../test/helpers/diff-helpers";
import { parseReviewResumeState, type ReviewResumeState } from "./reviewResumeState";
import { ReviewSessionHost } from "./reviewSessionHost";

/** Build one file with two hunks far enough apart to stay separate. */
function createTestTwoHunkFile(id: string, path: string, lastValue = 2000) {
  const before = Array.from(
    { length: 20 },
    (_unused, index) => `export const line${index + 1} = ${index + 1};`,
  );
  const after = [...before];
  after[0] = "export const line1 = 100;";
  after[19] = `export const line20 = ${lastValue};`;

  return createTestDiffFile({
    after: lines(...after),
    before: lines(...before),
    context: 3,
    id,
    path,
  });
}

/** Create a host the way a launch does: one source label, a fixed clock. */
function createTestHost(files: DiffFile[]) {
  return new ReviewSessionHost({ files, sourceLabel: "repo", now: () => 1_700_000_000_000 });
}

/** Send a capture through JSON, as the state file does between two processes. */
function throughStateFile(state: ReviewResumeState) {
  const parsed = parseReviewResumeState(JSON.parse(JSON.stringify(state)));
  if (!parsed) {
    throw new Error("The capture did not survive the state file.");
  }
  return parsed;
}

/** Build a review with one agent note, one reply, one reviewer note, and a moved selection. */
function createTestReviewedHost() {
  const host = createTestHost([
    createTestTwoHunkFile("alpha", "alpha.ts"),
    createTestTwoHunkFile("beta", "beta.ts"),
  ]);
  host.addLiveComment(
    { filePath: "beta.ts", side: "new", line: 20, summary: "Agent note", rationale: "Because." },
    "mcp:agent-1",
  );
  host.addLiveComment({ replyTo: "mcp:agent-1", summary: "Agent reply" }, "mcp:agent-2");
  host.startUserNote({ fileId: "alpha", hunkIndex: 1 });
  host.updateDraftNote("Reviewer note");
  host.saveDraftNote();
  host.setShowAgentNotes(true);
  host.selectHunk("beta", 1);

  return host;
}

describe("review resume state", () => {
  test("keeps dismissed sidecar notes dismissed in a new process", () => {
    /** Build the review both processes load. */
    const createTestAnnotatedHost = () =>
      createTestHost([
        {
          ...createTestTwoHunkFile("alpha", "alpha.ts"),
          agent: {
            path: "alpha.ts",
            annotations: [
              { newRange: [1, 1], summary: "Done" },
              { newRange: [20, 20], summary: "Open" },
            ],
          },
        },
      ]);
    const host = createTestAnnotatedHost();
    host.dismissNote(host.getSnapshot().sidecarNotes![0]!.id);
    const saved = throughStateFile(host.captureResumeState());
    const resumed = createTestAnnotatedHost();

    resumed.restoreResumeState(saved);

    expect(resumed.getReviewNoteSummaries().map((note) => note.body)).toEqual(["Open"]);
  });

  test("drops a saved dismissal that identical notes made ambiguous", () => {
    /** Build a review whose first file carries id-less notes on one line, worded as given. */
    const createTestSameLineFiles = (...summaries: string[]) => [
      {
        ...createTestTwoHunkFile("alpha", "alpha.ts"),
        agent: {
          path: "alpha.ts",
          annotations: summaries.map((summary) => ({
            newRange: [1, 1] as [number, number],
            summary,
          })),
        },
      },
    ];
    const host = createTestHost(createTestSameLineFiles("Same"));
    host.dismissNote(host.getSnapshot().sidecarNotes![0]!.id);
    const saved = throughStateFile(host.captureResumeState());
    const resumed = createTestHost(createTestSameLineFiles("Same", "Same"));

    resumed.restoreResumeState(saved);
    resumed.replaceFiles(createTestSameLineFiles("Reworded", "Same"));

    expect(resumed.getReviewNoteSummaries().map((note) => note.body)).toEqual(["Reworded", "Same"]);
  });

  test("restores notes with their ids, the selection, and the note layer in a new process", () => {
    const saved = throughStateFile(createTestReviewedHost().captureResumeState());
    const resumed = createTestHost([
      createTestTwoHunkFile("alpha", "alpha.ts"),
      createTestTwoHunkFile("beta", "beta.ts"),
    ]);

    resumed.restoreResumeState(saved);

    const state = resumed.getSnapshot();
    expect(
      state.liveNotes.map((entry) => [entry.note.id, entry.note.parentId, entry.resolution]),
    ).toEqual([
      ["mcp:agent-1", undefined, "active"],
      ["mcp:agent-2", "mcp:agent-1", "active"],
    ]);
    expect(state.userNotes.map((entry) => entry.note.summary)).toEqual(["Reviewer note"]);
    expect(state.showAgentNotes).toBe(true);
    expect(resumed.getSelection()).toEqual({ fileId: "beta", hunkIndex: 1 });
    // What an agent reads back is what it placed: same comment ids, same lines.
    expect(
      resumed
        .getLiveCommentSummaries()
        .map((comment) => [comment.commentId, comment.filePath, comment.line]),
    ).toEqual([
      ["mcp:agent-1", "beta.ts", 20],
      ["mcp:agent-2", "beta.ts", 20],
    ]);
    // An agent keeps addressing a restored comment by the id it was given before the restart.
    expect(resumed.removeLiveComment("mcp:agent-2").removed).toBe(true);
  });

  test("asks the renderer to reveal the restored selection", () => {
    const saved = throughStateFile(createTestReviewedHost().captureResumeState());
    const resumed = createTestHost([
      createTestTwoHunkFile("alpha", "alpha.ts"),
      createTestTwoHunkFile("beta", "beta.ts"),
    ]);
    const before = resumed.getSnapshot().reveal.hunkToken;

    resumed.restoreResumeState(saved);

    expect(resumed.getSnapshot().reveal.hunkToken).toBe(before + 1);
  });

  test("marks a note stale when its file came back with different content", () => {
    const saved = throughStateFile(createTestReviewedHost().captureResumeState());
    const resumed = createTestHost([
      createTestTwoHunkFile("alpha", "alpha.ts"),
      createTestTwoHunkFile("beta", "beta.ts", 9999),
    ]);

    resumed.restoreResumeState(saved);

    const state = resumed.getSnapshot();
    expect(state.liveNotes.map((entry) => entry.resolution)).toEqual(["stale", "stale"]);
    expect(state.userNotes.map((entry) => entry.resolution)).toEqual(["active"]);
    // A stale note keeps its anchor and stays visible, as after a reload.
    expect(resumed.getLiveCommentSummaries()).toHaveLength(2);
  });

  test("keeps a note whose file is gone, and shows it again when the file returns", () => {
    const saved = throughStateFile(createTestReviewedHost().captureResumeState());
    const alpha = createTestTwoHunkFile("alpha", "alpha.ts");
    const resumed = createTestHost([alpha]);

    resumed.restoreResumeState(saved);

    expect(resumed.getSnapshot().liveNotes).toHaveLength(2);
    expect(resumed.getLiveCommentSummaries()).toEqual([]);
    // The saved selection named the missing file, so the launch selection stands.
    expect(resumed.getSelection()).toEqual({ fileId: "alpha", hunkIndex: 0 });

    resumed.replaceFiles([alpha, createTestTwoHunkFile("beta", "beta.ts")]);

    expect(resumed.getLiveCommentSummaries()).toHaveLength(2);
  });

  test("finds the selected file by path when its key changed", () => {
    const saved = throughStateFile(createTestReviewedHost().captureResumeState());
    const resumed = new ReviewSessionHost({
      files: [createTestTwoHunkFile("alpha", "alpha.ts"), createTestTwoHunkFile("beta", "beta.ts")],
      sourceLabel: "another label",
    });

    resumed.restoreResumeState(saved);

    expect(resumed.getSelection()).toEqual({ fileId: "beta", hunkIndex: 1 });
  });

  test("restores a viewed mark only for the content that was viewed", () => {
    const host = createTestHost([
      createTestTwoHunkFile("alpha", "alpha.ts"),
      createTestTwoHunkFile("beta", "beta.ts"),
    ]);
    for (const file of host.getDocument().files) {
      host.applyIntent({ type: "files/set-viewed", fileKey: file.key, viewed: true });
    }
    const saved = throughStateFile(host.captureResumeState());
    const resumed = createTestHost([
      createTestTwoHunkFile("alpha", "alpha.ts"),
      createTestTwoHunkFile("beta", "beta.ts", 9999),
    ]);

    resumed.restoreResumeState(saved);

    const [alphaKey] = resumed.getDocument().files.map((file) => file.key);
    expect(Object.keys(resumed.getSnapshot().viewedFiles ?? {})).toEqual([alphaKey ?? ""]);
  });

  test("restoring twice adds nothing the review already holds", () => {
    const saved = throughStateFile(createTestReviewedHost().captureResumeState());
    const resumed = createTestHost([
      createTestTwoHunkFile("alpha", "alpha.ts"),
      createTestTwoHunkFile("beta", "beta.ts"),
    ]);

    resumed.restoreResumeState(saved);
    resumed.restoreResumeState(saved);

    expect(resumed.getSnapshot().liveNotes).toHaveLength(2);
    expect(resumed.getSnapshot().userNotes).toHaveLength(1);
  });

  test("leaves out saved notes the review cannot carry, instead of a partial set", () => {
    const saved = throughStateFile(createTestReviewedHost().captureResumeState());
    const template = saved.liveNotes[0];
    if (!template) throw new Error("Expected a saved live note.");
    const oversized: ReviewResumeState = {
      ...saved,
      liveNotes: Array.from({ length: MAX_REVIEW_NOTES + 1 }, (_unused, index) => ({
        ...template,
        note: { ...template.note, id: `mcp:many-${index}` },
      })),
    };
    const resumed = createTestHost([
      createTestTwoHunkFile("alpha", "alpha.ts"),
      createTestTwoHunkFile("beta", "beta.ts"),
    ]);

    resumed.restoreResumeState(oversized);

    expect(resumed.getSnapshot().liveNotes).toEqual([]);
    expect(resumed.getSelection()).toEqual({ fileId: "beta", hunkIndex: 1 });
  });
});

describe("parseReviewResumeState", () => {
  test("drops malformed notes, duplicate ids, and misfiled sources, keeping the rest", () => {
    const saved = JSON.parse(JSON.stringify(createTestReviewedHost().captureResumeState()));
    const [agentNote] = saved.liveNotes;
    const [userNote] = saved.userNotes;

    const parsed = parseReviewResumeState({
      ...saved,
      liveNotes: [
        agentNote,
        agentNote,
        { ...agentNote, note: { ...agentNote.note, id: "" } },
        { ...agentNote, note: { ...agentNote.note, id: "mcp:no-anchor", anchor: undefined } },
        {
          ...agentNote,
          note: {
            ...agentNote.note,
            id: "mcp:bad-range",
            anchor: { ...agentNote.note.anchor, newRange: ["2", 2] },
          },
        },
        { ...agentNote, resolution: "resolved" },
        userNote,
        "not a note",
      ],
      userNotes: [userNote, { ...agentNote, note: { ...agentNote.note, id: "mcp:in-user-list" } }],
      viewedFiles: { "file:ok": { contentIdentity: "abc" }, "file:bad": { contentIdentity: 7 } },
      noteFileContentIdentities: { "file:ok": "abc", "file:bad": 7 },
    });

    expect(parsed?.liveNotes.map((entry) => entry.note.id)).toEqual(["mcp:agent-1"]);
    // A note filed in the wrong list is dropped there without shadowing its rightful copy.
    expect(parsed?.userNotes.map((entry) => entry.note.summary)).toEqual(["Reviewer note"]);
    expect(parsed?.viewedFiles).toEqual({ "file:ok": { contentIdentity: "abc" } });
    expect(parsed?.noteFileContentIdentities).toEqual({ "file:ok": "abc" });
  });

  test("reads a state with nothing usable as an empty review, and a non-object as absent", () => {
    expect(parseReviewResumeState({ selection: { fileKey: 1 }, liveNotes: "x" })).toEqual({
      showAgentNotes: false,
      liveNotes: [],
      userNotes: [],
      noteFileContentIdentities: {},
    });
    expect(parseReviewResumeState(undefined)).toBeUndefined();
    expect(parseReviewResumeState([])).toBeUndefined();
  });
});

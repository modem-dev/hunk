import { describe, expect, test } from "bun:test";
import {
  createTestReviewState,
  createTestStoredNote,
} from "../../../../../test/helpers/review-store-helpers";
import { reviewNoteListOrigin, selectReviewerNoteThreads, selectReviewNoteList } from "./noteList";
import type { ReviewNote } from "./types";

/** One sidecar annotation on a new-side line. */
function createTestSidecarNote(id: string, fileKey: string, line: number): ReviewNote {
  return createTestStoredNote({ id, fileKey, line, hunkIndex: line > 10 ? 1 : 0 }).note;
}

describe("selectReviewNoteList", () => {
  test("groups threads by file in review order, sidecar first on a shared line", () => {
    const state = {
      ...createTestReviewState(["alpha", "beta"], { showAgentNotes: true }),
      liveNotes: [
        createTestStoredNote({ id: "live-beta", fileKey: "beta", line: 2 }),
        createTestStoredNote({ id: "live-alpha-late", fileKey: "alpha", hunkIndex: 1, line: 12 }),
        createTestStoredNote({ id: "live-alpha", fileKey: "alpha", line: 2 }),
        createTestStoredNote({ id: "reply", fileKey: "alpha", line: 2, parentId: "live-alpha" }),
      ],
    };
    const list = selectReviewNoteList(state, [
      { note: createTestSidecarNote("sidecar-alpha", "alpha", 2), resolution: "active" },
    ]);

    expect(list.map((file) => file.fileKey)).toEqual(["alpha", "beta"]);
    expect(
      list[0]!.threads.map((thread) => [
        thread.root.note.id,
        thread.replies.map((reply) => reply.note.id),
        thread.root.stored,
      ]),
    ).toEqual([
      ["sidecar-alpha", [], false],
      ["live-alpha", ["reply"], true],
      ["live-alpha-late", [], true],
    ]);
    expect(list[1]!.threads.map((thread) => thread.root.note.id)).toEqual(["live-beta"]);
  });

  test("applies the visibility policy and marks stale notes", () => {
    const state = {
      ...createTestReviewState(["alpha"]),
      liveNotes: [createTestStoredNote({ id: "agent", fileKey: "alpha", line: 2 })],
      userNotes: [
        createTestStoredNote({
          id: "mine",
          fileKey: "alpha",
          line: 3,
          source: "user",
          resolution: "stale",
        }),
      ],
    };
    const list = selectReviewNoteList(state, [
      { note: createTestSidecarNote("sidecar", "alpha", 2), resolution: "active" },
    ]);

    // Agent notes are hidden, so only the reviewer's own note is listed.
    expect(list[0]!.threads.map((thread) => [thread.root.note.id, thread.root.stale])).toEqual([
      ["mine", true],
    ]);
  });

  test("leaves out notes on files the shared filter hides", () => {
    const state = {
      ...createTestReviewState(["alpha", "beta"], { showAgentNotes: true }),
      filter: "beta",
      liveNotes: [createTestStoredNote({ id: "a", fileKey: "alpha", line: 2 })],
    };

    expect(selectReviewNoteList(state)).toEqual([]);
  });

  test("tells agent, reviewer, and browser-written notes apart", () => {
    const base = createTestStoredNote({ id: "n", fileKey: "alpha" }).note;
    expect(reviewNoteListOrigin({ ...base, source: "agent" })).toBe("agent");
    expect(reviewNoteListOrigin({ ...base, source: "ai" })).toBe("agent");
    expect(reviewNoteListOrigin({ ...base, source: "user", originalSource: "user" })).toBe(
      "reviewer",
    );
    expect(reviewNoteListOrigin({ ...base, source: "user", originalSource: "browser" })).toBe(
      "browser",
    );
  });
});

describe("selectReviewerNoteThreads", () => {
  test("lists threads the reviewer wrote in, whatever the filter and agent-note visibility", () => {
    const state = {
      ...createTestReviewState(["alpha", "beta"], { showAgentNotes: false }),
      filter: "beta",
      liveNotes: [
        createTestStoredNote({ id: "agent-only", fileKey: "alpha", line: 1 }),
        createTestStoredNote({ id: "answered", fileKey: "alpha", line: 2 }),
        createTestStoredNote({ id: "reply", fileKey: "beta", line: 2, parentId: "mine" }),
      ],
      userNotes: [
        createTestStoredNote({ id: "mine", fileKey: "beta", line: 2, source: "user" }),
        createTestStoredNote({
          id: "answer",
          fileKey: "alpha",
          line: 2,
          source: "user",
          parentId: "answered",
        }),
      ],
    };

    expect(
      selectReviewerNoteThreads(state).map((file) => [
        file.fileKey,
        file.threads.map(({ root, replies }) => [root, ...replies].map((entry) => entry.note.id)),
      ]),
    ).toEqual([
      ["alpha", [["answered", "answer"]]],
      ["beta", [["mine", "reply"]]],
    ]);
  });

  test("leaves out threads only a browser visitor and agents wrote in", () => {
    /** One note written through the review link. */
    const browserNote = (id: string, line: number, parentId?: string) => {
      const stored = createTestStoredNote({
        id,
        fileKey: "alpha",
        line,
        source: "user",
        parentId,
      });
      return { ...stored, note: { ...stored.note, originalSource: "browser" as const } };
    };
    const state = {
      ...createTestReviewState(["alpha"], { showAgentNotes: true }),
      liveNotes: [createTestStoredNote({ id: "agent", fileKey: "alpha", line: 1 })],
      userNotes: [
        browserNote("visitor-reply", 1, "agent"),
        browserNote("visitor", 2),
        createTestStoredNote({ id: "mine", fileKey: "alpha", line: 3, source: "user" }),
        browserNote("visitor-answer", 3, "mine"),
      ],
    };

    expect(
      selectReviewerNoteThreads(state).flatMap((file) =>
        file.threads.map(({ root, replies }) => [root, ...replies].map((entry) => entry.note.id)),
      ),
    ).toEqual([["mine", "visitor-answer"]]);
  });
});

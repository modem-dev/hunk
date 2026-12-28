import { describe, expect, test } from "bun:test";
import {
  createTestSessionLiveComment,
  createTestSessionRegistration,
  createTestSessionSnapshot,
} from "../../../../../test/helpers/session-daemon-fixtures";
import {
  buildHunkSessionReview,
  buildListedHunkSession,
  buildSelectedHunkSessionContext,
  listHunkSessionComments,
  listHunkSessionNotes,
} from "./projections";

function createEntry() {
  return {
    registration: createTestSessionRegistration(),
    snapshot: createTestSessionSnapshot(),
  };
}

describe("hunk session projections", () => {
  test("buildListedHunkSession keeps terminal metadata and file summaries", () => {
    const entry = {
      registration: createTestSessionRegistration({
        experimentalFeatures: ["stml"],
        terminal: {
          program: "iTerm.app",
          locations: [{ source: "tty", tty: "/dev/ttys003" }],
        },
      }),
      snapshot: createTestSessionSnapshot(),
    };

    expect(buildListedHunkSession(entry)).toEqual(
      expect.objectContaining({
        terminal: entry.registration.terminal,
        experimentalFeatures: ["stml"],
        fileCount: 1,
        files: [expect.objectContaining({ path: "src/example.ts", hunkCount: 1 })],
      }),
    );
  });

  test("projects delegated review metadata through list, context, and review snapshots", () => {
    const review = {
      kind: "change-request" as const,
      provider: "GitHub",
      title: "Review session metadata",
      id: "#123",
    };
    const entry = {
      registration: createTestSessionRegistration({ info: { review } }),
      snapshot: createTestSessionSnapshot(),
    };

    const listed = buildListedHunkSession(entry);
    expect(listed.review).toEqual(review);
    expect(buildSelectedHunkSessionContext(listed).review).toEqual(review);
    expect(buildHunkSessionReview(entry).review).toEqual(review);

    const ordinary = buildListedHunkSession(createEntry());
    expect(ordinary).not.toHaveProperty("review");
  });

  test("buildSelectedHunkSessionContext projects the current file and selected ranges", () => {
    const session = buildListedHunkSession({
      registration: createTestSessionRegistration({ experimentalFeatures: ["stml"] }),
      snapshot: createTestSessionSnapshot({
        selectedHunkIndex: 1,
        selectedHunkOldRange: [8, 8],
        selectedHunkNewRange: [8, 9],
      }),
    });

    expect(buildSelectedHunkSessionContext(session)).toEqual(
      expect.objectContaining({
        experimentalFeatures: ["stml"],
        selectedFile: expect.objectContaining({ path: "src/example.ts" }),
        selectedHunk: {
          index: 1,
          oldRange: [8, 8],
          newRange: [8, 9],
        },
      }),
    );
  });

  test("reports the selected file, not a copy made from it", () => {
    const source = createTestSessionRegistration().info.files[0]!;
    const copy = {
      ...source,
      id: "copy",
      path: "src/a-copy.ts",
      previousPath: source.path,
    };
    const entry = {
      registration: createTestSessionRegistration({ info: { files: [copy, source] } }),
      snapshot: createTestSessionSnapshot({
        selectedFileId: source.id,
        selectedFilePath: source.path,
      }),
    };

    const context = buildSelectedHunkSessionContext(buildListedHunkSession(entry));
    expect(context.selectedFile?.path).toBe(source.path);
    expect(buildHunkSessionReview(entry).selectedFile?.path).toBe(source.path);
  });

  test("buildHunkSessionReview strips patch text by default and includes it on demand", () => {
    const entry = createEntry();

    const withoutPatch = buildHunkSessionReview(entry);
    expect(withoutPatch.files[0]).not.toHaveProperty("patch");

    const withPatch = buildHunkSessionReview(entry, { includePatch: true });
    expect(withPatch.files[0]).toEqual(expect.objectContaining({ patch: "@@ -1,1 +1,1 @@" }));
  });

  test("buildHunkSessionReview can include live review notes on demand", () => {
    const entry = {
      registration: createTestSessionRegistration(),
      snapshot: createTestSessionSnapshot({
        reviewNoteCount: 1,
        reviewNotes: [
          {
            noteId: "user:1",
            source: "user",
            filePath: "src/example.ts",
            body: "Please cover this case.",
            author: "user",
            createdAt: "2026-05-10T00:00:00.000Z",
            editable: true,
          },
        ],
      }),
    };

    expect(buildHunkSessionReview(entry).reviewNotes).toBeUndefined();
    expect(buildHunkSessionReview(entry, { includeNotes: true }).reviewNotes).toEqual([
      expect.objectContaining({ noteId: "user:1", source: "user" }),
    ]);
  });

  test("listHunkSessionComments returns live comments and honors file filters", () => {
    const session = buildListedHunkSession({
      registration: createTestSessionRegistration(),
      snapshot: createTestSessionSnapshot({
        liveCommentCount: 2,
        liveComments: [
          createTestSessionLiveComment(),
          createTestSessionLiveComment({
            commentId: "comment-2",
            filePath: "src/other.ts",
            line: 9,
            summary: "Other",
          }),
        ],
      }),
    });

    expect(listHunkSessionComments(session)).toHaveLength(2);
    expect(listHunkSessionComments(session, { filePath: "src/example.ts" })).toEqual([
      expect.objectContaining({ commentId: "comment-1" }),
    ]);
  });

  test("listHunkSessionNotes filters by file and source", () => {
    const session = buildListedHunkSession({
      registration: createTestSessionRegistration(),
      snapshot: createTestSessionSnapshot({
        reviewNoteCount: 2,
        reviewNotes: [
          {
            noteId: "user:1",
            source: "user",
            filePath: "src/example.ts",
            body: "Human note",
            createdAt: "2026-05-10T00:00:00.000Z",
            editable: true,
          },
          {
            noteId: "agent:1",
            source: "agent",
            filePath: "src/other.ts",
            body: "Agent note",
            createdAt: "2026-05-10T00:00:00.000Z",
            editable: false,
          },
        ],
      }),
    });

    expect(listHunkSessionNotes(session, { source: "user" })).toEqual([
      expect.objectContaining({ noteId: "user:1" }),
    ]);
    expect(listHunkSessionNotes(session, { filePath: "src/other.ts" })).toEqual([
      expect.objectContaining({ noteId: "agent:1" }),
    ]);
  });

  test("note filters accept the path a file was renamed from", () => {
    const file = createTestSessionRegistration().info.files[0]!;
    const renamed = { ...file, path: "src/new.ts", previousPath: "src/old.ts" };
    const session = buildListedHunkSession({
      registration: createTestSessionRegistration({ info: { files: [renamed] } }),
      snapshot: createTestSessionSnapshot({
        liveComments: [createTestSessionLiveComment({ filePath: "src/new.ts" })],
        reviewNotes: [
          {
            noteId: "user:1",
            source: "user",
            filePath: "src/new.ts",
            body: "Human note",
            createdAt: "2026-05-10T00:00:00.000Z",
            editable: true,
          },
        ],
      }),
    });

    for (const filePath of ["src/old.ts", "src/new.ts"]) {
      expect(listHunkSessionComments(session, { filePath })).toHaveLength(1);
      expect(listHunkSessionNotes(session, { filePath })).toHaveLength(1);
    }
    expect(listHunkSessionComments(session, { filePath: "src/other.ts" })).toEqual([]);
    expect(listHunkSessionNotes(session, { filePath: "src/other.ts" })).toEqual([]);
  });

  test("a note filter names the current file, not a copy made from it", () => {
    const source = createTestSessionRegistration().info.files[0]!;
    const copy = { ...source, id: "copy", path: "src/a-copy.ts", previousPath: source.path };
    const session = buildListedHunkSession({
      registration: createTestSessionRegistration({ info: { files: [copy, source] } }),
      snapshot: createTestSessionSnapshot({
        liveComments: [
          createTestSessionLiveComment({ commentId: "on-copy", filePath: copy.path }),
          createTestSessionLiveComment({ commentId: "on-source", filePath: source.path }),
        ],
      }),
    });

    expect(
      listHunkSessionComments(session, { filePath: source.path }).map(({ commentId }) => commentId),
    ).toEqual(["on-source"]);
  });
});

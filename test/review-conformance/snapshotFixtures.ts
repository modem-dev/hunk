import { projectReviewDocument } from "../../packages/hunk/src/core/review/document";
import { reduceReviewState } from "../../packages/hunk/src/core/review/reducer";
import { createInitialReviewState } from "../../packages/hunk/src/core/review/state";
import { createTestDiffFile, lines } from "../helpers/diff-helpers";
import { createTestReviewState, createTestStoredNote } from "../helpers/review-store-helpers";
import type { ReviewSnapshotFixture } from "./types";

/** Complete saved-note cases that incremental extension events cannot reconstruct. */
export const REVIEW_SNAPSHOT_FIXTURES: readonly ReviewSnapshotFixture[] = [
  {
    id: "complete-saved-note-state",
    findings: ["EXT1"],
    description:
      "live, user, stale, and orphaned notes survive in collection order while a draft stays out",
    generation: "generation:conformance:3",
    build: () => ({
      ...createTestReviewState([
        { key: "alpha", contentIdentity: "content:alpha:v2" },
        { key: "beta", contentIdentity: "content:beta:v1" },
      ]),
      stateRevision: 6,
      liveNotes: [
        createTestStoredNote({ id: "live", fileKey: "alpha", line: 2 }),
        {
          note: {
            id: "range",
            source: "agent",
            fileKey: "alpha",
            anchor: {
              oldRange: [11, 12],
              newRange: [11, 13],
              preferred: { side: "new", line: 13 },
              intersectingHunkIndices: [0, 1],
              ownerHunkIndex: 1,
            },
            summary: "dual-sided range",
            editable: false,
          },
          resolution: "active",
        },
        createTestStoredNote({
          id: "orphaned",
          fileKey: "retired",
          line: 1,
          resolution: "orphaned",
        }),
      ],
      userNotes: [
        createTestStoredNote({
          id: "user-stale",
          fileKey: "beta",
          hunkIndex: 1,
          line: 12,
          source: "user",
          resolution: "stale",
        }),
        createTestStoredNote({
          id: "reply",
          parentId: "live",
          fileKey: "alpha",
          line: 2,
          source: "user",
        }),
      ],
      draftNote: {
        id: "draft",
        fileKey: "alpha",
        hunkIndex: 0,
        side: "new" as const,
        line: 3,
        body: "not saved",
      },
    }),
    expected: {
      generation: "generation:conformance:3",
      stateRevision: 6,
      files: [
        { fileKey: "alpha", contentIdentity: "content:alpha:v2" },
        { fileKey: "beta", contentIdentity: "content:beta:v1" },
      ],
      notes: [
        {
          id: "live",
          fileKey: "alpha",
          resolution: "active",
          newRange: [2, 2],
          preferred: { side: "new", line: 2 },
          intersectingHunkIndices: [0],
          ownerHunkIndex: 0,
        },
        {
          id: "range",
          fileKey: "alpha",
          resolution: "active",
          oldRange: [11, 12],
          newRange: [11, 13],
          preferred: { side: "new", line: 13 },
          intersectingHunkIndices: [0, 1],
          ownerHunkIndex: 1,
        },
        {
          id: "orphaned",
          fileKey: "retired",
          resolution: "orphaned",
          newRange: [1, 1],
          preferred: { side: "new", line: 1 },
          intersectingHunkIndices: [0],
          ownerHunkIndex: 0,
        },
        {
          id: "user-stale",
          fileKey: "beta",
          resolution: "stale",
          newRange: [12, 12],
          preferred: { side: "new", line: 12 },
          intersectingHunkIndices: [1],
          ownerHunkIndex: 1,
        },
        {
          id: "reply",
          parentId: "live",
          fileKey: "alpha",
          resolution: "active",
          newRange: [2, 2],
          preferred: { side: "new", line: 2 },
          intersectingHunkIndices: [0],
          ownerHunkIndex: 0,
        },
      ],
    },
  },
  {
    id: "reloaded-notes-follow-shifted-lines",
    findings: ["EXT1"],
    description:
      "a reload that inserts lines moves a thread with its unchanged line and leaves a note on a rewritten line stale",
    generation: "generation:conformance:4",
    build: () => {
      const load = (after: string[]) =>
        projectReviewDocument([
          createTestDiffFile({
            path: "account.ts",
            before: lines("keep"),
            after: lines("keep", ...after),
            context: 3,
          }),
        ]);
      const document = load(["rewritten", "shifted"]);
      const file = { ...document.files[0]!, key: "account", contentIdentity: "content:v1" };
      const state = {
        ...createInitialReviewState({ files: [file] }),
        liveNotes: [
          createTestStoredNote({ id: "root", fileKey: "account", line: 3 }),
          createTestStoredNote({ id: "reply", parentId: "root", fileKey: "account", line: 3 }),
        ],
        userNotes: [
          createTestStoredNote({ id: "changed", fileKey: "account", line: 2, source: "user" }),
        ],
      };
      const reloaded = load(["inserted", "different", "shifted"]).files[0]!;
      return reduceReviewState(state, {
        type: "document/reconcile",
        document: { files: [{ ...reloaded, key: "account", contentIdentity: "content:v2" }] },
      });
    },
    expected: {
      generation: "generation:conformance:4",
      stateRevision: 0,
      files: [{ fileKey: "account", contentIdentity: "content:v2" }],
      notes: [
        {
          id: "root",
          fileKey: "account",
          resolution: "active",
          newRange: [4, 4],
          preferred: { side: "new", line: 4 },
          intersectingHunkIndices: [0],
          ownerHunkIndex: 0,
        },
        {
          id: "reply",
          parentId: "root",
          fileKey: "account",
          resolution: "active",
          newRange: [4, 4],
          preferred: { side: "new", line: 4 },
          intersectingHunkIndices: [0],
          ownerHunkIndex: 0,
        },
        {
          id: "changed",
          fileKey: "account",
          resolution: "stale",
          newRange: [2, 2],
          preferred: { side: "new", line: 2 },
          intersectingHunkIndices: [0],
          ownerHunkIndex: 0,
        },
      ],
    },
  },
];

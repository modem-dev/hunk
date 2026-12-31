import { describe, expect, test } from "bun:test";
import { testRender } from "@opentui/react/test-utils";
import { act, useState } from "react";
import type { UserNoteLineTarget } from "../../core/liveComments";
import { ReviewIntentPlanningError } from "../../core/review/intents";
import type { LineCursor } from "../lib/lineCursors";
import type { DraftReviewNote, UserReviewNote } from "../lib/reviewNoteMapping";
import {
  projectExtensionReviewNote,
  useUserNoteComposer,
  type UseUserNoteComposerOptions,
} from "./useUserNoteComposer";

const draftNote: DraftReviewNote = {
  id: "draft:alpha:1",
  fileId: "runtime-alpha",
  filePath: "src/alpha.ts",
  hunkIndex: 1,
  side: "new",
  line: 42,
  body: "initial body",
};

const savedNote: UserReviewNote = {
  id: "user:stable-1",
  source: "user",
  filePath: "src/alpha.ts",
  hunkIndex: 1,
  side: "new",
  line: 42,
  summary: "saved body",
  author: "user",
  createdAt: "2026-01-02T03:04:05.000Z",
  editable: true,
};

/** Build a measured current-line cursor for note targeting tests. */
function lineCursor(fileId: string, hunkIndex: number, target: UserNoteLineTarget): LineCursor {
  return { fileId, hunkIndex, stableKey: `${fileId}:${hunkIndex}`, target };
}

/** Mount the composer with replaceable inputs and expose its latest committed result. */
async function renderComposer(options: UseUserNoteComposerOptions) {
  let composer!: ReturnType<typeof useUserNoteComposer>;
  let replaceOptions!: (next: UseUserNoteComposerOptions) => void;

  function Harness() {
    const [currentOptions, setCurrentOptions] = useState(options);
    replaceOptions = setCurrentOptions;
    composer = useUserNoteComposer(currentOptions);
    return null;
  }

  const setup = await testRender(<Harness />, { width: 20, height: 4 });
  await act(async () => setup.renderOnce());
  return {
    setup,
    composer: () => composer,
    replaceOptions: (next: UseUserNoteComposerOptions) => replaceOptions(next),
  };
}

/** Build the inert semantic actions and focus seams each focused test overrides. */
function baseOptions(
  overrides: Partial<UseUserNoteComposerOptions> = {},
): UseUserNoteComposerOptions {
  return {
    draftNote: null,
    keyboardCursorEnabled: true,
    getLineCursor: () => null,
    startDraft: () => null,
    updateDraft: () => true,
    saveDraft: () => null,
    cancelDraft: () => {},
    focus: { draft: () => {}, review: () => {}, blurDraft: () => {} },
    publishEvent: () => {},
    ...overrides,
  };
}

describe("useUserNoteComposer", () => {
  for (const kind of ["create", "edit", "reply"] as const) {
    test(`saves buffered ${kind} input before the opening render commits`, async () => {
      const openedDraft: DraftReviewNote = {
        ...draftNote,
        body: kind === "edit" ? "existing " : "",
        ...(kind === "edit" ? { kind: "edit", targetNoteId: savedNote.id } : {}),
        ...(kind === "reply" ? { parentId: savedNote.id } : {}),
      };
      let body = openedDraft.body;
      const events: Array<{ event: string; payload: unknown }> = [];
      const harness = await renderComposer(
        baseOptions({
          startDraft: () => openedDraft,
          startEdit: () => openedDraft,
          startReply: () => openedDraft,
          updateDraft: (nextBody, id) => {
            expect(id).toBe(openedDraft.id);
            body = nextBody;
            return true;
          },
          saveDraft: () => (body ? { ...savedNote, summary: body } : null),
          publishEvent: (event, payload) => events.push({ event, payload }),
        }),
      );
      try {
        await act(async () => {
          const composer = harness.composer();
          if (kind === "edit") composer.startUserNoteEdit(savedNote.id);
          else if (kind === "reply") composer.startUserNoteReply(savedNote.id);
          else composer.startUserNote();
          composer.queueDraftInput("beta");
          composer.saveDraftNote();
        });
        expect(body).toBe(kind === "edit" ? "betaexisting " : "beta");
        expect(events).toHaveLength(1);
        expect(events[0]).toMatchObject({
          event: kind === "edit" ? "note_edited" : "note_created",
          payload: { note: { body, draft: false, fileId: openedDraft.fileId } },
        });
      } finally {
        await act(async () => harness.setup.renderer.destroy());
      }
    });
  }

  test("prefers an explicit target or the enabled line cursor over a hovered row", async () => {
    const starts: Parameters<UseUserNoteComposerOptions["startDraft"]>[] = [];
    let cursorReads = 0;
    const cursor = lineCursor("cursor-file", 4, { side: "old", line: 18 });
    const harness = await renderComposer(
      baseOptions({
        getLineCursor: () => {
          cursorReads += 1;
          return cursor;
        },
        startDraft: (...args) => {
          starts.push(args);
          return draftNote;
        },
      }),
    );

    try {
      await act(async () => {
        harness.composer().onActiveAddNoteAffordanceChange({
          fileId: "hover-file",
          hunkIndex: 3,
          target: { side: "new", line: 31 },
        });
      });
      await act(async () => setupRender(harness.setup));

      await act(async () => harness.composer().startUserNote());
      expect(starts[0]).toEqual([
        "cursor-file",
        4,
        { side: "old", line: 18 },
        { preserveViewport: true },
      ]);
      expect(cursorReads).toBe(1);

      await act(async () => {
        harness.composer().onActiveAddNoteAffordanceChange({
          fileId: "stale-hover-file",
          hunkIndex: 9,
          target: { side: "new", line: 99 },
        });
      });
      await act(async () => setupRender(harness.setup));
      const explicitTarget = { side: "old", line: 7 } as const;
      await act(async () => harness.composer().startUserNote(undefined, undefined, explicitTarget));
      expect(starts[1]).toEqual([undefined, undefined, explicitTarget, { preserveViewport: true }]);
      expect(cursorReads).toBe(1);
    } finally {
      await act(async () => harness.setup.renderer.destroy());
    }
  });

  test("starts an implicit draft at the selected note's line, even with cursor navigation off", async () => {
    const starts: Parameters<UseUserNoteComposerOptions["startDraft"]>[] = [];
    let cursorReads = 0;
    const harness = await renderComposer(
      baseOptions({
        keyboardCursorEnabled: false,
        getActiveNoteTarget: () => ({
          fileId: "note-file",
          hunkIndex: 2,
          target: { side: "new", line: 27 },
        }),
        getLineCursor: () => {
          cursorReads += 1;
          return null;
        },
        startDraft: (...args) => {
          starts.push(args);
          return draftNote;
        },
      }),
    );

    try {
      await act(async () => harness.composer().startUserNote());
      expect(starts[0]).toEqual([
        "note-file",
        2,
        { side: "new", line: 27 },
        { preserveViewport: true },
      ]);
      expect(cursorReads).toBe(0);

      // An explicit location, such as a hunk-header click, still ignores the selected note.
      await act(async () => harness.composer().startUserNote("click-file", 0));
      expect(starts[1]).toEqual(["click-file", 0, undefined, { preserveViewport: true }]);
    } finally {
      await act(async () => harness.setup.renderer.destroy());
    }
  });

  for (const [label, options] of [
    ["cursor navigation is off", { keyboardCursorEnabled: false }],
    ["there is no current line", { keyboardCursorEnabled: true, getLineCursor: () => null }],
  ] as const) {
    test(`falls back to the hovered row when ${label}`, async () => {
      let startArgs: Parameters<UseUserNoteComposerOptions["startDraft"]> | undefined;
      const harness = await renderComposer(
        baseOptions({
          getLineCursor: () => lineCursor("cursor-file", 0, { side: "new", line: 1 }),
          ...options,
          startDraft: (...args) => {
            startArgs = args;
            return draftNote;
          },
        }),
      );

      try {
        await act(async () => {
          harness.composer().onActiveAddNoteAffordanceChange({
            fileId: "hover-file",
            hunkIndex: 3,
            target: { side: "new", line: 31 },
          });
        });
        await act(async () => setupRender(harness.setup));

        await act(async () => harness.composer().startUserNote());
        expect(startArgs).toEqual([
          "hover-file",
          3,
          { side: "new", line: 31 },
          { preserveViewport: true },
        ]);
      } finally {
        await act(async () => harness.setup.renderer.destroy());
      }
    });
  }

  test("does not consult the current line when cursor navigation is off", async () => {
    let cursorReads = 0;
    let startArgs: Parameters<UseUserNoteComposerOptions["startDraft"]> | undefined;
    const harness = await renderComposer(
      baseOptions({
        keyboardCursorEnabled: false,
        getLineCursor: () => {
          cursorReads += 1;
          return lineCursor("cursor-file", 0, { side: "new", line: 1 });
        },
        startDraft: (...args) => {
          startArgs = args;
          return null;
        },
      }),
    );

    try {
      await act(async () => harness.composer().startUserNote());
      expect(cursorReads).toBe(0);
      expect(startArgs).toEqual([undefined, undefined, undefined, { preserveViewport: false }]);
    } finally {
      await act(async () => harness.setup.renderer.destroy());
    }
  });

  test("failed draft creation preserves the hover affordance and does not steal focus", async () => {
    const targets: Array<string | undefined> = [];
    let draftFocusCount = 0;
    const harness = await renderComposer(
      baseOptions({
        startDraft: (fileId) => {
          targets.push(fileId);
          return null;
        },
        focus: {
          draft: () => {
            draftFocusCount += 1;
          },
          review: () => {},
          blurDraft: () => {},
        },
      }),
    );

    try {
      await act(async () => {
        harness.composer().onActiveAddNoteAffordanceChange({
          fileId: "hover-file",
          hunkIndex: 0,
        });
      });
      await act(async () => setupRender(harness.setup));
      await act(async () => harness.composer().startUserNote());
      await act(async () => harness.composer().startUserNote());

      expect(targets).toEqual(["hover-file", "hover-file"]);
      expect(draftFocusCount).toBe(0);
    } finally {
      await act(async () => harness.setup.renderer.destroy());
    }
  });

  test("forwards mouse viewport policy through edit and reply composer wrappers", async () => {
    const editStarts: unknown[][] = [];
    const replyStarts: unknown[][] = [];
    let draftFocusCount = 0;
    const harness = await renderComposer(
      baseOptions({
        startEdit: (...args) => {
          editStarts.push(args);
          return draftNote;
        },
        startReply: (...args) => {
          replyStarts.push(args);
          return draftNote;
        },
        focus: {
          draft: () => {
            draftFocusCount += 1;
          },
          review: () => {},
          blurDraft: () => {},
        },
      }),
    );

    try {
      await act(async () =>
        harness.composer().startUserNoteEdit("edit-note", { preserveViewport: true }),
      );
      await act(async () =>
        harness.composer().startUserNoteReply("reply-note", { preserveViewport: true }),
      );

      expect(editStarts).toEqual([["edit-note", { preserveViewport: true }]]);
      expect(replyStarts).toEqual([["reply-note", { preserveViewport: true }]]);
      expect(draftFocusCount).toBe(2);
    } finally {
      await act(async () => harness.setup.renderer.destroy());
    }
  });

  test("coordinates focus, cancel, and blur transitions through narrow actions", async () => {
    const transitions: string[] = [];
    let cancelCount = 0;
    const harness = await renderComposer(
      baseOptions({
        cancelDraft: () => {
          cancelCount += 1;
        },
        focus: {
          draft: () => transitions.push("draft"),
          review: () => transitions.push("review"),
          blurDraft: () => transitions.push("blur"),
        },
      }),
    );

    try {
      await act(async () => harness.composer().focusDraftNote());
      await act(async () => harness.composer().blurDraftNote());
      await act(async () => harness.composer().cancelDraftNote());

      expect(transitions).toEqual(["draft", "blur", "review"]);
      expect(cancelCount).toBe(1);
    } finally {
      await act(async () => harness.setup.renderer.destroy());
    }
  });

  test("publishes one created event with the prior draft file id and saved identity", async () => {
    const events: Array<{ event: string; payload: unknown }> = [];
    let saveCount = 0;
    let reviewFocusCount = 0;
    const harness = await renderComposer(
      baseOptions({
        draftNote: { ...draftNote, newRange: [41, 43] },
        saveDraft: () => (++saveCount === 1 ? { ...savedNote, newRange: [41, 43] } : null),
        focus: {
          draft: () => {},
          review: () => {
            reviewFocusCount += 1;
          },
          blurDraft: () => {},
        },
        publishEvent: (event, payload) => events.push({ event, payload }),
      }),
    );

    try {
      // A repeated save before React commits still publishes only the semantic
      // creation that actually succeeded.
      await act(async () => {
        harness.composer().saveDraftNote();
        harness.composer().saveDraftNote();
      });

      expect(events).toEqual([
        {
          event: "note_created",
          payload: {
            note: {
              id: "user:stable-1",
              fileId: "runtime-alpha",
              filePath: "src/alpha.ts",
              hunkIndex: 1,
              side: "new",
              line: 42,
              newRange: [41, 43],
              body: "saved body",
              draft: false,
            },
          },
        },
      ]);
      expect(reviewFocusCount).toBe(2);
    } finally {
      await act(async () => harness.setup.renderer.destroy());
    }
  });

  test("publishes a committed edit distinctly from note creation", async () => {
    const events: Array<{ event: string; payload: unknown }> = [];
    const editDraft: DraftReviewNote = {
      ...draftNote,
      kind: "edit",
      targetNoteId: savedNote.id,
      body: savedNote.summary,
    };
    const harness = await renderComposer(
      baseOptions({
        draftNote: editDraft,
        saveDraft: () => savedNote,
        publishEvent: (event, payload) => events.push({ event, payload }),
      }),
    );

    try {
      await act(async () => harness.composer().saveDraftNote());
      expect(events).toEqual([
        {
          event: "note_edited",
          payload: {
            note: {
              id: savedNote.id,
              fileId: draftNote.fileId,
              filePath: savedNote.filePath,
              hunkIndex: savedNote.hunkIndex,
              side: savedNote.side,
              line: savedNote.line,
              body: savedNote.summary,
              draft: false,
            },
          },
        },
      ]);
    } finally {
      await act(async () => harness.setup.renderer.destroy());
    }
  });

  test("flushes the editor's current body before saving", async () => {
    const calls: string[] = [];
    const events: Array<{ event: string; payload: unknown }> = [];
    let semanticBody = draftNote.body;
    const harness = await renderComposer(
      baseOptions({
        draftNote,
        updateDraft: (body, expectedDraftId) => {
          calls.push(`update:${expectedDraftId}`);
          semanticBody = body;
          return true;
        },
        saveDraft: () => {
          calls.push("save");
          return { ...savedNote, summary: semanticBody };
        },
        publishEvent: (event, payload) => events.push({ event, payload }),
      }),
    );

    try {
      await act(async () => harness.composer().saveDraftNote("complete editor body"));

      expect(calls).toEqual([`update:${draftNote.id}`, "save"]);
      expect(events[0]).toMatchObject({
        event: "note_created",
        payload: { note: { body: "complete editor body" } },
      });
    } finally {
      await act(async () => harness.setup.renderer.destroy());
    }
  });

  test("reports a refused save and keeps the draft focused without publishing", async () => {
    const calls: string[] = [];
    const refusals: string[] = [];
    const harness = await renderComposer(
      baseOptions({
        draftNote,
        updateDraft: () => true,
        saveDraft: () => {
          throw new ReviewIntentPlanningError("too-many-notes", "full");
        },
        onSaveRefused: (code) => refusals.push(code),
        focus: {
          draft: () => calls.push("focus-draft"),
          review: () => calls.push("focus-review"),
          blurDraft: () => calls.push("blur"),
        },
        publishEvent: (event) => calls.push(`publish:${event}`),
      }),
    );

    try {
      await act(async () => harness.composer().saveDraftNote("kept body"));
      expect(refusals).toEqual(["too-many-notes"]);
      expect(calls).toEqual([]);

      // Anything other than a planning refusal is a bug and still surfaces.
      harness.replaceOptions(
        baseOptions({
          draftNote,
          saveDraft: () => {
            throw new TypeError("broken");
          },
        }),
      );
      await act(async () => harness.setup.renderOnce());
      expect(() => harness.composer().saveDraftNote("body")).toThrow("broken");
    } finally {
      await act(async () => harness.setup.renderer.destroy());
    }
  });

  test("does not save when the editor belongs to a stale draft", async () => {
    const updates: Array<[string, string | undefined]> = [];
    let saveCount = 0;
    const harness = await renderComposer(
      baseOptions({
        draftNote,
        updateDraft: (body, expectedDraftId) => {
          updates.push([body, expectedDraftId]);
          return false;
        },
        saveDraft: () => {
          saveCount += 1;
          return savedNote;
        },
      }),
    );

    try {
      await act(async () => harness.composer().saveDraftNote(draftNote.body));

      expect(updates).toEqual([[draftNote.body, draftNote.id]]);
      expect(saveCount).toBe(0);
    } finally {
      await act(async () => harness.setup.renderer.destroy());
    }
  });

  test("updates the semantic draft and publishes the editor's current body", async () => {
    const bodies: string[] = [];
    const events: Array<{ event: string; payload: unknown }> = [];
    const harness = await renderComposer(
      baseOptions({
        draftNote: { ...draftNote, newRange: [41, 43] },
        updateDraft: (body) => {
          bodies.push(body);
          return true;
        },
        publishEvent: (event, payload) => events.push({ event, payload }),
      }),
    );

    try {
      await act(async () => harness.composer().updateDraftNote("current editor body"));

      expect(bodies).toEqual(["current editor body"]);
      expect(events).toEqual([
        {
          event: "note_edited",
          payload: {
            note: {
              id: "draft:alpha:1",
              fileId: "runtime-alpha",
              filePath: "src/alpha.ts",
              hunkIndex: 1,
              side: "new",
              line: 42,
              newRange: [41, 43],
              body: "current editor body",
              draft: true,
            },
          },
        },
      ]);
    } finally {
      await act(async () => harness.setup.renderer.destroy());
    }
  });

  test("ignores an editor update rejected for a stale draft", async () => {
    const events: Array<{ event: string; payload: unknown }> = [];
    const updates: Array<[string, string | undefined]> = [];
    const harness = await renderComposer(
      baseOptions({
        draftNote,
        updateDraft: (body, expectedDraftId) => {
          updates.push([body, expectedDraftId]);
          return false;
        },
        publishEvent: (event, payload) => events.push({ event, payload }),
      }),
    );

    try {
      await act(async () => harness.composer().updateDraftNote("late editor body"));

      expect(updates).toEqual([["late editor body", draftNote.id]]);
      expect(events).toEqual([]);
    } finally {
      await act(async () => harness.setup.renderer.destroy());
    }
  });

  test("uses replacement draft facts and callbacks after a committed rerender", async () => {
    const staleCalls: string[] = [];
    const currentCalls: string[] = [];
    const currentEvents: Array<{ event: string; payload: unknown }> = [];
    const replacementDraft: DraftReviewNote = {
      ...draftNote,
      id: "draft:beta:2",
      fileId: "runtime-beta",
      filePath: "src/beta.ts",
      hunkIndex: 2,
      side: "old",
      line: 17,
      body: "replacement body",
    };
    const replacementSaved: UserReviewNote = {
      ...savedNote,
      id: "user:stable-2",
      filePath: "src/beta.ts",
      hunkIndex: 2,
      side: "old",
      line: 17,
      summary: "replacement saved body",
    };
    const harness = await renderComposer(
      baseOptions({
        draftNote,
        startDraft: () => {
          staleCalls.push("start");
          return draftNote;
        },
        updateDraft: () => {
          staleCalls.push("update");
          return true;
        },
        saveDraft: () => {
          staleCalls.push("save");
          return savedNote;
        },
        cancelDraft: () => staleCalls.push("cancel"),
        focus: {
          draft: () => staleCalls.push("focus:draft"),
          review: () => staleCalls.push("focus:review"),
          blurDraft: () => staleCalls.push("focus:blur"),
        },
        publishEvent: () => staleCalls.push("publish"),
      }),
    );

    try {
      await act(async () => {
        harness.replaceOptions(
          baseOptions({
            draftNote: replacementDraft,
            startDraft: () => {
              currentCalls.push("start");
              return replacementDraft;
            },
            updateDraft: () => {
              currentCalls.push("update");
              return true;
            },
            saveDraft: () => {
              currentCalls.push("save");
              return replacementSaved;
            },
            cancelDraft: () => currentCalls.push("cancel"),
            focus: {
              draft: () => currentCalls.push("focus:draft"),
              review: () => currentCalls.push("focus:review"),
              blurDraft: () => currentCalls.push("focus:blur"),
            },
            publishEvent: (event, payload) => currentEvents.push({ event, payload }),
          }),
        );
      });
      await act(async () => setupRender(harness.setup));

      await act(async () => {
        harness.composer().startUserNote("runtime-beta", 2, { side: "old", line: 17 });
        harness.composer().focusDraftNote();
        harness.composer().blurDraftNote();
        harness.composer().updateDraftNote("current replacement body");
        harness.composer().saveDraftNote();
        harness.composer().cancelDraftNote();
      });

      expect(staleCalls).toEqual([]);
      expect(currentCalls).toEqual([
        "start",
        "focus:draft",
        "focus:draft",
        "focus:blur",
        "update",
        "save",
        "focus:review",
        "cancel",
        "focus:review",
      ]);
      expect(currentEvents).toEqual([
        {
          event: "note_edited",
          payload: {
            note: {
              id: "draft:beta:2",
              fileId: "runtime-beta",
              filePath: "src/beta.ts",
              hunkIndex: 2,
              side: "old",
              line: 17,
              body: "current replacement body",
              draft: true,
            },
          },
        },
        {
          event: "note_created",
          payload: {
            note: {
              id: "user:stable-2",
              fileId: "runtime-beta",
              filePath: "src/beta.ts",
              hunkIndex: 2,
              side: "old",
              line: 17,
              body: "replacement saved body",
              draft: false,
            },
          },
        },
      ]);
    } finally {
      await act(async () => harness.setup.renderer.destroy());
    }
  });
});

describe("projectExtensionReviewNote", () => {
  test("projects draft bodies and saved summaries without changing ids or targets", () => {
    expect(projectExtensionReviewNote(draftNote, true)).toEqual({
      id: draftNote.id,
      fileId: draftNote.fileId,
      filePath: draftNote.filePath,
      hunkIndex: draftNote.hunkIndex,
      side: draftNote.side,
      line: draftNote.line,
      body: draftNote.body,
      draft: true,
    });
    expect(
      projectExtensionReviewNote({ ...draftNote, oldRange: [40, 42], newRange: [41, 43] }, true),
    ).toMatchObject({ oldRange: [40, 42], newRange: [41, 43] });
    expect(
      projectExtensionReviewNote(
        { ...savedNote, parentId: "user:parent", fileId: "runtime-alpha" },
        false,
      ),
    ).toEqual({
      id: savedNote.id,
      parentId: "user:parent",
      fileId: "runtime-alpha",
      filePath: savedNote.filePath,
      hunkIndex: savedNote.hunkIndex,
      side: savedNote.side,
      line: savedNote.line,
      body: savedNote.summary,
      draft: false,
    });
  });
});

/** Flush hook state updates through the OpenTUI React test renderer. */
async function setupRender(setup: Awaited<ReturnType<typeof testRender>>) {
  await setup.renderOnce();
}

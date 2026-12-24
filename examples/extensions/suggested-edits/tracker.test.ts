import { describe, expect, test } from "bun:test";
import type { ExtensionReviewSnapshotNote } from "hunkdiff/extension";
import { SuggestionTracker } from "./tracker";

const FILES = [{ fileKey: "key", path: "a.ts" }];

/** Present a whole document as one added-file patch. */
function createTestPatch(text: string) {
  const lines = text.trimEnd().split("\n");
  return [`@@ -0,0 +1,${lines.length} @@`, ...lines.map((line) => `+${line}`)].join("\n");
}

/** Build one saved note carrying a suggestion block. */
function createTestNote(
  id: string,
  range: readonly [number, number],
  replacement: string,
  overrides: Partial<ExtensionReviewSnapshotNote> = {},
): ExtensionReviewSnapshotNote {
  return {
    id,
    source: "agent",
    fileKey: "key",
    anchor: {
      newRange: range,
      preferred: { side: "new", line: range[1] },
      intersectingHunkIndices: [0],
    },
    summary: `Change ${id}\n\`\`\`suggestion\n${replacement}\`\`\``,
    editable: false,
    resolution: "active",
    ...overrides,
  };
}

/** Create a tracker reviewing one document with the given notes. */
function createTestTracker(text: string, notes: ExtensionReviewSnapshotNote[]) {
  const tracker = new SuggestionTracker();
  tracker.setFiles([{ path: "a.ts", patch: createTestPatch(text) }]);
  tracker.sync(notes, FILES);
  return tracker;
}

/** Apply one suggestion and replay the reload that marks every note in the file stale. */
function applyTestSuggestion(
  tracker: SuggestionTracker,
  id: string,
  document: string,
  notes: ExtensionReviewSnapshotNote[],
) {
  const item = tracker.suggestions().find((candidate) => candidate.noteId === id)!;
  const verdict = tracker.verdict(item, document);
  if (!verdict.ready) throw new Error(verdict.reason);

  const edit = tracker.planApply(item, verdict, document);
  tracker.setFiles([{ path: "a.ts", patch: createTestPatch(edit.text) }]);
  edit.commit();
  tracker.sync(
    notes.map((note) => ({ ...note, resolution: "stale" as const })),
    FILES,
  );
  return edit.text;
}

/** Read the verdict for a note's only suggestion. */
function testVerdict(tracker: SuggestionTracker, id: string, document: string) {
  return tracker.verdict(
    tracker.suggestions().find((candidate) => candidate.noteId === id)!,
    document,
  );
}

describe("SuggestionTracker", () => {
  test("covers a note's whole range, or the lines a GitLab offset asks for", () => {
    const text = "one\ntwo\nthree\nfour\n";
    const offset = createTestNote("offset", [3, 3], "");
    const tracker = createTestTracker(text, [
      createTestNote("range", [1, 2], "x\n"),
      { ...offset, summary: "Trim\n```suggestion:-1+1\n```" },
    ]);

    expect(testVerdict(tracker, "range", text)).toEqual({
      ready: true,
      range: [1, 2],
      current: ["one", "two"],
    });
    expect(testVerdict(tracker, "offset", text)).toMatchObject({ ready: true, range: [2, 4] });
  });

  test("refuses notes whose lines changed, vanished, or were deleted", () => {
    const text = "one\ntwo\n";
    const tracker = createTestTracker(text, [
      createTestNote("active", [1, 1], "x\n"),
      createTestNote("stale", [1, 1], "x\n", { resolution: "stale" }),
      createTestNote("orphaned", [1, 1], "x\n", { resolution: "orphaned" }),
      createTestNote("same", [1, 1], "one\n"),
      createTestNote("outside", [2, 3], "x\n"),
      createTestNote("old", [1, 1], "x\n", {
        anchor: {
          oldRange: [1, 1],
          preferred: { side: "old", line: 1 },
          intersectingHunkIndices: [],
        },
      }),
    ]);

    expect(testVerdict(tracker, "active", "edited\ntwo\n").ready).toBe(false);
    for (const id of ["stale", "orphaned", "same", "outside", "old"]) {
      expect(testVerdict(tracker, id, text).ready).toBe(false);
    }
  });

  test("refuses an identical line that an edit above moved into place", () => {
    const text = "a\n}\n}\n";
    const tracker = createTestTracker(text, [createTestNote("a", [3, 3], "x\n")]);

    expect(testVerdict(tracker, "a", text).ready).toBe(true);
    expect(testVerdict(tracker, "a", "new\na\n}\n}\n").ready).toBe(false);
  });

  test("stops trusting a preview once a reload replaces the patch it was written against", () => {
    const tracker = createTestTracker("one\n", [createTestNote("a", [1, 1], "x\n")]);
    tracker.setFiles([{ path: "a.ts", patch: createTestPatch("zero\none\n") }]);

    expect(tracker.outline(tracker.suggestions()[0]!).ready).toBe(false);
  });

  test("keeps later suggestions usable after its own edit moves them", () => {
    const text = "one\ntwo\nthree\n";
    const notes = [
      createTestNote("first", [1, 1], "x\ny\n"),
      createTestNote("overlap", [1, 2], "z\n"),
      createTestNote("last", [3, 3], "end\n"),
    ];
    const tracker = createTestTracker(text, notes);

    const after = applyTestSuggestion(tracker, "first", text, notes);

    expect(after).toBe("x\ny\ntwo\nthree\n");
    expect(testVerdict(tracker, "last", after)).toMatchObject({ ready: true, range: [4, 4] });
    expect(testVerdict(tracker, "overlap", after).ready).toBe(false);
    expect(tracker.pending().map((item) => item.noteId)).toEqual(["overlap", "last"]);
    expect(applyTestSuggestion(tracker, "last", after, notes)).toBe("x\ny\ntwo\nend\n");
  });

  test("refuses a moved suggestion after anyone else edits the file", () => {
    const text = "one\ntwo\nthree\n";
    const notes = [
      createTestNote("first", [1, 1], "x\ny\n"),
      createTestNote("last", [3, 3], "end\n"),
    ];
    const tracker = createTestTracker(text, notes);
    const after = applyTestSuggestion(tracker, "first", text, notes);

    expect(testVerdict(tracker, "last", after.replace("two", "2")).ready).toBe(false);
  });

  test("steps through pending suggestions in review order and wraps", () => {
    const text = "one\ntwo\nthree\n";
    const notes = [createTestNote("b", [3, 3], "x\n"), createTestNote("a", [1, 1], "y\n")];
    const tracker = createTestTracker(text, notes);

    expect(tracker.step(1)?.noteId).toBe("a");
    expect(tracker.step(1)?.noteId).toBe("b");
    expect(tracker.step(1)?.noteId).toBe("a");
    expect(tracker.step(-1)?.noteId).toBe("b");

    applyTestSuggestion(tracker, "b", text, notes);
    expect(tracker.step(1)?.noteId).toBe("a");
    expect(tracker.step(1)?.noteId).toBe("a");
  });

  test("offers a rewritten note again after its first version was applied", () => {
    const text = "one\ntwo\n";
    const note = createTestNote("a", [1, 1], "x\n");
    const tracker = createTestTracker(text, [note]);
    applyTestSuggestion(tracker, "a", text, [note]);
    expect(tracker.pending()).toEqual([]);

    tracker.noteChanged("updated", createTestNote("a", [1, 1], "z\n"));
    expect(tracker.pending()).toHaveLength(1);
  });
});

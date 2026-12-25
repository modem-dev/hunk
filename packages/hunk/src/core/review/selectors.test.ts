import { describe, expect, test } from "bun:test";
import {
  createTestReviewState,
  createTestStoredNote,
} from "../../../../../test/helpers/review-store-helpers";
import { createTestReviewFile } from "../../../../../test/helpers/review-store-helpers";
import { reduceReviewState } from "./reducer";
import {
  isReviewGapExpanded,
  reviewFileKeysWithRetiredContent,
  createReviewFileFilter,
  reviewFileMatchesFilter,
  selectActiveReplyableReviewNoteId,
  selectActiveRevealNoteId,
  selectActiveStoredReviewNote,
  selectNavigableStoredReviewNotes,
  selectExpandedGapIdsByFileKey,
  selectFallbackFileKey,
  selectNearestShownFileKey,
  selectNormalizedSelection,
  selectNotesByHunk,
  selectReviewFileByKey,
  selectReviewGapForSelection,
  selectReviewNavigationFiles,
  selectStoredReviewNotes,
  selectThreadedStoredReviewNotes,
  selectVisibleThreadedStoredReviewNotes,
  resolveReviewRevealNoteId,
  selectRevealTarget,
  selectVisibleReviewFiles,
} from "./selectors";

describe("file selectors", () => {
  test("resolve a file by key and reject an unknown one", () => {
    const state = createTestReviewState();

    expect(selectReviewFileByKey(state, "beta")?.key).toBe("beta");
    expect(selectReviewFileByKey(state, "missing")).toBeUndefined();
    expect(selectReviewFileByKey(state, null)).toBeUndefined();
  });
});

describe("reviewFileKeysWithRetiredContent", () => {
  test("names files that left the review or came back with different content", () => {
    const previous = createTestReviewState([
      { key: "alpha", sourceIdentity: "source-1" },
      { key: "beta", sourceIdentity: "source-1" },
      { key: "gamma" },
    ]).document;
    const next = createTestReviewState([
      { key: "alpha", sourceIdentity: "source-1" },
      { key: "beta", sourceIdentity: "source-2" },
      { key: "delta" },
    ]).document;

    expect([...reviewFileKeysWithRetiredContent(previous, next)]).toEqual(["beta", "gamma"]);
  });

  test("retires nothing when the same content is reloaded", () => {
    const document = createTestReviewState([{ key: "alpha", sourceIdentity: "source-1" }]).document;

    expect([...reviewFileKeysWithRetiredContent(document, document)]).toEqual([]);
  });
});

describe("expansion selectors", () => {
  test("report expansion per gap and per file", () => {
    const expanded = [
      { fileKey: "alpha", gapId: "before:1", expanded: true },
      { fileKey: "alpha", gapId: "before:2", expanded: false },
      { fileKey: "beta", gapId: "trailing:0", expanded: true },
    ].reduce(
      (state, gap) => reduceReviewState(state, { type: "expansion/toggle", ...gap }),
      createTestReviewState(),
    );

    expect(isReviewGapExpanded(expanded, "alpha", "before:1")).toBe(true);
    expect(isReviewGapExpanded(expanded, "alpha", "before:2")).toBe(false);
    expect(isReviewGapExpanded(expanded, "gamma", "before:1")).toBe(false);
    expect(selectExpandedGapIdsByFileKey(expanded)).toEqual({
      alpha: new Set(["before:1"]),
      beta: new Set(["trailing:0"]),
    });
  });
});

describe("filter selectors", () => {
  // Intent: one matcher answers for every surface, over every field a reviewer expects.
  test("match a query against path, previous path, and agent summary", () => {
    const file = {
      path: "src/review/stream.ts",
      previousPath: "src/legacy/stream.ts",
      agentSummary: "Rewrites the note placement policy",
    };

    expect(reviewFileMatchesFilter(file, "")).toBe(true);
    expect(reviewFileMatchesFilter(file, "   ")).toBe(true);
    expect(reviewFileMatchesFilter(file, "REVIEW/stream")).toBe(true);
    expect(reviewFileMatchesFilter(file, "legacy")).toBe(true);
    expect(reviewFileMatchesFilter(file, "placement policy")).toBe(true);
    expect(reviewFileMatchesFilter(file, "unrelated")).toBe(false);
  });

  // Intent: a parser's stray line ending must not decide whether a file matches.
  test("normalize paths before matching", () => {
    expect(reviewFileMatchesFilter({ path: "src/alpha.ts\r\n" }, "alpha.ts")).toBe(true);
  });

  const queryFiles = [
    { path: "src/ui/App.tsx", agentSummary: "Wires the sidebar" },
    { path: "src/ui/App.test.tsx" },
    { path: "src/core/review/selectors.ts", previousPath: "src/core/filter.ts" },
    { path: "docs/review.md", agentSummary: "Explains the ui filter" },
    { path: ".github/workflows/ci.yml" },
    { path: "app/[slug]/page.tsx" },
    { path: "bun.lock" },
  ];

  /** Paths the query leaves visible, compiled once over the whole list. */
  const visiblePaths = (query: string) =>
    queryFiles.filter(createReviewFileFilter(query)).map((file) => file.path);

  // Intent: words narrow the list together, regardless of order or case.
  test("require every word, in any order", () => {
    expect(visiblePaths("UI app")).toEqual(["src/ui/App.tsx", "src/ui/App.test.tsx"]);
    expect(visiblePaths("app ui")).toEqual(visiblePaths("UI app"));
    expect(visiblePaths("ui   sidebar")).toEqual(["src/ui/App.tsx"]);
    expect(visiblePaths("filter")).toEqual(["src/core/review/selectors.ts", "docs/review.md"]);
  });

  test("match a quoted phrase literally, spaces and glob characters included", () => {
    expect(visiblePaths('"the sidebar"')).toEqual(["src/ui/App.tsx"]);
    expect(visiblePaths('"sidebar the"')).toEqual([]);
    expect(reviewFileMatchesFilter({ path: "notes/what*.md" }, '"what*"')).toBe(true);
    expect(reviewFileMatchesFilter({ path: "notes/whatever.md" }, '"what*"')).toBe(false);
    // An unclosed quote runs to the end of the query instead of failing.
    expect(visiblePaths('"wires the')).toEqual(["src/ui/App.tsx"]);
  });

  test("match a glob without a slash at any depth, over paths only", () => {
    expect(visiblePaths("*.tsx")).toEqual([
      "src/ui/App.tsx",
      "src/ui/App.test.tsx",
      "app/[slug]/page.tsx",
    ]);
    expect(visiblePaths("*.YML")).toEqual([".github/workflows/ci.yml"]);
    expect(visiblePaths("*.{md,lock}")).toEqual(["docs/review.md", "bun.lock"]);
    expect(visiblePaths("filter.?s")).toEqual(["src/core/review/selectors.ts"]);
    // A folder the glob matches takes everything under it, at any depth.
    expect(visiblePaths("*flow*")).toEqual([".github/workflows/ci.yml"]);
    expect(visiblePaths("rev*")).toEqual(["src/core/review/selectors.ts", "docs/review.md"]);
    expect(visiblePaths("!.git*")).not.toContain(".github/workflows/ci.yml");
    // The glob still matches a whole segment, not part of one.
    expect(visiblePaths("flow*")).toEqual([]);
    // A glob never reads the summary.
    expect(visiblePaths("*sidebar*")).toEqual([]);
  });

  test("anchor a glob with a slash at the root", () => {
    expect(visiblePaths("src/*/App.tsx")).toEqual(["src/ui/App.tsx"]);
    expect(visiblePaths("ui/*.tsx")).toEqual([]);
    expect(visiblePaths("{docs,.github}/**")).toEqual([
      "docs/review.md",
      ".github/workflows/ci.yml",
    ]);
  });

  test("keep a bracket without other glob characters literal", () => {
    expect(visiblePaths("app/[slug]/")).toEqual(["app/[slug]/page.tsx"]);
  });

  test("hide files whose path matches a negated word, phrase, or glob", () => {
    expect(visiblePaths("ui !test")).toEqual(["src/ui/App.tsx", "docs/review.md"]);
    expect(visiblePaths('*.tsx !"[slug]"')).toEqual(["src/ui/App.tsx", "src/ui/App.test.tsx"]);
    expect(visiblePaths("!*.{tsx,md,lock}")).toEqual([
      "src/core/review/selectors.ts",
      ".github/workflows/ci.yml",
    ]);
    // A negation reads the previous path too, but never the summary.
    expect(visiblePaths("review !filter")).toEqual(["docs/review.md"]);
    expect(visiblePaths("!sidebar")).toHaveLength(queryFiles.length);
  });

  // Intent: typing a negation must not blink the list empty before its word arrives.
  test("ignore a bare negation or an empty phrase", () => {
    expect(visiblePaths("!")).toHaveLength(queryFiles.length);
    expect(visiblePaths('!"')).toHaveLength(queryFiles.length);
    expect(visiblePaths('""')).toHaveLength(queryFiles.length);
    expect(visiblePaths("ui !")).toEqual(visiblePaths("ui"));
  });

  test("select visible files and the navigable stream in review order", () => {
    const state = { ...createTestReviewState(["alpha", "beta"]), filter: "beta" };

    expect(selectVisibleReviewFiles(state).map((file) => file.key)).toEqual(["beta"]);
    expect(selectReviewNavigationFiles(state)).toEqual([{ fileKey: "beta", hunkCount: 2 }]);
  });
});

describe("selection selectors", () => {
  // Intent: filtering changes what is browsable, not where the reviewer was looking.
  test("keep a selection the filter hides", () => {
    const state = {
      ...createTestReviewState(["alpha", "beta"]),
      filter: "beta",
      selection: { fileKey: "alpha", hunkIndex: 1 },
    };

    expect(selectNormalizedSelection(state)).toEqual({ fileKey: "alpha", hunkIndex: 1 });
  });

  // Intent: a selection whose file vanished falls back, and reports nothing when it cannot.
  test("fall back only when the document no longer has the selected file", () => {
    const state = {
      ...createTestReviewState(["alpha", "beta"]),
      selection: { fileKey: "vanished", hunkIndex: 3 },
    };

    expect(selectFallbackFileKey(state)).toBe("alpha");
    expect(selectNormalizedSelection(state)).toEqual({ fileKey: "alpha", hunkIndex: 0 });

    const filteredOut = { ...state, filter: "nothing-matches" };
    expect(selectFallbackFileKey(filteredOut)).toBeNull();
    expect(selectNormalizedSelection(filteredOut)).toEqual({ fileKey: null, hunkIndex: 0 });
  });

  // Intent: a file the reader hides by finishing it hands the selection on — forward first,
  // backward at the end, never to a file the filter or the same choice hides — and says
  // "nothing" when every file is hidden.
  test("move a selection off a hidden file to the nearest shown one", () => {
    const state = createTestReviewState(["alpha", "beta", "gamma", "delta"]);

    expect(selectNearestShownFileKey(state, "beta", new Set(["beta", "gamma"]))).toBe("delta");
    expect(selectNearestShownFileKey(state, "delta", new Set(["delta", "gamma"]))).toBe("beta");
    expect(
      selectNearestShownFileKey({ ...state, filter: "alpha" }, "beta", new Set(["beta"])),
    ).toBe("alpha");
    expect(
      selectNearestShownFileKey(state, "alpha", new Set(["alpha", "beta", "gamma", "delta"])),
    ).toBeNull();
    expect(selectNearestShownFileKey(state, "vanished", new Set(["alpha"]))).toBe("beta");
  });

  test("clamp a stale hunk index onto the file it addresses", () => {
    const state = {
      ...createTestReviewState([{ key: "alpha", hunkCount: 2 }]),
      selection: { fileKey: "alpha", hunkIndex: 9 },
    };

    expect(selectNormalizedSelection(state)).toEqual({ fileKey: "alpha", hunkIndex: 1 });
  });
});

describe("reveal selectors", () => {
  test("resolve the selected hunk's canonical line", () => {
    const state = createTestReviewState(["alpha"]);

    expect(selectRevealTarget(state)).toEqual({ side: "new", line: 1 });
    expect(selectRevealTarget({ ...state, selection: { fileKey: "alpha", hunkIndex: 1 } })).toEqual(
      { side: "new", line: 11 },
    );
    expect(
      selectRevealTarget({ ...state, selection: { fileKey: null, hunkIndex: 0 } }),
    ).toBeUndefined();
  });
});

describe("note selectors", () => {
  test("return every saved note in collection order without drafts or resolution filtering", () => {
    const state = {
      ...createTestReviewState(["alpha"]),
      liveNotes: [
        createTestStoredNote({ id: "live-active", fileKey: "alpha" }),
        createTestStoredNote({ id: "live-orphaned", fileKey: "gone", resolution: "orphaned" }),
      ],
      userNotes: [
        createTestStoredNote({
          id: "user-stale",
          fileKey: "alpha",
          source: "user",
          resolution: "stale",
        }),
      ],
      draftNote: {
        id: "draft:1",
        fileKey: "alpha",
        hunkIndex: 0,
        side: "new" as const,
        line: 1,
        body: "not saved",
      },
    };

    expect(
      selectStoredReviewNotes(state).map((entry) => [entry.note.id, entry.resolution]),
    ).toEqual([
      ["live-active", "active"],
      ["live-orphaned", "orphaned"],
      ["user-stale", "stale"],
    ]);
  });

  test("flattens arbitrarily deep reply trees in deterministic depth-first order", () => {
    const state = {
      ...createTestReviewState(["alpha"], { showAgentNotes: true }),
      liveNotes: [createTestStoredNote({ id: "root", fileKey: "alpha" })],
      userNotes: [
        createTestStoredNote({ id: "child-a", parentId: "root", fileKey: "alpha", source: "user" }),
        createTestStoredNote({ id: "child-b", parentId: "root", fileKey: "alpha", source: "user" }),
        createTestStoredNote({
          id: "grandchild",
          parentId: "child-a",
          fileKey: "alpha",
          source: "user",
        }),
      ],
    };

    expect(
      selectThreadedStoredReviewNotes(state).map(({ entry, rootId, depth }) => ({
        id: entry.note.id,
        rootId,
        depth,
      })),
    ).toEqual([
      { id: "root", rootId: "root", depth: 0 },
      { id: "child-a", rootId: "root", depth: 1 },
      { id: "grandchild", rootId: "root", depth: 2 },
      { id: "child-b", rootId: "root", depth: 1 },
    ]);
    expect(
      selectVisibleThreadedStoredReviewNotes(state).map(
        ({ entry, visibleAncestorHasNextSibling, hasNextVisibleSibling }) => ({
          id: entry.note.id,
          ancestors: visibleAncestorHasNextSibling,
          hasNextSibling: hasNextVisibleSibling,
        }),
      ),
    ).toEqual([
      { id: "root", ancestors: [], hasNextSibling: false },
      { id: "child-a", ancestors: [false], hasNextSibling: true },
      { id: "grandchild", ancestors: [false, true], hasNextSibling: false },
      { id: "child-b", ancestors: [false], hasNextSibling: false },
    ]);
  });

  test("collapses visual depth when an agent parent is hidden", () => {
    const state = {
      ...createTestReviewState(["alpha"], { showAgentNotes: false }),
      liveNotes: [createTestStoredNote({ id: "agent-root", fileKey: "alpha" })],
      userNotes: [
        createTestStoredNote({
          id: "user-reply",
          parentId: "agent-root",
          fileKey: "alpha",
          source: "user",
        }),
      ],
    };

    expect(
      selectVisibleThreadedStoredReviewNotes(state).map(({ entry, visibleDepth }) => ({
        id: entry.note.id,
        visibleDepth,
      })),
    ).toEqual([{ id: "user-reply", visibleDepth: 0 }]);
    expect(selectActiveReplyableReviewNoteId(state)).toBeUndefined();
    expect(selectActiveReplyableReviewNoteId({ ...state, activeNoteId: "user-reply" })).toBe(
      "user-reply",
    );
  });

  test("group notes by the hunk that owns them, not by range containment", () => {
    const state = {
      ...createTestReviewState(["alpha", "beta"]),
      liveNotes: [
        createTestStoredNote({ id: "live-1", fileKey: "alpha", hunkIndex: 1, line: 11 }),
        createTestStoredNote({ id: "live-2", fileKey: "beta", hunkIndex: 0, line: 1 }),
        createTestStoredNote({
          id: "orphaned",
          fileKey: "alpha",
          hunkIndex: 0,
          resolution: "orphaned" as const,
        }),
      ],
      userNotes: [createTestStoredNote({ id: "user-1", fileKey: "alpha", hunkIndex: 1, line: 12 })],
    };

    const byHunk = selectNotesByHunk(state, "alpha");
    expect([...byHunk.keys()]).toEqual([1]);
    expect(byHunk.get(1)?.map((note) => note.id)).toEqual(["live-1", "user-1"]);
  });

  // Intent: the reviewer's own draft is what a "jump to the note" reveal is about.
  test("prefer an active draft in the selected hunk over stored notes", () => {
    const state = {
      ...createTestReviewState(["alpha"], { showAgentNotes: true }),
      selection: { fileKey: "alpha", hunkIndex: 0 },
      liveNotes: [createTestStoredNote({ id: "live-1", fileKey: "alpha", line: 2 })],
      draftNote: {
        id: "draft:1",
        fileKey: "alpha",
        hunkIndex: 0,
        side: "new" as const,
        line: 3,
        body: "",
      },
    };

    expect(selectActiveRevealNoteId(state)).toBe("draft:1");
    // A draft being written in another hunk does not steal this hunk's reveal.
    expect(
      selectActiveRevealNoteId({ ...state, draftNote: { ...state.draftNote, hunkIndex: 1 } }),
    ).toBe("live-1");
  });

  test("uses one explicit active note for reveal and actions", () => {
    const state = {
      ...createTestReviewState(["alpha"], { showAgentNotes: true }),
      activeNoteId: "live-late",
      selection: { fileKey: "alpha", hunkIndex: 0 },
      liveNotes: [
        createTestStoredNote({ id: "live-late", fileKey: "alpha", line: 3 }),
        createTestStoredNote({ id: "live-early", fileKey: "alpha", line: 1 }),
      ],
    };

    expect(selectActiveStoredReviewNote(state)?.note.id).toBe("live-late");
    expect(selectActiveReplyableReviewNoteId(state)).toBe("live-late");
    expect(selectActiveRevealNoteId(state)).toBe("live-late");
  });

  test("orders navigable notes by file, owner hunk, anchor line, then thread order", () => {
    const state = {
      ...createTestReviewState(["alpha", "beta"], { showAgentNotes: true }),
      liveNotes: [
        createTestStoredNote({ id: "alpha-late", fileKey: "alpha", line: 5 }),
        createTestStoredNote({ id: "beta", fileKey: "beta", line: 1 }),
        createTestStoredNote({ id: "alpha-early", fileKey: "alpha", line: 1 }),
      ],
    };

    expect(selectNavigableStoredReviewNotes(state).map(({ entry }) => entry.note.id)).toEqual([
      "alpha-early",
      "alpha-late",
      "beta",
    ]);
  });

  test("does not navigate retained notes when their file no longer renders hunks", () => {
    const state = {
      ...createTestReviewState(["alpha"], { showAgentNotes: true }),
      liveNotes: [createTestStoredNote({ id: "retained", fileKey: "alpha" })],
    };
    state.document.files[0]!.hunks = [];

    expect(selectNavigableStoredReviewNotes(state)).toEqual([]);
    expect(selectActiveStoredReviewNote(state)).toBeUndefined();
  });

  test("otherwise take the earliest anchored note in the selected hunk", () => {
    const state = {
      ...createTestReviewState(["alpha"], { showAgentNotes: true }),
      selection: { fileKey: "alpha", hunkIndex: 0 },
      liveNotes: [
        createTestStoredNote({ id: "live-late", fileKey: "alpha", line: 3 }),
        createTestStoredNote({ id: "live-early", fileKey: "alpha", line: 1 }),
      ],
      userNotes: [createTestStoredNote({ id: "user-late", fileKey: "alpha", line: 2 })],
    };

    expect(selectActiveRevealNoteId(state)).toBe("live-early");
    expect(selectActiveRevealNoteId({ ...state, liveNotes: [], userNotes: [] })).toBeUndefined();
  });

  // Intent: a surface that draws notes the store never held — the terminal's sidecar
  // annotations — asks the same policy which of them a reveal targets.
  test("answer the same way for candidates a surface supplies itself", () => {
    expect(
      resolveReviewRevealNoteId([
        { id: "late", line: 9 },
        { id: "draft", line: 40, draft: true },
        { id: "early", line: 1 },
      ]),
    ).toBe("draft");
    expect(
      resolveReviewRevealNoteId([
        { id: "late", line: 9 },
        { id: "early", line: 1 },
      ]),
    ).toBe("early");
    // Same anchor line: the note that arrived first keeps the reveal.
    expect(
      resolveReviewRevealNoteId([
        { id: "first", line: 4 },
        { id: "second", line: 4 },
      ]),
    ).toBe("first");
    expect(resolveReviewRevealNoteId([])).toBeUndefined();
  });
});

describe("selectReviewGapForSelection", () => {
  test("reaches forward to the next hunk carrying a collapsed gap", () => {
    const state = createTestReviewState([{ key: "alpha", sourceIdentity: "source:alpha" }]);

    // The first test hunk starts the file, so the only leading gap belongs to the second.
    expect(selectReviewGapForSelection(state)).toEqual({
      fileKey: "alpha",
      gapId: "before:1",
    });
  });

  test("prefers the selected hunk's own gap over a later one", () => {
    const state = createTestReviewState([
      { key: "alpha", hunkCount: 3, sourceIdentity: "source:alpha" },
    ]);

    expect(
      selectReviewGapForSelection({ ...state, selection: { fileKey: "alpha", hunkIndex: 2 } }),
    ).toEqual({ fileKey: "alpha", gapId: "before:2" });
  });

  test("falls back to the file's trailing gap when no leading gap is left", () => {
    const file = createTestReviewFile({
      key: "alpha",
      hunkCount: 1,
      sourceIdentity: "source:alpha",
    });
    const state = createTestReviewState();
    const withTrailing = {
      ...state,
      document: {
        files: [
          {
            ...file,
            additionLines: [...file.additionLines, "tail"],
            deletionLines: [...file.deletionLines, "tail"],
          },
        ],
      },
      selection: { fileKey: "alpha", hunkIndex: 0 },
    };

    expect(selectReviewGapForSelection(withTrailing)).toEqual({
      fileKey: "alpha",
      gapId: "trailing:0",
    });
  });

  test("offers nothing for a file with no expandable source behind it", () => {
    expect(selectReviewGapForSelection(createTestReviewState())).toBeUndefined();
  });

  test("offers nothing when the selection reaches no gap at all", () => {
    const state = createTestReviewState([
      { key: "alpha", hunkCount: 1, sourceIdentity: "source:alpha" },
    ]);

    expect(selectReviewGapForSelection(state)).toBeUndefined();
  });
});

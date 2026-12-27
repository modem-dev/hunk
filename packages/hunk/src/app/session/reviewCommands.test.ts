import { describe, expect, test } from "bun:test";
import {
  createTestDeferred,
  createTestDiffFile,
  createTestPartialDiffFile,
} from "../../../../../test/helpers/diff-helpers";
import { ReviewProducer } from "../review/producer";
import { reviewGapId } from "../../core/review/expansion";
import { reviewResourceId } from "../../core/review/resources";
import { createReviewStore } from "../../core/review/store";
import type { ReviewFile } from "../../core/review/types";
import {
  HUNK_REVIEW_PROTOCOL_VERSION,
  type RemoteReviewIntent,
} from "../../session/reviewProtocol";
import { applySessionReviewAction, readSessionReviewResource } from "./reviewCommands";

/**
 * The session-API caller these tests act as. Draft intents are the terminal composer's slot and
 * are refused from a browser (`draft-is-local`), so the shared draft path is driven by an agent.
 */
const ACTOR = { clientId: "agent-1", kind: "agent" as const };
const BROWSER_ACTOR = { clientId: "browser-1", kind: "browser" as const };

/**
 * One producer with a store attached, the way a mounted host wires it.
 *
 * The file has leading context before its second hunk, so it offers a real collapsed gap
 * whose lines can be addressed with a proof.
 */
function createTestProducer() {
  const after = `${Array.from({ length: 20 }, (_unused, index) =>
    index === 1 || index === 17 ? `changed ${index + 1}` : `line ${index + 1}`,
  ).join("\n")}\n`;
  const file = createTestDiffFile({
    id: "file-1",
    path: "src/example.ts",
    before: `${Array.from({ length: 20 }, (_unused, index) => `line ${index + 1}`).join("\n")}\n`,
    after,
    context: 1,
    // A reader behind the file is what gives it an expandable source identity, which an
    // expanded-line proof is stated against.
    sourceFetcher: { cacheKey: "test-source", getFullText: async () => after },
  });
  const producer = new ReviewProducer(
    { files: [file], sourceLabel: "/repo" },
    { producerId: "test" },
  );
  const publication = producer.getPublication();
  const store = createReviewStore(publication.document);
  producer.attachStore(store);
  return { producer, publication, store, file: publication.document.files[0]! };
}

/** Attach one caller-supplied diff to a producer and semantic store. */
function createProducerForFile(file: ReturnType<typeof createTestDiffFile>) {
  const producer = new ReviewProducer(
    { files: [file], sourceLabel: "/repo" },
    { producerId: "test" },
  );
  const publication = producer.getPublication();
  producer.attachStore(createReviewStore(publication.document));
  return { producer, publication, file: publication.document.files[0]! };
}

function envelope(action: RemoteReviewIntent, generation: string, expectedStateRevision?: number) {
  return {
    protocolVersion: HUNK_REVIEW_PROTOCOL_VERSION,
    generation,
    actor: ACTOR,
    action,
    ...(expectedStateRevision !== undefined ? { expectedStateRevision } : {}),
  };
}

/** Save a note on line 20, claimed from the gap after a one-hunk file's last hunk. */
function addTrailingNote(producer: ReviewProducer, generation: string, file: ReviewFile) {
  return applySessionReviewAction(
    producer,
    envelope(
      {
        type: "notes/add-user",
        body: "About the last line",
        fileKey: file.key,
        hunkIndex: 0,
        target: { side: "new", line: 20 },
        expandedLineProof: {
          gapId: reviewGapId("trailing", 0),
          side: "new",
          line: 20,
          sourceIdentity: file.sourceIdentity!,
        },
      },
      generation,
    ),
  );
}

describe("applySessionReviewAction", () => {
  // Intent: a brokered action reaches the same planner a key press does, and reports where
  // the review ended up.
  test("plans one action against the live review and reports the new position", () => {
    const { producer, publication } = createTestProducer();
    const before = producer.getPublicationAddress().stateRevision;

    const result = applySessionReviewAction(
      producer,
      envelope({ type: "filter/set", filter: "example" }, publication.generation),
    );

    expect(result).toEqual({
      ok: true,
      generation: publication.generation,
      stateRevision: before + 1,
    });
    expect(producer.getReviewState()?.filter).toBe("example");
  });

  test("refuses an action addressed to a generation the producer is not serving", () => {
    const { producer } = createTestProducer();

    const result = applySessionReviewAction(
      producer,
      envelope({ type: "filter/set", filter: "x" }, "generation:test:9"),
    );

    expect(result).toMatchObject({ ok: false, code: "stale-generation" });
  });

  // Intent: C1 — the revision precondition is the shared classifier's answer, not a local
  // comparison, so a client acting on a review that has since moved is told to reload.
  test("refuses an action whose expected revision the review has already passed", () => {
    const { producer, publication } = createTestProducer();
    applySessionReviewAction(
      producer,
      envelope({ type: "filter/set", filter: "one" }, publication.generation),
    );

    const stale = applySessionReviewAction(
      producer,
      envelope({ type: "filter/set", filter: "two" }, publication.generation, 0),
    );
    expect(stale).toMatchObject({ ok: false, code: "stale-generation" });

    const current = producer.getPublicationAddress().stateRevision;
    expect(
      applySessionReviewAction(
        producer,
        envelope({ type: "filter/set", filter: "two" }, publication.generation, current),
      ).ok,
    ).toBe(true);
  });

  test("reports a semantic rejection with the planner's own code", () => {
    const { producer, publication } = createTestProducer();

    const result = applySessionReviewAction(
      producer,
      envelope(
        { type: "expansion/toggle", fileKey: "file:deadbeef", gapId: "before:0" },
        publication.generation,
      ),
    );

    expect(result).toMatchObject({ ok: false, code: "file-not-found" });
  });

  test("accepts a proofless line target backed by a visible patch row", () => {
    const { producer, publication, file } = createTestProducer();
    const target = { side: "new" as const, line: file.hunks[0]!.additionStart };

    expect(
      applySessionReviewAction(
        producer,
        envelope(
          { type: "notes/start-draft", fileKey: file.key, hunkIndex: 0, target },
          publication.generation,
        ),
      ).ok,
    ).toBe(true);
  });

  test("rejects proofless targets on zero-count hunk sides", () => {
    for (const fixture of [
      { before: "a\nb\nc\n", after: "a\nadded\nb\nc\n", side: "old" as const },
      { before: "a\nremoved\nb\nc\n", after: "a\nb\nc\n", side: "new" as const },
    ]) {
      const current = createProducerForFile(
        createTestDiffFile({
          id: `zero-${fixture.side}`,
          path: `zero-${fixture.side}.ts`,
          before: fixture.before,
          after: fixture.after,
          context: 0,
          sourceFetcher: {
            cacheKey: `zero-${fixture.side}-source`,
            getFullText: async () => (fixture.side === "old" ? fixture.before : fixture.after),
          },
        }),
      );
      const hunk = current.file.hunks.find((candidate) =>
        fixture.side === "old" ? candidate.deletionCount === 0 : candidate.additionCount === 0,
      )!;
      const line = fixture.side === "old" ? hunk.deletionStart : hunk.additionStart;

      expect(
        applySessionReviewAction(
          current.producer,
          envelope(
            {
              type: "notes/start-draft",
              fileKey: current.file.key,
              hunkIndex: hunk.index,
              target: { side: fixture.side, line },
            },
            current.publication.generation,
          ),
        ),
      ).toMatchObject({ ok: false, code: "invalid-request" });
      expect(current.producer.getReviewState()!.draftNote).toBeNull();

      const gapId = reviewGapId("before", hunk.index);
      expect(
        applySessionReviewAction(
          current.producer,
          envelope(
            {
              type: "notes/start-draft",
              fileKey: current.file.key,
              hunkIndex: hunk.index,
              target: { side: fixture.side, line },
              expandedLineProof: {
                gapId,
                side: fixture.side,
                line,
                sourceIdentity: current.file.sourceIdentity!,
              },
            },
            current.publication.generation,
          ),
        ).ok,
      ).toBe(true);
      expect(current.producer.getReviewState()!.draftNote?.expandedLineSource).toEqual({
        sourceIdentity: current.file.sourceIdentity,
        sourceAttested: true,
      });
    }
  });

  test("accepts only ranges fully covered by visible patch rows", () => {
    const { producer, publication, file } = createTestProducer();
    const visibleTarget = {
      newRange: [1, 3] as const,
      preferred: { side: "new" as const, line: 2 },
    };

    expect(
      applySessionReviewAction(
        producer,
        envelope(
          {
            type: "notes/start-draft",
            fileKey: file.key,
            hunkIndex: 0,
            target: visibleTarget,
          },
          publication.generation,
        ),
      ).ok,
    ).toBe(true);
    producer.applyIntent(
      { type: "notes/create-user", consumeDraft: true },
      {
        noteId: "discard",
        timestamp: "2026-01-01T00:00:00.000Z",
      },
    );

    const collapsed = applySessionReviewAction(
      producer,
      envelope(
        {
          type: "notes/start-draft",
          fileKey: file.key,
          hunkIndex: 0,
          target: { newRange: [3, 17], preferred: { side: "new", line: 3 } },
        },
        publication.generation,
      ),
    );
    expect(collapsed).toMatchObject({ ok: false, code: "invalid-request" });
  });

  test("rejects a range start whose requested hunk differs from its resolved owner", () => {
    const { producer, publication, file } = createTestProducer();

    const result = applySessionReviewAction(
      producer,
      envelope(
        {
          type: "notes/start-draft",
          fileKey: file.key,
          hunkIndex: 0,
          target: { newRange: [17, 19], preferred: { side: "new", line: 18 } },
        },
        publication.generation,
      ),
    );

    expect(result).toMatchObject({ ok: false, code: "invalid-request" });
    expect(producer.getReviewState()!.draftNote).toBeNull();
  });

  test("requires a save precondition to match the draft's exact range", () => {
    const { producer, publication, store, file } = createTestProducer();
    const target = { newRange: [1, 3] as const, preferred: { side: "new" as const, line: 2 } };
    expect(
      applySessionReviewAction(
        producer,
        envelope(
          { type: "notes/start-draft", fileKey: file.key, hunkIndex: 0, target },
          publication.generation,
        ),
      ).ok,
    ).toBe(true);
    store.dispatch({ type: "draft/update", body: "exact range" });

    const competing = applySessionReviewAction(
      producer,
      envelope(
        {
          type: "notes/create-user",
          consumeDraft: true,
          fileKey: file.key,
          hunkIndex: 0,
          target: { newRange: [2, 3], preferred: { side: "new", line: 2 } },
        },
        publication.generation,
      ),
    );
    expect(competing).toMatchObject({ ok: false, code: "draft-missing" });
    expect(producer.getReviewState()!.draftNote).not.toBeNull();

    const identitylessRange = applySessionReviewAction(
      producer,
      envelope({ type: "notes/create-user", consumeDraft: true, target }, publication.generation),
    );
    expect(identitylessRange).toMatchObject({ ok: false, code: "invalid-request" });
    expect(producer.getReviewState()!.draftNote).not.toBeNull();

    const wrongOwner = applySessionReviewAction(
      producer,
      envelope(
        {
          type: "notes/create-user",
          consumeDraft: true,
          fileKey: file.key,
          hunkIndex: 1,
          target,
        },
        publication.generation,
      ),
    );
    expect(wrongOwner).toMatchObject({ ok: false, code: "draft-missing" });
    expect(producer.getReviewState()!.draftNote).not.toBeNull();

    expect(
      applySessionReviewAction(
        producer,
        envelope(
          {
            type: "notes/create-user",
            consumeDraft: true,
            fileKey: file.key,
            hunkIndex: 0,
            target,
          },
          publication.generation,
        ),
      ).ok,
    ).toBe(true);
    expect(producer.getReviewState()!.userNotes.at(-1)!.note.anchor.newRange).toEqual([1, 3]);
  });

  // Intent: B10 — a note on a line inside an expanded gap is expressible remotely, and the
  // hunk that ends up owning it is core's answer through the shared anchor path, never one
  // this tier recomputed (D3).
  test("accepts a draft on an expanded-gap line and anchors it through the shared path", () => {
    const { producer, publication, file } = createTestProducer();
    const gapId = reviewGapId("before", 1);
    const gap = producer.applyIntent({ type: "expansion/toggle", fileKey: file.key, gapId });
    const line = gap.newRange[0];

    const prooflessStart = applySessionReviewAction(
      producer,
      envelope(
        {
          type: "notes/start-draft",
          fileKey: file.key,
          hunkIndex: 1,
          target: { side: "new", line },
        },
        publication.generation,
      ),
    );
    expect(prooflessStart).toMatchObject({ ok: false, code: "invalid-request" });
    expect(producer.getReviewState()!.draftNote).toBeNull();

    const started = applySessionReviewAction(
      producer,
      envelope(
        {
          type: "notes/start-draft",
          fileKey: file.key,
          hunkIndex: 1,
          target: { side: "new", line },
          expandedLineProof: {
            gapId,
            side: "new",
            line,
            sourceIdentity: file.sourceIdentity!,
          },
        },
        publication.generation,
      ),
    );
    expect(started.ok).toBe(true);

    const draft = producer.getReviewState()!.draftNote!;
    expect({ side: draft.side, line: draft.line, hunkIndex: draft.hunkIndex }).toEqual({
      side: "new",
      line,
      hunkIndex: 1,
    });
    expect(draft.expandedLineSource).toEqual({
      sourceIdentity: file.sourceIdentity,
      sourceAttested: true,
    });

    // Remote composition travels through the same semantic body-update intent as the terminal.
    expect(
      applySessionReviewAction(
        producer,
        envelope(
          { type: "notes/update-draft", body: "About this restored line" },
          publication.generation,
        ),
      ).ok,
    ).toBe(true);

    const prooflessSave = applySessionReviewAction(
      producer,
      envelope(
        {
          type: "notes/create-user",
          consumeDraft: true,
          target: { side: "new", line },
        },
        publication.generation,
      ),
    );
    expect(prooflessSave).toMatchObject({ ok: false, code: "invalid-request" });
    expect(producer.getReviewState()!.draftNote).not.toBeNull();

    const disguisedRangeSave = applySessionReviewAction(
      producer,
      envelope(
        {
          type: "notes/create-user",
          consumeDraft: true,
          fileKey: file.key,
          hunkIndex: 1,
          target: { newRange: [line, line], preferred: { side: "new", line } },
        },
        publication.generation,
      ),
    );
    expect(disguisedRangeSave).toMatchObject({ ok: false, code: "draft-missing" });
    expect(producer.getReviewState()!.draftNote).not.toBeNull();

    // Saving with the same target as a precondition persists the note; its owner hunk is
    // the fallback the anchor resolver chose, which is the hunk the reviewer was reading.
    const saved = applySessionReviewAction(
      producer,
      envelope(
        {
          type: "notes/create-user",
          consumeDraft: true,
          target: { side: "new", line },
          expandedLineProof: { gapId, side: "new", line, sourceIdentity: file.sourceIdentity! },
        },
        publication.generation,
      ),
    );
    expect(saved.ok).toBe(true);

    const note = producer.getReviewState()!.userNotes.at(-1)!.note;
    expect(note.anchor.preferred).toEqual({ side: "new", line });
    // The line sits in no hunk's own span, so ownership is the fallback the caller
    // declared — the branch the prototype's broker copy dropped (D3).
    expect(note.anchor.intersectingHunkIndices).toEqual([]);
    expect(note.anchor.ownerHunkIndex).toBe(1);
  });

  // Intent: a browser that expanded the rest of a VCS patch's file read its source from this
  // producer, which is what lets the session believe a line no patch or expansion here shows.
  test("accepts a note after a partial patch once its source was served", async () => {
    const before = Array.from({ length: 20 }, (_unused, index) => `line ${index + 1}\n`).join("");
    const { producer, publication, file } = createProducerForFile(
      createTestPartialDiffFile({ before, after: before.replace("line 5\n", "changed\n") }),
    );
    const addNote = () => addTrailingNote(producer, publication.generation, file);
    expect(addNote()).toMatchObject({ ok: false, code: "gap-not-found" });

    const source = publication.resources.find((resource) => resource.kind === "source")!;
    await producer.materializeResources([source.id]);
    expect(addNote().ok).toBe(true);
    expect(producer.getReviewState()!.userNotes.at(-1)!.note.anchor.preferred).toEqual({
      side: "new",
      line: 20,
    });
  });

  // Intent: a browser keeps attested text and open gaps over a reload that left the file alone, so
  // a note on a line it still shows is accepted without the source being served again.
  test.each([
    { name: "accepts", attested: true, edited: false, ok: true },
    { name: "rejects unattested source for", attested: false, edited: false, ok: false },
    { name: "rejects changed source for", attested: true, edited: true, ok: false },
  ])("$name a trailing note after a reload", async ({ attested, edited, ok }) => {
    const before = Array.from({ length: 20 }, (_unused, index) => `line ${index + 1}\n`).join("");
    const build = (id: string, change: string) => {
      const after = before.replace("line 5\n", `${change}\n`);
      return {
        ...createTestPartialDiffFile({ id, before, after }),
        sourceFetcher: {
          ...(attested ? { cacheKey: "snapshot" } : {}),
          getFullText: async (side: "old" | "new") => (side === "old" ? before : after),
        },
      };
    };
    const producer = new ReviewProducer({ files: [build("kept", "changed"), build("other", "a")] });
    const source = producer
      .getPublication()
      .resources.find((resource) => resource.kind === "source")!;
    await producer.materializeResources([source.id]);

    const publication = producer.publish({
      files: [build("kept", edited ? "changed again" : "changed"), build("other", "b")],
    });
    producer.attachStore(createReviewStore(publication.document));
    const file = publication.document.files[0]!;
    const result = addTrailingNote(producer, publication.generation, file);
    expect(result).toMatchObject(ok ? { ok } : { ok, code: "gap-not-found" });
  });

  // Intent: the browser compares the source with the old side's length before it shows a line after
  // the last hunk, so the session must refuse the lines that comparison refuses, whichever side
  // was served first. An old side it could not serve leaves both with the source alone.
  test.each([
    { name: "accepts an unchanged file", grown: false, old: "served", order: ["source", "old"] },
    { name: "refuses a grown file", grown: true, old: "served", order: ["source", "old"] },
    { name: "refuses it old side first", grown: true, old: "served", order: ["old", "source"] },
    { name: "accepts without an old side", grown: true, old: "missing", order: ["old", "source"] },
  ])("$name when checking a trailing note", async ({ grown, old, order }) => {
    const before = Array.from({ length: 20 }, (_unused, index) => `line ${index + 1}\n`).join("");
    const after = before.replace("line 5\n", "changed\n");
    const { producer, publication, file } = createProducerForFile({
      ...createTestPartialDiffFile({ before, after }),
      sourceFetcher: { getFullText: async () => (grown ? `${after}appended\n` : after) },
      byteFetcher: {
        getBytes: async (side) =>
          side === "old" && old === "served" ? new TextEncoder().encode(before) : null,
      },
    });
    for (const step of order) {
      const resource = publication.resources.find((candidate) =>
        step === "source"
          ? candidate.kind === "source"
          : candidate.kind === "bytes" && candidate.side === "old",
      )!;
      await producer.materializeResources([resource.id]);
    }

    const result = addTrailingNote(producer, publication.generation, file);
    expect(result).toMatchObject(
      grown && old === "served" ? { ok: false, code: "gap-not-found" } : { ok: true },
    );
  });

  // Intent: a read that was still running when the review reloaded describes the text it started
  // from, so it must not replace what the current review measured under the same identity.
  test("ignores a source read that finishes after a reload", async () => {
    const before = Array.from({ length: 20 }, (_unused, index) => `line ${index + 1}\n`).join("");
    const after = before.replace("line 5\n", "changed\n");
    const build = (getFullText: () => Promise<string>) => ({
      ...createTestPartialDiffFile({ before, after }),
      sourceFetcher: { cacheKey: "snapshot", getFullText },
    });
    const sourceId = (producer: ReviewProducer) =>
      producer.getPublication().resources.find((resource) => resource.kind === "source")!.id;

    const late = createTestDeferred<string>();
    const producer = new ReviewProducer({ files: [build(() => late.promise)] });
    const lateRead = producer.materializeResources([sourceId(producer)]);

    const publication = producer.publish({ files: [build(async () => after)] });
    producer.attachStore(createReviewStore(publication.document));
    const file = publication.document.files[0]!;
    await producer.materializeResources([sourceId(producer)]);
    expect(producer.getMeasuredTail(file)?.newRange).toEqual([9, 20]);

    late.resolve(`${after}appended\n`);
    await lateRead;
    expect(producer.getMeasuredTail(file)?.newRange).toEqual([9, 20]);
    expect(addTrailingNote(producer, publication.generation, file).ok).toBe(true);
  });

  test("edits a saved note in place and creates a nested reply", () => {
    const { producer, publication, file } = createTestProducer();
    expect(
      applySessionReviewAction(
        producer,
        envelope(
          { type: "notes/start-draft", fileKey: file.key, hunkIndex: 0 },
          publication.generation,
        ),
      ).ok,
    ).toBe(true);
    expect(
      applySessionReviewAction(
        producer,
        envelope({ type: "notes/update-draft", body: "original" }, publication.generation),
      ).ok,
    ).toBe(true);
    expect(
      applySessionReviewAction(
        producer,
        envelope({ type: "notes/create-user", consumeDraft: true }, publication.generation),
      ).ok,
    ).toBe(true);
    const root = producer.getReviewState()!.userNotes[0]!.note;

    expect(
      applySessionReviewAction(
        producer,
        envelope({ type: "notes/start-edit", noteId: root.id }, publication.generation),
      ).ok,
    ).toBe(true);
    applySessionReviewAction(
      producer,
      envelope({ type: "notes/update-draft", body: "edited" }, publication.generation),
    );
    expect(
      applySessionReviewAction(
        producer,
        envelope(
          { type: "notes/update-user", noteId: root.id, consumeDraft: true },
          publication.generation,
        ),
      ).ok,
    ).toBe(true);
    expect(producer.getReviewState()!.userNotes[0]!.note).toMatchObject({
      id: root.id,
      summary: "edited",
      createdAt: root.createdAt,
    });

    applySessionReviewAction(
      producer,
      envelope({ type: "notes/start-reply", noteId: root.id }, publication.generation),
    );
    applySessionReviewAction(
      producer,
      envelope({ type: "notes/update-draft", body: "reply" }, publication.generation),
    );
    applySessionReviewAction(
      producer,
      envelope({ type: "notes/create-user", consumeDraft: true }, publication.generation),
    );
    expect(producer.getReviewState()!.userNotes[1]!.note).toMatchObject({
      parentId: root.id,
      summary: "reply",
    });
  });

  test("refuses a proof whose gap no longer contains the line it names", () => {
    const { producer, publication, file } = createTestProducer();

    const result = applySessionReviewAction(
      producer,
      envelope(
        {
          type: "notes/start-draft",
          fileKey: file.key,
          hunkIndex: 1,
          target: { side: "new", line: 1 },
          expandedLineProof: {
            gapId: reviewGapId("before", 1),
            side: "new",
            line: 1,
            sourceIdentity: file.sourceIdentity!,
          },
        },
        publication.generation,
      ),
    );

    expect(result).toMatchObject({ ok: false, code: "gap-not-found" });
  });

  test("refuses a proof that describes a different line than the target it accompanies", () => {
    const { producer, publication, file } = createTestProducer();
    const gapId = reviewGapId("before", 1);
    const gap = producer.applyIntent({ type: "expansion/toggle", fileKey: file.key, gapId });

    const result = applySessionReviewAction(
      producer,
      envelope(
        {
          type: "notes/start-draft",
          fileKey: file.key,
          hunkIndex: 1,
          target: { side: "new", line: gap.newRange[0] },
          expandedLineProof: {
            gapId,
            side: "new",
            line: gap.newRange[0] + 1,
            sourceIdentity: file.sourceIdentity!,
          },
        },
        publication.generation,
      ),
    );

    expect(result).toMatchObject({ ok: false, code: "invalid-request" });
  });

  // Intent: a stated target on note creation is a precondition, so one surface cannot save
  // a draft another surface opened somewhere else.
  test("refuses to save a draft that is not where the caller believes it is", () => {
    const { producer, publication, file } = createTestProducer();
    producer.applyIntent(
      { type: "notes/start-draft", fileKey: file.key, hunkIndex: 0 },
      { draftId: "draft:1" },
    );

    const result = applySessionReviewAction(
      producer,
      envelope(
        {
          type: "notes/create-user",
          consumeDraft: true,
          fileKey: file.key,
          hunkIndex: 0,
          target: { side: "new", line: 999 },
        },
        publication.generation,
      ),
    );

    expect(result).toMatchObject({ ok: false, code: "draft-missing" });
  });
});

describe("applySessionReviewAction actor policy", () => {
  test("refuses every draft intent from a browser and leaves the draft slot alone", () => {
    const { producer, publication, store, file } = createTestProducer();
    const draftActions: RemoteReviewIntent[] = [
      { type: "notes/start-draft", fileKey: file.key, hunkIndex: 0 },
      { type: "notes/start-edit", noteId: "user:1" },
      { type: "notes/start-reply", noteId: "user:1" },
      { type: "notes/update-draft", body: "From a tab" },
      { type: "notes/cancel-draft" },
      { type: "notes/create-user", consumeDraft: true },
      { type: "notes/update-user", noteId: "user:1", consumeDraft: true },
    ];
    for (const action of draftActions) {
      const result = applySessionReviewAction(producer, {
        ...envelope(action, publication.generation),
        actor: BROWSER_ACTOR,
      });
      expect(result).toMatchObject({ ok: false, code: "draft-is-local" });
    }
    expect(store.getSnapshot().draftNote).toBeNull();
  });
});

describe("readSessionReviewResource", () => {
  test("serves one verified window of a published resource", async () => {
    const { producer, publication, file } = createTestProducer();

    const result = await readSessionReviewResource(producer, {
      protocolVersion: HUNK_REVIEW_PROTOCOL_VERSION,
      actor: ACTOR,
      request: {
        generation: publication.generation,
        resourceId: reviewResourceId({ kind: "patch", fileKey: file.key }),
        offset: 0,
        length: 1024,
      },
    });

    expect(result.ok).toBe(true);
    expect(result.ok && Buffer.from(result.chunk.data, "base64").toString("utf8")).toBe(file.patch);
    expect(result.ok && result.chunk.eof).toBe(true);
  });

  test("refuses a read against a retired generation with the current one attached", async () => {
    const { producer } = createTestProducer();

    const result = await readSessionReviewResource(producer, {
      protocolVersion: HUNK_REVIEW_PROTOCOL_VERSION,
      actor: ACTOR,
      request: {
        generation: "generation:test:9",
        resourceId: "resource:patch:file:deadbeef",
        offset: 0,
        length: 16,
      },
    });

    expect(result).toMatchObject({
      ok: false,
      code: "stale-generation",
      currentGeneration: producer.getPublication().generation,
    });
  });
});

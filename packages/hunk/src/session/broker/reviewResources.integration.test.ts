/**
 * The whole review-resource path, end to end, with nothing faked but the socket.
 *
 * A real producer publishes a real generation; a real registration and snapshot carry its
 * catalog and position to a real broker state; the broker's load loop reads bounded chunks
 * back through the real session bridge. What the test replaces is only the transport
 * between them, so every rule the phase added — mirror ordering, single flight, bounded
 * parallelism, digest verification, generation eviction — is exercised as it ships.
 */
import { describe, expect, test } from "bun:test";
import {
  DEFAULT_SESSION_BROKER_LIMITS,
  measureRetainedSessionBytes,
} from "@hunk/session-broker-core";
import {
  connectReviewSession,
  createTestPatchFile,
} from "../../../../../test/helpers/review-session-harness";
import { REVIEW_RESOURCE_CHUNK_BYTES, reviewResourceId } from "../../core/review/resources";
import {
  createSessionRegistration,
  createInitialSessionSnapshot,
} from "../../app/session/registration";
import type { HunkSessionServerMessage } from "../types";
import { REVIEW_PATCHES_TOO_LARGE_MESSAGE } from "../agent/errors";
import { ReviewGenerationRetiredError, type ReviewPublicationEvent } from "./state";
import { fitSessionRegistration, HUNK_SESSION_REGISTRATION_LIMITS } from "./registrationAdmission";
import { ReviewResourceCache } from "./reviewResourceCache";

const SESSION = { sessionId: "session-1" } as const;

/** Connect one producer to one broker state through the shared review-session harness. */
function connect(
  files: Parameters<typeof connectReviewSession>[0],
  cache = new ReviewResourceCache(),
) {
  return connectReviewSession(files, { cache, sessionId: SESSION.sessionId });
}

/** Connect a session that can also register the way one too large for its catalog does. */
function connectLargeReview() {
  const session = connect([createTestPatchFile("alpha", 3)]);
  const { bootstrap, producer, socket, state } = session;

  /** Send the registration a client falls back to when the whole one passes a bound. */
  function registerWithoutCatalog() {
    const publication = producer.getPublication();
    const snapshot = createInitialSessionSnapshot(bootstrap, publication);
    const whole = createSessionRegistration(bootstrap, publication, "/repo", SESSION.sessionId);
    const fitted = fitSessionRegistration(whole, snapshot, {
      ...HUNK_SESSION_REGISTRATION_LIMITS,
      maxRetainedBytes: measureRetainedSessionBytes(whole, snapshot) - 1,
    });
    return state.registerSession(
      socket,
      JSON.parse(JSON.stringify(fitted)),
      JSON.parse(JSON.stringify(snapshot)),
    );
  }

  return { ...session, registerWithoutCatalog };
}

/** How many resource reads the broker issued for one resource id. */
function readsFor(sent: HunkSessionServerMessage[], resourceId: string) {
  return sent.filter(
    (message) =>
      message.command === "read_review_resource" && message.input.request.resourceId === resourceId,
  ).length;
}

describe("brokered review resources", () => {
  // Intent: `hunk session review --include-patch` produces exactly the patch text the
  // producer published, now that the registration no longer carries it.
  test("reconstructs patch text byte for byte from published resources", async () => {
    const files = [createTestPatchFile("alpha", 4), createTestPatchFile("beta", 3)];
    const { state, register, producer } = connect(files);
    register();

    const review = await state.getSessionReviewWithResources(SESSION, { includePatch: true });

    expect(review.files.map((file) => file.patch)).toEqual(
      producer.getPublication().document.files.map((file) => file.patch),
    );
    expect(review.selectedFile?.patch).toBe(producer.getPublication().document.files[0]!.patch);
  });

  test("omits patch text entirely when it was not asked for", async () => {
    const { state, register, sent } = connect([createTestPatchFile("alpha", 3)]);
    register();

    const review = await state.getSessionReviewWithResources(SESSION, {});

    expect(review.files.every((file) => file.patch === undefined)).toBe(true);
    expect(sent).toHaveLength(0);
  });

  // Intent: C2 — a resource larger than one chunk is read as a sequence and verified once.
  test("reads a multi-chunk resource in bounded windows", async () => {
    const files = [createTestPatchFile("alpha", 8_000)];
    const { state, register, producer, sent } = connect(files);
    register();
    const publication = producer.getPublication();
    const patch = publication.document.files[0]!.patch;
    expect(patch.length).toBeGreaterThan(REVIEW_RESOURCE_CHUNK_BYTES);

    const review = await state.getSessionReviewWithResources(SESSION, { includePatch: true });

    expect(review.files[0]!.patch).toBe(patch);
    const resourceId = reviewResourceId({
      kind: "patch",
      fileKey: publication.document.files[0]!.key,
    });
    expect(readsFor(sent, resourceId)).toBeGreaterThan(1);
    for (const message of sent) {
      if (message.command === "read_review_resource") {
        expect(message.input.request.length).toBeLessThanOrEqual(REVIEW_RESOURCE_CHUNK_BYTES);
      }
    }
  });

  // Intent: many files load in parallel under one limit, and the same resource asked for
  // twice at once costs one assembly.
  test("loads many patches in parallel and collapses concurrent reads of one resource", async () => {
    const files = Array.from({ length: 12 }, (_unused, index) =>
      createTestPatchFile(`file${index}`, 3),
    );
    const { state, register, producer, sent } = connect(files);
    register();
    const publication = producer.getPublication();
    const firstResource = reviewResourceId({
      kind: "patch",
      fileKey: publication.document.files[0]!.key,
    });

    const [left, right] = await Promise.all([
      state.getSessionReviewWithResources(SESSION, { includePatch: true }),
      state.getSessionReviewWithResources(SESSION, { includePatch: true }),
    ]);

    expect(left.files.map((file) => file.patch)).toEqual(right.files.map((file) => file.patch));
    // One read per resource, however many callers wanted it at the same moment.
    expect(readsFor(sent, firstResource)).toBe(1);
    expect(state.getReviewResourceUsage().reservedBytes).toBe(0);
  });

  test("serves a second request from the cache without reading again", async () => {
    const { state, register, sent } = connect([createTestPatchFile("alpha", 3)]);
    register();

    await state.getSessionReviewWithResources(SESSION, { includePatch: true });
    const afterFirst = sent.length;
    await state.getSessionReviewWithResources(SESSION, { includePatch: true });

    expect(sent).toHaveLength(afterFirst);
    expect(state.getReviewResourceUsage().entryCount).toBe(1);
  });

  // Intent: C1 — the mirror follows the generation, and everything derived from the old
  // one is dropped rather than served as if it were current.
  test("retires a generation's cached bytes when the session publishes the next one", async () => {
    const files = [createTestPatchFile("alpha", 3)];
    const { state, register, producer, bootstrap } = connect(files);
    const registration = register();
    await state.getSessionReviewWithResources(SESSION, { includePatch: true });
    const first = state.getReviewPublication(SESSION.sessionId)!;
    expect(state.getReviewResourceUsage().entryCount).toBe(1);

    producer.publish({ files, sourceLabel: bootstrap.changeset.sourceLabel });
    register(registration);

    const second = state.getReviewPublication(SESSION.sessionId)!;
    expect(second.address.generation).not.toBe(first.address.generation);
    expect(state.getReviewResourceUsage().entryCount).toBe(0);
    await expect(
      state.loadReviewResource(
        SESSION.sessionId,
        first.address.generation,
        first.catalog.resources[0]!.id,
      ),
    ).rejects.toBeInstanceOf(ReviewGenerationRetiredError);
  });

  test("refuses a resource that is not part of the mirrored generation", async () => {
    const { state, register } = connect([createTestPatchFile("alpha", 3)]);
    register();
    const generation = state.getReviewPublication(SESSION.sessionId)!.address.generation;

    await expect(
      state.loadReviewResource(SESSION.sessionId, generation, "resource:patch:file:deadbeef"),
    ).rejects.toThrow("is not part of generation");
  });

  // Intent: the daemon's own budget is what bounds it, not the caller's patience.
  test("refuses to start a load the daemon has no in-flight budget for", async () => {
    const { state, register } = connect(
      [createTestPatchFile("alpha", 3)],
      new ReviewResourceCache({ inFlightResources: 0 }),
    );
    register();

    await expect(
      state.getSessionReviewWithResources(SESSION, { includePatch: true }),
    ).rejects.toThrow("already assembling");
  });

  // A page issues more reads than one session's share at once (its file loads, then image
  // previews); an occupied budget queues them instead of refusing them with a 502.
  test("waits for an occupied in-flight slot instead of refusing the read", async () => {
    const files = [
      createTestPatchFile("alpha", 3),
      createTestPatchFile("beta", 3),
      createTestPatchFile("gamma", 3),
    ];
    const { state, register, producer } = connect(
      files,
      new ReviewResourceCache({ inFlightResources: 1, sessionInFlightResources: 1 }),
    );
    register();
    const publication = producer.getPublication();

    const loads = publication.document.files.map((file) =>
      state.loadReviewResource(
        SESSION.sessionId,
        publication.generation,
        reviewResourceId({ kind: "patch", fileKey: file.key }),
      ),
    );

    const results = await Promise.all(loads);
    expect(results.map((bytes) => bytes.byteLength > 0)).toEqual([true, true, true]);
  });

  // A page aborts its reads on reload: a read abandoned while it waits for a slot leaves the
  // queue and never asks the session for a byte, while a read another caller still wants goes on.
  test("drops a waiting read every caller abandoned and keeps one somebody still wants", async () => {
    const files = [createTestPatchFile("alpha", 3), createTestPatchFile("beta", 3)];
    const cache = new ReviewResourceCache({ inFlightResources: 1, sessionInFlightResources: 1 });
    const { state, register, producer, sent } = connect(files, cache);
    register();
    const publication = producer.getPublication();
    const [alpha, beta] = publication.document.files.map((file) =>
      reviewResourceId({ kind: "patch", fileKey: file.key }),
    );
    const held = cache.reserve(
      { sessionId: "other", generation: "generation:x:0", resourceId: "resource:held" },
      1,
    );

    const gone = new AbortController();
    const abandoned = state.loadReviewResource(SESSION.sessionId, publication.generation, alpha!, {
      signal: gone.signal,
    });
    const stays = new AbortController();
    const shared = [
      state.loadReviewResource(SESSION.sessionId, publication.generation, beta!, {
        signal: stays.signal,
      }),
      state.loadReviewResource(SESSION.sessionId, publication.generation, beta!, {
        signal: gone.signal,
      }),
    ];
    const outcomes = Promise.all([abandoned, shared[1]!].map((load) => load.catch((e) => e)));
    gone.abort();
    for (const outcome of await outcomes) expect(String(outcome)).toContain("abandoned");

    cache.release(held);
    expect((await shared[0]!).byteLength).toBeGreaterThan(0);
    expect(readsFor(sent, alpha!)).toBe(0);
    expect(readsFor(sent, beta!)).toBeGreaterThan(0);
    expect(cache.getWaiterCount()).toBe(0);
  });

  // Intent: a read whose caller already left starts no assembly: no reservation, no chunk
  // read, and no shared load a later caller would join.
  test("starts nothing for a read whose signal is already aborted", async () => {
    const { state, register, producer, sent } = connect([createTestPatchFile("alpha", 3)]);
    register();
    const publication = producer.getPublication();
    const resourceId = reviewResourceId({
      kind: "patch",
      fileKey: publication.document.files[0]!.key,
    });
    const gone = new AbortController();
    gone.abort();

    const outcome = await state
      .loadReviewResource(SESSION.sessionId, publication.generation, resourceId, {
        signal: gone.signal,
      })
      .catch((error: unknown) => error);
    await Bun.sleep(20);

    expect(String(outcome)).toContain("abandoned");
    expect(readsFor(sent, resourceId)).toBe(0);
    expect(state.getReviewResourceUsage().reservedBytes).toBe(0);
    const bytes = await state.loadReviewResource(
      SESSION.sessionId,
      publication.generation,
      resourceId,
    );
    expect(bytes.byteLength).toBeGreaterThan(0);
  });

  // Intent: a session that publishes no review is mirrored as nothing, and its embedded
  // patch text — the shape an older build still sends — is served unchanged.
  test("serves a pre-mirror session's embedded patch text unchanged", async () => {
    const files = [createTestPatchFile("alpha", 3)];
    const { state, socket, producer, bootstrap, sent } = connect(files);
    const publication = producer.getPublication();
    const legacy = {
      ...createSessionRegistration(bootstrap, publication),
      sessionId: SESSION.sessionId,
    };
    // Exactly what a build from before this phase sent: patch text inline, no catalog.
    const legacyInfo = {
      ...legacy.info,
      reviewCatalog: undefined,
      files: legacy.info.files.map((file, index) => ({
        ...file,
        patch: publication.document.files[index]!.patch,
      })),
    };
    const snapshot = createInitialSessionSnapshot(bootstrap, publication);
    state.registerSession(
      socket,
      JSON.parse(JSON.stringify({ ...legacy, info: legacyInfo })),
      JSON.parse(
        JSON.stringify({ ...snapshot, state: { ...snapshot.state, reviewPublication: undefined } }),
      ),
    );

    const review = await state.getSessionReviewWithResources(SESSION, { includePatch: true });

    expect(state.getReviewPublication(SESSION.sessionId)).toBeUndefined();
    expect(review.files[0]!.patch).toBe(publication.document.files[0]!.patch);
    expect(sent).toHaveLength(0);
  });
});

describe("brokered review actions", () => {
  // Intent: the daemon forwards an action and the producer plans it through the shared
  // intent path; the daemon itself decides nothing semantic.
  test("forwards one action to the producer and reports the position it reached", async () => {
    const { state, register, producer } = connect([createTestPatchFile("alpha", 3)]);
    register();
    const generation = state.getReviewPublication(SESSION.sessionId)!.address.generation;

    const result = await state.applyReviewAction(SESSION.sessionId, generation, {
      type: "filter/set",
      filter: "alpha",
    });

    expect(result).toMatchObject({ ok: true, generation });
    expect(producer.getReviewState()?.filter).toBe("alpha");
  });

  test("refuses to forward an action addressed to a retired generation", async () => {
    const { state, register } = connect([createTestPatchFile("alpha", 3)]);
    register();

    await expect(
      state.applyReviewAction(SESSION.sessionId, "generation:integration:9", {
        type: "filter/set",
        filter: "alpha",
      }),
    ).rejects.toBeInstanceOf(ReviewGenerationRetiredError);
  });
});

describe("brokered resources of a large review", () => {
  // Intent: a review too large to register with its catalog still registers; asking for the
  // patches it could not offer is refused by name instead of exported with patches missing.
  test("refuses patch text for a session registered without a catalog", async () => {
    const { state, registerWithoutCatalog } = connectLargeReview();

    expect(registerWithoutCatalog()).toBe("registered");
    expect(state.listSessions()).toHaveLength(1);
    expect((await state.getSessionReviewWithResources(SESSION, {})).files).toHaveLength(1);
    await expect(
      state.getSessionReviewWithResources(SESSION, { includePatch: true }),
    ).rejects.toThrow(REVIEW_PATCHES_TOO_LARGE_MESSAGE);
  });

  // Intent: the mirror's copy of a catalog is not charged to the session, so it must go when the
  // session drops the catalog to stay inside its budget.
  test("retires the mirrored publication when a session re-registers without its catalog", () => {
    const { state, register, registerWithoutCatalog } = connectLargeReview();
    const events: ReviewPublicationEvent[] = [];
    register();
    expect(state.getReviewPublication(SESSION.sessionId)).toBeDefined();
    state.subscribeReviewPublications((event) => events.push(event));

    registerWithoutCatalog();
    expect(state.getReviewPublication(SESSION.sessionId)).toBeUndefined();
    expect(events).toEqual([{ kind: "retired", sessionId: SESSION.sessionId }]);

    register();
    expect(state.getReviewPublication(SESSION.sessionId)).toBeDefined();
  });

  // Intent: patches that cannot fit one response stop the export early, not after the daemon has
  // assembled the whole review.
  test("stops reading patches once they exceed one response", async () => {
    const line = `+${"x".repeat(1_000_000)}\n`;
    const files = Array.from({ length: 24 }, (_unused, index) => ({
      ...createTestPatchFile(`file${index}`, 1),
      patch: `@@ -0,0 +1 @@\n${line}`,
    }));
    const { state, register, sent, producer } = connect(files);
    register();

    await expect(
      state.getSessionReviewWithResources(SESSION, { includePatch: true }),
    ).rejects.toThrow(REVIEW_PATCHES_TOO_LARGE_MESSAGE);
    const read = producer
      .getPublication()
      .document.files.filter(
        (file) => readsFor(sent, reviewResourceId({ kind: "patch", fileKey: file.key })) > 0,
      );
    expect(read.length).toBeLessThan(files.length);
  });

  // Intent: the refusal has to cover the rest of the response, or a review whose patches alone
  // just fit would fail later without an explanation.
  test("counts the rest of the response against the patches", async () => {
    const fileCount = 15;
    // The selected file is sent twice, so sixteen copies come to just under the whole limit.
    const patchBytes = DEFAULT_SESSION_BROKER_LIMITS.maxHttpResponseBytes / (fileCount + 1) - 16;
    const emptyPatch = "@@ -0,0 +1 @@\n+\n";
    const text = "x".repeat(patchBytes - JSON.stringify(emptyPatch).length);
    const files = Array.from({ length: fileCount }, (_unused, index) => ({
      ...createTestPatchFile(`file${index}`, 1),
      patch: `@@ -0,0 +1 @@\n+${text}\n`,
    }));
    const { state, register } = connect(files);
    register();

    await expect(
      state.getSessionReviewWithResources(SESSION, { includePatch: true }),
    ).rejects.toThrow(REVIEW_PATCHES_TOO_LARGE_MESSAGE);
  });
});

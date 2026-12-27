/**
 * Event streams and requests waiting on a session outlive the listener's idle timeout.
 *
 * A stream is quiet between publications, and Bun closes a connection idle for longer than
 * `idleTimeout` (10 s by default), which is shorter than the 15 s heartbeat. The listener here
 * uses a 1 s idle timeout (enforced by Bun at about 4 s) and a heartbeat far beyond it, so the only
 * thing keeping the stream open is the surface's `setIdleTimeout` seam, which the daemon backs with
 * `server.timeout`. A refresh, a state read, and a resource read send no body, so Bun counts one
 * waiting for its answer as idle too.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { reviewProcessCapability } from "../../app/review/capability";
import {
  connectReviewSession,
  createTestPatchFile,
} from "../../../../../test/helpers/review-session-harness";
import {
  HUNK_REVIEW_CAPABILITY_HEADER,
  reviewHttpPath,
  type ReviewHttpRoute,
} from "../reviewHttpProtocol";
import { BrowserReviewServer } from "./browserReviewServer";

const SESSION_ID = "session-idle-1";
const running: Array<{ review: BrowserReviewServer; server: { stop: (force?: boolean) => void } }> =
  [];

afterEach(() => {
  for (const entry of running.splice(0)) {
    entry.review.close();
    entry.server.stop(true);
  }
});

/**
 * Serve one session on a listener with a 1 s idle timeout, optionally letting the surface change
 * it. The session takes `answerDelayMs` to answer a refresh or a read.
 */
function serveWithShortIdleTimeout(adjustable: boolean, answerDelayMs = 0) {
  const harness = connectReviewSession([createTestPatchFile("alpha", 2)], {
    sessionId: SESSION_ID,
    refreshReview: async () => {
      await Bun.sleep(answerDelayMs);
      const { generation, stateRevision } = harness.producer.getPublicationAddress();
      return { ok: true, generation, stateRevision };
    },
  });
  harness.register();
  const { state } = harness;
  const loadState = state.loadReviewSharedState.bind(state);
  state.loadReviewSharedState = async (...args) => {
    await Bun.sleep(answerDelayMs);
    return loadState(...args);
  };
  const loadResource = state.loadReviewResource.bind(state);
  state.loadReviewResource = async (...args) => {
    await Bun.sleep(answerDelayMs);
    return loadResource(...args);
  };
  let listener: ReturnType<typeof Bun.serve> | undefined;
  const review = new BrowserReviewServer(harness.state, {
    heartbeatMs: 60_000,
    ...(adjustable
      ? { setIdleTimeout: (request, seconds) => listener?.timeout(request, seconds) }
      : {}),
  });
  listener = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    idleTimeout: 1,
    fetch: async (request) => (await review.handle(request)) ?? new Response(null, { status: 404 }),
  });
  running.push({ review, server: listener });
  const origin = `http://127.0.0.1:${listener.port}`;
  return { origin, publication: state.getReviewPublication(SESSION_ID)! };
}

/** Send one request that waits on the session, and report whether any answer arrived. */
async function isAnswered(origin: string, route: ReviewHttpRoute) {
  return fetch(`${origin}${reviewHttpPath(route)}`, {
    method: route.kind === "refresh" ? "POST" : "GET",
    headers: { [HUNK_REVIEW_CAPABILITY_HEADER]: reviewProcessCapability().token },
  }).then(
    () => true,
    () => false,
  );
}

/** Open the event stream, consume its opening publication, and report whether it outlives `ms`. */
async function streamSurvives(origin: string, ms: number) {
  const response = await fetch(
    `${origin}${reviewHttpPath({ kind: "events", sessionId: SESSION_ID })}`,
    {
      headers: { [HUNK_REVIEW_CAPABILITY_HEADER]: reviewProcessCapability().token },
    },
  );
  expect(response.status).toBe(200);
  const reader = response.body!.getReader();
  const opening = await reader.read();
  expect(opening.done).toBe(false);
  const outcome = await Promise.race([
    reader.read().then(
      (chunk) => (chunk.done ? "closed" : "data"),
      () => "closed",
    ),
    Bun.sleep(ms).then(() => "open" as const),
  ]);
  await reader.cancel().catch(() => undefined);
  return outcome;
}

describe("browser review surface: event stream liveness", () => {
  test("an idle event stream stays open past the listener's idle timeout", async () => {
    // Bun enforces a 1 s idle timeout at roughly 4 s, so both streams wait 5 s, side by side:
    // the unexempted one guards the test itself by proving the timeout really cuts a stream.
    const [exempt, unexempt] = await Promise.all([
      streamSurvives(serveWithShortIdleTimeout(true).origin, 5_000),
      streamSurvives(serveWithShortIdleTimeout(false).origin, 5_000),
    ]);
    expect(unexempt).toBe("closed");
    expect(exempt).toBe("open");
  }, 15_000);
});

describe("browser review surface: requests that wait on the session", () => {
  test("a slow refresh or read is answered past the listener's idle timeout", async () => {
    const answers = async (adjustable: boolean) => {
      const { origin, publication } = serveWithShortIdleTimeout(adjustable, 5_000);
      const resource = publication.catalog.resources[0]!;
      return Promise.all([
        isAnswered(origin, { kind: "refresh", sessionId: SESSION_ID }),
        isAnswered(origin, { kind: "state", sessionId: SESSION_ID }),
        isAnswered(origin, {
          kind: "resource",
          sessionId: SESSION_ID,
          generation: publication.address.generation,
          resourceId: resource.id,
        }),
      ]);
    };
    // The unadjusted listener guards the test itself by proving the timeout really cuts these.
    const [adjusted, unadjusted] = await Promise.all([answers(true), answers(false)]);
    expect(unadjusted).toEqual([false, false, false]);
    expect(adjusted).toEqual([true, true, true]);
  }, 15_000);
});

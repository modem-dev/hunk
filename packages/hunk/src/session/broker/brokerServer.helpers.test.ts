import { describe, expect, test } from "bun:test";
import { createTestListedSession } from "../../../../../test/helpers/session-daemon-fixtures";
import type { HunkSessionBrokerState } from "./state";
import type { SessionDaemonRequest } from "../protocol";
import {
  formatDaemonServeError,
  handleSessionApiRequest,
  isAllowedHostPort,
  parseHostAndPort,
  validateHostHeader,
  validateOriginHeader,
} from "./brokerServer";

const PORT = 7000;

/** Build a POST session-API request with a JSON body for the given daemon action. */
function apiRequest(body: SessionDaemonRequest) {
  return new Request(`http://127.0.0.1:${PORT}/session-api`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

describe("formatDaemonServeError", () => {
  test("maps address-in-use failures to a port-conflict hint", () => {
    const err = formatDaemonServeError(new Error("listen EADDRINUSE"), "127.0.0.1", PORT);
    expect(err.message).toContain("already in use");
    expect(err.message).toContain(`127.0.0.1:${PORT}`);
  });

  test("falls back to a generic start failure for other errors", () => {
    const err = formatDaemonServeError(new Error("boom"), "127.0.0.1", PORT);
    expect(err.message).toContain("Failed to start the session broker daemon");
    expect(err.message).toContain("boom");
  });

  test("stringifies non-Error throwables", () => {
    const err = formatDaemonServeError("plain string", "127.0.0.1", PORT);
    expect(err.message).toContain("plain string");
  });
});

describe("parseHostAndPort", () => {
  test("returns null for empty input", () => {
    expect(parseHostAndPort("   ")).toBeNull();
  });

  test("parses a bare host with no port", () => {
    expect(parseHostAndPort("127.0.0.1")).toEqual({ host: "127.0.0.1", port: undefined });
  });

  test("parses host:port", () => {
    expect(parseHostAndPort("127.0.0.1:7000")).toEqual({ host: "127.0.0.1", port: 7000 });
  });

  test("rejects host:port with a non-numeric port", () => {
    expect(parseHostAndPort("127.0.0.1:abc")).toBeNull();
  });

  test("parses a bracketed IPv6 literal with a port", () => {
    expect(parseHostAndPort("[::1]:7000")).toEqual({ host: "::1", port: 7000 });
  });

  test("parses a bracketed IPv6 literal without a port", () => {
    expect(parseHostAndPort("[::1]")).toEqual({ host: "::1", port: undefined });
  });

  test("rejects an unterminated bracket", () => {
    expect(parseHostAndPort("[::1")).toBeNull();
  });

  test("rejects bracketed host with trailing junk that is not a port", () => {
    expect(parseHostAndPort("[::1]x")).toBeNull();
  });

  test("rejects a bracketed host with a zero port", () => {
    expect(parseHostAndPort("[::1]:0")).toBeNull();
  });

  test("rejects ambiguous unbracketed IPv6 authorities", () => {
    expect(parseHostAndPort("::1")).toBeNull();
  });
});

describe("isAllowedHostPort", () => {
  test("accepts a loopback host on the expected port", () => {
    expect(isAllowedHostPort({ host: "127.0.0.1", port: PORT }, PORT, { allowRemote: false })).toBe(
      true,
    );
  });

  test("defaults a missing port to 80 and rejects it against a non-80 broker", () => {
    expect(isAllowedHostPort({ host: "127.0.0.1" }, PORT, { allowRemote: false })).toBe(false);
  });

  test("rejects a non-loopback host unless remote is allowed", () => {
    expect(isAllowedHostPort({ host: "10.0.0.5", port: PORT }, PORT, { allowRemote: false })).toBe(
      false,
    );
    expect(isAllowedHostPort({ host: "10.0.0.5", port: PORT }, PORT, { allowRemote: true })).toBe(
      true,
    );
  });
});

describe("validateHostHeader", () => {
  test("rejects a request with no Host header", () => {
    const result = validateHostHeader(new Request(`http://127.0.0.1:${PORT}/`), PORT, false);
    expect(result?.status).toBe(400);
  });

  test("rejects a Host that names a disallowed endpoint", () => {
    const request = new Request(`http://127.0.0.1:${PORT}/`, {
      headers: { host: "evil.com:7000" },
    });
    expect(validateHostHeader(request, PORT, false)?.status).toBe(403);
  });

  test("accepts a loopback Host on the expected port", () => {
    const request = new Request(`http://127.0.0.1:${PORT}/`, {
      headers: { host: `127.0.0.1:${PORT}` },
    });
    expect(validateHostHeader(request, PORT, false)).toBeNull();
  });
});

describe("validateOriginHeader", () => {
  test("allows requests with no Origin header", () => {
    expect(validateOriginHeader(new Request(`http://127.0.0.1:${PORT}/`), PORT, false)).toBeNull();
  });

  test("rejects a malformed Origin value", () => {
    const request = new Request(`http://127.0.0.1:${PORT}/`, { headers: { origin: "not a url" } });
    expect(validateOriginHeader(request, PORT, false)?.status).toBe(403);
  });

  test("rejects a non-http(s) Origin scheme", () => {
    const request = new Request(`http://127.0.0.1:${PORT}/`, {
      headers: { origin: "file://localhost" },
    });
    expect(validateOriginHeader(request, PORT, false)?.status).toBe(403);
  });

  test("rejects a cross-origin browser request", () => {
    const request = new Request(`http://127.0.0.1:${PORT}/`, {
      headers: { origin: "http://evil.com" },
    });
    expect(validateOriginHeader(request, PORT, false)?.status).toBe(403);
  });

  test("accepts a loopback Origin on the expected port", () => {
    const request = new Request(`http://127.0.0.1:${PORT}/`, {
      headers: { origin: `http://127.0.0.1:${PORT}` },
    });
    expect(validateOriginHeader(request, PORT, false)).toBeNull();
  });
});

describe("handleSessionApiRequest", () => {
  /** Build a fake broker state recording dispatched commands and returning canned results. */
  function createFakeState(overrides: Partial<Record<string, unknown>> = {}) {
    const calls: Array<{ method: string; args: unknown[] }> = [];
    const record =
      (method: string, result: unknown) =>
      (...args: unknown[]) => {
        calls.push({ method, args });
        return result;
      };
    const state = {
      listSessions: record("listSessions", [createTestListedSession({ sessionId: "s-1" })]),
      listRefusedSessions: record("listRefusedSessions", []),
      getSession: record("getSession", createTestListedSession({ sessionId: "s-1" })),
      getSelectedContext: record("getSelectedContext", { sessionId: "s-1" }),
      getSessionReviewWithResources: record("getSessionReviewWithResources", {
        title: "review",
      }),
      listComments: record("listComments", []),
      dispatchCommand: record("dispatchCommand", { ok: true }),
      ...overrides,
    } as unknown as HunkSessionBrokerState;
    return { state, calls };
  }

  test("rejects non-POST methods", async () => {
    const { state } = createFakeState();
    const response = await handleSessionApiRequest(
      state,
      new Request(`http://127.0.0.1:${PORT}/session-api`, { method: "GET" }),
    );
    expect(response.status).toBe(405);
  });

  test("requires a JSON content type", async () => {
    const { state } = createFakeState();
    const response = await handleSessionApiRequest(
      state,
      new Request(`http://127.0.0.1:${PORT}/session-api`, { method: "POST", body: "{}" }),
    );
    expect(response.status).toBe(415);
  });

  test("returns 400 for an unparseable JSON body", async () => {
    const { state } = createFakeState();
    const response = await handleSessionApiRequest(
      state,
      new Request(`http://127.0.0.1:${PORT}/session-api`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{ not json",
      }),
    );
    expect(response.status).toBe(400);
  });

  test("rejects malformed nested HTTP daemon request bodies before state dispatch", async () => {
    const { state, calls } = createFakeState();
    const malformed = [
      { action: "get", selector: { sessionId: "s-1", extra: true } },
      {
        action: "reload",
        selector: { sessionId: "s-1" },
        nextInput: { kind: "vcs", staged: false, options: { tabWidth: 0 } },
      },
      {
        action: "comment-apply",
        selector: { sessionId: "s-1" },
        comments: [{ filePath: "a.ts", summary: "note", hunkNumber: 0 }],
        revealMode: "first",
      },
    ];

    for (const body of malformed) {
      const response = await handleSessionApiRequest(
        state,
        new Request(`http://127.0.0.1:${PORT}/session-api`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        }),
      );
      expect(response.status).toBe(400);
    }
    expect(calls).toEqual([]);
  });

  test("routes list/get/context/review to the matching state methods", async () => {
    const { state, calls } = createFakeState();
    for (const action of ["list", "get", "context", "review"] as const) {
      const body = action === "list" ? { action } : { action, selector: { sessionId: "s-1" } };
      const response = await handleSessionApiRequest(
        state,
        apiRequest(body as SessionDaemonRequest),
      );
      expect(response.status).toBe(200);
    }
    expect(calls.map((c) => c.method)).toEqual([
      "listRefusedSessions",
      "listSessions",
      "getSession",
      "getSelectedContext",
      "getSessionReviewWithResources",
    ]);
  });

  test("rejects a navigate request missing both hunk and line targets", async () => {
    const { state } = createFakeState();
    const response = await handleSessionApiRequest(
      state,
      apiRequest({ action: "navigate", selector: { sessionId: "s-1" } } as SessionDaemonRequest),
    );
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: expect.stringContaining("navigate") });
  });

  test("dispatches a navigate command when a hunk number is supplied", async () => {
    const { state, calls } = createFakeState();
    const response = await handleSessionApiRequest(
      state,
      apiRequest({
        action: "navigate",
        selector: { sessionId: "s-1" },
        filePath: "a.ts",
        hunkNumber: 2,
      } as SessionDaemonRequest),
    );
    expect(response.status).toBe(200);
    const dispatch = calls.find((c) => c.method === "dispatchCommand");
    expect(dispatch).toBeDefined();
    // hunkNumber is 1-based on the wire and converted to a 0-based hunkIndex.
    const dispatchInput = (dispatch!.args[0] as { input: { hunkIndex: number } }).input;
    expect(dispatchInput.hunkIndex).toBe(1);
  });

  test("prefers exact line coordinates over a co-supplied hunk number", async () => {
    const { state, calls } = createFakeState();
    const response = await handleSessionApiRequest(
      state,
      apiRequest({
        action: "navigate",
        selector: { sessionId: "s-1" },
        filePath: "src/example.ts",
        hunkNumber: 3,
        side: "new",
        line: 17,
      } as SessionDaemonRequest),
    );

    expect(response.status).toBe(200);
    const dispatch = calls.find((call) => call.method === "dispatchCommand");
    expect(dispatch).toBeDefined();
    expect((dispatch!.args[0] as { input: unknown }).input).toEqual({
      sessionId: "s-1",
      filePath: "src/example.ts",
      hunkIndex: undefined,
      side: "new",
      line: 17,
      commentDirection: undefined,
    });
  });

  test("resolves a comment id before dispatching a navigate command", async () => {
    const { state, calls } = createFakeState({
      listComments: () => [
        {
          commentId: "comment-1",
          filePath: "src/example.ts",
          hunkIndex: 2,
          side: "old",
          line: 17,
          summary: "Inspect this line",
          createdAt: "2026-08-25T00:00:00.000Z",
        },
      ],
    });
    const response = await handleSessionApiRequest(
      state,
      apiRequest({
        action: "navigate",
        selector: { sessionId: "s-1" },
        commentId: "comment-1",
      } as SessionDaemonRequest),
    );

    expect(response.status).toBe(200);
    const dispatch = calls.find((call) => call.method === "dispatchCommand");
    expect(dispatch).toBeDefined();
    expect((dispatch!.args[0] as { input: unknown }).input).toEqual({
      sessionId: "s-1",
      filePath: "src/example.ts",
      side: "old",
      line: 17,
    });
  });

  test("rejects navigation to an unknown comment id", async () => {
    const { state } = createFakeState();
    const response = await handleSessionApiRequest(
      state,
      apiRequest({
        action: "navigate",
        selector: { sessionId: "s-1" },
        commentId: "missing-comment",
      } as SessionDaemonRequest),
    );

    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({
      error: expect.stringContaining("missing-comment"),
    });
  });

  test("rejects a comment id combined with another navigation target", async () => {
    const { state } = createFakeState();
    const response = await handleSessionApiRequest(
      state,
      apiRequest({
        action: "navigate",
        selector: { sessionId: "s-1" },
        commentId: "comment-1",
        hunkNumber: 2,
      } as SessionDaemonRequest),
    );

    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({
      error: expect.stringContaining("cannot be combined"),
    });
  });

  test("rejects a comment direction combined with another navigation target", async () => {
    const { state } = createFakeState();
    const response = await handleSessionApiRequest(
      state,
      apiRequest({
        action: "navigate",
        selector: { sessionId: "s-1" },
        commentDirection: "next",
        filePath: "a.ts",
        hunkNumber: 2,
      } as SessionDaemonRequest),
    );

    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({
      error: expect.stringContaining("commentDirection cannot be combined"),
    });
  });

  test("rejects a hunk or line target without a file path", async () => {
    const { state } = createFakeState();
    for (const target of [{ hunkNumber: 2 }, { side: "new" as const, line: 12 }]) {
      const response = await handleSessionApiRequest(
        state,
        apiRequest({
          action: "navigate",
          selector: { sessionId: "s-1" },
          ...target,
        } as SessionDaemonRequest),
      );

      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({
        error: expect.stringContaining("requires filePath"),
      });
    }
  });

  test("prefers exact line coordinates when a hunk number is also supplied", async () => {
    const { state, calls } = createFakeState();
    const response = await handleSessionApiRequest(
      state,
      apiRequest({
        action: "navigate",
        selector: { sessionId: "s-1" },
        filePath: "a.ts",
        hunkNumber: 2,
        side: "new",
        line: 12,
      } as SessionDaemonRequest),
    );

    expect(response.status).toBe(200);
    const dispatch = calls.find((c) => c.method === "dispatchCommand");
    expect(dispatch).toBeDefined();
    expect((dispatch!.args[0] as { input: Record<string, unknown> }).input).toMatchObject({
      line: 12,
    });
  });

  test("dispatches reload, comment-add, comment-edit, comment-rm, and comment-clear commands", async () => {
    const { state, calls } = createFakeState();
    const requests: SessionDaemonRequest[] = [
      {
        action: "reload",
        selector: { sessionId: "s-1" },
        nextInput: { kind: "show", ref: "HEAD~1", options: {} },
      } as SessionDaemonRequest,
      {
        action: "comment-add",
        selector: { sessionId: "s-1" },
        filePath: "a.ts",
        side: "new",
        line: 1,
        summary: "note",
        reveal: false,
      } as SessionDaemonRequest,
      {
        action: "comment-edit",
        selector: { sessionId: "s-1" },
        commentId: "c-1",
        rationale: "",
      } as SessionDaemonRequest,
      {
        action: "comment-rm",
        selector: { sessionId: "s-1" },
        commentId: "c-1",
      } as SessionDaemonRequest,
      { action: "comment-clear", selector: { sessionId: "s-1" } } as SessionDaemonRequest,
    ];
    for (const body of requests) {
      const response = await handleSessionApiRequest(state, apiRequest(body));
      expect(response.status).toBe(200);
    }
    expect(calls.filter((c) => c.method === "dispatchCommand")).toHaveLength(5);
  });

  test("forwards reply targets through single and batched comment dispatch", async () => {
    const { state, calls } = createFakeState();
    const requests: SessionDaemonRequest[] = [
      {
        action: "comment-add",
        selector: { sessionId: "s-1" },
        replyTo: "user:parent",
        summary: "single reply",
        reveal: false,
      },
      {
        action: "comment-apply",
        selector: { sessionId: "s-1" },
        comments: [{ replyTo: "user:parent", summary: "batch reply" }],
        revealMode: "none",
      },
    ];

    for (const body of requests) {
      const response = await handleSessionApiRequest(state, apiRequest(body));
      expect(response.status).toBe(200);
    }

    const dispatched = calls
      .filter((call) => call.method === "dispatchCommand")
      .map((call) => call.args[0]);
    expect(dispatched).toMatchObject([
      {
        command: "comment",
        input: { replyTo: "user:parent", summary: "single reply" },
      },
      {
        command: "comment_batch",
        input: { comments: [{ replyTo: "user:parent", summary: "batch reply" }] },
      },
    ]);
  });

  test("serves the live comment-list path from state.listComments", async () => {
    const { state, calls } = createFakeState();
    const response = await handleSessionApiRequest(
      state,
      apiRequest({
        action: "comment-list",
        selector: { sessionId: "s-1" },
      } as SessionDaemonRequest),
    );
    expect(response.status).toBe(200);
    expect(calls.some((c) => c.method === "listComments")).toBe(true);
  });

  test("serves the review-note comment-list path from the session snapshot", async () => {
    const { state } = createFakeState();
    const response = await handleSessionApiRequest(
      state,
      apiRequest({
        action: "comment-list",
        selector: { sessionId: "s-1" },
        type: "all",
      } as SessionDaemonRequest),
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toHaveProperty("comments");
  });

  test("filters the comment-list to one author with --author", async () => {
    const comments = [
      { commentId: "c1", author: "pi" },
      { commentId: "c2", author: "claude" },
      { commentId: "c3" },
    ];
    const { state } = createFakeState({ listComments: () => comments });
    const response = await handleSessionApiRequest(
      state,
      apiRequest({
        action: "comment-list",
        selector: { sessionId: "s-1" },
        author: "pi",
      } as SessionDaemonRequest),
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ comments: [{ commentId: "c1", author: "pi" }] });
  });

  test("filters the comment-list to author-less comments with --no-author", async () => {
    const comments = [{ commentId: "c1", author: "pi" }, { commentId: "c2" }, { commentId: "c3" }];
    const { state } = createFakeState({ listComments: () => comments });
    const response = await handleSessionApiRequest(
      state,
      apiRequest({
        action: "comment-list",
        selector: { sessionId: "s-1" },
        noAuthor: true,
      } as SessionDaemonRequest),
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      comments: [{ commentId: "c2" }, { commentId: "c3" }],
    });
  });

  test("returns every comment when no author filter is set", async () => {
    const comments = [{ commentId: "c1", author: "pi" }, { commentId: "c2" }];
    const { state } = createFakeState({ listComments: () => comments });
    const response = await handleSessionApiRequest(
      state,
      apiRequest({
        action: "comment-list",
        selector: { sessionId: "s-1" },
      } as SessionDaemonRequest),
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ comments });
  });

  test("returns 400 when a dispatched command rejects", async () => {
    const { state } = createFakeState({
      dispatchCommand: () => {
        throw new Error("session timed out");
      },
    });
    const response = await handleSessionApiRequest(
      state,
      apiRequest({
        action: "comment-rm",
        selector: { sessionId: "s-1" },
        commentId: "c-1",
      } as SessionDaemonRequest),
    );
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: "session timed out" });
  });
});

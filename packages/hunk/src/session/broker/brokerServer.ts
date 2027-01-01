import {
  SESSION_BROKER_ADMIN_SCOPE_VERSION,
  SessionBrokerAuthenticator,
  SessionBrokerTargetResolutionError,
  createSessionBrokerDaemon,
  type SessionBrokerAuthenticatedControlFacts,
  type SessionBrokerController,
} from "@hunk/session-broker";
import {
  serveSessionBrokerDaemon as serveSessionBrokerDaemonWithBun,
  type RunningSessionBrokerDaemon as RunningBunSessionBrokerDaemon,
} from "@hunk/session-broker-bun";
import {
  LEGACY_MCP_PATH,
  SESSION_BROKER_SOCKET_PATH,
  allowsUnsafeRemoteSessionBroker,
  isLoopbackHost,
  resolveReviewFrameOrigins,
  resolveSessionBrokerConfig,
} from "./brokerConfig";
import { BrowserReviewServer } from "./browserReviewServer";
import { ReviewPageServer } from "./reviewPageServer";
import type { ReviewPageAssets } from "./reviewPageAssets";
import { createHunkSessionBrokerState, type HunkSessionBrokerState } from "./state";
import type {
  AppliedCommentBatchResult,
  AppliedCommentResult,
  AppliedHighlightResult,
  ClearedCommentsResult,
  ClearedHighlightsResult,
  OpenedReviewResult,
  CommentBatchItemInput,
  CommentToolInput,
  HunkSessionCommandResult,
  HunkSessionServerMessage,
  NavigateToHunkToolInput,
  NavigatedSelectionResult,
  ReloadedSessionResult,
  EditedCommentResult,
  RemovedCommentResult,
} from "../types";
import {
  BrokerCapacityError,
  MAX_HTTP_BODY_BYTES,
  PayloadTooLargeError,
  readRequestBytesWithLimit,
} from "@hunk/session-broker-core";
import {
  LONGEST_SESSION_ACTION_HTTP_TIMEOUT_MS,
  SESSION_ACTION_DISPATCH_TIMEOUT_MS,
} from "../actionTimeouts";
import { listHunkSessionNotes } from "./projections";
import {
  HUNK_SESSION_API_PATH,
  HUNK_SESSION_API_VERSION,
  HUNK_SESSION_CAPABILITIES_PATH,
  HUNK_SESSION_DAEMON_VERSION,
  type SessionDaemonAction,
  type SessionDaemonCapabilities,
  type SessionDaemonRequest,
  type SessionDaemonResponse,
} from "../protocol";
import { MAX_HUNK_REVIEW_ENVELOPE_BYTES } from "../reviewProtocol";
import { parseSessionDaemonRequest } from "../protocolSchemas";
import { hunkSessionProtocolParsers } from "./protocolParsers";
import { loadOrCreateHunkSessionBrokerCredentials } from "./credentials";
import { HUNK_SESSION_BROKER_APP_ID, HUNK_SESSION_BROKER_APP_REVISION } from "./appContract";
import { resolveCliVersion } from "../../core/run/version";

const DEFAULT_STALE_SESSION_TTL_MS = 45_000;
const DEFAULT_STALE_SESSION_SWEEP_INTERVAL_MS = 15_000;
const DEFAULT_IDLE_TIMEOUT_MS = 60_000;

const SUPPORTED_SESSION_ACTIONS: SessionDaemonAction[] = [
  "list",
  "get",
  "context",
  "review",
  "navigate",
  "reload",
  "comment-add",
  "comment-apply",
  "comment-list",
  "comment-edit",
  "comment-rm",
  "comment-clear",
  "highlight-add",
  "highlight-clear",
  "open",
];

type DaemonCommentAddRequest = Extract<SessionDaemonRequest, { action: "comment-add" }>;
type DaemonCommentApplyItem = Extract<
  SessionDaemonRequest,
  { action: "comment-apply" }
>["comments"][number];

/** Lower one validated daemon comment request to the mutually exclusive session target type. */
function toCommentToolInput(input: DaemonCommentAddRequest): CommentToolInput {
  const body = {
    ...input.selector,
    summary: input.summary,
    rationale: input.rationale,
    markup: input.markup,
    author: input.author,
    reveal: input.reveal,
  };
  if (input.replyTo !== undefined) {
    return { ...body, replyTo: input.replyTo };
  }
  if (input.filePath !== undefined && input.side !== undefined && input.line !== undefined) {
    return { ...body, filePath: input.filePath, side: input.side, line: input.line };
  }
  throw new Error("Validated root comment is missing its line target.");
}

/** Lower one validated batch entry while preserving hunk-first root target behavior. */
function toCommentBatchItem(input: DaemonCommentApplyItem): CommentBatchItemInput {
  const body = {
    summary: input.summary,
    rationale: input.rationale,
    markup: input.markup,
    author: input.author,
  };
  if (input.replyTo !== undefined) {
    return { ...body, replyTo: input.replyTo };
  }
  if (input.filePath !== undefined && input.hunkNumber !== undefined) {
    return {
      ...body,
      filePath: input.filePath,
      hunkIndex: input.hunkNumber - 1,
      side: input.side,
      line: input.line,
    };
  }
  if (input.filePath !== undefined && input.side !== undefined && input.line !== undefined) {
    return { ...body, filePath: input.filePath, side: input.side, line: input.line };
  }
  throw new Error("Validated root comment is missing its hunk or line target.");
}

export interface ServeSessionBrokerDaemonOptions {
  idleTimeoutMs?: number;
  staleSessionTtlMs?: number;
  staleSessionSweepIntervalMs?: number;
  /** Load the browser review page build; defaults to the build this distribution carries. */
  loadReviewPageAssets?: () => Promise<ReviewPageAssets | undefined>;
}

export type RunningSessionBrokerDaemon = RunningBunSessionBrokerDaemon;

/**
 * Exported for unit testing.
 *
 * The helpers below (request validation, Host/Origin parsing, and the session API dispatcher)
 * carry the broker's DNS-rebinding defenses and action routing. They are pure functions over a
 * `Request`/state pair, so they are tested directly rather than only through a live HTTP server.
 */
export function formatDaemonServeError(error: unknown, host: string, port: number) {
  const message = error instanceof Error ? error.message : String(error);
  const normalized = message.toLowerCase();
  if (
    normalized.includes("eaddrinuse") ||
    normalized.includes("address already in use") ||
    normalized.includes(`is port ${port} in use?`)
  ) {
    return new Error(
      `Session broker daemon could not bind ${host}:${port} because the port is already in use. ` +
        `Stop the conflicting process or set HUNK_MCP_PORT to a different loopback port.`,
    );
  }

  return new Error(`Failed to start the session broker daemon on ${host}:${port}: ${message}`);
}

function sessionCapabilities(): SessionDaemonCapabilities {
  return {
    version: HUNK_SESSION_API_VERSION,
    daemonVersion: HUNK_SESSION_DAEMON_VERSION,
    actions: SUPPORTED_SESSION_ACTIONS,
  };
}

function jsonError(message: string, status = 400) {
  return Response.json({ error: message }, { status });
}

/** Return whether one request body was explicitly sent as JSON. */
function hasJsonContentType(request: Request) {
  const contentType = request.headers.get("content-type");
  return contentType?.split(";", 1)[0]?.trim().toLowerCase() === "application/json";
}

/** Parse a Host-style value into hostname and optional port pieces. */
export function parseHostAndPort(value: string) {
  const trimmed = value.trim();
  if (!trimmed || trimmed.includes(",")) {
    return null;
  }

  if (trimmed.startsWith("[")) {
    const closeBracketIndex = trimmed.indexOf("]");
    if (closeBracketIndex < 0) {
      return null;
    }

    const host = trimmed.slice(1, closeBracketIndex);
    const rest = trimmed.slice(closeBracketIndex + 1);
    if (!rest) {
      return { host, port: undefined };
    }

    if (!rest.startsWith(":")) {
      return null;
    }

    const rawPort = rest.slice(1);
    if (!/^[0-9]+$/.test(rawPort)) return null;
    const port = Number(rawPort);
    return Number.isInteger(port) && port > 0 && port <= 65_535 ? { host, port } : null;
  }

  const colonCount = [...trimmed].filter((character) => character === ":").length;
  if (colonCount === 0) {
    return { host: trimmed, port: undefined };
  }

  if (colonCount === 1) {
    const [host, rawPort] = trimmed.split(":");
    if (!host || !/^[0-9]+$/.test(rawPort ?? "")) return null;
    const port = Number(rawPort);
    return Number.isInteger(port) && port > 0 && port <= 65_535 ? { host, port } : null;
  }

  // URL authorities require brackets around IPv6 literals; accepting another spelling would make
  // listener-derived authority comparison ambiguous.
  return null;
}

/** Return whether a parsed authority targets an accepted broker host and port. */
export function isAllowedHostPort(
  hostPort: { host: string; port?: number },
  expectedPort: number,
  options: { allowRemote: boolean },
) {
  const hostAllowed = options.allowRemote || isLoopbackHost(hostPort.host);
  const defaultHttpPort = 80;
  const port = hostPort.port ?? defaultHttpPort;
  return hostAllowed && port === expectedPort;
}

/** Block DNS-rebinding style requests whose Host does not name a permitted broker endpoint. */
export function validateHostHeader(request: Request, expectedPort: number, allowRemote: boolean) {
  const hostHeader = request.headers.get("host");
  if (!hostHeader) {
    return jsonError("Expected Host header for the local session broker.", 400);
  }

  const hostPort = parseHostAndPort(hostHeader);
  if (!hostPort || !isAllowedHostPort(hostPort, expectedPort, { allowRemote })) {
    return jsonError("Host header is not allowed for the local session broker.", 403);
  }

  return null;
}

/** Block browser-originated requests from non-local or wrong-port origins. */
export function validateOriginHeader(request: Request, expectedPort: number, allowRemote: boolean) {
  const origin = request.headers.get("origin");
  if (!origin) {
    return null;
  }
  if (origin === "null" || origin.includes(",")) {
    return jsonError("Origin is not allowed for the local session broker.", 403);
  }

  let url: URL;
  try {
    url = new URL(origin);
  } catch {
    return jsonError("Origin is not allowed for the local session broker.", 403);
  }

  if (
    (url.protocol !== "http:" && url.protocol !== "https:") ||
    url.username ||
    url.password ||
    url.pathname !== "/" ||
    url.search ||
    url.hash ||
    url.origin !== origin
  ) {
    return jsonError("Origin is not allowed for the local session broker.", 403);
  }

  const defaultPort = url.protocol === "http:" ? 80 : 443;
  const port = url.port ? Number.parseInt(url.port, 10) : defaultPort;
  if (!isAllowedHostPort({ host: url.hostname, port }, expectedPort, { allowRemote })) {
    return jsonError("Origin is not allowed for the local session broker.", 403);
  }

  return null;
}

function parseJsonRequestBytes(bytes: Uint8Array) {
  let raw: unknown;
  try {
    raw = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    throw new Error("Expected one JSON request body.");
  }

  return parseSessionDaemonRequest(raw);
}

/** Resolve one daemon navigation request into the canonical target sent to the live session. */
function resolveNavigateCommandInput(
  state: HunkSessionBrokerState,
  input: Extract<SessionDaemonRequest, { action: "navigate" }>,
): NavigateToHunkToolInput {
  if (input.commentId !== undefined) {
    const hasConflictingTarget =
      input.commentDirection !== undefined ||
      input.filePath !== undefined ||
      input.hunkNumber !== undefined ||
      input.side !== undefined ||
      input.line !== undefined;
    if (hasConflictingTarget) {
      throw new Error("navigate commentId cannot be combined with another navigation target.");
    }

    const comment = state
      .listComments(input.selector)
      .find((candidate) => candidate.commentId === input.commentId);
    if (!comment) {
      throw new Error(
        `No live comment with id "${input.commentId}" exists in the selected session.`,
      );
    }

    // Exact coordinates let the session reveal the annotated row and derive its containing hunk.
    return {
      ...input.selector,
      filePath: comment.filePath,
      side: comment.side,
      line: comment.line,
    };
  }

  const hasAbsoluteTarget =
    input.filePath !== undefined ||
    input.hunkNumber !== undefined ||
    input.side !== undefined ||
    input.line !== undefined;
  if (input.commentDirection !== undefined && hasAbsoluteTarget) {
    throw new Error("navigate commentDirection cannot be combined with another navigation target.");
  }

  if (
    !input.commentDirection &&
    input.hunkNumber === undefined &&
    (input.side === undefined || input.line === undefined)
  ) {
    throw new Error(
      "navigate requires commentId, commentDirection, hunkNumber, or both side and line.",
    );
  }

  // The live terminal cannot resolve a hunk or a line without the file that owns it.
  if (
    input.filePath === undefined &&
    (input.hunkNumber !== undefined || input.line !== undefined)
  ) {
    throw new Error("navigate requires filePath for a hunk or line target.");
  }

  // Exact coordinates take precedence so callers reveal the row rather than only its hunk.
  const hasExactLineTarget = input.side !== undefined && input.line !== undefined;
  return {
    ...input.selector,
    filePath: input.filePath,
    hunkIndex:
      input.hunkNumber !== undefined && !hasExactLineTarget ? input.hunkNumber - 1 : undefined,
    side: input.side,
    line: input.line,
    commentDirection: input.commentDirection,
  };
}

/**
 * Map each Hunk action to the generic operation and exact producer command scope it requires.
 *
 * A `--repo` or `--session-path` selector names its session only after a lookup, so the lookup
 * runs before authorization. When it matches no single session, the lookup error becomes a
 * target-resolution failure that the daemon discloses only to callers allowed to `list`: the error
 * names nothing a `list` would not, so the Hunk CLI learns why its selector missed, and a
 * session-scoped caller still learns nothing. Malformed bodies keep throwing plain errors so the
 * daemon answers with its redacted protocol failure.
 */
function sessionApiAuthorizationFacts(
  state: HunkSessionBrokerState,
  bytes: Uint8Array,
): SessionBrokerAuthenticatedControlFacts {
  const input = parseJsonRequestBytes(bytes);
  if (input.action === "list") return { operation: "list", targetSpecific: false };
  let sessionId = input.selector.sessionId;
  if (sessionId === undefined) {
    try {
      sessionId = state.getSession(input.selector).sessionId;
    } catch (error) {
      throw new SessionBrokerTargetResolutionError(
        error instanceof Error ? error.message : "No active session matches.",
      );
    }
  }
  // `open` is authorized as a read: it asks the session for its own URL, or to open it in a
  // browser on this machine, and changes nothing in the review. Persisted caller grants carry
  // no `open_review` scope, so a dispatch-scoped check would refuse every existing caller.
  if (["get", "context", "review", "comment-list", "open"].includes(input.action)) {
    return { operation: "get", sessionId, targetSpecific: true };
  }
  const commandByAction = {
    navigate: "navigate_to_hunk",
    reload: "reload_session",
    "comment-add": "comment",
    "comment-apply": "comment_batch",
    // Persisted caller grants predate `edit_comment` and are validated exactly, so an edit runs
    // under the scope that already lets a caller write live comments.
    "comment-edit": "comment",
    "comment-rm": "remove_comment",
    "comment-clear": "clear_comments",
    "highlight-add": "highlight",
    "highlight-clear": "clear_highlights",
  } as const;
  const command = commandByAction[input.action as keyof typeof commandByAction];
  if (!command) throw new Error("Unknown session API action.");
  return {
    operation: "dispatch",
    sessionId,
    command,
    commandVersion: 1,
    targetSpecific: true,
  };
}

export async function handleSessionApiRequest(
  state: HunkSessionBrokerState,
  request: Request,
  bodyBytes?: Uint8Array,
  resolvedSessionId?: string,
) {
  if (request.method !== "POST") {
    return jsonError("Session API requests must use POST.", 405);
  }

  if (!hasJsonContentType(request)) {
    return jsonError("Expected Content-Type application/json.", 415);
  }

  try {
    const parsedInput = parseJsonRequestBytes(
      bodyBytes ?? (await readRequestBytesWithLimit(request, MAX_HTTP_BODY_BYTES)),
    );
    const input: SessionDaemonRequest =
      resolvedSessionId && parsedInput.action !== "list"
        ? { ...parsedInput, selector: { sessionId: resolvedSessionId } }
        : parsedInput;
    let response: SessionDaemonResponse;

    switch (input.action) {
      case "list": {
        const refused = state.listRefusedSessions();
        response = {
          sessions: state.listSessions(),
          ...(refused.length > 0 ? { refused } : {}),
        };
        break;
      }
      case "get":
        response = { session: state.getSession(input.selector) };
        break;
      case "context":
        response = { context: state.getSelectedContext(input.selector) };
        break;
      case "review": {
        // Patch bodies are read back from the publishing session as review resources, so
        // this is the one session action whose projection is asynchronous.
        response = {
          review: await state.getSessionReviewWithResources(input.selector, {
            includePatch: input.includePatch,
            includeNotes: input.includeNotes,
          }),
        };
        break;
      }
      case "navigate": {
        const commandInput = resolveNavigateCommandInput(state, input);
        response = {
          result: await state.dispatchCommand<NavigatedSelectionResult, "navigate_to_hunk">({
            selector: input.selector,
            command: "navigate_to_hunk",
            input: commandInput,
            timeoutMessage: "Timed out waiting for the session to navigate to the requested hunk.",
            timeoutMs: SESSION_ACTION_DISPATCH_TIMEOUT_MS[input.action],
          }),
        };
        break;
      }
      case "reload":
        response = {
          result: await state.dispatchCommand<ReloadedSessionResult, "reload_session">({
            selector: input.selector,
            command: "reload_session",
            input: {
              ...input.selector,
              nextInput: input.nextInput,
              sourcePath: input.sourcePath,
            },
            timeoutMessage: "Timed out waiting for the session to reload the requested contents.",
            timeoutMs: SESSION_ACTION_DISPATCH_TIMEOUT_MS[input.action],
          }),
        };
        break;
      case "comment-add":
        response = {
          result: await state.dispatchCommand<AppliedCommentResult, "comment">({
            selector: input.selector,
            command: "comment",
            input: toCommentToolInput(input),
            timeoutMessage: "Timed out waiting for the session to apply the comment.",
            timeoutMs: SESSION_ACTION_DISPATCH_TIMEOUT_MS[input.action],
          }),
        };
        break;
      case "comment-apply":
        response = {
          result: await state.dispatchCommand<AppliedCommentBatchResult, "comment_batch">({
            selector: input.selector,
            command: "comment_batch",
            input: {
              ...input.selector,
              comments: input.comments.map(toCommentBatchItem),
              revealMode: input.revealMode,
            },
            timeoutMessage: "Timed out waiting for the session to apply the comment batch.",
            timeoutMs: SESSION_ACTION_DISPATCH_TIMEOUT_MS[input.action],
          }),
        };
        break;
      case "comment-list": {
        const matchesAuthor = <T extends { author?: string }>(items: T[]): T[] =>
          input.author !== undefined
            ? items.filter((comment) => comment.author === input.author)
            : input.noAuthor
              ? items.filter((comment) => !comment.author)
              : items;
        response =
          input.type && input.type !== "live"
            ? {
                comments: matchesAuthor(
                  listHunkSessionNotes(state.getSession(input.selector), {
                    filePath: input.filePath,
                    source: input.type === "all" ? undefined : input.type,
                  }),
                ),
              }
            : {
                comments: matchesAuthor(
                  state.listComments(input.selector, { filePath: input.filePath }),
                ),
              };
        break;
      }
      case "comment-edit":
        response = {
          result: await state.dispatchCommand<EditedCommentResult, "edit_comment">({
            selector: input.selector,
            command: "edit_comment",
            input: {
              ...input.selector,
              commentId: input.commentId,
              summary: input.summary,
              rationale: input.rationale,
              markup: input.markup,
              author: input.author,
            },
            timeoutMessage: "Timed out waiting for the session to edit the requested comment.",
            timeoutMs: SESSION_ACTION_DISPATCH_TIMEOUT_MS[input.action],
          }),
        };
        break;
      case "comment-rm":
        response = {
          result: await state.dispatchCommand<RemovedCommentResult, "remove_comment">({
            selector: input.selector,
            command: "remove_comment",
            input: {
              ...input.selector,
              commentId: input.commentId,
            },
            timeoutMessage: "Timed out waiting for the session to remove the requested comment.",
            timeoutMs: SESSION_ACTION_DISPATCH_TIMEOUT_MS[input.action],
          }),
        };
        break;
      case "comment-clear":
        response = {
          result: await state.dispatchCommand<ClearedCommentsResult, "clear_comments">({
            selector: input.selector,
            command: "clear_comments",
            input: {
              ...input.selector,
              filePath: input.filePath,
              includeUser: input.includeUser,
            },
            timeoutMessage: "Timed out waiting for the session to clear the requested comments.",
            timeoutMs: SESSION_ACTION_DISPATCH_TIMEOUT_MS[input.action],
          }),
        };
        break;
      case "highlight-add":
        response = {
          result: await state.dispatchCommand<AppliedHighlightResult, "highlight">({
            selector: input.selector,
            command: "highlight",
            input: {
              ...input.selector,
              filePath: input.filePath,
              side: input.side,
              line: input.line,
              start: input.start,
              end: input.end,
              tone: input.tone,
              reveal: input.reveal,
            },
            timeoutMessage: "Timed out waiting for the session to apply the highlight.",
            timeoutMs: SESSION_ACTION_DISPATCH_TIMEOUT_MS[input.action],
          }),
        };
        break;
      case "highlight-clear":
        response = {
          result: await state.dispatchCommand<ClearedHighlightsResult, "clear_highlights">({
            selector: input.selector,
            command: "clear_highlights",
            input: {
              ...input.selector,
              filePath: input.filePath,
            },
            timeoutMessage: "Timed out waiting for the session to clear the requested highlights.",
            timeoutMs: SESSION_ACTION_DISPATCH_TIMEOUT_MS[input.action],
          }),
        };
        break;
      case "open":
        // The session builds the URL from the capability only it holds; the daemon relays the
        // request and, for `open: false`, the URL in the result without storing it.
        response = {
          result: await state.dispatchCommand<OpenedReviewResult, "open_review">({
            selector: input.selector,
            command: "open_review",
            input: { ...input.selector, open: input.open },
            timeoutMessage: "Timed out waiting for the session to open its review.",
            timeoutMs: SESSION_ACTION_DISPATCH_TIMEOUT_MS[input.action],
          }),
        };
        break;
      default:
        throw new Error("Unknown session API action.");
    }

    return Response.json(response);
  } catch (error) {
    if (error instanceof PayloadTooLargeError) {
      return jsonError(error.message, 413);
    }
    if (error instanceof BrokerCapacityError) {
      return Response.json({ error: error.code, resource: error.resource }, { status: 503 });
    }

    return jsonError(error instanceof Error ? error.message : "Unknown session API error.");
  }
}

type ListedHunkSession = ReturnType<HunkSessionBrokerState["listSessions"]>[number];

/**
 * Adapt Hunk's richer broker state into the minimal shared controller surface expected by the
 * generic daemon package. Hunk-only review/context helpers stay above this boundary.
 */
function createHunkBrokerController(
  state: HunkSessionBrokerState,
): SessionBrokerController<ListedHunkSession, HunkSessionServerMessage, HunkSessionCommandResult> {
  return {
    protocolParsers: hunkSessionProtocolParsers,
    limits: state.limits,
    listSessions: () => state.listSessions(),
    getSession: (selector) => state.getSession(selector),
    resolveSessionId: (selector) => state.getSession(selector).sessionId,
    getSessionIds: () => state.listSessions().map((session) => session.sessionId),
    getSessionCount: () => state.getSessionCount(),
    getPendingCommandCount: () => state.getPendingCommandCount(),
    registerSession: (connection, registrationInput, snapshotInput, options) =>
      state.registerSession(connection, registrationInput, snapshotInput, options),
    updateSnapshot: (connection, sessionId, snapshotInput) =>
      state.updateSnapshot(connection, sessionId, snapshotInput),
    markSessionSeen: (connection, sessionId) => state.markSessionSeen(connection, sessionId),
    unregisterConnection: (connection) => state.unregisterSocket(connection),
    pruneStaleSessions: (options) => state.pruneStaleSessions(options),
    dispatchCommand: (options) =>
      state.dispatchCommand<HunkSessionCommandResult, HunkSessionServerMessage["command"]>(
        options as Parameters<HunkSessionBrokerState["dispatchCommand"]>[0],
      ),
    handleCommandResult: (connection, message) => state.handleCommandResult(connection, message),
    shutdown: (error) => state.shutdown(error),
  };
}

/**
 * Resolve who may frame the review page, or nobody when the setting is malformed.
 *
 * Embedding is optional, so a bad value locks framing and says so instead of stopping the daemon
 * every review needs. Commands that start a daemon for embedding refuse the value themselves.
 */
function resolveServedFrameOrigins() {
  try {
    return resolveReviewFrameOrigins();
  } catch (error) {
    console.error(
      `${error instanceof Error ? error.message : String(error)} No page may frame a review on this daemon.`,
    );
    return [];
  }
}

/** Serve the local session broker daemon and websocket broker transport. */
export async function serveSessionBrokerDaemon(
  options: ServeSessionBrokerDaemonOptions = {},
): Promise<RunningSessionBrokerDaemon> {
  const config = resolveSessionBrokerConfig();
  const allowRemote = allowsUnsafeRemoteSessionBroker();
  const idleTimeoutMs = options.idleTimeoutMs ?? DEFAULT_IDLE_TIMEOUT_MS;
  const staleSessionTtlMs = options.staleSessionTtlMs ?? DEFAULT_STALE_SESSION_TTL_MS;
  const staleSessionSweepIntervalMs =
    options.staleSessionSweepIntervalMs ?? DEFAULT_STALE_SESSION_SWEEP_INTERVAL_MS;
  const state = createHunkSessionBrokerState();
  const credentials = await loadOrCreateHunkSessionBrokerCredentials();
  const generation = `h_${crypto.randomUUID().replaceAll("-", "")}_0`;
  const authenticator = new SessionBrokerAuthenticator({
    appId: HUNK_SESSION_BROKER_APP_ID,
    appRevision: HUNK_SESSION_BROKER_APP_REVISION,
    generation,
    daemonIdentity: credentials.daemonIdentity,
    credentials: [credentials.producer, credentials.caller],
    // A CLI process normally performs capabilities plus one action, then exits. Retire its caller
    // session quickly so repeated short-lived commands cannot fill the generic retained-session cap.
    callerSessionTtlMs: LONGEST_SESSION_ACTION_HTTP_TIMEOUT_MS,
  });
  // The admin scope (`hunk daemon status` / `restart`) must work from a Hunk build on a different
  // revision, so it authenticates against the frozen scope version with the same credentials.
  // Its caller sessions live only here and can never satisfy the session API's authenticator.
  const adminAuthenticator = new SessionBrokerAuthenticator({
    appId: HUNK_SESSION_BROKER_APP_ID,
    appRevision: SESSION_BROKER_ADMIN_SCOPE_VERSION,
    generation,
    daemonIdentity: credentials.daemonIdentity,
    credentials: [credentials.caller],
    callerSessionTtlMs: 30_000,
  });
  const daemon = createSessionBrokerDaemon({
    broker: createHunkBrokerController(state),
    capabilities: {
      version: HUNK_SESSION_DAEMON_VERSION,
      name: "hunk-session-broker",
      actions: SUPPORTED_SESSION_ACTIONS,
    },
    idleTimeoutMs,
    staleSessionTtlMs,
    staleSessionSweepIntervalMs,
    appId: HUNK_SESSION_BROKER_APP_ID,
    appRevision: HUNK_SESSION_BROKER_APP_REVISION,
    callerAuthenticator: authenticator,
    helloAuthenticator: authenticator,
    producerEndpoint: `${config.wsOrigin}${SESSION_BROKER_SOCKET_PATH}`,
    authorizer: () => true,
    admin: {
      authenticator: adminAuthenticator,
      appVersion: resolveCliVersion(),
      describeSession: (session) => ({
        sessionId: session.sessionId,
        title: session.title,
        cwd: session.cwd,
        pid: session.pid,
      }),
    },
    // Hunk currently keeps audit decisions in-process; the generic hook guarantees only redacted
    // principal/operation metadata can be wired to a future diagnostic sink.
    audit: () => undefined,
    paths: {
      socket: SESSION_BROKER_SOCKET_PATH,
    },
  });
  // One loopback process serves every attached review, rather than a port per terminal. Authorized
  // review actions join the daemon's shared finite-control and aggregate body budgets.
  // Assigned once the listener exists; requests cannot arrive before that.
  let listener: { timeout(request: Request, seconds: number): void } | undefined;
  const browserReview = new BrowserReviewServer(state, {
    setIdleTimeout: (request, seconds) => listener?.timeout(request, seconds),
    handleActionControl: (request, handler, payloadTooLarge) =>
      daemon.handleBoundedControl(request, handler, {
        maxBodyBytes: Math.min(MAX_HUNK_REVIEW_ENVELOPE_BYTES, MAX_HTTP_BODY_BYTES),
        payloadTooLarge,
      }),
  });
  // The page and its assets are static and carry no review data; everything the page shows
  // comes from the capability-gated review API above.
  const reviewPage = new ReviewPageServer({
    loadAssets: options.loadReviewPageAssets,
    frameOrigins: resolveServedFrameOrigins(),
  });

  const server = serveSessionBrokerDaemonWithBun({
    daemon,
    hostname: config.host,
    port: config.port,
    formatServeError: (error, _address) => formatDaemonServeError(error, config.host, config.port),
    handleRequest: async (request, server) => {
      listener = server;
      const hostError = validateHostHeader(request, config.port, allowRemote);
      if (hostError) {
        return hostError;
      }

      const originError = validateOriginHeader(request, config.port, allowRemote);
      if (originError) {
        return originError;
      }

      const url = new URL(request.url);

      if (
        (url.pathname === HUNK_SESSION_CAPABILITIES_PATH ||
          url.pathname === HUNK_SESSION_API_PATH) &&
        !request.headers.has("x-session-broker-caller-session")
      ) {
        return Response.json(
          {
            error: "authentication-required",
            message:
              "This Hunk session client must be upgraded to use automatic signed authentication.",
          },
          { status: 401 },
        );
      }

      if (url.pathname === HUNK_SESSION_CAPABILITIES_PATH) {
        return daemon.handleAuthenticatedControl(request, {
          authenticationFailureOperation: "diagnostics",
          resolve: () => ({ operation: "diagnostics", targetSpecific: false }),
          handle: (body) =>
            request.method === "GET" && body.byteLength === 0
              ? { body: sessionCapabilities() as never }
              : {
                  body: { error: "Capabilities require GET with an empty body." },
                  status: request.method === "GET" ? 400 : 405,
                },
        });
      }

      // Keep Hunk action parsing and lowering app-owned while the generic hook authenticates,
      // authorizes, budgets, and signs the exact transport body and response.
      if (url.pathname === HUNK_SESSION_API_PATH) {
        return daemon.handleAuthenticatedControl(request, {
          resolve: (body) => sessionApiAuthorizationFacts(state, body),
          resolveFailureTargetSpecific: (body) => parseJsonRequestBytes(body).action !== "list",
          handle: async (body, facts) => {
            const response = await handleSessionApiRequest(state, request, body, facts.sessionId);
            return { body: (await response.json()) as never, status: response.status };
          },
        });
      }

      // The review surface authorizes every one of its own routes with a per-session
      // capability, so it is mounted after the daemon's host/origin checks and before the
      // legacy tombstone; it declines anything that is not a review route.
      const review = await browserReview.handle(request);
      if (review) {
        return review;
      }

      const page = await reviewPage.handle(request);
      if (page) {
        return page;
      }

      if (url.pathname === LEGACY_MCP_PATH) {
        // Preserve an explicit tombstone for the removed MCP route so stale automation gets a clear
        // upgrade message instead of a generic 404.
        return jsonError(
          "This app no longer exposes agent-facing MCP tools. Use the session CLI instead.",
          410,
        );
      }

      return undefined;
    },
  });

  const shutdown = () => {
    process.off("SIGINT", shutdown);
    process.off("SIGTERM", shutdown);
    browserReview.close();
    server.stop(true);
  };

  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);
  // An admin `stop` retires the daemon engine first; the review streams and listener follow.
  void daemon.stopped.then(() => browserReview.close());
  void server.stopped.finally(() => {
    process.off("SIGINT", shutdown);
    process.off("SIGTERM", shutdown);
  });

  console.log(`Session broker API listening on ${config.httpOrigin}${HUNK_SESSION_API_PATH}`);
  console.log(
    `Session broker websocket listening on ${config.wsOrigin}${SESSION_BROKER_SOCKET_PATH}`,
  );

  return server;
}

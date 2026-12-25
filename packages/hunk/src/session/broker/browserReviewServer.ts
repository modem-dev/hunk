/**
 * Serving one live session's review over HTTP, from the daemon that already brokers it.
 *
 * The daemon holds a mirror of every session's review publication and a bounded, verified
 * path to the content behind it. This adds the four things a local client needs to use
 * that: read where the review is, read its content, watch it change, and act on it. It
 * runs inside the single loopback daemon rather than opening a port per terminal, so one
 * process is bound, one origin is trusted, and one lifecycle governs every attached
 * review.
 *
 * The surface is transport and authorization, nothing else. Every semantic question —
 * whether a file exists, which hunk owns a note, whether an action may be applied at this
 * position — is answered where it is already answered: by `planReviewIntent` at the
 * producer, reached through the existing `apply_review_action` path. Every ordering
 * question is `classifyReviewPublication`, reached through the mirror. This module decides
 * status codes and byte windows.
 *
 * Authorization is a capability, and the shape of it is deliberate:
 *
 * - The session mints it and publishes only its digest, so the daemon can verify a
 *   presented capability and can never produce one.
 * - It travels in the URL fragment and is presented in a request header, so it appears in
 *   no path, no query string, and no log, and cannot ride along on a cross-origin request
 *   the way a cookie would. That is also why this surface sends no CORS headers at all:
 *   there is no cross-origin use to allow.
 * - Comparison is constant-time over fixed-width digests, and an unknown session is
 *   compared against random bytes rather than short-circuited, so timing does not reveal
 *   which sessions exist.
 *
 * The event contract is `reviewEventProtocol.ts` and is not restated here — frame names,
 * envelopes, ids, and byte bounds all come from that module, which the browser client will
 * import unchanged. Declaring them independently on each end is exactly the defect this
 * phase repays (`docs/browser-review-seam-audit.md`, C4).
 */
import { randomBytes, timingSafeEqual } from "node:crypto";
import {
  MAX_HTTP_BODY_BYTES,
  PayloadTooLargeError,
  readRequestTextWithLimit,
} from "@hunk/session-broker-core";
import { nodeReviewDigest } from "../../core/reviewDigest";
import { REVIEW_RESOURCE_CHUNK_BYTES } from "../../core/review/resources";
import type { ReviewPublicationAddress } from "../../core/review/generationOrder";
import { isReviewSha256Digest } from "../../core/review/validation";
import { reviewErrorMessage } from "../reviewErrorCatalog";
import {
  encodeReviewEventFrame,
  planReviewEventFrames,
  REVIEW_EVENT_CHUNK_BYTES,
  REVIEW_EVENT_HEARTBEAT_FRAME,
  REVIEW_EVENT_STREAM_CONTENT_TYPE,
  ReviewEventTooLargeError,
  type ReviewEventType,
} from "../reviewEventProtocol";
import {
  HUNK_REVIEW_CAPABILITY_HEADER,
  HUNK_REVIEW_HTTP_PATH_PREFIX,
  isReviewCapabilityToken,
  parseReviewHttpPath,
  REVIEW_CAPABILITY_ACTOR_KIND,
  type ReviewHttpFailureCode,
  type ReviewHttpFailure,
  type ReviewHttpRoute,
  type ReviewPublicationBody,
  type ReviewRefreshBody,
  type ReviewStateBody,
} from "../reviewHttpProtocol";
import {
  HUNK_REVIEW_PROTOCOL_VERSION,
  MAX_HUNK_REVIEW_ENVELOPE_BYTES,
  parseReviewActionEnvelope,
  type ReviewRefreshResult,
} from "../reviewProtocol";
import type { ReviewSharedState } from "../reviewSharedState";
import { allowsUnsafeRemoteSessionBroker, isLoopbackHost } from "./brokerConfig";
import {
  REVIEW_REFRESH_TIMEOUT_MS,
  ReviewGenerationRetiredError,
  ReviewResourceReadError,
  type HunkSessionBrokerState,
  type ReviewPublicationEvent,
} from "./state";

/**
 * HTTP status each failure is reported with.
 *
 * Total over the code union, so a code added to any tier's vocabulary cannot reach this
 * surface without someone deciding what it means to a client.
 */
const REVIEW_ERROR_STATUS: Record<ReviewHttpFailureCode, number> = {
  "stale-generation": 409,
  "invalid-request": 400,
  "unsupported-action": 400,
  "file-not-found": 404,
  "hunk-not-found": 404,
  "gap-not-found": 404,
  "draft-missing": 409,
  "draft-active": 409,
  "draft-mode-mismatch": 409,
  "note-not-found": 404,
  "note-not-editable": 403,
  "note-has-replies": 409,
  "note-id-conflict": 409,
  "invalid-note-parent": 409,
  "blank-note": 400,
  "note-too-large": 413,
  "too-many-notes": 409,
  "missing-fact": 400,
  "unknown-resource": 404,
  "resource-unavailable": 502,
  "resource-too-large": 413,
  "resource-integrity": 502,
  "invalid-range": 416,
  unauthorized: 401,
  "no-publication": 409,
  "payload-too-large": 413,
  "method-not-allowed": 405,
  "unsupported-media-type": 415,
  "forbidden-origin": 403,
  "too-many-streams": 503,
  "state-too-large": 413,
  "forbidden-actor": 403,
  "selection-is-local": 403,
  "draft-is-local": 403,
  "refresh-unavailable": 409,
  "refresh-failed": 502,
};

/**
 * Headers every review response carries.
 *
 * No caching (a review moves), no referrer (the capability is in the fragment and must not
 * travel), no framing, and a content policy that permits nothing — this surface serves
 * JSON, bytes, and an event stream, never a document that loads anything.
 */
const REVIEW_SECURITY_HEADERS: Record<string, string> = {
  "cache-control": "no-store",
  "content-security-policy": "default-src 'none'; frame-ancestors 'none'; base-uri 'none'",
  "referrer-policy": "no-referrer",
  "x-content-type-options": "nosniff",
  "x-frame-options": "DENY",
};

/** A refresh carries no body; anything past this is refused as oversized without reading on. */
const MAX_REFRESH_BODY_BYTES = 1024;

/**
 * How long a request waiting on its session may stay idle.
 *
 * Longer than the daemon's own longest wait, so the daemon always answers first. It stays finite
 * so that a client that stops reading its answer is still dropped.
 */
const SESSION_WAIT_IDLE_SECONDS = REVIEW_REFRESH_TIMEOUT_MS / 1_000 + 10;

/** How often an idle stream is kept alive. */
const DEFAULT_HEARTBEAT_MS = 15_000;

/** How many event streams the daemon keeps open, in total and for one review. */
const DEFAULT_MAX_STREAMS = 64;
const DEFAULT_MAX_STREAMS_PER_SESSION = 8;

/**
 * How many bytes one stream may fall behind before it is dropped.
 *
 * A reader that stops reading must not let the daemon buffer without limit; two whole
 * events' worth of slack is enough for a client that is merely slow and far too little for
 * one that has stopped.
 */
const DEFAULT_MAX_STREAM_BUFFER_BYTES = 2 * MAX_HUNK_REVIEW_ENVELOPE_BYTES;

export interface BrowserReviewServerOptions {
  heartbeatMs?: number;
  maxStreams?: number;
  maxStreamsPerSession?: number;
  maxStreamBufferBytes?: number;
  /**
   * Set how long one request's connection may stay idle, in seconds; 0 removes the limit.
   *
   * Bun closes a connection idle for 10 s by default, and one waiting for its answer counts as
   * idle when the request carried no body. An event stream is quiet between publications, and a
   * refresh or a read can wait longer than that on a busy session, so without this the client
   * loses an answer the daemon is still waiting for. The host passes `server.timeout`.
   */
  setIdleTimeout?: (request: Request, seconds: number) => void;
  /** Admit one authorized action through the host daemon's shared HTTP control budgets. */
  handleActionControl?: (
    request: Request,
    handler: (body: Uint8Array) => Promise<Response>,
    payloadTooLarge: () => Response,
  ) => Promise<Response>;
  /** Smaller event chunking for tests; the protocol's bound still caps it. */
  eventChunkBytes?: number;
}

/** One open event stream, and the authorization it was opened under. */
interface ReviewEventStream {
  sessionId: string;
  capabilityDigest: string;
  controller: ReadableStreamDefaultController<Uint8Array>;
  /** The last position this stream was told about, which a farewell is addressed to. */
  address: ReviewPublicationAddress;
  closed: boolean;
  /** Bytes queued for the reader just after the last heartbeat was written. */
  queuedAtHeartbeat: number;
  /** Bytes written to the queue since the last heartbeat. */
  writtenSinceHeartbeat: number;
}

/** One authorized request: which session, and the digest that authorized it. */
interface ReviewAuthorization {
  sessionId: string;
  capabilityDigest: string;
}

const TEXT_ENCODER = new TextEncoder();
const FATAL_TEXT_DECODER = new TextDecoder("utf-8", { fatal: true });

/** Digest one presented capability the same way the session digested it when minting. */
function capabilityDigest(token: string) {
  return nodeReviewDigest(TEXT_ENCODER.encode(token));
}

/** Compare two hex digests without letting the comparison time say how far it matched. */
function digestsMatchInConstantTime(presented: string, expected: string | undefined) {
  const presentedBytes = Buffer.from(presented, "hex");
  // An unknown session still costs a full comparison against random bytes of the same
  // width, so timing cannot be used to enumerate which sessions are being reviewed.
  const expectedBytes =
    expected && isReviewSha256Digest(expected)
      ? Buffer.from(expected, "hex")
      : randomBytes(presentedBytes.byteLength);
  return (
    presentedBytes.byteLength === expectedBytes.byteLength &&
    timingSafeEqual(presentedBytes, expectedBytes) &&
    expected !== undefined
  );
}

/** Serve one daemon's review surface: publication, resources, events, and actions. */
export class BrowserReviewServer {
  private readonly streams = new Set<ReviewEventStream>();
  private readonly unsubscribe: () => void;
  private readonly heartbeat: ReturnType<typeof setInterval>;
  private closed = false;

  constructor(
    private readonly state: HunkSessionBrokerState,
    private readonly options: BrowserReviewServerOptions = {},
  ) {
    this.unsubscribe = state.subscribeReviewPublications((event) => this.observe(event));
    this.heartbeat = setInterval(
      () => this.broadcastHeartbeat(),
      options.heartbeatMs ?? DEFAULT_HEARTBEAT_MS,
    );
    this.heartbeat.unref?.();
  }

  /**
   * Answer one request, or decline it as not a review route.
   *
   * `undefined` means "not mine", so the daemon's other routes and its 404 keep working
   * unchanged.
   */
  async handle(request: Request): Promise<Response | undefined> {
    const url = new URL(request.url);
    if (!url.pathname.startsWith(`${HUNK_REVIEW_HTTP_PATH_PREFIX}/`)) {
      return undefined;
    }

    const origin = this.checkOrigin(request);
    if (origin) {
      return origin;
    }

    const route = parseReviewHttpPath(url.pathname);
    if (!route) {
      // Under the review prefix but not a route: answer as a review failure rather than
      // falling through, so a client gets this surface's error shape.
      return this.failure("invalid-request");
    }

    const authorization = this.authorize(request, route.sessionId);
    if (!authorization) {
      return this.failure("unauthorized");
    }

    switch (route.kind) {
      case "publication":
        return this.requireMethod(request, "GET") ?? this.handlePublication(route.sessionId);
      case "state":
        return this.requireMethod(request, "GET") ?? this.handleState(request, route.sessionId);
      case "refresh":
        return this.requireMethod(request, "POST") ?? this.handleRefresh(request, route.sessionId);
      case "events":
        return this.requireMethod(request, "GET") ?? this.handleEvents(request, authorization);
      case "resource":
        return this.requireMethod(request, "GET") ?? this.handleResource(request, route);
      case "actions": {
        const methodError = this.requireMethod(request, "POST");
        if (methodError) return methodError;
        return this.options.handleActionControl
          ? this.options.handleActionControl(
              request,
              (body) => this.handleAction(request, route.sessionId, body),
              () => this.failure("payload-too-large"),
            )
          : this.handleAction(request, route.sessionId);
      }
    }
  }

  /** How many event streams are open, for lifecycle assertions. */
  getStreamCount() {
    return this.streams.size;
  }

  /** Close every stream and stop watching the daemon. */
  close() {
    if (this.closed) {
      return;
    }
    this.closed = true;
    clearInterval(this.heartbeat);
    this.unsubscribe();
    for (const stream of Array.from(this.streams)) {
      this.closeStream(stream);
    }
  }

  // -- Requests -------------------------------------------------------------------------

  /**
   * Refuse anything that is not this local surface talking to itself.
   *
   * Two independent checks. The Host must name a loopback address, so the daemon's review
   * routes answer only on the interface it is bound to even if something else forwards to
   * it; and an Origin, when a browser attaches one, must be this exact origin. No CORS
   * headers are ever sent, so a cross-origin page cannot read a response even if it
   * managed to send one.
   */
  private checkOrigin(request: Request): Response | undefined {
    const host = request.headers.get("host");
    const hostname = host ? host.replace(/:\d+$/, "").replace(/^\[|\]$/g, "") : undefined;
    if (!allowsUnsafeRemoteSessionBroker() && (!hostname || !isLoopbackHost(hostname))) {
      return this.failure("forbidden-origin");
    }

    const origin = request.headers.get("origin");
    if (!origin) {
      return undefined;
    }
    const expected = `${new URL(request.url).protocol}//${host}`;
    return origin === expected ? undefined : this.failure("forbidden-origin");
  }

  /** Check the presented capability against the digest the session registered. */
  private authorize(request: Request, sessionId: string): ReviewAuthorization | undefined {
    const presented = request.headers.get(HUNK_REVIEW_CAPABILITY_HEADER);
    if (!isReviewCapabilityToken(presented)) {
      return undefined;
    }
    const expected = this.state.getReviewCapabilityDigest(sessionId);
    return digestsMatchInConstantTime(capabilityDigest(presented), expected)
      ? { sessionId, capabilityDigest: expected! }
      : undefined;
  }

  /** Reject a route reached with the wrong method before any work is done. */
  private requireMethod(request: Request, method: "GET" | "POST"): Response | undefined {
    return request.method === method ? undefined : this.failure("method-not-allowed");
  }

  /** Serve where one session's review is and what it offers there. */
  private handlePublication(sessionId: string): Response {
    const body = this.publicationBody(sessionId);
    return body ? this.json(body) : this.failure("no-publication");
  }

  /** Build the publication body, or nothing when the session publishes no review. */
  private publicationBody(sessionId: string): ReviewPublicationBody | undefined {
    const publication = this.state.getReviewPublication(sessionId);
    return publication
      ? {
          protocolVersion: HUNK_REVIEW_PROTOCOL_VERSION,
          sessionId,
          publication: publication.address,
          ...(publication.sharedStateRevision !== undefined
            ? { sharedStateRevision: publication.sharedStateRevision }
            : {}),
          catalog: publication.catalog,
        }
      : undefined;
  }

  /**
   * Reload one session's review from its own input (F4's one allowlisted host command).
   *
   * Takes no arguments: any request body is refused, an oversized one as
   * `payload-too-large` and any other as `invalid-request`, before the session is asked. The
   * daemon coalesces concurrent refreshes per session and the session serializes them with
   * every other reload, so a client may press refresh as often as it likes.
   */
  private async handleRefresh(request: Request, sessionId: string): Promise<Response> {
    let body: string;
    try {
      body = await readRequestTextWithLimit(request, MAX_REFRESH_BODY_BYTES);
    } catch (error) {
      return this.failure(
        error instanceof PayloadTooLargeError ? "payload-too-large" : "invalid-request",
      );
    }
    if (body.length > 0) {
      return this.failure("invalid-request", {
        message: "A refresh takes no arguments; send an empty body.",
      });
    }
    if (!this.state.getReviewPublication(sessionId)) {
      return this.failure("no-publication");
    }
    this.options.setIdleTimeout?.(request, SESSION_WAIT_IDLE_SECONDS);
    let result: ReviewRefreshResult;
    try {
      result = await this.state.refreshReview(sessionId);
    } catch {
      // The session disconnected, timed out, or the daemon is shutting down. The thrown message
      // is the broker's own text, so the client gets the catalog sentence for a reload that did
      // not complete, like every other refresh failure.
      return this.failure("refresh-failed");
    }
    if (!result.ok) {
      // The session's own message can carry VCS stderr and absolute paths; a review client is
      // told the catalog sentence and the session keeps the detail in its own notice path.
      return this.failure(result.code);
    }
    const response: ReviewRefreshBody = {
      ok: true,
      protocolVersion: HUNK_REVIEW_PROTOCOL_VERSION,
      sessionId,
      publication: { generation: result.generation, stateRevision: result.stateRevision },
    };
    return this.json(response);
  }

  /**
   * Serve one session's shared-state snapshot.
   *
   * Read through the daemon's single resource loop (`loadReviewSharedState`): single-flight per
   * position, digest-verified, bounded by the protocol's envelope bound, and validated before
   * it is served. The body names the position the snapshot was materialized at; a client that
   * asked from an older position simply receives the current one.
   */
  private async handleState(request: Request, sessionId: string): Promise<Response> {
    if (!this.state.getReviewPublication(sessionId)) {
      return this.failure("no-publication");
    }
    this.options.setIdleTimeout?.(request, SESSION_WAIT_IDLE_SECONDS);
    try {
      let state: ReviewSharedState;
      try {
        state = await this.state.loadReviewSharedState(sessionId);
      } catch (error) {
        // A session that publishes shared state can answer `unknown-resource` for the
        // `state:<revision>` it just moved past while this read was still assembling it. That
        // is a race, not an absent source: read the current revision once more.
        if (
          error instanceof ReviewResourceReadError &&
          error.code === "unknown-resource" &&
          this.state.getReviewPublication(sessionId)?.sharedStateRevision !== undefined
        ) {
          state = await this.state.loadReviewSharedState(sessionId);
        } else {
          throw error;
        }
      }
      const body: ReviewStateBody = {
        protocolVersion: HUNK_REVIEW_PROTOCOL_VERSION,
        sessionId,
        publication: { generation: state.generation, stateRevision: state.stateRevision },
        sharedStateRevision: state.sharedStateRevision,
        state,
      };
      return this.json(body);
    } catch (error) {
      if (error instanceof ReviewResourceReadError && error.code === "resource-too-large") {
        return this.failure("state-too-large");
      }
      if (error instanceof ReviewResourceReadError && error.code === "unknown-resource") {
        // The session serves no shared state (it attached no source).
        return this.failure("no-publication");
      }
      return this.resourceFailure(error);
    }
  }

  /**
   * Serve one window of one published resource.
   *
   * The bytes come from the daemon's existing mirror-and-cache path, so they are
   * single-flighted, bounded, and verified against the digest the producer measured before
   * this surface ever sees them; there is no second read path. What is added here is HTTP
   * `Range` handling and the response cap, which are transport concerns.
   */
  private async handleResource(request: Request, route: ReviewHttpRoute): Promise<Response> {
    if (route.kind !== "resource") {
      return this.failure("invalid-request");
    }
    const descriptor = this.state
      .getReviewPublication(route.sessionId)
      ?.catalog.resources.find((resource) => resource.id === route.resourceId);
    const rangeHeader = request.headers.get("range");
    // A malformed range is refused before the read, so a bad header cannot make the daemon
    // materialize a resource for nothing.
    if (rangeHeader !== null && parseByteRange(rangeHeader) === undefined) {
      return this.rangeNotSatisfiable(undefined);
    }

    this.options.setIdleTimeout?.(request, SESSION_WAIT_IDLE_SECONDS);
    let bytes: Uint8Array;
    try {
      // A reader that goes away (a page aborting its reads on reload) leaves the slot queue at
      // once instead of waiting its turn and then assembling bytes nobody wants.
      bytes = await this.state.loadReviewResource(
        route.sessionId,
        route.generation,
        route.resourceId,
        { signal: request.signal },
      );
    } catch (error) {
      return this.resourceFailure(error);
    }

    const range = rangeHeader === null ? undefined : parseByteRange(rangeHeader);
    if (range && (range.start >= bytes.byteLength || range.start > (range.end ?? Infinity))) {
      // A zero-length resource has no satisfiable range at all, which this covers: every
      // start is at or past its end.
      return this.rangeNotSatisfiable(bytes.byteLength);
    }

    const start = range?.start ?? 0;
    const requestedEnd = range?.end ?? bytes.byteLength - 1;
    // One response never carries more than the chunk size both ends already agree on, so a
    // client's window size and the server's cap cannot drift apart (D5).
    const end = Math.min(
      requestedEnd,
      bytes.byteLength - 1,
      start + REVIEW_RESOURCE_CHUNK_BYTES - 1,
    );
    const partial = range !== undefined || end !== bytes.byteLength - 1;
    const slice = bytes.slice(start, end + 1);

    return new Response(slice, {
      status: partial ? 206 : 200,
      headers: this.headers({
        "accept-ranges": "bytes",
        "content-type": descriptor?.contentType ?? "application/octet-stream",
        // Exact file bytes (image previews) are data for the client to decode, never a
        // document: octet-stream, nosniff, the deny-all CSP, and an attachment disposition.
        ...(descriptor?.kind === "bytes" ? { "content-disposition": "attachment" } : {}),
        ...(partial
          ? { "content-range": `bytes ${start}-${Math.max(start, end)}/${bytes.byteLength}` }
          : {}),
      }),
    });
  }

  /**
   * Apply one action on behalf of a remote caller.
   *
   * The body is parsed by `parseReviewActionEnvelope` and by nothing else — the
   * prototype grew a second envelope parser here, which is how the two ends came to
   * disagree about which fields an action may carry (D5) — and the parsed action is handed
   * to the daemon's existing forwarding path, which plans it at the producer through the
   * same intent the keyboard uses.
   */
  private async handleAction(
    request: Request,
    sessionId: string,
    bodyBytes?: Uint8Array,
  ): Promise<Response> {
    if (!hasJsonContentType(request)) {
      return this.failure("unsupported-media-type");
    }

    let value: unknown;
    try {
      const maxBytes = Math.min(MAX_HUNK_REVIEW_ENVELOPE_BYTES, MAX_HTTP_BODY_BYTES);
      let text: string;
      if (bodyBytes === undefined) {
        text = await readRequestTextWithLimit(request, maxBytes);
      } else {
        if (bodyBytes.byteLength > maxBytes) throw new PayloadTooLargeError(maxBytes);
        text = FATAL_TEXT_DECODER.decode(bodyBytes);
      }
      value = JSON.parse(text);
    } catch (error) {
      return this.failure(
        error instanceof PayloadTooLargeError ? "payload-too-large" : "invalid-request",
      );
    }

    const envelope = parseReviewActionEnvelope(value);
    if (!envelope.ok) {
      return this.failure(
        envelope.reason === "unsupported" ? "unsupported-action" : "invalid-request",
      );
    }
    // A capability authorizes a browser; a declared terminal or agent kind would widen what
    // the action may do at the producer (an agent's selection moves every surface).
    if (envelope.value.actor.kind !== REVIEW_CAPABILITY_ACTOR_KIND) {
      return this.failure("forbidden-actor");
    }

    try {
      const result = await this.state.applyReviewAction(
        sessionId,
        envelope.value.generation,
        envelope.value.action,
        {
          actor: envelope.value.actor,
          ...(envelope.value.expectedStateRevision !== undefined
            ? { expectedStateRevision: envelope.value.expectedStateRevision }
            : {}),
        },
      );
      return result.ok
        ? this.json(result)
        : // The producer's message can name paths or echo the caller's input; the code and the
          // catalog sentence are what a client renders (G4).
          this.failure(result.code, { currentGeneration: result.currentGeneration });
    } catch (error) {
      if (error instanceof ReviewGenerationRetiredError) {
        return this.failure("stale-generation", { currentGeneration: error.currentGeneration });
      }
      // The session disconnected, the action timed out, the command queue was full, or the
      // daemon is shutting down. The thrown message is the broker's own text, so the client gets
      // the same catalog answer `/state` gives when the session cannot be reached.
      return this.failure("resource-unavailable");
    }
  }

  // -- Events ---------------------------------------------------------------------------

  /**
   * Open one event stream for a session, starting with where its review is now.
   *
   * The first event is always a complete publication, which is also this surface's answer
   * to any `Last-Event-ID` a reconnecting client sends: the stream carries no deltas, so a
   * fresh publication is a complete resynchronization and a replay buffer would only be an
   * optimization. Deciding whether to reconnect at all, and how soon, stays with the
   * client (`docs/browser-review-seam-audit.md`, C5).
   */
  private handleEvents(request: Request, auth: ReviewAuthorization): Response {
    const { sessionId } = auth;
    const opening = this.publicationBody(sessionId);
    if (!opening) {
      return this.failure("no-publication");
    }
    const perSession = Array.from(this.streams).filter(
      (stream) => stream.sessionId === sessionId,
    ).length;
    if (
      this.streams.size >= (this.options.maxStreams ?? DEFAULT_MAX_STREAMS) ||
      perSession >= (this.options.maxStreamsPerSession ?? DEFAULT_MAX_STREAMS_PER_SESSION)
    ) {
      return this.failure("too-many-streams");
    }

    let stream!: ReviewEventStream;
    const body = new ReadableStream<Uint8Array>(
      {
        start: (controller) => {
          stream = {
            sessionId,
            capabilityDigest: auth.capabilityDigest,
            controller,
            address: opening.publication,
            closed: false,
            queuedAtHeartbeat: 0,
            writtenSinceHeartbeat: 0,
          };
          this.streams.add(stream);
          this.sendPublication(stream);
        },
        cancel: () => this.removeStream(stream),
      },
      new ByteLengthQueuingStrategy({
        highWaterMark: this.options.maxStreamBufferBytes ?? DEFAULT_MAX_STREAM_BUFFER_BYTES,
      }),
    );

    this.options.setIdleTimeout?.(request, 0);
    if (request.signal.aborted) {
      this.closeStream(stream);
    } else {
      request.signal.addEventListener("abort", () => this.closeStream(stream), { once: true });
    }

    return new Response(body, {
      headers: this.headers({
        "content-type": REVIEW_EVENT_STREAM_CONTENT_TYPE,
        // Proxies that buffer a stream defeat the point of one.
        "x-accel-buffering": "no",
      }),
    });
  }

  /** Turn one mirror observation into what every stream watching that session should see. */
  private observe(event: ReviewPublicationEvent) {
    for (const stream of Array.from(this.streams)) {
      if (stream.sessionId !== event.sessionId) {
        continue;
      }
      if (event.kind === "retired") {
        // Checked before authorization, because a retired session has no capability left
        // to match: a watcher is owed the farewell it has been waiting for.
        this.sendDisconnect(stream);
        continue;
      }
      if (this.state.getReviewCapabilityDigest(stream.sessionId) !== stream.capabilityDigest) {
        // The session re-registered under a different capability: this stream's
        // authorization no longer exists, so it ends rather than keeps receiving.
        this.closeStream(stream);
        continue;
      }
      this.sendPublication(stream);
    }
  }

  /** Send the current publication, or end the stream when there is no longer one. */
  private sendPublication(stream: ReviewEventStream) {
    const body = this.publicationBody(stream.sessionId);
    const publication = this.state.getReviewPublication(stream.sessionId);
    if (!body || !publication) {
      this.sendDisconnect(stream);
      return;
    }
    this.sendEvent(
      stream,
      "publication",
      publication.address,
      body,
      publication.sharedStateRevision,
    );
  }

  /** Tell one stream its review is gone, then end it. */
  private sendDisconnect(stream: ReviewEventStream) {
    // Addressed to the last position this stream was told about, because by the time a
    // session is gone the daemon no longer holds one.
    this.sendEvent(stream, "disconnect", stream.address, { sessionId: stream.sessionId });
    this.closeStream(stream);
  }

  /** Frame one event through the shared protocol and enqueue it. */
  private sendEvent(
    stream: ReviewEventStream,
    type: ReviewEventType,
    address: ReviewPublicationAddress,
    body: unknown,
    sharedStateRevision?: number,
  ) {
    if (stream.closed) {
      return;
    }
    stream.address = address;
    const payload = TEXT_ENCODER.encode(JSON.stringify(body));
    let frames;
    try {
      frames = planReviewEventFrames({
        type,
        address,
        ...(sharedStateRevision !== undefined ? { sharedStateRevision } : {}),
        body,
        payload,
        contentDigest: nodeReviewDigest(payload),
        encodeChunk: (bytes) => Buffer.from(bytes).toString("base64"),
        chunkBytes: Math.min(
          this.options.eventChunkBytes ?? REVIEW_EVENT_CHUNK_BYTES,
          REVIEW_EVENT_CHUNK_BYTES,
        ),
      });
    } catch (error) {
      if (error instanceof ReviewEventTooLargeError) {
        // Nothing a client can do about a review too large to stream, and half of one is
        // worse than none: end the stream instead of sending a truncated event.
        this.closeStream(stream);
        return;
      }
      throw error;
    }
    for (const frame of frames) {
      this.write(stream, TEXT_ENCODER.encode(encodeReviewEventFrame(frame)));
    }
  }

  /**
   * Keep idle streams and the proxies between them alive, and end the ones that should not be.
   *
   * Each tick re-checks the stream's authorization, so a session that re-registered under a
   * new capability ends its old streams within one heartbeat rather than at its next
   * publication. It also ends a stalled reader: one that consumed nothing for a whole interval
   * while more than a heartbeat frame was waiting. A slow reader of a large publication is
   * still consuming, so it is never dropped by this rule; one that stopped is dropped within
   * about two intervals instead of holding a stream slot until the byte bound fills with
   * heartbeats.
   */
  private broadcastHeartbeat() {
    const heartbeat = TEXT_ENCODER.encode(REVIEW_EVENT_HEARTBEAT_FRAME);
    for (const stream of Array.from(this.streams)) {
      if (this.state.getReviewCapabilityDigest(stream.sessionId) !== stream.capabilityDigest) {
        this.closeStream(stream);
        continue;
      }
      const queued = this.queuedBytes(stream);
      const consumed = stream.queuedAtHeartbeat + stream.writtenSinceHeartbeat - queued;
      if (consumed <= 0 && queued > heartbeat.byteLength) {
        this.closeStream(stream, new Error("The review event stream stopped reading."));
        continue;
      }
      this.write(stream, heartbeat);
      stream.queuedAtHeartbeat = this.queuedBytes(stream);
      stream.writtenSinceHeartbeat = 0;
    }
  }

  /** Bytes enqueued for one stream that its reader has not pulled yet. */
  private queuedBytes(stream: ReviewEventStream) {
    const highWaterMark = this.options.maxStreamBufferBytes ?? DEFAULT_MAX_STREAM_BUFFER_BYTES;
    return Math.max(0, highWaterMark - (stream.controller.desiredSize ?? highWaterMark));
  }

  /** Enqueue bytes, dropping a stream that has fallen further behind than it may. */
  private write(stream: ReviewEventStream, bytes: Uint8Array) {
    if (stream.closed) {
      return;
    }
    try {
      stream.controller.enqueue(bytes);
    } catch {
      this.removeStream(stream);
      return;
    }
    stream.writtenSinceHeartbeat += bytes.byteLength;
    const budget = this.options.maxStreamBufferBytes ?? DEFAULT_MAX_STREAM_BUFFER_BYTES;
    // `desiredSize` goes negative by exactly the bytes queued beyond the mark, so this is
    // "the reader is a whole budget behind" rather than "the reader is merely slow".
    if ((stream.controller.desiredSize ?? 0) <= -budget) {
      this.closeStream(stream, new Error("The review event stream fell too far behind."));
    }
  }

  /** Close one stream, optionally reporting why. */
  private closeStream(stream: ReviewEventStream, error?: Error) {
    if (!stream || stream.closed) {
      return;
    }
    this.removeStream(stream);
    try {
      if (error) {
        stream.controller.error(error);
      } else {
        stream.controller.close();
      }
    } catch {
      // Already torn down by the transport.
    }
  }

  /** Forget one stream exactly once. */
  private removeStream(stream: ReviewEventStream) {
    if (!stream || stream.closed) {
      return;
    }
    stream.closed = true;
    this.streams.delete(stream);
  }

  // -- Responses ------------------------------------------------------------------------

  private headers(extra: HeadersInit = {}) {
    const headers = new Headers(REVIEW_SECURITY_HEADERS);
    new Headers(extra).forEach((value, key) => headers.set(key, value));
    return headers;
  }

  private json(value: unknown, status = 200) {
    return new Response(JSON.stringify(value), {
      status,
      headers: this.headers({ "content-type": "application/json; charset=utf-8" }),
    });
  }

  /**
   * Answer one failure in the shape every review route uses.
   *
   * The message comes from the shared catalog unless the producer supplied a more specific
   * one, so a client never has to invent wording for a code (G4).
   */
  /**
   * Answer one failure with its code and catalog sentence.
   *
   * `message` is only for sentences this surface composes itself from no session or caller
   * text; anything that arrived from a session stays out of the response.
   */
  private failure(
    code: ReviewHttpFailureCode,
    details: { message?: string; currentGeneration?: string } = {},
  ) {
    const body: ReviewHttpFailure = {
      ok: false,
      code,
      message: details.message ?? reviewErrorMessage(code),
      ...(details.currentGeneration ? { currentGeneration: details.currentGeneration } : {}),
    };
    return this.json(body, REVIEW_ERROR_STATUS[code]);
  }

  /** Report one resource read failure with the code that says how it failed. */
  private resourceFailure(error: unknown) {
    if (error instanceof ReviewResourceReadError) {
      // A source read failure's message carries the reader's error text (VCS stderr,
      // absolute paths); the session keeps it, the client gets the catalog sentence.
      return this.failure(error.code);
    }
    if (error instanceof ReviewGenerationRetiredError) {
      return this.failure("stale-generation", { currentGeneration: error.currentGeneration });
    }
    return this.failure("resource-unavailable");
  }

  /** Refuse one range, telling the client the size it should have asked within. */
  private rangeNotSatisfiable(size: number | undefined) {
    return new Response(null, {
      status: REVIEW_ERROR_STATUS["invalid-range"],
      headers: this.headers(size === undefined ? {} : { "content-range": `bytes */${size}` }),
    });
  }
}

/** Return whether one body was explicitly sent as JSON. */
function hasJsonContentType(request: Request) {
  return (
    request.headers.get("content-type")?.split(";", 1)[0]?.trim().toLowerCase() ===
    "application/json"
  );
}

/**
 * Parse one single-range `Range` header.
 *
 * Only the one form this surface serves — `bytes=start-` or `bytes=start-end`. Multi-range
 * and suffix ranges are not supported and are refused rather than approximated, because a
 * client that asked for something it will not get should be told so.
 */
export function parseByteRange(header: string): { start: number; end?: number } | undefined {
  const match = /^bytes=(\d{1,15})-(\d{0,15})$/.exec(header.trim());
  if (!match) {
    return undefined;
  }
  const start = Number(match[1]);
  if (!Number.isSafeInteger(start)) {
    return undefined;
  }
  if (match[2] === "") {
    return { start };
  }
  const end = Number(match[2]);
  return Number.isSafeInteger(end) && end >= start ? { start, end } : undefined;
}

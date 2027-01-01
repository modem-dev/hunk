import {
  createNativeSessionBrokerLifecycleClock,
  createSessionBrokerConnection,
  type SessionBrokerConnection as GenericSessionBrokerConnection,
  type SessionBrokerConnectionBridge,
  type SessionBrokerConnectionGeneration,
  type SessionBrokerLifecycleClock,
  type SessionBrokerSocketLike,
} from "@hunk/session-broker";
import type { SessionRegistration, SessionSnapshot } from "@hunk/session-broker-core";
import {
  SESSION_BROKER_SOCKET_PATH,
  resolveSessionBrokerConfig,
  type ResolvedSessionBrokerConfig,
} from "./brokerConfig";
import {
  ensureSessionBrokerAvailable,
  isSessionBrokerHealthy,
  readSessionBrokerLaunchFingerprint,
} from "./brokerLauncher";
import { adaptWebSocket } from "./webSocketAdapter";
import { hunkSessionProtocolParsers } from "./protocolParsers";
import { assessSessionRegistration, fitSessionRegistration } from "./registrationAdmission";
import {
  loadOrCreateHunkSessionBrokerCredentials,
  type HunkSessionBrokerCredentials,
} from "./credentials";
import { HUNK_SESSION_BROKER_APP_ID, HUNK_SESSION_BROKER_APP_REVISION } from "./appContract";
import {
  HUNK_DAEMON_REGISTRATION_REJECTED_MESSAGE,
  HUNK_DAEMON_UPGRADE_WAIT_MESSAGE,
} from "../client/capabilities";
import {
  probeHunkSessionDaemonAdminStatus,
  type HunkDaemonAdminProbe,
} from "../client/daemonAdmin";
import { daemonSkewNotice, type DaemonSkewDirection } from "../client/daemonSkew";
import type {
  HunkSessionCommandResult,
  HunkSessionInfo,
  HunkSessionServerMessage,
  HunkSessionState,
} from "../types";

/** How long one startup attempt waits for an auto-started daemon to answer health. */
export const DAEMON_STARTUP_TIMEOUT_MS = 3_000;
const RECONNECT_DELAY_MS = 3_000;
// A window older than the daemon can never be accepted by it; poll slowly rather than never, so
// a later daemon replacement is still noticed without hammering the incumbent.
const STALE_CLIENT_POLL_DELAY_MS = 30_000;
const HEARTBEAT_INTERVAL_MS = 10_000;
const INCOMPATIBLE_SESSION_CLOSE_CODE = 1008;
// A frame over the daemon's size limit, worded differently by each runtime that enforces it.
const MESSAGE_TOO_BIG_CLOSE_CODE = 1009;
const TRY_AGAIN_LATER_CLOSE_CODE = 1013;
const QUIESCENT_REFUSAL_REASONS = new Set([
  "Session broker authentication required; upgrade Hunk.",
  "Malformed session broker protocol.",
]);
const REGISTRATION_REJECTION_REASONS = new Set([
  "Incompatible session registration.",
  "Incompatible session snapshot.",
]);

type SessionAppBridge = SessionBrokerConnectionBridge<
  HunkSessionServerMessage,
  HunkSessionCommandResult
>;

export interface SessionBrokerClientOptions {
  daemonStartupTimeoutMs?: number;
  reconnectDelayMs?: number;
  /** Reconnect spacing once the daemon is known to be newer than this window. */
  stalePollDelayMs?: number;
  lifecycleClock?: SessionBrokerLifecycleClock;
  /** Observe a terminal connection lifecycle defect through the broker's fixed message. */
  onDefect?: (message: string) => void;
  /** Read the daemon's admin status after a refused hello; injectable for tests. */
  probeDaemonStatus?: (config: ResolvedSessionBrokerConfig) => Promise<HunkDaemonAdminProbe>;
}

/**
 * What the UI needs to know about the daemon link: connected, or disconnected with the notice to
 * keep on screen and, once the admin probe has answered, which side of the skew this window is on.
 */
export type HunkDaemonConnectionState =
  | { status: "connected" }
  | { status: "disconnected"; notice: string; direction: DaemonSkewDirection | "unknown" };

interface ScheduledStartupRetry {
  dispose: () => void;
}

interface StartupAttempt {
  readonly id: symbol;
}

interface ClientConnectionGeneration {
  readonly id: symbol;
}

type IncumbentWait =
  | { kind: "build-skew"; fingerprint: string | null; buildKnown: boolean }
  | {
      kind: "payload";
      fingerprint: string | null;
      /** Refused for its size alone, so a snapshot that shrinks back under the bounds ends it. */
      oversized: boolean;
    };

type StartupLifecycleState =
  | { status: "idle" }
  | {
      status: "attempting";
      attempt: StartupAttempt;
      promise: Promise<void>;
      retry: ScheduledStartupRetry | null;
    }
  | { status: "waiting"; retry: ScheduledStartupRetry }
  | { status: "stopped" };

/** Carry one startup failure to a first-registration wait as an Error with its own message. */
function asRegistrationFailure(error: unknown) {
  if (error instanceof Error) return error;
  return new Error(typeof error === "string" ? error : "Unknown session broker connection error.");
}

/** Reject an unhandled startup lifecycle state at compile time. */
function assertNeverStartupState(_state: never): never {
  throw new Error("Unhandled startup lifecycle state.");
}

/** Identify only known compatibility refusals before producer activation. */
export function isQuiescentUpgradeRefusal(event: {
  code: number;
  reason: string;
  authenticated?: boolean;
}) {
  return (
    event.authenticated === false &&
    event.code === INCOMPATIBLE_SESSION_CLOSE_CODE &&
    QUIESCENT_REFUSAL_REASONS.has(event.reason)
  );
}

/**
 * Identify a daemon that completed the hello and then refused this window's payload.
 *
 * The revision matched, so the reconnect loop must keep running (a replacement daemon can accept
 * the same payload), but the user has to be told: nothing else about this close is visible.
 */
export function isRegistrationRejection(event: {
  code: number;
  reason: string;
  authenticated?: boolean;
}) {
  return (
    event.authenticated === true &&
    event.code === INCOMPATIBLE_SESSION_CLOSE_CODE &&
    REGISTRATION_REJECTION_REASONS.has(event.reason)
  );
}

/**
 * Identify a daemon that completed the hello and then refused a registration too large for it.
 *
 * An oversized frame (1009) or a retained-bytes refusal (1013) carries no reason a client can
 * match on — the latter also covers daemon-wide capacity, which frees up as other sessions leave.
 * Only the session's own size settles it: a registration over a per-session bound is refused by
 * the same daemon every time, so it waits like any other payload refusal instead of resending.
 */
export function isOversizedRegistrationRejection(
  event: { code: number; authenticated?: boolean },
  admission: () => { ok: boolean },
) {
  return (
    event.authenticated === true &&
    (event.code === MESSAGE_TOO_BIG_CLOSE_CODE || event.code === TRY_AGAIN_LATER_CLOSE_CODE) &&
    !admission().ok
  );
}

/** The concrete broker client bound to Hunk's session contracts. */
export type HunkSessionBrokerClient = SessionBrokerClient;

/** Keep one running Hunk session registered with the local session broker daemon. */
export class SessionBrokerClient {
  private connection: GenericSessionBrokerConnection<
    HunkSessionInfo,
    HunkSessionState,
    SessionBrokerSocketLike,
    HunkSessionServerMessage,
    HunkSessionCommandResult
  > | null = null;
  private bridge: SessionAppBridge | null = null;
  private startupState: StartupLifecycleState = { status: "idle" };
  private connectionGeneration: ClientConnectionGeneration | null = null;
  private lastConnectionWarning: string | null = null;
  private credentials: HunkSessionBrokerCredentials | null = null;
  private incumbentWait: IncumbentWait | null = null;
  private connectionState: HunkDaemonConnectionState = { status: "connected" };
  /** What the daemon is sent for `registration`: the same, or without a catalog it cannot hold. */
  private publishedRegistration: SessionRegistration<HunkSessionInfo>;
  private readonly noticeListeners = new Set<(notice: string | null) => void>();
  private readonly lifecycleClock: SessionBrokerLifecycleClock;
  /** Whether a daemon has accepted this client once; settles every first-registration wait. */
  private everRegistered = false;
  private firstRegistrationFailure: Error | null = null;
  private readonly registrationWaiters = new Set<{
    resolve: () => void;
    reject: (error: Error) => void;
  }>();

  constructor(
    private registration: SessionRegistration<HunkSessionInfo>,
    private snapshot: SessionSnapshot<HunkSessionState>,
    private timing: SessionBrokerClientOptions = {},
  ) {
    this.lifecycleClock = timing.lifecycleClock ?? createNativeSessionBrokerLifecycleClock();
    this.publishedRegistration = fitSessionRegistration(registration, snapshot);
  }

  start() {
    if (process.env.HUNK_MCP_DISABLE === "1") {
      this.settleFirstRegistration(
        new Error("The session daemon is disabled for this process (HUNK_MCP_DISABLE=1)."),
      );
      return;
    }

    const state = this.startupState;
    switch (state.status) {
      case "idle":
        return this.beginStartupAttempt();
      case "attempting":
        return state.promise;
      case "waiting":
        return this.beginStartupAttempt(state.retry);
      case "stopped":
        return;
      default:
        return assertNeverStartupState(state);
    }
  }

  stop() {
    const state = this.startupState;
    switch (state.status) {
      case "idle":
        break;
      case "attempting":
        state.retry?.dispose();
        break;
      case "waiting":
        state.retry.dispose();
        break;
      case "stopped":
        break;
      default:
        assertNeverStartupState(state);
    }

    this.startupState = { status: "stopped" };
    this.connectionGeneration = null;
    this.connection?.stop();
    this.connection = null;
    this.settleFirstRegistration(new Error("The session broker client stopped."));
  }

  getRegistration() {
    return this.registration;
  }

  /** The snapshot this client registers with and keeps the daemon updated to. */
  getSnapshot() {
    return this.snapshot;
  }

  /** Whether the daemon was offered this review's contents, which its browser page reads. */
  offersReviewResources() {
    return this.publishedRegistration.info.reviewCatalog !== undefined;
  }

  /**
   * Resolve once a daemon first accepts this session, or reject with the first reason it cannot:
   * the daemon could not start or its port belongs to another process, the daemon is a different
   * build, or it refused the review. Reconnects after the first registration never settle it.
   *
   * A caller that waits reports the failure itself, so the console warning for that same failure
   * is skipped. The client keeps retrying in the background until the caller stops it.
   */
  waitForFirstRegistration(): Promise<void> {
    if (this.everRegistered) return Promise.resolve();
    if (this.firstRegistrationFailure) return Promise.reject(this.firstRegistrationFailure);
    return new Promise<void>((resolve, reject) => {
      this.registrationWaiters.add({ resolve, reject });
    });
  }

  /**
   * Settle every pending first-registration wait: `null` for registered, otherwise the failure.
   * Returns whether any wait was pending, which means a caller now owns reporting the failure.
   */
  private settleFirstRegistration(failure: Error | null) {
    if (this.everRegistered) return false;
    if (failure === null) this.everRegistered = true;
    else this.firstRegistrationFailure ??= failure;
    if (this.registrationWaiters.size === 0) return false;
    const waiters = [...this.registrationWaiters];
    this.registrationWaiters.clear();
    for (const waiter of waiters) {
      if (failure) waiter.reject(failure);
      else waiter.resolve();
    }
    return true;
  }

  /** The current daemon link state, for surfaces that render it. */
  getConnectionState(): HunkDaemonConnectionState {
    return this.connectionState;
  }

  /**
   * Subscribe to the sticky connection notice. The listener receives the current value at once
   * and `null` whenever the link reaches connected; the UI keeps the last non-null text on screen.
   */
  subscribeConnectionNotice(listener: (notice: string | null) => void) {
    this.noticeListeners.add(listener);
    listener(this.connectionState.status === "connected" ? null : this.connectionState.notice);
    return () => {
      this.noticeListeners.delete(listener);
    };
  }

  /** Publish one link state and its notice to subscribers, or to the console when none listen. */
  private setConnectionState(state: HunkDaemonConnectionState) {
    const previousNotice =
      this.connectionState.status === "connected" ? null : this.connectionState.notice;
    this.connectionState = state;
    const notice = state.status === "connected" ? null : state.notice;
    if (notice === previousNotice) return;
    if (this.noticeListeners.size === 0) {
      // A caller awaiting the first registration reports the failure that settles its wait.
      if (notice !== null && this.registrationWaiters.size === 0) this.warnUnavailable(notice);
      return;
    }
    for (const listener of this.noticeListeners) listener(notice);
  }

  /** Ask the daemon which build it is and refine the refused-hello notice by direction. */
  private refineRefusalNotice(
    config: ResolvedSessionBrokerConfig,
    wait: Extract<IncumbentWait, { kind: "build-skew" }>,
    isCurrent: () => boolean,
  ) {
    const probe = this.timing.probeDaemonStatus ?? probeHunkSessionDaemonAdminStatus;
    void probe(config).then(
      (result) => {
        if (!isCurrent() || this.incumbentWait !== wait) return;
        // "Unavailable" is the one answer worth asking again for: it means the probe itself did
        // not land. A daemon that refuses the admin scope has answered definitively.
        wait.buildKnown = result.kind !== "unavailable";
        const { direction, notice } = daemonSkewNotice(result);
        this.setConnectionState({ status: "disconnected", notice, direction });
        this.settleFirstRegistration(new Error(notice));
      },
      () => {
        // The generic notice already stands; retry against this incumbent on the next refusal.
        this.settleFirstRegistration(new Error(HUNK_DAEMON_UPGRADE_WAIT_MESSAGE));
      },
    );
  }

  replaceSession(
    registration: SessionRegistration<HunkSessionInfo>,
    snapshot: SessionSnapshot<HunkSessionState>,
  ) {
    // Let the connection validate/send first. If it throws, the client keeps
    // serving the previous registration and snapshot as one coherent pair.
    const wait = this.incumbentWait;
    const published = fitSessionRegistration(registration, snapshot);
    this.connection?.replaceSession(published, snapshot);
    this.publishedRegistration = published;
    this.registration = registration;
    this.snapshot = snapshot;
    // Release only the refusal this replacement retries, after the local pair commits. A newer
    // reentrant refusal must survive; a snapshot update releases only a size refusal it brings
    // back under the bounds.
    if (wait?.kind === "payload" && this.incumbentWait === wait) this.incumbentWait = null;
  }

  private resolveConfig() {
    return resolveSessionBrokerConfig();
  }

  /** Return whether one startup attempt still owns commits for this live client. */
  private isStartupAttemptCurrent(attempt: StartupAttempt) {
    const state = this.startupState;
    switch (state.status) {
      case "attempting":
        return state.attempt === attempt;
      case "idle":
      case "waiting":
      case "stopped":
        return false;
      default:
        return assertNeverStartupState(state);
    }
  }

  /** Load credentials as foreign work so tests can hold its settlement deterministically. */
  private loadCredentials() {
    return loadOrCreateHunkSessionBrokerCredentials();
  }

  private async ensureDaemonAndConnect(attempt: StartupAttempt) {
    const isCommitAuthorized = () => this.isStartupAttemptCurrent(attempt);
    const config = this.resolveConfig();
    await this.ensureDaemonAvailable(config, isCommitAuthorized);
    if (!isCommitAuthorized()) return;
    if (!this.credentials) {
      const credentials = await this.loadCredentials();
      if (!isCommitAuthorized()) return;
      this.credentials = credentials;
    }
    if (!isCommitAuthorized()) return;
    this.connect(config);
  }

  private async ensureDaemonAvailable(
    config: ResolvedSessionBrokerConfig,
    isCommitAuthorized: () => boolean = () => true,
  ) {
    await ensureSessionBrokerAvailable({
      config,
      timeoutMs: this.timing.daemonStartupTimeoutMs ?? DAEMON_STARTUP_TIMEOUT_MS,
      lifecycleClock: this.lifecycleClock,
      isCommitAuthorized,
    });
    if (!isCommitAuthorized()) return;

    // Minimal health proves only liveness. Compatibility and identity are established by the
    // signed websocket hello; an unverifiable incumbent is never signalled or replaced by PID.
  }

  setBridge(bridge: SessionAppBridge | null) {
    this.bridge = bridge;
    this.connection?.setBridge(bridge);
  }

  updateSnapshot(snapshot: SessionSnapshot<HunkSessionState>) {
    this.snapshot = snapshot;
    // Notes count against the same bound as the registration, so adding or removing them can
    // change whether the review's resource catalog still fits beside them.
    const published = fitSessionRegistration(this.registration, snapshot);
    if (published === this.publishedRegistration) {
      this.connection?.updateSnapshot(snapshot);
    } else {
      this.connection?.replaceSession(published, snapshot);
      this.publishedRegistration = published;
    }
    // A size refusal outlives every snapshot that is still too large, but notes removed from a
    // review near the bound can bring the pair back under it; the next reconnect then registers.
    const wait = this.incumbentWait;
    if (
      wait?.kind === "payload" &&
      wait.oversized &&
      assessSessionRegistration(this.publishedRegistration, snapshot).ok
    ) {
      this.incumbentWait = null;
    }
  }

  private connect(config: ResolvedSessionBrokerConfig) {
    if (this.startupState.status === "stopped" || this.connection) return;
    if (!this.credentials) return;

    const clientGeneration: ClientConnectionGeneration = {
      id: Symbol("broker-connection"),
    };
    let connection!: GenericSessionBrokerConnection<
      HunkSessionInfo,
      HunkSessionState,
      SessionBrokerSocketLike,
      HunkSessionServerMessage,
      HunkSessionCommandResult
    >;
    const isConnectionCurrent = (brokerGeneration?: SessionBrokerConnectionGeneration) =>
      this.startupState.status !== "stopped" &&
      this.connectionGeneration === clientGeneration &&
      this.connection === connection &&
      (!brokerGeneration || connection.isGenerationCurrent(brokerGeneration));

    connection = createSessionBrokerConnection<
      HunkSessionInfo,
      HunkSessionState,
      SessionBrokerSocketLike,
      HunkSessionServerMessage,
      HunkSessionCommandResult
    >({
      url: `${config.wsOrigin}${SESSION_BROKER_SOCKET_PATH}`,
      createSocket: (url) => adaptWebSocket(new WebSocket(url)),
      registration: this.publishedRegistration,
      snapshot: this.snapshot,
      bridge: this.bridge,
      protocolParsers: hunkSessionProtocolParsers,
      producerAuthentication: {
        appId: HUNK_SESSION_BROKER_APP_ID,
        appRevision: HUNK_SESSION_BROKER_APP_REVISION,
        credential: this.credentials.producer,
        daemon: {
          keyId: this.credentials.daemonIdentity.keyId,
          publicKey: this.credentials.daemonPublicKey,
        },
      },
      heartbeatIntervalMs: HEARTBEAT_INTERVAL_MS,
      reconnectDelayMs: this.timing.reconnectDelayMs ?? RECONNECT_DELAY_MS,
      lifecycleClock: this.lifecycleClock,
      prepareReconnect: async (brokerGeneration) => {
        const isCommitAuthorized = () => isConnectionCurrent(brokerGeneration);
        if (!isCommitAuthorized()) return;
        if (
          this.connectionState.status === "disconnected" &&
          this.connectionState.direction === "client-older"
        ) {
          await this.lifecycleClock.delay(
            this.timing.stalePollDelayMs ?? STALE_CLIENT_POLL_DELAY_MS,
          );
          if (!isCommitAuthorized()) return;
        }
        const wait = this.incumbentWait;
        if (wait) {
          const healthy = await isSessionBrokerHealthy(config);
          if (!isCommitAuthorized()) return;
          // A replacement can release payload waiting without changing the socket generation.
          // Never let an older health result reinstate that wait or clear a newer refusal.
          const currentWait = this.incumbentWait;
          if (currentWait) {
            const currentFingerprint = readSessionBrokerLaunchFingerprint(config);
            if (!isCommitAuthorized()) return;
            // Metadata is only a generation-change hint. Null-to-null remains quiescent too;
            // the signed hello still owns compatibility and identity after a retry.
            if (currentWait !== wait || (healthy && currentFingerprint === wait.fingerprint)) {
              throw new Error(
                currentWait.kind === "payload"
                  ? HUNK_DAEMON_REGISTRATION_REJECTED_MESSAGE
                  : HUNK_DAEMON_UPGRADE_WAIT_MESSAGE,
              );
            }
            this.incumbentWait = null;
          }
        }
        await this.ensureDaemonAvailable(config, isCommitAuthorized);
        if (!isCommitAuthorized()) return;
      },
      resolveClose: (event, brokerGeneration) => {
        if (!isConnectionCurrent(brokerGeneration)) return { reconnect: false };
        const preAuthenticationRefusal = isQuiescentUpgradeRefusal(event);
        if (preAuthenticationRefusal) {
          const fingerprint = readSessionBrokerLaunchFingerprint(config);
          // One incumbent, one probe: a running daemon's build cannot change, so re-asking on
          // every reconnect would only churn caller sessions and overwrite the refined notice
          // with the generic one. A different launch fingerprint means a different daemon.
          const previousWait = this.incumbentWait;
          const wait: Extract<IncumbentWait, { kind: "build-skew" }> =
            previousWait?.kind === "build-skew" && previousWait.fingerprint === fingerprint
              ? previousWait
              : { kind: "build-skew", fingerprint, buildKnown: false };
          this.incumbentWait = wait;
          if (wait !== previousWait) {
            this.setConnectionState({
              status: "disconnected",
              notice: HUNK_DAEMON_UPGRADE_WAIT_MESSAGE,
              direction: "unknown",
            });
            this.refineRefusalNotice(config, wait, () => isConnectionCurrent(brokerGeneration));
          } else if (!wait.buildKnown) {
            // A probe that never landed would otherwise leave this window on the generic notice
            // for the incumbent's whole life — including when the daemon is the newer build and
            // closing older windows cannot help. Retry without disturbing the notice on screen.
            this.refineRefusalNotice(config, wait, () => isConnectionCurrent(brokerGeneration));
          }
        } else if (
          isRegistrationRejection(event) ||
          isOversizedRegistrationRejection(event, () =>
            assessSessionRegistration(this.publishedRegistration, this.snapshot),
          )
        ) {
          // Publish ownership before subscribers can synchronously replace the review or stop.
          this.incumbentWait = {
            kind: "payload",
            fingerprint: readSessionBrokerLaunchFingerprint(config),
            oversized: !isRegistrationRejection(event),
          };
          this.setConnectionState({
            status: "disconnected",
            notice: HUNK_DAEMON_REGISTRATION_REJECTED_MESSAGE,
            direction: "unknown",
          });
          this.settleFirstRegistration(new Error(HUNK_DAEMON_REGISTRATION_REJECTED_MESSAGE));
        }
        // Notices reach subscribers through the link state; the generic warning channel stays
        // for the console fallback only.
        return { reconnect: true };
      },
      onConnected: (brokerGeneration) => {
        if (!isConnectionCurrent(brokerGeneration)) return;
        this.incumbentWait = null;
        this.lastConnectionWarning = null;
        this.setConnectionState({ status: "connected" });
        this.settleFirstRegistration(null);
      },
      onWarning: (message, brokerGeneration) => {
        if (!isConnectionCurrent(brokerGeneration)) return;
        // Health-only payload polls retain the actionable notice without repeating it in the
        // console or suggesting that a build upgrade will fix review-size limits.
        if (
          this.incumbentWait?.kind === "payload" &&
          (message === HUNK_DAEMON_REGISTRATION_REJECTED_MESSAGE ||
            message === HUNK_DAEMON_UPGRADE_WAIT_MESSAGE)
        )
          return;
        if (this.settleFirstRegistration(new Error(message))) {
          this.lastConnectionWarning = message;
          return;
        }
        this.warnUnavailable(message);
      },
      onDefect: this.timing.onDefect,
    });

    this.connectionGeneration = clientGeneration;
    this.connection = connection;
    try {
      connection.start();
    } catch (error) {
      try {
        connection.stop();
      } catch {
        // Preserve the synchronous startup failure even when best-effort cleanup also fails.
      }
      if (this.connection === connection && this.connectionGeneration === clientGeneration) {
        this.connection = null;
        this.connectionGeneration = null;
      }
      throw error;
    }
  }

  /** Begin one startup attempt while preserving any automatic retry already in flight. */
  private beginStartupAttempt(retry?: ScheduledStartupRetry) {
    const attempt: StartupAttempt = { id: Symbol("broker-startup") };
    let resolveWork!: () => void;
    let rejectWork!: (error: unknown) => void;
    const work = new Promise<void>((resolve, reject) => {
      resolveWork = resolve;
      rejectWork = reject;
    });
    let promise: Promise<void>;
    promise = work
      .catch((error) => this.handleStartupFailure(promise, attempt, error))
      .finally(() => this.handleStartupSettlement(promise, attempt));
    // Publish the complete authoritative state before foreign startup work can synchronously stop
    // or otherwise invalidate this attempt.
    this.startupState = { status: "attempting", attempt, promise, retry: retry ?? null };
    try {
      void Promise.resolve(this.ensureDaemonAndConnect(attempt)).then(resolveWork, rejectWork);
    } catch (error) {
      rejectWork(error);
    }
    return promise;
  }

  /** Warn for the current failed attempt and retain or schedule exactly one retry. */
  private handleStartupFailure(promise: Promise<void>, attempt: StartupAttempt, error: unknown) {
    const state = this.startupState;
    switch (state.status) {
      case "attempting":
        if (state.promise !== promise || state.attempt !== attempt) return;
        if (!state.retry) {
          const retry = this.createStartupRetry();
          // Publish retry ownership before the warning side effect so a reentrant stop clears the
          // exact handle and cannot be overwritten when the callback returns.
          this.startupState = { status: "attempting", attempt, promise, retry };
        }
        if (this.settleFirstRegistration(asRegistrationFailure(error))) {
          this.lastConnectionWarning = asRegistrationFailure(error).message;
          return;
        }
        this.warnUnavailable(error);
        return;
      case "idle":
      case "waiting":
      case "stopped":
        return;
      default:
        assertNeverStartupState(state);
    }
  }

  /** Move the current settled attempt to idle or back to its retained retry wait. */
  private handleStartupSettlement(promise: Promise<void>, attempt: StartupAttempt) {
    const state = this.startupState;
    switch (state.status) {
      case "attempting":
        if (state.promise === promise && state.attempt === attempt) {
          this.startupState = state.retry
            ? { status: "waiting", retry: state.retry }
            : { status: "idle" };
        }
        return;
      case "idle":
      case "waiting":
      case "stopped":
        return;
      default:
        assertNeverStartupState(state);
    }
  }

  /** Schedule one automatic startup retry and preserve its original deadline and identity. */
  private createStartupRetry(delayMs = this.timing.reconnectDelayMs ?? RECONNECT_DELAY_MS) {
    let retry: ScheduledStartupRetry;
    const dispose = this.lifecycleClock.schedule(
      () => this.handleStartupRetryDeadline(retry),
      delayMs,
    );
    retry = { dispose };
    return retry;
  }

  /** Consume only the retry whose deadline fired, then start or join the current attempt. */
  private handleStartupRetryDeadline(retry: ScheduledStartupRetry) {
    const state = this.startupState;
    switch (state.status) {
      case "waiting":
        if (state.retry !== retry) return;
        this.startupState = { status: "idle" };
        this.start();
        return;
      case "attempting":
        if (state.retry !== retry) return;
        this.startupState = {
          status: "attempting",
          attempt: state.attempt,
          promise: state.promise,
          retry: null,
        };
        return;
      case "idle":
      case "stopped":
        return;
      default:
        assertNeverStartupState(state);
    }
  }

  private warnUnavailable(error: unknown) {
    const message =
      error instanceof Error
        ? error.message
        : typeof error === "string"
          ? error
          : "Unknown session broker connection error.";
    if (message === this.lastConnectionWarning) {
      return;
    }

    // The incumbent-wait message recurs on every poll while a subscriber already shows the sticky
    // notice for it; only genuine faults (spawn failure, port conflict) belong in the console.
    if (
      message === HUNK_DAEMON_UPGRADE_WAIT_MESSAGE &&
      this.noticeListeners.size > 0 &&
      this.connectionState.status === "disconnected"
    ) {
      return;
    }

    this.lastConnectionWarning = message;
    console.error(`[session:broker] ${message}`);
  }
}

/**
 * Bounds how long each session API action may take, for the daemon and its HTTP clients alike.
 *
 * The daemon gives a session the dispatch timeout to answer a command. Clients wait that long plus
 * a margin, so the daemon's own answer or error always arrives before the client gives up.
 */
import { DEFAULT_SESSION_BROKER_LIMITS } from "@hunk/session-broker-core";
import type { SessionDaemonAction } from "./protocol";

/** Bound one daemon HTTP exchange that waits for no session. */
export const HUNK_SESSION_DAEMON_HTTP_TIMEOUT_MS = 5_000;

const DEFAULT_DISPATCH_TIMEOUT_MS = DEFAULT_SESSION_BROKER_LIMITS.defaultCommandTimeoutMs;
const LONG_DISPATCH_TIMEOUT_MS = 30_000;

/** How long the daemon waits for the session, by action. Actions it answers alone are zero. */
export const SESSION_ACTION_DISPATCH_TIMEOUT_MS = {
  list: 0,
  get: 0,
  context: 0,
  // Patch bodies are read back from the session one bounded resource at a time.
  review: LONG_DISPATCH_TIMEOUT_MS,
  navigate: DEFAULT_DISPATCH_TIMEOUT_MS,
  reload: LONG_DISPATCH_TIMEOUT_MS,
  "comment-add": DEFAULT_DISPATCH_TIMEOUT_MS,
  "comment-apply": LONG_DISPATCH_TIMEOUT_MS,
  "comment-edit": DEFAULT_DISPATCH_TIMEOUT_MS,
  "comment-list": 0,
  "comment-rm": DEFAULT_DISPATCH_TIMEOUT_MS,
  "comment-clear": DEFAULT_DISPATCH_TIMEOUT_MS,
  "highlight-add": DEFAULT_DISPATCH_TIMEOUT_MS,
  "highlight-clear": DEFAULT_DISPATCH_TIMEOUT_MS,
  open: DEFAULT_DISPATCH_TIMEOUT_MS,
} as const satisfies Record<SessionDaemonAction, number>;

/** Return how long an HTTP client should wait for one session API action. */
export function sessionActionHttpTimeoutMs(action: SessionDaemonAction) {
  return SESSION_ACTION_DISPATCH_TIMEOUT_MS[action] + HUNK_SESSION_DAEMON_HTTP_TIMEOUT_MS;
}

/** The longest any client waits, so a caller session outlives the slowest answer it must sign. */
export const LONGEST_SESSION_ACTION_HTTP_TIMEOUT_MS =
  Math.max(...Object.values(SESSION_ACTION_DISPATCH_TIMEOUT_MS)) +
  HUNK_SESSION_DAEMON_HTTP_TIMEOUT_MS;

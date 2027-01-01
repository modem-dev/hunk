/**
 * Remembers which windows the daemon turned away, so `hunk session list` can say why an open
 * review is missing instead of reporting that nothing is running.
 *
 * A refused window keeps running with a notice in its own status bar, but its socket is closed
 * and it holds no session, so nothing else in the daemon knows it exists. Entries are kept per
 * process, since one window can open several reviews in turn: an entry lasts until that process
 * registers a review, has another one refused, or exits. Only bounded identity text and the
 * reason are kept, never the refused payload.
 */
import { brokerWireParsers } from "@hunk/session-broker-core";
import { HUNK_DAEMON_REGISTRATION_REJECTED_MESSAGE } from "../client/daemonMessages";
import type { HunkSessionRegistration, HunkSessionSnapshot, RefusedSession } from "../types";
import { isRunningPid } from "./brokerLauncher";
import {
  assessSessionRegistration,
  describeOversizedSessionRegistration,
} from "./registrationAdmission";

/** Most refused windows remembered at once; the oldest makes room for the newest. */
export const MAX_REFUSED_SESSIONS = 64;

/** Reported when the review fits on its own but the daemon's shared budget is spent. */
export const HUNK_DAEMON_FULL_MESSAGE =
  "The session daemon has no room for another review. Close other Hunk windows.";

/** Explain one refusal from the payload the daemon refused. */
export function describeRegistrationRefusal(
  registrationInput: unknown,
  snapshotInput: unknown,
  result: "invalid" | "capacity-exceeded",
) {
  try {
    const admission = assessSessionRegistration(
      registrationInput as HunkSessionRegistration,
      snapshotInput as HunkSessionSnapshot,
    );
    if (!admission.ok) return describeOversizedSessionRegistration(admission);
  } catch {
    // An unreadable payload has no size to report; the generic reason below still holds.
  }
  return result === "capacity-exceeded"
    ? HUNK_DAEMON_FULL_MESSAGE
    : HUNK_DAEMON_REGISTRATION_REJECTED_MESSAGE;
}

export class RegistrationRefusals {
  private readonly refusals = new Map<number, RefusedSession>();

  constructor(private readonly isProcessRunning: (pid: number) => boolean = isRunningPid) {}

  /** Remember one refused registration, unless it does not even say which window sent it. */
  record(registrationInput: unknown, reason: string = HUNK_DAEMON_REGISTRATION_REJECTED_MESSAGE) {
    const registration = registrationInput as Partial<HunkSessionRegistration> | null | undefined;
    const sessionId = brokerWireParsers.parseRequiredString(registration?.sessionId);
    const pid = brokerWireParsers.parsePositiveInt(registration?.pid);
    const cwd = brokerWireParsers.parseRequiredString(registration?.cwd);
    const repoRoot = brokerWireParsers.parseRequiredString(registration?.repoRoot);
    const title = brokerWireParsers.parseRequiredString(registration?.info?.title);
    if (sessionId === null || pid === null || cwd === null || title === null) return;

    this.refusals.delete(pid);
    this.refusals.set(pid, {
      sessionId,
      pid,
      title,
      cwd,
      ...(repoRoot === null ? {} : { repoRoot }),
      reason,
    });
    if (this.refusals.size > MAX_REFUSED_SESSIONS) {
      this.refusals.delete(this.refusals.keys().next().value!);
    }
  }

  /** Drop one window's refusal once it registers a review. */
  forget(registrationInput: unknown) {
    const pid = (registrationInput as Partial<HunkSessionRegistration> | null)?.pid;
    if (pid !== undefined) this.refusals.delete(pid);
  }

  /** List the refused windows that are still open, forgetting the ones that exited. */
  list(): RefusedSession[] {
    for (const pid of this.refusals.keys()) {
      if (!this.isProcessRunning(pid)) this.refusals.delete(pid);
    }
    return [...this.refusals.values()];
  }

  /** Forget everything, as the daemon shuts down. */
  clear() {
    this.refusals.clear();
  }
}

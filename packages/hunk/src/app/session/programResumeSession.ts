/**
 * Keeps one interactive review resumable by the terminal it runs in.
 *
 * A terminal that supports the Program Resume Protocol restarts Hunk after the terminal itself
 * restarts (an update, a crash, a reboot) by running the command Hunk reported. Hunk reports
 * `hunk resume <session-id>` with the launch directory, and keeps a state file under that id
 * holding the review input and the reviewer's and agent's state. The command therefore changes
 * only when a reload moves the session to another directory; what changes is the file behind it.
 *
 * These flows converge here:
 * - launch: prune old state files, save this session's, then report the command;
 * - a session reload, a view preference change, a selection move, or a note change: save again;
 * - getting the terminal back after Ctrl-Z or `$EDITOR`: report again, because another program
 *   may have replaced the record meanwhile;
 * - the user quitting: clear the record and remove the file;
 * - the terminal ending Hunk (SIGHUP, SIGTERM, a closed pty): save and leave the record alone,
 *   because that is the moment the terminal needs it.
 *
 * The session id doubles as the daemon session id, so an agent that was driving the review with
 * `hunk session *` keeps addressing the same session after the restart.
 *
 * Deliberately elsewhere: the wire format and token (`core/process/programResume`), the file
 * layout (`resumeState`), and what review state is captured and restored (`reviewResumeState`).
 * A session without a token restores what it was given and saves nothing.
 */
import {
  ProgramResumeReporter,
  type ProgramResumeCommand,
  type ProgramResumeReporterDeps,
} from "../../core/process/programResume";
import type { CliInput } from "../../core/run/commandInputs";
import {
  optionsFromPersistedViewPreferences,
  type PersistedViewPreferences,
} from "../../core/run/config";
import type { ReviewResumeState } from "../review/reviewResumeState";
import {
  RESUME_STATE_FORMAT_VERSION,
  isResumableInput,
  pruneResumeStates,
  removeResumeState,
  writeResumeState,
  type ResumeState,
} from "./resumeState";

/** The command name a terminal looks up on `PATH` to bring Hunk back. */
const HUNK_PROGRAM_NAME = "hunk";

/** How long state changes are gathered before one save. */
const SAVE_DELAY_MS = 300;

/**
 * Why a session ended.
 *
 * `user` is a deliberate quit. `terminal` is the terminal going away underneath Hunk, when the
 * record and state must survive for the restart.
 */
export type ProgramResumeEndCause = "user" | "terminal";

/** What the mounted review surface tells the session, and takes from it once at mount. */
export interface ReviewResumeBinding {
  /** The review state a previous process saved, handed to the first review that mounts. */
  takeRestoredReview(): ReviewResumeState | undefined;
  /**
   * Record the input the session now shows and the directory it loads from, after launch and
   * after every reload. A reload can move a session to another checkout.
   */
  recordInput(input: CliInput, cwd: string): void;
  /** Record the layout, theme, and toggles the reviewer currently has. */
  recordViewPreferences(preferences: PersistedViewPreferences): void;
  /**
   * Note that the mounted review's selection or notes changed.
   *
   * `capture` is read when the state is next saved, not on every change: a scroll moves the
   * selection many times between two saves.
   */
  recordReview(capture: () => ReviewResumeState): void;
}

export interface ProgramResumeSession extends ReviewResumeBinding {
  /** The id in the reported command, and the session's daemon identity. */
  readonly sessionId: string;
  /** Save the first state and report the command. Call once, before the renderer starts. */
  start(): void;
  /** Send later reports through the running renderer's frame-ordered writer. */
  setTerminalWriter(write: (sequence: string) => void): void;
  /** Report again after Hunk was stopped or handed the terminal to a child. */
  terminalRegained(): void;
  /** Settle the record and state for the way the session ended. */
  end(cause: ProgramResumeEndCause): void;
}

export interface ProgramResumeSessionOptions {
  /** The terminal's token, already removed from the environment; absent means no reporting. */
  token: string | undefined;
  sessionId: string;
  cwd: string;
  input: CliInput;
  /** Review state loaded by `hunk resume`, restored into the first mounted review. */
  restoredReview?: ReviewResumeState;
  /** Writes a report straight to the terminal, used until a renderer supplies its own writer. */
  write: (sequence: string) => void;
  env?: NodeJS.ProcessEnv;
}

export interface ProgramResumeSessionDeps extends ProgramResumeReporterDeps {
  setTimer?: (callback: () => void, delayMs: number) => unknown;
  clearTimer?: (timer: unknown) => void;
}

/** Create the resume bookkeeping for one interactive review process. */
export function createProgramResumeSession(
  options: ProgramResumeSessionOptions,
  deps: ProgramResumeSessionDeps = {},
): ProgramResumeSession {
  const env = options.env ?? process.env;
  const pid = deps.pid ?? process.pid;
  const now = deps.now ?? (() => Date.now());
  const setTimer =
    deps.setTimer ??
    ((callback, delayMs) => {
      const timer = setTimeout(callback, delayMs);
      // A pending save never keeps a quitting process alive; `end` flushes it.
      timer.unref?.();
      return timer;
    });
  const clearTimer =
    deps.clearTimer ?? ((timer) => clearTimeout(timer as ReturnType<typeof setTimeout>));
  const reporter = options.token
    ? new ProgramResumeReporter(options.token, options.write, { pid, now })
    : undefined;

  let input = options.input;
  let cwd = options.cwd;
  let viewPreferences: PersistedViewPreferences | undefined;
  let restoredReview = options.restoredReview;
  // Until a review mounts and reports its own state, the state to keep is the one loaded.
  let captureReview: (() => ReviewResumeState | undefined) | undefined = () =>
    options.restoredReview;
  let started = false;
  let ended = false;
  /** True while the terminal holds a record backed by a state file on disk. */
  let resumable = false;
  let pendingSave: unknown;

  /** The command that reopens this session, run in the directory its review loads from. */
  const currentCommand = (): ProgramResumeCommand => ({
    argv: [HUNK_PROGRAM_NAME, "resume", options.sessionId],
    cwd,
  });

  /** Build the state file content for what the session shows right now. */
  const currentState = (): ResumeState => {
    const review = captureReview?.();

    return {
      formatVersion: RESUME_STATE_FORMAT_VERSION,
      sessionId: options.sessionId,
      pid,
      savedAt: new Date(now()).toISOString(),
      cwd,
      input: viewPreferences
        ? ({
            ...input,
            options: { ...input.options, ...optionsFromPersistedViewPreferences(viewPreferences) },
          } as CliInput)
        : input,
      ...(review ? { review } : {}),
    };
  };

  /** Drop the scheduled save, because one is happening now or nothing is left to save. */
  const cancelPendingSave = () => {
    if (pendingSave !== undefined) {
      clearTimer(pendingSave);
      pendingSave = undefined;
    }
  };

  /** Write the state file now. Returns false when it could not be written. */
  const save = () => {
    cancelPendingSave();
    return writeResumeState(currentState(), env);
  };

  /** Stop being resumable: no record in the terminal, no state on disk. */
  const withdraw = () => {
    cancelPendingSave();
    reporter?.clear();
    if (resumable) {
      removeResumeState(options.sessionId, env);
    }
    resumable = false;
  };

  /**
   * Bring the record and state file in line with the current input.
   *
   * A reload can swap the review for one Hunk cannot reopen, and back. The record is withdrawn
   * for as long as the session shows such an input, so a restart never resumes an older review
   * in its place.
   */
  const reconcile = ({ saveNow = false }: { saveNow?: boolean } = {}) => {
    if (!reporter || !started || ended) {
      return;
    }

    if (!isResumableInput(input)) {
      withdraw();
      return;
    }

    if (!resumable) {
      // The file is saved before the first report, so a record never names state that is not
      // on disk. A state directory that cannot be written leaves the session unreported.
      if (!save()) {
        return;
      }
      resumable = true;
      reporter.report(currentCommand());
      return;
    }

    if (saveNow) {
      save();
    } else if (pendingSave === undefined) {
      pendingSave = setTimer(() => {
        pendingSave = undefined;
        save();
      }, SAVE_DELAY_MS);
    }
    // Unchanged, and so not sent, unless a reload moved the session to another directory.
    reporter.report(currentCommand());
  };

  return {
    sessionId: options.sessionId,

    start() {
      if (started || !reporter) {
        return;
      }
      started = true;
      pruneResumeStates(env, now());
      reconcile();
    },

    setTerminalWriter(write) {
      reporter?.setWriter(write);
    },

    terminalRegained() {
      if (resumable && !ended) {
        reporter?.reportAgain();
      }
    },

    end(cause) {
      if (ended) {
        return;
      }

      if (cause === "user") {
        withdraw();
      } else if (resumable) {
        save();
      }
      cancelPendingSave();
      ended = true;
    },

    takeRestoredReview() {
      const restored = restoredReview;
      restoredReview = undefined;
      return restored;
    },

    recordInput(nextInput, nextCwd) {
      if (nextInput === input && nextCwd === cwd) {
        return;
      }
      const moved = nextCwd !== cwd;
      input = nextInput;
      cwd = nextCwd;
      // A new directory changes the reported command, so the state it names is saved first.
      reconcile({ saveNow: moved });
    },

    recordViewPreferences(preferences) {
      viewPreferences = preferences;
      reconcile();
    },

    recordReview(capture) {
      captureReview = capture;
      reconcile();
    },
  };
}

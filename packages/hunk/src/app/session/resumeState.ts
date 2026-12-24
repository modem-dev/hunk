/**
 * Reads and writes the state file behind `hunk resume <session-id>`.
 *
 * A terminal that restarts Hunk runs only the short command Hunk reported; everything that
 * command needs to show the same review is in this file: the review input, the directory it was
 * launched in, and the reviewer's and agent's state. The terminal never reads the file.
 *
 * Each running session writes its own file, named by its session id, under Hunk's state directory
 * (`$XDG_STATE_HOME/hunk/resume`, owner-only). A file exists only while a terminal could resume
 * the session: it is removed when the user quits, and one that was neither saved nor loaded for
 * thirty days is pruned, because a terminal never says when it drops a record.
 *
 * Path policy stays in `core/run/paths`; what goes into the review part of the file is owned by
 * `app/review/reviewResumeState`, and when the file is written by `programResumeSession`.
 */
import {
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { uptime } from "node:os";
import { isAbsolute, join } from "node:path";
import type { CliInput, CommonOptions } from "../../core/run/commandInputs";
import { canReloadInput } from "../../core/run/inputReload";
import { resolveUserStateDir } from "../../core/run/paths";
import { parseReviewResumeState, type ReviewResumeState } from "../review/reviewResumeState";

/** Version of the state file layout; a file with another version is treated as absent. */
export const RESUME_STATE_FORMAT_VERSION = 1;

/** How long an untouched state file is kept, counted from its last save or load. */
export const RESUME_STATE_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;

const STATE_FILE_SUFFIX = ".json";
const SESSION_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** Everything one state file holds. */
export interface ResumeState {
  formatVersion: typeof RESUME_STATE_FORMAT_VERSION;
  /** The session's daemon identity, which is also the id in `hunk resume <id>`. */
  sessionId: string;
  /** The process that last saved the file. While it is alive, it still owns the session id. */
  pid: number;
  savedAt: string;
  /** Directory the review was launched in; relative paths in `input` resolve against it. */
  cwd: string;
  input: CliInput;
  review?: ReviewResumeState;
}

/**
 * Return whether a value is a session id Hunk generates.
 *
 * The id becomes a file name, so only the exact lowercase UUID shape is accepted: a value with a
 * path separator or `..` can never name a file outside the state directory.
 */
export function isResumeSessionId(value: string) {
  return SESSION_ID_PATTERN.test(value);
}

/**
 * Return whether a review can be brought back by running Hunk again.
 *
 * Only a review Hunk can reopen from files or VCS state qualifies. A patch read from stdin has
 * nothing to reread, a pager run belongs to the command that piped into it, and `difftool` pairs
 * are temporary files Git deletes when the tool exits.
 */
export function isResumableInput(input: CliInput) {
  return canReloadInput(input) && input.options.pager !== true && input.kind !== "difftool";
}

/** Who last saved a session's state, as recorded in its state file. */
export interface ResumeOwner {
  pid: number;
  /** ISO time of the last save. */
  savedAt: string;
}

/** Injectable process facts, so tests decide which pids run and when the machine booted. */
export interface ResumeOwnerDeps {
  selfPid?: number;
  kill?: (pid: number, signal: 0) => unknown;
  /** Milliseconds since the Unix epoch. */
  now?: () => number;
  /** Seconds since the machine booted. */
  uptimeSeconds?: () => number;
}

/**
 * Return whether the process that last saved a session is still running.
 *
 * A live owner still holds the session id with the daemon and still writes the state file. A
 * second `hunk resume` of the same id must then continue under a new id instead of fighting the
 * first for both. After a terminal restart the owner is gone, which is the case that keeps the id.
 *
 * A pid alone does not identify the owner, because the system hands a pid to a new process once
 * the old one exits. Two facts rule out the common impostors, the way Vim's swap files do:
 * - A state saved before the machine booted was saved by a process that cannot be running now,
 *   whatever holds its pid today.
 * - A process this user may not signal is someone else's. Hunk's own processes are always the
 *   user's, so that pid was reused too.
 *
 * What remains is a pid reused by another of the user's processes within one boot, which needs
 * the pid counter to wrap; that resume continues under a new id.
 */
export function isResumeOwnerAlive(owner: ResumeOwner, deps: ResumeOwnerDeps = {}) {
  const selfPid = deps.selfPid ?? process.pid;
  const kill = deps.kill ?? process.kill.bind(process);
  const now = deps.now ?? (() => Date.now());
  const uptimeSeconds = deps.uptimeSeconds ?? uptime;

  if (!Number.isInteger(owner.pid) || owner.pid <= 0 || owner.pid === selfPid) {
    return false;
  }

  const savedAt = Date.parse(owner.savedAt);
  const bootedAt = now() - uptimeSeconds() * 1000;
  if (Number.isFinite(savedAt) && Number.isFinite(bootedAt) && savedAt < bootedAt) {
    return false;
  }

  try {
    kill(owner.pid, 0);
    return true;
  } catch {
    // ESRCH: nothing has that pid. EPERM: another user's process has it.
    return false;
  }
}

/** Resolve the directory holding every session's state file. */
export function resolveResumeStateDir(env: NodeJS.ProcessEnv = process.env) {
  const stateDir = resolveUserStateDir(env);
  return stateDir ? join(stateDir, "hunk", "resume") : undefined;
}

/** Resolve one session's state file, or undefined when the id or state directory is unusable. */
function resolveResumeStatePath(sessionId: string, env: NodeJS.ProcessEnv) {
  const dir = resolveResumeStateDir(env);
  return dir && isResumeSessionId(sessionId)
    ? join(dir, `${sessionId}${STATE_FILE_SUFFIX}`)
    : undefined;
}

/** Return whether a value is a plain JSON object. */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Return whether a value is absent or a string. */
function isOptionalString(value: unknown): value is string | undefined {
  return value === undefined || typeof value === "string";
}

/** Return whether a value is absent or a list of strings. */
function isOptionalStringList(value: unknown): value is string[] | undefined {
  return (
    value === undefined ||
    (Array.isArray(value) && value.every((entry) => typeof entry === "string"))
  );
}

/**
 * Read saved review options, keeping scalar values and the two list-valued options.
 *
 * Config resolution validates each option's meaning when the resumed launch runs; this only
 * refuses shapes no option has, and drops the launch-only flags a resumed terminal review never
 * carries.
 */
function parseSavedOptions(value: unknown): CommonOptions | undefined {
  if (!isRecord(value)) {
    return undefined;
  }

  const options: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (key === "pager" || key === "web" || key === "open") {
      continue;
    }
    if (typeof entry === "string" || typeof entry === "number" || typeof entry === "boolean") {
      options[key] = entry;
    } else if (key === "extensionPaths" && isOptionalStringList(entry)) {
      options[key] = entry;
    } else if (
      key === "extensionSelectionOverrides" &&
      Array.isArray(entry) &&
      entry.every(
        (override) =>
          isRecord(override) &&
          typeof override.id === "string" &&
          typeof override.enabled === "boolean",
      )
    ) {
      options[key] = entry;
    } else {
      return undefined;
    }
  }

  return options as CommonOptions;
}

/** Read a saved review input, accepting only the shapes `isResumableInput` allows to be saved. */
function parseSavedInput(value: unknown): CliInput | undefined {
  if (!isRecord(value)) {
    return undefined;
  }

  const options = parseSavedOptions(value.options);
  if (!options) {
    return undefined;
  }

  switch (value.kind) {
    case "vcs": {
      const endpoints = value.rangeEndpoints;
      if (typeof value.staged !== "boolean" || !isOptionalStringList(value.pathspecs)) {
        return undefined;
      }
      const shared = {
        kind: "vcs" as const,
        staged: value.staged,
        ...(value.pathspecs ? { pathspecs: value.pathspecs } : {}),
        options,
      };
      if (endpoints !== undefined) {
        return isRecord(endpoints) &&
          typeof endpoints.from === "string" &&
          typeof endpoints.to === "string" &&
          value.range === undefined &&
          value.mergeBase === undefined
          ? { ...shared, rangeEndpoints: { from: endpoints.from, to: endpoints.to } }
          : undefined;
      }
      if (!isOptionalString(value.range)) {
        return undefined;
      }
      if (value.mergeBase !== undefined) {
        // Dropping an unreadable flag would silently resume a different comparison.
        return value.mergeBase === true && value.range !== undefined
          ? { ...shared, range: value.range, mergeBase: true }
          : undefined;
      }
      return { ...shared, ...(value.range === undefined ? {} : { range: value.range }) };
    }
    case "show":
      return isOptionalString(value.ref) && isOptionalStringList(value.pathspecs)
        ? {
            kind: "show",
            ...(value.ref === undefined ? {} : { ref: value.ref }),
            ...(value.pathspecs ? { pathspecs: value.pathspecs } : {}),
            options,
          }
        : undefined;
    case "stash-show":
      return isOptionalString(value.ref)
        ? { kind: "stash-show", ...(value.ref === undefined ? {} : { ref: value.ref }), options }
        : undefined;
    case "diff":
      return typeof value.left === "string" && typeof value.right === "string"
        ? { kind: "diff", left: value.left, right: value.right, options }
        : undefined;
    case "patch":
      return typeof value.file === "string" && value.file !== "-" && value.text === undefined
        ? { kind: "patch", file: value.file, options }
        : undefined;
    default:
      return undefined;
  }
}

/** Parse one state file's content, or return undefined when it cannot be resumed from. */
export function parseResumeState(value: unknown, sessionId: string): ResumeState | undefined {
  if (
    !isRecord(value) ||
    value.formatVersion !== RESUME_STATE_FORMAT_VERSION ||
    value.sessionId !== sessionId ||
    typeof value.cwd !== "string" ||
    !isAbsolute(value.cwd)
  ) {
    return undefined;
  }

  const input = parseSavedInput(value.input);
  if (!input || !isResumableInput(input)) {
    return undefined;
  }

  const review = parseReviewResumeState(value.review);
  return {
    formatVersion: RESUME_STATE_FORMAT_VERSION,
    sessionId,
    pid: typeof value.pid === "number" && Number.isInteger(value.pid) ? value.pid : 0,
    savedAt: typeof value.savedAt === "string" ? value.savedAt : "",
    cwd: value.cwd,
    input,
    ...(review ? { review } : {}),
  };
}

/**
 * Load one session's state, or undefined when there is nothing usable to resume from.
 *
 * Loading counts as use, so the file's age restarts and a session resumed after a long break
 * still finds it. Loading changes nothing else, so resuming the same id twice reads the same
 * state.
 */
export function readResumeState(
  sessionId: string,
  env: NodeJS.ProcessEnv = process.env,
): ResumeState | undefined {
  const path = resolveResumeStatePath(sessionId, env);
  if (!path) {
    return undefined;
  }

  let state: ResumeState | undefined;
  try {
    state = parseResumeState(JSON.parse(readFileSync(path, "utf8")), sessionId);
  } catch {
    return undefined;
  }

  if (state) {
    try {
      const now = new Date();
      utimesSync(path, now, now);
    } catch {
      // Age tracking is best effort; the state itself was read.
    }
  }

  return state;
}

/**
 * Save one session's state with owner-only permissions. Returns false when it could not be saved.
 *
 * The file is staged beside its destination and renamed into place, so a reader, or a restart
 * that lands mid-save, sees the previous complete state or the new one.
 */
export function writeResumeState(state: ResumeState, env: NodeJS.ProcessEnv = process.env) {
  const dir = resolveResumeStateDir(env);
  const path = resolveResumeStatePath(state.sessionId, env);
  if (!dir || !path) {
    return false;
  }

  const tempPath = `${path}.${process.pid}.tmp`;
  try {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    writeFileSync(tempPath, JSON.stringify(state), { encoding: "utf8", mode: 0o600 });
    renameSync(tempPath, path);
    return true;
  } catch {
    try {
      rmSync(tempPath, { force: true });
    } catch {
      // Nothing was published; a leftover temp file is pruned by age with the rest.
    }
    return false;
  }
}

/** Remove one session's state, when the user ends the session it could have resumed. */
export function removeResumeState(sessionId: string, env: NodeJS.ProcessEnv = process.env) {
  const path = resolveResumeStatePath(sessionId, env);
  if (!path) {
    return;
  }

  try {
    rmSync(path, { force: true });
  } catch {
    // An undeletable file is pruned by age later.
  }
}

/** Remove every state file, and stray temp file, that was not saved or loaded recently. */
export function pruneResumeStates(
  env: NodeJS.ProcessEnv = process.env,
  now = Date.now(),
  maxAgeMs = RESUME_STATE_MAX_AGE_MS,
) {
  const dir = resolveResumeStateDir(env);
  if (!dir) {
    return;
  }

  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return;
  }

  for (const name of names) {
    if (!name.endsWith(STATE_FILE_SUFFIX) && !name.endsWith(".tmp")) {
      continue;
    }
    const path = join(dir, name);
    try {
      if (now - statSync(path).mtimeMs > maxAgeMs) {
        rmSync(path, { force: true });
      }
    } catch {
      // A file that vanished or cannot be inspected is left for a later prune.
    }
  }
}

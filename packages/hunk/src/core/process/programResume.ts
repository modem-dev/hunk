/**
 * Reports the command that brings this Hunk process back after its terminal restarts, using the
 * Program Resume Protocol (OSC 7577).
 *
 * A terminal that supports the protocol puts a random token in the environment of each pane's
 * first process. A program proves it knows the token by ending every report with a SHA-256 of the
 * report body and the token, so text that only passes through the terminal (`cat`, a log, `ssh`
 * output) cannot register a command. The terminal decides whether to keep and later run a report;
 * a report is a hint.
 *
 * This module owns the token and the wire format. It does not decide what command Hunk reports or
 * when: `app/session/programResumeSession.ts` owns that.
 *
 * Spec: https://www.superlogical.com/rex/docs/build/program-resume
 */
import { createHash } from "node:crypto";
import { isAbsolute } from "node:path";

/** Environment variable through which the terminal hands its token to a pane's first process. */
export const PROGRAM_RESUME_TOKEN_ENV = "OSC7577_TOKEN";

/** Sizes every conforming terminal accepts; a longer report may be ignored whole. */
const MAX_SEQUENCE_BYTES = 2048;
const MAX_ARGV_ELEMENTS = 64;

/** C0, DEL, and C1 controls, none of which the protocol can carry in an argument or path. */
const CONTROL_CHARACTER = /[\u0000-\u001f\u007f-\u009f]/;

/** One resume command: the argument list to run, and the directory to run it in. */
export interface ProgramResumeCommand {
  /** The program first, as a bare command name or an absolute path. */
  argv: readonly string[];
  /** Absolute working directory the command depends on. */
  cwd?: string;
}

/** Who sends one report: the owning process, the report time, and the terminal's token. */
export interface ProgramResumeSender {
  token: string;
  pid: number;
  /** Seconds since the Unix epoch. Terminals ignore a report far from their own clock. */
  time: number;
}

/**
 * Remove the token from `env` and return it.
 *
 * Hunk takes the token before it starts any other process, so Git, `$EDITOR`, pagers, extension
 * subprocesses, and the session daemon never inherit it. A child that kept the token could replace
 * Hunk's command or register one of its own, and the daemon would hold it long after the pane
 * that issued it is gone.
 *
 * Removing it from `process.env` is enough for `node:child_process`. `Bun.spawn` reads the launch
 * environment instead, so the entrypoint pairs this with `startBunChildrenFromProcessEnv`.
 */
export function takeProgramResumeToken(env: NodeJS.ProcessEnv = process.env): string | undefined {
  const token = env[PROGRAM_RESUME_TOKEN_ENV];
  delete env[PROGRAM_RESUME_TOKEN_ENV];

  return token || undefined;
}

/**
 * Encode a report of `command`, or return undefined when the protocol cannot carry it.
 *
 * A command is unreportable when an argument holds a control character or a lone surrogate, the
 * program or `cwd` is a relative path, or the report exceeds the size every terminal accepts.
 * The caller then sends `formatProgramResumeClear`, so the terminal does not resume an older
 * command in its place.
 */
export function formatProgramResume(
  command: ProgramResumeCommand,
  sender: ProgramResumeSender,
): string | undefined {
  if (!isReportableCommand(command)) {
    return undefined;
  }

  const pairs = [`argv=${command.argv.map(encodeText).join(",")}`];
  if (command.cwd !== undefined) {
    pairs.push(`cwd=${encodeText(command.cwd)}`);
  }

  const sequence = formatReport(pairs, sender);
  return Buffer.byteLength(sequence, "utf8") <= MAX_SEQUENCE_BYTES ? sequence : undefined;
}

/** Encode a report that removes the sender's command, sent when the user ends the program. */
export function formatProgramResumeClear(sender: ProgramResumeSender): string {
  return formatReport(["clear=1"], sender);
}

/** Frame one report body and append the hash that proves the sender knows the token. */
function formatReport(pairs: readonly string[], sender: ProgramResumeSender) {
  const body = [`pid=${sender.pid}`, `time=${sender.time}`, ...pairs].join(":");
  // A plain SHA-256 with the token last, not an HMAC: the protocol chose it so a shell script can
  // report with `sha256sum`, and the trailing token stops length extension.
  const mac = createHash("sha256").update(`${body}:${sender.token}`, "utf8").digest("hex");

  return `\x1b]7577;${body}:mac=${mac}\x1b\\`;
}

/** Return whether text survives UTF-8 encoding unchanged and holds no control character. */
function isReportableText(text: string) {
  // A lone surrogate has no UTF-8 encoding; Buffer would replace it and change the argument.
  return text.isWellFormed() && !CONTROL_CHARACTER.test(text);
}

/** Return whether the protocol can carry every part of one command. */
function isReportableCommand(command: ProgramResumeCommand) {
  const [program] = command.argv;
  if (program === undefined || command.argv.length > MAX_ARGV_ELEMENTS) {
    return false;
  }

  const isBareName = program.length > 0 && !program.startsWith("-") && !/[\\/]/.test(program);
  if (!isBareName && !isAbsolute(program)) {
    return false;
  }

  if (command.cwd !== undefined && !(isAbsolute(command.cwd) && isReportableText(command.cwd))) {
    return false;
  }

  return command.argv.every(isReportableText);
}

/** Encode one argument or path as standard base64 of its UTF-8 bytes. */
function encodeText(text: string) {
  return Buffer.from(text, "utf8").toString("base64");
}

/** Injectable process facts, so tests report with a fixed pid and clock. */
export interface ProgramResumeReporterDeps {
  pid?: number;
  /** Milliseconds since the Unix epoch. */
  now?: () => number;
}

/**
 * Keeps the terminal's record for this process in step with the command Hunk wants resumed.
 *
 * The terminal holds at most one command per owning process. `report` replaces it when the
 * command changes, `reportAgain` repeats it after Hunk gets the terminal back, and `clear` removes
 * it when the user quits. Nothing here runs when the terminal itself ends Hunk (SIGHUP, SIGTERM, a
 * closed pty): that is when the terminal needs the record, so the caller leaves it in place.
 */
export class ProgramResumeReporter {
  private readonly pid: number;
  private readonly now: () => number;
  /** The command the terminal holds for this process, serialized. Undefined when it holds none. */
  private reported: string | undefined;
  private command: ProgramResumeCommand | undefined;

  constructor(
    private readonly token: string,
    private write: (sequence: string) => void,
    deps: ProgramResumeReporterDeps = {},
  ) {
    this.pid = deps.pid ?? process.pid;
    this.now = deps.now ?? (() => Date.now());
  }

  /**
   * Send later reports through another writer.
   *
   * A running renderer owns the terminal's output, so a report made while it draws has to go
   * through its frame-ordered writer instead of straight to stdout.
   */
  setWriter(write: (sequence: string) => void) {
    this.write = write;
  }

  /** Report `command` unless the terminal already holds exactly it. */
  report(command: ProgramResumeCommand) {
    this.command = command;
    if (JSON.stringify(command) !== this.reported) {
      this.send(command);
    }
  }

  /**
   * Report the current command again even though it has not changed.
   *
   * While Hunk was stopped or had handed the terminal to a child, another program may have
   * replaced Hunk's record in a terminal that keeps only the latest one.
   */
  reportAgain() {
    if (this.command) {
      this.send(this.command);
    }
  }

  /** Remove the record because the user ended Hunk. */
  clear() {
    this.command = undefined;
    if (this.reported !== undefined) {
      this.send(undefined);
    }
  }

  /** Write one report, or a clear when there is no command the protocol can carry. */
  private send(command: ProgramResumeCommand | undefined) {
    const sender: ProgramResumeSender = {
      token: this.token,
      pid: this.pid,
      time: Math.floor(this.now() / 1000),
    };
    const report = command ? formatProgramResume(command, sender) : undefined;

    this.reported = report ? JSON.stringify(command) : undefined;
    this.write(report ?? formatProgramResumeClear(sender));
  }
}

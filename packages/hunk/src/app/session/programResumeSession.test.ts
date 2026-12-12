import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { CliInput } from "../../core/run/commandInputs";
import type { PersistedViewPreferences } from "../../core/run/config";
import type { ReviewResumeState } from "../review/reviewResumeState";
import { createProgramResumeSession } from "./programResumeSession";
import {
  RESUME_STATE_MAX_AGE_MS,
  readResumeState,
  resolveResumeStateDir,
  writeResumeState,
} from "./resumeState";

const SESSION_ID = "0b6f1c1e-52e4-4c7b-9d0a-6a4f5d3c2b1a";
const TOKEN = "session-test-token-0123456789";
const tempDirs: string[] = [];

const DIFF_INPUT: CliInput = {
  kind: "vcs",
  range: "main...HEAD",
  staged: false,
  options: { mode: "auto", theme: "nord", lineNumbers: true },
};
const STDIN_PATCH_INPUT: CliInput = { kind: "patch", file: "-", text: "diff --git", options: {} };

const PREFERENCES: PersistedViewPreferences = {
  mode: "unified",
  theme: "github-light",
  showLineNumbers: false,
  wrapLines: true,
  showHunkHeaders: true,
  showMenuBar: true,
  showAgentNotes: true,
  copyDecorations: false,
  cursorLine: "row",
};

/** Build a review capture that names one selected hunk. */
function createTestReview(hunkIndex: number): ReviewResumeState {
  return {
    selection: { fileKey: "file:abc", filePath: "src/a.ts", hunkIndex },
    showAgentNotes: true,
    liveNotes: [],
    userNotes: [],
    noteFileContentIdentities: {},
  };
}

/** Decode one OSC 7577 report into its keys and decoded argv/cwd. */
function decodeTestReport(sequence: string) {
  const body = /^\x1b\]7577;(.*):mac=[0-9a-f]{64}\x1b\\$/.exec(sequence)?.[1];
  if (body === undefined) throw new Error(`Not a report: ${JSON.stringify(sequence)}`);
  const pairs = Object.fromEntries(body.split(":").map((pair) => pair.split(/=(.*)/s).slice(0, 2)));
  const decode = (value: string) => Buffer.from(value, "base64").toString("utf8");

  return {
    clear: pairs.clear === "1",
    pid: pairs.pid,
    argv: pairs.argv === undefined ? undefined : (pairs.argv as string).split(",").map(decode),
    cwd: pairs.cwd === undefined ? undefined : decode(pairs.cwd as string),
  };
}

/** Create a session with an isolated state home, captured terminal writes, and manual timers. */
function createTestSession(
  options: {
    token?: string | undefined;
    input?: CliInput;
    restoredReview?: ReviewResumeState;
  } = {},
) {
  const stateHome = mkdtempSync(join(tmpdir(), "hunk-resume-session-"));
  tempDirs.push(stateHome);
  const env: NodeJS.ProcessEnv = { XDG_STATE_HOME: stateHome };
  const written: string[] = [];
  const timers: Array<() => void> = [];
  let nowMs = Date.now();
  const session = createProgramResumeSession(
    {
      token: "token" in options ? options.token : TOKEN,
      sessionId: SESSION_ID,
      cwd: process.cwd(),
      input: options.input ?? DIFF_INPUT,
      restoredReview: options.restoredReview,
      write: (sequence) => written.push(sequence),
      env,
    },
    {
      pid: 4242,
      now: () => nowMs,
      setTimer: (callback) => {
        timers.push(callback);
        return callback;
      },
      clearTimer: (timer) => {
        const index = timers.indexOf(timer as () => void);
        if (index >= 0) timers.splice(index, 1);
      },
    },
  );

  return {
    session,
    env,
    written,
    reports: () => written.map(decodeTestReport),
    saved: () => readResumeState(SESSION_ID, env),
    statePath: join(resolveResumeStateDir(env) ?? "", `${SESSION_ID}.json`),
    pendingSaves: () => timers.length,
    runTimers: () => {
      for (const timer of timers.splice(0)) timer();
    },
    advance: (ms: number) => {
      nowMs += ms;
    },
  };
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe("program resume session", () => {
  test("launch saves the state, then reports `hunk resume <session-id>` with the launch directory", () => {
    const { session, reports, saved } = createTestSession();

    session.start();

    expect(reports()).toEqual([
      { clear: false, pid: "4242", argv: ["hunk", "resume", SESSION_ID], cwd: process.cwd() },
    ]);
    expect(saved()).toMatchObject({
      sessionId: SESSION_ID,
      pid: 4242,
      cwd: process.cwd(),
      input: DIFF_INPUT,
    });
  });

  test("the reported command carries no review argument, flag, or path of its own", () => {
    const { session, reports } = createTestSession({
      input: {
        kind: "vcs",
        range: "$(reboot)",
        staged: false,
        pathspecs: ["-- weird path", "a;b"],
        options: { theme: "nord", agentContext: "./notes.json", extensionPaths: ["./x.ts"] },
      },
    });

    session.start();

    // Everything the review needs is in the state file, so one fixed rule can trust the command.
    expect(reports()[0]?.argv).toEqual(["hunk", "resume", SESSION_ID]);
  });

  test("does nothing before start, and start is idempotent", () => {
    const { session, written, statePath } = createTestSession();

    session.recordViewPreferences(PREFERENCES);
    expect(written).toEqual([]);
    expect(existsSync(statePath)).toBe(false);

    session.start();
    session.start();

    expect(written).toHaveLength(1);
  });

  test("never reports a review that cannot be reopened", () => {
    for (const input of [
      STDIN_PATCH_INPUT,
      { ...DIFF_INPUT, options: { pager: true } } as CliInput,
      { kind: "difftool", left: "/tmp/a", right: "/tmp/b", options: {} } as CliInput,
    ]) {
      const { session, written, statePath } = createTestSession({ input });

      session.start();
      session.recordViewPreferences(PREFERENCES);
      session.end("user");

      expect(written).toEqual([]);
      expect(existsSync(statePath)).toBe(false);
    }
  });

  test("without a token it reports and saves nothing, but still hands over restored state", () => {
    const restoredReview = createTestReview(3);
    const { session, written, statePath } = createTestSession({ token: undefined, restoredReview });

    session.start();
    session.recordViewPreferences(PREFERENCES);
    session.terminalRegained();
    session.end("user");

    expect(written).toEqual([]);
    expect(existsSync(statePath)).toBe(false);
    expect(session.takeRestoredReview()).toBe(restoredReview);
    expect(session.takeRestoredReview()).toBeUndefined();
  });

  test("a manual resume without a token leaves the saved state on disk when it quits", () => {
    const { session, env, statePath } = createTestSession({ token: undefined });
    writeResumeState(
      {
        formatVersion: 1,
        sessionId: SESSION_ID,
        pid: 1,
        savedAt: "",
        cwd: process.cwd(),
        input: DIFF_INPUT,
      },
      env,
    );

    session.start();
    session.end("user");

    expect(existsSync(statePath)).toBe(true);
  });

  test("view preference, input, and review changes are saved without reporting again", () => {
    const { session, written, saved, runTimers, pendingSaves } = createTestSession();
    const reloaded: CliInput = { kind: "show", ref: "HEAD~1", options: { theme: "nord" } };
    session.start();

    session.recordViewPreferences(PREFERENCES);
    session.recordInput(reloaded, process.cwd());
    session.recordReview(() => createTestReview(2));

    // Changes are gathered into one save.
    expect(pendingSaves()).toBe(1);
    expect(saved()?.input).toEqual(DIFF_INPUT);

    runTimers();

    expect(saved()?.input).toEqual({
      kind: "show",
      ref: "HEAD~1",
      options: {
        theme: "github-light",
        mode: "unified",
        lineNumbers: false,
        wrapLines: true,
        hunkHeaders: true,
        menuBar: true,
        agentNotes: true,
        copyDecorations: false,
        cursorLine: "row",
      },
    });
    expect(saved()?.review?.selection?.hunkIndex).toBe(2);
    // The command names only the session, so nothing about it changed.
    expect(written).toHaveLength(1);
  });

  test("reads the review when it saves, not on every change", () => {
    const { session, saved, runTimers } = createTestSession();
    let captures = 0;
    let hunkIndex = 0;
    session.start();

    for (hunkIndex = 1; hunkIndex <= 50; hunkIndex += 1) {
      session.recordReview(() => {
        captures += 1;
        return createTestReview(hunkIndex);
      });
    }
    hunkIndex = 50;
    runTimers();

    expect(captures).toBe(1);
    expect(saved()?.review?.selection?.hunkIndex).toBe(50);
  });

  test("keeps the loaded review state on disk until a review mounts and reports its own", () => {
    const { session, saved, runTimers } = createTestSession({
      restoredReview: createTestReview(7),
    });

    session.start();
    session.recordViewPreferences(PREFERENCES);
    runTimers();

    expect(saved()?.review?.selection?.hunkIndex).toBe(7);
  });

  test("the user quitting clears the record and removes the state file", () => {
    const { session, reports, statePath, pendingSaves } = createTestSession();
    session.start();
    session.recordViewPreferences(PREFERENCES);

    session.end("user");

    expect(reports().map((report) => report.clear)).toEqual([false, true]);
    expect(existsSync(statePath)).toBe(false);
    expect(pendingSaves()).toBe(0);
  });

  test("the terminal ending Hunk keeps the record and saves the latest state", () => {
    const { session, written, saved, pendingSaves } = createTestSession();
    session.start();
    session.recordReview(() => createTestReview(5));
    session.recordViewPreferences(PREFERENCES);

    // SIGHUP, SIGTERM, or a closed pty: the save that was still pending must not be lost.
    session.end("terminal");

    expect(written).toHaveLength(1);
    expect(decodeTestReport(written[0] ?? "").clear).toBe(false);
    expect(saved()?.review?.selection?.hunkIndex).toBe(5);
    expect(saved()?.input.options.mode).toBe("unified");
    expect(pendingSaves()).toBe(0);
  });

  test("nothing is reported, cleared, or saved after the session ended", () => {
    const { session, written, saved, runTimers } = createTestSession();
    session.start();
    session.end("terminal");
    const savedAtEnd = saved();

    session.recordInput({ kind: "show", options: {} }, process.cwd());
    session.recordViewPreferences(PREFERENCES);
    session.terminalRegained();
    session.end("user");
    runTimers();

    expect(written).toHaveLength(1);
    expect(saved()).toEqual(savedAtEnd);
  });

  test("getting the terminal back reports the same command again with a fresh time", () => {
    const { session, written, reports, advance } = createTestSession();
    session.start();

    advance(120_000);
    session.terminalRegained();

    expect(reports().map((report) => report.argv)).toEqual([
      ["hunk", "resume", SESSION_ID],
      ["hunk", "resume", SESSION_ID],
    ]);
    expect(written[1]).not.toBe(written[0]);
  });

  test("sends reports through the renderer's writer once it is attached", () => {
    const { session, written } = createTestSession();
    const rendererWrites: string[] = [];
    session.start();

    session.setTerminalWriter((sequence) => rendererWrites.push(sequence));
    session.terminalRegained();

    expect(written).toHaveLength(1);
    expect(rendererWrites).toHaveLength(1);
  });

  test("withdraws the record while a reload shows a review that cannot be reopened", () => {
    const { session, reports, statePath, saved } = createTestSession();
    session.start();

    session.recordInput(STDIN_PATCH_INPUT, process.cwd());

    expect(reports().map((report) => report.clear)).toEqual([false, true]);
    expect(existsSync(statePath)).toBe(false);

    session.terminalRegained();
    expect(reports()).toHaveLength(2);

    const reopened: CliInput = { kind: "show", ref: "HEAD", options: {} };
    session.recordInput(reopened, process.cwd());

    expect(reports().map((report) => report.clear)).toEqual([false, true, false]);
    expect(saved()?.input).toEqual(reopened);
  });

  test("a reload into another directory saves and reports the new directory at once", () => {
    const { session, reports, saved, pendingSaves } = createTestSession();
    const otherCheckout = tmpdir();
    session.start();

    session.recordInput({ kind: "vcs", staged: false, options: {} }, otherCheckout);

    expect(reports().map((report) => report.cwd)).toEqual([process.cwd(), otherCheckout]);
    expect(reports().at(-1)?.argv).toEqual(["hunk", "resume", SESSION_ID]);
    // Saved before the report, so the command and the state it names agree.
    expect(saved()).toMatchObject({ cwd: otherCheckout, input: { kind: "vcs", staged: false } });
    expect(pendingSaves()).toBe(0);
  });

  test("starts reporting when a reload makes an unreopenable launch reopenable", () => {
    const { session, reports, saved } = createTestSession({ input: STDIN_PATCH_INPUT });
    session.start();
    expect(reports()).toEqual([]);

    session.recordInput(DIFF_INPUT, process.cwd());

    expect(reports().map((report) => report.argv)).toEqual([["hunk", "resume", SESSION_ID]]);
    expect(saved()?.input).toEqual(DIFF_INPUT);
  });

  test("does not report a command whose state could not be saved", () => {
    const { session, env, written } = createTestSession();
    // A file where Hunk's state directory belongs makes the state file impossible to write.
    writeFileSync(join(env.XDG_STATE_HOME ?? "", "hunk"), "");

    session.start();
    session.end("user");

    expect(written).toEqual([]);
  });

  test("launch prunes other sessions' state that went unused for thirty days", () => {
    const { session, env } = createTestSession();
    const staleId = "7d1e4c2a-90ab-4cde-8f01-23456789abcd";
    const stalePath = join(resolveResumeStateDir(env) ?? "", `${staleId}.json`);
    writeResumeState(
      {
        formatVersion: 1,
        sessionId: staleId,
        pid: 1,
        savedAt: "",
        cwd: process.cwd(),
        input: DIFF_INPUT,
      },
      env,
    );
    const old = new Date(Date.now() - RESUME_STATE_MAX_AGE_MS - 60_000);
    utimesSync(stalePath, old, old);

    session.start();

    expect(existsSync(stalePath)).toBe(false);
    expect(
      JSON.parse(readFileSync(join(resolveResumeStateDir(env) ?? "", `${SESSION_ID}.json`), "utf8"))
        .sessionId,
    ).toBe(SESSION_ID);
  });
});

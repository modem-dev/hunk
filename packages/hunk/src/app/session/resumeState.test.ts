import { afterEach, describe, expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { CliInput } from "../../core/run/commandInputs";
import {
  RESUME_STATE_FORMAT_VERSION,
  RESUME_STATE_MAX_AGE_MS,
  isResumableInput,
  isResumeOwnerAlive,
  isResumeSessionId,
  parseResumeState,
  pruneResumeStates,
  readResumeState,
  removeResumeState,
  resolveResumeStateDir,
  writeResumeState,
  type ResumeState,
} from "./resumeState";

const SESSION_ID = "0b6f1c1e-52e4-4c7b-9d0a-6a4f5d3c2b1a";
const OTHER_SESSION_ID = "7d1e4c2a-90ab-4cde-8f01-23456789abcd";
const tempDirs: string[] = [];

/** Create an isolated state home, so no test reads or writes the user's own state. */
function createTestEnv(): NodeJS.ProcessEnv {
  const dir = mkdtempSync(join(tmpdir(), "hunk-resume-state-"));
  tempDirs.push(dir);
  return { XDG_STATE_HOME: dir };
}

/** Build one complete state for a ranged VCS review. */
function createTestState(overrides: Partial<ResumeState> = {}): ResumeState {
  return {
    formatVersion: RESUME_STATE_FORMAT_VERSION,
    sessionId: SESSION_ID,
    pid: 4242,
    savedAt: "2026-01-02T03:04:05.000Z",
    cwd: process.cwd(),
    input: {
      kind: "vcs",
      range: "main...HEAD",
      staged: false,
      pathspecs: ["src"],
      options: { mode: "split", theme: "nord", watch: true, extensionPaths: ["./ext.ts"] },
    },
    ...overrides,
  };
}

/** Resolve the file one session's state is stored in. */
function statePath(env: NodeJS.ProcessEnv, sessionId = SESSION_ID) {
  return join(resolveResumeStateDir(env) ?? "", `${sessionId}.json`);
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe("resumable review inputs", () => {
  const options = {};
  const cases: Array<[string, CliInput, boolean]> = [
    ["working tree diff", { kind: "vcs", staged: false, options }, true],
    ["ranged diff", { kind: "vcs", range: "main...HEAD", staged: false, options }, true],
    ["commit", { kind: "show", ref: "HEAD~3", options }, true],
    ["stash entry", { kind: "stash-show", options }, true],
    ["file pair", { kind: "diff", left: "a.txt", right: "b.txt", options }, true],
    ["patch file", { kind: "patch", file: "change.patch", options }, true],
    ["patch from stdin", { kind: "patch", file: "-", text: "diff --git", options }, false],
    ["patch text with no file", { kind: "patch", text: "diff --git", options }, false],
    ["pager run", { kind: "patch", file: "change.patch", options: { pager: true } }, false],
    ["pager chrome on a diff", { kind: "vcs", staged: false, options: { pager: true } }, false],
    [
      "agent context from stdin",
      { kind: "vcs", staged: false, options: { agentContext: "-" } },
      false,
    ],
    ["difftool pair", { kind: "difftool", left: "/tmp/a", right: "/tmp/b", options }, false],
  ];

  for (const [name, input, resumable] of cases) {
    test(`${name} is ${resumable ? "" : "not "}resumable`, () => {
      expect(isResumableInput(input)).toBe(resumable);
    });
  }
});

describe("resume state file", () => {
  test("round-trips a session's state under its id", () => {
    const env = createTestEnv();
    const state = createTestState({
      review: {
        selection: { fileKey: "file:abc", filePath: "src/a.ts", hunkIndex: 2 },
        showAgentNotes: true,
        liveNotes: [],
        userNotes: [],
        noteFileContentIdentities: {},
      },
    });

    expect(writeResumeState(state, env)).toBe(true);

    expect(readResumeState(SESSION_ID, env)).toEqual(state);
    expect(readdirSync(resolveResumeStateDir(env) ?? "")).toEqual([`${SESSION_ID}.json`]);
  });

  test("keeps the file and its directory readable by the owner only", () => {
    if (process.platform === "win32") return;
    const env = createTestEnv();

    writeResumeState(createTestState(), env);

    expect(statSync(statePath(env)).mode & 0o777).toBe(0o600);
    expect(statSync(resolveResumeStateDir(env) ?? "").mode & 0o777).toBe(0o700);
  });

  test("gives each session its own file, so two instances never overwrite each other", () => {
    const env = createTestEnv();

    writeResumeState(createTestState(), env);
    writeResumeState(createTestState({ sessionId: OTHER_SESSION_ID, cwd: tmpdir() }), env);

    expect(readResumeState(SESSION_ID, env)?.cwd).toBe(process.cwd());
    expect(readResumeState(OTHER_SESSION_ID, env)?.cwd).toBe(tmpdir());
  });

  test("loading is repeatable and leaves the state as it was", () => {
    const env = createTestEnv();
    writeResumeState(createTestState(), env);
    const before = readFileSync(statePath(env), "utf8");

    expect(readResumeState(SESSION_ID, env)).toEqual(readResumeState(SESSION_ID, env));
    expect(readFileSync(statePath(env), "utf8")).toBe(before);
  });

  test("answers a missing, unreadable, or foreign file with nothing to resume", () => {
    const env = createTestEnv();
    mkdirSync(resolveResumeStateDir(env) ?? "", { recursive: true });

    expect(readResumeState(SESSION_ID, env)).toBeUndefined();

    writeFileSync(statePath(env), "{ not json");
    expect(readResumeState(SESSION_ID, env)).toBeUndefined();

    // A file copied under another id does not resume as that id.
    writeFileSync(statePath(env), JSON.stringify(createTestState({ sessionId: OTHER_SESSION_ID })));
    expect(readResumeState(SESSION_ID, env)).toBeUndefined();
  });

  test("refuses an id that is not a session id before touching the filesystem", () => {
    const env = createTestEnv();
    const escaping = "../../outside";

    expect(isResumeSessionId(SESSION_ID)).toBe(true);
    for (const id of [
      escaping,
      "",
      "0B6F1C1E-52E4-4C7B-9D0A-6A4F5D3C2B1A",
      `${SESSION_ID}/x`,
      "*",
    ]) {
      expect(isResumeSessionId(id)).toBe(false);
      expect(readResumeState(id, env)).toBeUndefined();
      expect(writeResumeState(createTestState({ sessionId: id }), env)).toBe(false);
    }
    expect(existsSync(resolveResumeStateDir(env) ?? "")).toBe(false);
  });

  test("reports a state directory it cannot write instead of throwing", () => {
    const env = createTestEnv();
    // A file where the `hunk` directory belongs makes the state directory impossible to create.
    writeFileSync(join(env.XDG_STATE_HOME ?? "", "hunk"), "");

    expect(writeResumeState(createTestState(), env)).toBe(false);
    expect(writeResumeState(createTestState(), {})).toBe(false);
  });

  test("removes one session's state and nothing else", () => {
    const env = createTestEnv();
    writeResumeState(createTestState(), env);
    writeResumeState(createTestState({ sessionId: OTHER_SESSION_ID }), env);

    removeResumeState(SESSION_ID, env);
    removeResumeState(SESSION_ID, env);

    expect(readdirSync(resolveResumeStateDir(env) ?? "")).toEqual([`${OTHER_SESSION_ID}.json`]);
  });

  test("prunes state that was not saved or loaded for thirty days", () => {
    const env = createTestEnv();
    const now = Date.now();
    const old = new Date(now - RESUME_STATE_MAX_AGE_MS - 60_000);
    writeResumeState(createTestState(), env);
    writeResumeState(createTestState({ sessionId: OTHER_SESSION_ID }), env);
    const strayTemp = join(resolveResumeStateDir(env) ?? "", `${SESSION_ID}.json.99.tmp`);
    const unrelated = join(resolveResumeStateDir(env) ?? "", "notes.txt");
    writeFileSync(strayTemp, "{");
    writeFileSync(unrelated, "keep");
    for (const path of [statePath(env), strayTemp, unrelated]) utimesSync(path, old, old);

    pruneResumeStates(env, now);

    expect(readdirSync(resolveResumeStateDir(env) ?? "").sort()).toEqual(
      [`${OTHER_SESSION_ID}.json`, "notes.txt"].sort(),
    );
  });

  test("loading an old state restarts its age, so a late resume still finds it next time", () => {
    const env = createTestEnv();
    const now = Date.now();
    const old = new Date(now - RESUME_STATE_MAX_AGE_MS - 60_000);
    writeResumeState(createTestState(), env);
    utimesSync(statePath(env), old, old);

    expect(readResumeState(SESSION_ID, env)).toBeDefined();
    pruneResumeStates(env, now);

    expect(existsSync(statePath(env))).toBe(true);
  });

  test("pruning a state directory that does not exist is a no-op", () => {
    expect(() => pruneResumeStates(createTestEnv())).not.toThrow();
    expect(() => pruneResumeStates({})).not.toThrow();
  });
});

describe("parseResumeState", () => {
  const parse = (overrides: Record<string, unknown>) =>
    parseResumeState({ ...createTestState(), ...overrides }, SESSION_ID);

  test("accepts every resumable input shape", () => {
    const options: CliInput["options"] = { mode: "unified" };
    const inputs: CliInput[] = [
      { kind: "vcs", staged: true, options },
      { kind: "vcs", rangeEndpoints: { from: "v1", to: "v2" }, staged: false, options },
      { kind: "vcs", range: "main", mergeBase: true, staged: false, options },
      { kind: "show", ref: "HEAD~1", pathspecs: ["a b.txt"], options },
      { kind: "stash-show", ref: "stash@{1}", options },
      { kind: "diff", left: "a.txt", right: "b.txt", options },
      { kind: "patch", file: "change.patch", options },
    ];

    for (const input of inputs) {
      expect(parse({ input })?.input).toEqual(input);
    }
  });

  test("rejects another format version, a relative directory, and inputs that are not resumable", () => {
    const rejected: Array<Record<string, unknown>> = [
      { formatVersion: RESUME_STATE_FORMAT_VERSION + 1 },
      { cwd: "relative/dir" },
      { cwd: undefined },
      { input: undefined },
      { input: { kind: "history", options: {} } },
      { input: { kind: "difftool", left: "a", right: "b", options: {} } },
      { input: { kind: "patch", file: "-", options: {} } },
      { input: { kind: "patch", text: "diff --git a b", options: {} } },
      { input: { kind: "vcs", staged: "yes", options: {} } },
      { input: { kind: "vcs", staged: false, range: 7, options: {} } },
      { input: { kind: "vcs", staged: false, range: "a", mergeBase: "yes", options: {} } },
      { input: { kind: "vcs", staged: false, mergeBase: true, options: {} } },
      {
        input: {
          kind: "vcs",
          staged: false,
          range: "a",
          rangeEndpoints: { from: "a", to: "b" },
          options: {},
        },
      },
      { input: { kind: "vcs", staged: false, pathspecs: ["ok", 3], options: {} } },
      { input: { kind: "show", ref: ["HEAD"], options: {} } },
      { input: { kind: "vcs", staged: false } },
      { input: { kind: "vcs", staged: false, options: { theme: { nested: true } } } },
      { input: { kind: "vcs", staged: false, options: { extensionPaths: [1] } } },
      { input: { kind: "vcs", staged: false, options: { agentContext: "-" } } },
    ];

    for (const overrides of rejected) {
      expect(parse(overrides)).toBeUndefined();
    }
  });

  test("never resumes into pager chrome or a browser review", () => {
    const parsed = parse({
      input: { kind: "show", options: { pager: false, web: true, open: false, theme: "nord" } },
    });

    expect(parsed?.input.options).toEqual({ theme: "nord" });
  });

  test("drops fields the input does not define, so a state file cannot smuggle any in", () => {
    const parsed = parse({
      input: { kind: "show", ref: "HEAD", text: "diff --git", extra: true, options: {} },
    });

    expect(parsed?.input).toEqual({ kind: "show", ref: "HEAD", options: {} });
  });

  test("keeps a state whose review part is damaged, without the review", () => {
    expect(parse({ review: "garbage" })?.review).toBeUndefined();
    expect(parse({ review: { liveNotes: [{}] } })?.review?.liveNotes).toEqual([]);
  });
});

describe("isResumeOwnerAlive", () => {
  const NOW = Date.parse("2026-03-01T12:00:00.000Z");
  const BOOTED_AT = NOW - 3_600_000;
  const savedThisBoot = new Date(BOOTED_AT + 60_000).toISOString();
  const savedBeforeBoot = new Date(BOOTED_AT - 60_000).toISOString();
  const running = () => true;
  const failing = (code: string) => () => {
    throw Object.assign(new Error(code), { code });
  };
  /** Ask about pid 4242 on a machine that booted an hour ago. */
  const ownerAlive = (savedAt: string, kill: (pid: number, signal: 0) => unknown) =>
    isResumeOwnerAlive(
      { pid: 4242, savedAt },
      { selfPid: 1, kill, now: () => NOW, uptimeSeconds: () => 3_600 },
    );

  test("a running process that saved the state since boot still owns the session", () => {
    expect(ownerAlive(savedThisBoot, running)).toBe(true);
  });

  test("a pid with no process does not own the session", () => {
    expect(ownerAlive(savedThisBoot, failing("ESRCH"))).toBe(false);
  });

  test("a state saved before the machine booted has no living owner, whoever holds the pid now", () => {
    let asked = false;

    expect(
      ownerAlive(savedBeforeBoot, () => {
        asked = true;
        return true;
      }),
    ).toBe(false);
    // The reboot settles it, so the reused pid is never consulted.
    expect(asked).toBe(false);
  });

  test("a pid now held by another user's process is a reused pid, not the owner", () => {
    expect(ownerAlive(savedThisBoot, failing("EPERM"))).toBe(false);
  });

  test("this process, and a pid that is no pid, never count as another owner", () => {
    expect(isResumeOwnerAlive({ pid: process.pid, savedAt: savedThisBoot })).toBe(false);
    for (const pid of [0, -1, Number.NaN, 1.5]) {
      expect(isResumeOwnerAlive({ pid, savedAt: savedThisBoot }, { kill: running })).toBe(false);
    }
  });

  test("an unreadable save time falls back to the pid alone", () => {
    expect(ownerAlive("", running)).toBe(true);
    expect(ownerAlive("not a date", failing("ESRCH"))).toBe(false);
  });

  test("reads the real process table and boot time by default", () => {
    const savedNow = new Date().toISOString();
    const savedLongAgo = new Date(0).toISOString();

    expect(isResumeOwnerAlive({ pid: process.ppid, savedAt: savedNow })).toBe(true);
    expect(isResumeOwnerAlive({ pid: process.ppid, savedAt: savedLongAgo })).toBe(false);
  });
});

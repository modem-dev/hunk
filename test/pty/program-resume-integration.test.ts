import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { createHash } from "node:crypto";
import { spawn, type ChildProcess } from "node:child_process";
import {
  closeSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createPtyHarness } from "./harness";
import { collectTestPtyOutput, openTestPtyPair } from "./rawPty";

// These tests stand in for a terminal that supports the Program Resume Protocol (OSC 7577):
// they hand Hunk a token, read the raw reports it writes to the PTY, end it the way a restarting
// terminal does, and run the reported command again the way a terminal restores it.

const harness = createPtyHarness();
const roots: string[] = [];
const children: ChildProcess[] = [];
const masters: number[] = [];
const TOKEN = "pty-test-token-0123456789abcdef";
const RENDERED_LINE = /this is a very long wrapped line/;

setDefaultTimeout(60_000);

afterEach(async () => {
  for (const child of children.splice(0)) {
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
  }
  for (const master of masters.splice(0)) {
    try {
      closeSync(master);
    } catch {
      // Already closed by the test.
    }
  }
  harness.cleanup();
  roots.splice(0).forEach((root) => rmSync(root, { recursive: true, force: true }));
});

interface TestReport {
  pid: number;
  clear: boolean;
  argv?: string[];
  cwd?: string;
}

/** Decode every OSC 7577 report in raw PTY output, failing on one the token does not verify. */
function decodeTestReports(output: string): TestReport[] {
  const reports: TestReport[] = [];
  for (const match of output.matchAll(/\x1b\]7577;([^\x1b\x07]*):mac=([0-9a-f]{64})\x1b\\/g)) {
    const [, body = "", mac] = match;
    // A terminal ignores a report whose hash it cannot reproduce from its own token.
    expect(createHash("sha256").update(`${body}:${TOKEN}`).digest("hex")).toBe(mac ?? "");
    expect(body).not.toContain(TOKEN);

    const pairs = Object.fromEntries(
      body.split(":").map((pair) => {
        const separator = pair.indexOf("=");
        return [pair.slice(0, separator), pair.slice(separator + 1)];
      }),
    );
    const decode = (value: string) => Buffer.from(value, "base64").toString("utf8");
    expect(Math.abs(Number(pairs.time) - Date.now() / 1000)).toBeLessThan(60);

    reports.push({
      pid: Number(pairs.pid),
      clear: pairs.clear === "1",
      ...(pairs.argv === undefined ? {} : { argv: pairs.argv.split(",").map(decode) }),
      ...(pairs.cwd === undefined ? {} : { cwd: decode(pairs.cwd) }),
    });
  }

  return reports;
}

/** Wait for a child to exit and return how it ended. */
function waitForTestExit(child: ChildProcess, timeoutMs = 10_000) {
  if (child.exitCode !== null || child.signalCode !== null) {
    return Promise.resolve({ code: child.exitCode, signal: child.signalCode });
  }

  return new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error(`Timed out waiting for process ${child.pid} to exit.`)),
      timeoutMs,
    );
    child.once("exit", (code, signal) => {
      clearTimeout(timer);
      resolve({ code, signal });
    });
  });
}

/** Poll until `read` returns a value, for state another process writes shortly after an event. */
async function waitForTestValue<T>(read: () => T | undefined, what: string, timeoutMs = 10_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = read();
    if (value !== undefined) return value;
    await Bun.sleep(25);
  }
  throw new Error(`Timed out waiting for ${what}.`);
}

/** Create the isolated homes one simulated terminal pane's Hunk runs with. */
function createTestPane() {
  const stateHome = mkdtempSync(join(tmpdir(), "hunk-resume-pty-state-"));
  roots.push(stateHome);
  const resumeDir = join(stateHome, "hunk", "resume");

  return {
    env: {
      XDG_STATE_HOME: stateHome,
      XDG_CONFIG_HOME: harness.createIsolatedConfigHome(),
      HUNK_MCP_DISABLE: "1",
      HUNK_DISABLE_UPDATE_NOTICE: "1",
      TERM: "xterm-256color",
    },
    stateFiles: () => (existsSync(resumeDir) ? readdirSync(resumeDir) : []),
    readState: (sessionId: string) => {
      const path = join(resumeDir, `${sessionId}.json`);
      return existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : undefined;
    },
  };
}

/** Start Hunk on a PTY the test owns, the way a terminal starts a pane's program. */
function startTestHunk(
  args: string[],
  options: { cwd: string; env: Record<string, string | undefined>; token?: string },
) {
  const { master, slave } = openTestPtyPair({ rows: 24, columns: 120 });
  // `exec` keeps the child's pid on Hunk itself, as the owning process of its reports.
  const child = spawn("/bin/sh", ["-c", `exec ${harness.buildHunkCommand(args)}`], {
    cwd: options.cwd,
    stdio: [slave, slave, slave],
    env: {
      ...process.env,
      ...options.env,
      OSC7577_TOKEN: options.token,
    },
  });
  closeSync(slave);
  children.push(child);
  masters.push(master);

  return {
    child,
    output: collectTestPtyOutput(master),
    press: (keys: string) => writeSync(master, keys),
  };
}

describe.skipIf(process.platform === "win32")("program resume over a real PTY", () => {
  test("a hangup keeps the record and state, the reported command restores the review, and quitting clears both", async () => {
    const fixture = harness.createLongWrapFilePair();
    const pane = createTestPane();
    const launchCwd = realpathSync(fixture.dir);

    // 1. Launch: the review reports how to bring itself back before it draws.
    const first = startTestHunk(["diff", "--files", "before.ts", "after.ts", "--no-extensions"], {
      cwd: fixture.dir,
      env: pane.env,
      token: TOKEN,
    });
    const launched = await first.output.waitFor(
      (text) => RENDERED_LINE.test(text) && decodeTestReports(text).length > 0,
      "the first report and frame",
    );
    const [report] = decodeTestReports(launched);
    const sessionId = report?.argv?.[2] ?? "";

    expect(report).toEqual({
      pid: first.child.pid ?? -1,
      clear: false,
      argv: ["hunk", "resume", sessionId],
      cwd: launchCwd,
    });
    expect(sessionId).toMatch(/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/);
    expect(launched.indexOf("\x1b]7577;")).toBeLessThan(launched.search(RENDERED_LINE));
    expect(pane.stateFiles()).toEqual([`${sessionId}.json`]);
    expect(pane.readState(sessionId)).toMatchObject({
      sessionId,
      pid: first.child.pid,
      cwd: launchCwd,
      input: { kind: "diff", left: "before.ts", right: "after.ts" },
    });

    // 2. The reviewer changes the view; the state file follows without a new report.
    first.press("l");
    await waitForTestValue(
      () => (pane.readState(sessionId)?.input.options.lineNumbers === false ? true : undefined),
      "the line-number toggle to be saved",
    );
    expect(decodeTestReports(first.output.text())).toHaveLength(1);

    // 3. The terminal goes away: Hunk exits without clearing, and the state stays.
    first.child.kill("SIGHUP");
    expect(await waitForTestExit(first.child)).toEqual({ code: 0, signal: null });
    expect(decodeTestReports(first.output.text()).some((sent) => sent.clear)).toBe(false);
    expect(pane.stateFiles()).toEqual([`${sessionId}.json`]);

    // 4. The terminal restarts and runs the reported command, here from another directory, as a
    //    terminal that ignores the `cwd` key would.
    const elsewhere = mkdtempSync(join(tmpdir(), "hunk-resume-pty-elsewhere-"));
    roots.push(elsewhere);
    const resumed = startTestHunk(report?.argv?.slice(1) ?? [], {
      cwd: elsewhere,
      env: pane.env,
      token: `${TOKEN}`,
    });
    const restored = await resumed.output.waitFor(
      (text) => RENDERED_LINE.test(text) && decodeTestReports(text).length > 0,
      "the resumed review's report and frame",
    );

    // The resumed process reports again, under the same session id and launch directory.
    expect(decodeTestReports(restored)).toEqual([
      {
        pid: resumed.child.pid ?? -1,
        clear: false,
        argv: ["hunk", "resume", sessionId],
        cwd: launchCwd,
      },
    ]);
    // It owns the state now, with the view the reviewer left.
    const takenOver = await waitForTestValue(() => {
      const state = pane.readState(sessionId);
      return state?.pid === resumed.child.pid ? state : undefined;
    }, "the resumed process to take over the state file");
    expect(takenOver.input).toMatchObject({ kind: "diff", left: "before.ts", right: "after.ts" });
    expect(takenOver.input.options.lineNumbers).toBe(false);
    expect(pane.stateFiles()).toEqual([`${sessionId}.json`]);

    // 5. The reviewer quits: the record is cleared and the state removed.
    await Bun.sleep(300);
    resumed.press("q");
    expect(await waitForTestExit(resumed.child)).toEqual({ code: 0, signal: null });
    const finalReports = decodeTestReports(resumed.output.text());
    expect(finalReports.at(-1)).toEqual({ pid: resumed.child.pid ?? -1, clear: true });
    expect(pane.stateFiles()).toEqual([]);
  });

  test("a terminal without the protocol gets no report and no state file", async () => {
    const fixture = harness.createLongWrapFilePair();
    const pane = createTestPane();

    const hunk = startTestHunk(["diff", "--files", "before.ts", "after.ts", "--no-extensions"], {
      cwd: fixture.dir,
      env: pane.env,
    });
    await hunk.output.waitFor((text) => RENDERED_LINE.test(text), "the first frame");
    await Bun.sleep(300);
    hunk.press("q");

    expect(await waitForTestExit(hunk.child)).toEqual({ code: 0, signal: null });
    expect(hunk.output.text()).not.toContain("\x1b]7577;");
    expect(pane.stateFiles()).toEqual([]);
  });

  test("a review that cannot be reopened is never reported", async () => {
    const fixture = harness.createLongWrapFilePair();
    const pane = createTestPane();

    // Pager chrome marks a run that belongs to the command that piped into it.
    const hunk = startTestHunk(
      ["diff", "--files", "before.ts", "after.ts", "--pager", "--no-extensions"],
      { cwd: fixture.dir, env: pane.env, token: TOKEN },
    );
    await hunk.output.waitFor((text) => RENDERED_LINE.test(text), "the first frame");
    await Bun.sleep(300);
    hunk.press("q");

    expect(await waitForTestExit(hunk.child)).toEqual({ code: 0, signal: null });
    expect(hunk.output.text()).not.toContain("\x1b]7577;");
    expect(pane.stateFiles()).toEqual([]);
  });

  test("an editor Hunk hands the terminal to never sees the token, and Hunk reports again afterwards", async () => {
    const fixture = harness.createLongWrapFilePair();
    const pane = createTestPane();
    const seenByEditor = join(fixture.dir, "editor-env.txt");
    const editor = join(fixture.dir, "editor.mjs");
    writeFileSync(
      editor,
      `import { writeFileSync } from "node:fs";
writeFileSync(${JSON.stringify(seenByEditor)}, process.env.OSC7577_TOKEN === undefined ? "absent" : "present");
`,
    );

    const hunk = startTestHunk(["diff", "--files", "before.ts", "after.ts", "--no-extensions"], {
      cwd: fixture.dir,
      env: { ...pane.env, EDITOR: `"${process.execPath}" "${editor}"` },
      token: TOKEN,
    });
    await hunk.output.waitFor(
      (text) => RENDERED_LINE.test(text) && decodeTestReports(text).length === 1,
      "the first report and frame",
    );

    await Bun.sleep(300);
    hunk.press("e");
    const seen = await waitForTestValue(
      () => (existsSync(seenByEditor) ? readFileSync(seenByEditor, "utf8") : undefined),
      "the editor to run",
    );
    const afterEditor = await hunk.output.waitFor(
      (text) => decodeTestReports(text).length === 2,
      "the report after the editor returned",
    );

    expect(seen).toBe("absent");
    const [beforeEditor, again] = decodeTestReports(afterEditor);
    expect(again).toEqual(beforeEditor as TestReport);

    hunk.press("q");
    expect(await waitForTestExit(hunk.child)).toEqual({ code: 0, signal: null });
  });
});

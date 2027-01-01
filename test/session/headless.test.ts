import { afterAll, afterEach, describe, expect, test } from "bun:test";
import type { Subprocess } from "bun";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  HUNK_REVIEW_CAPABILITY_HEADER,
  parseReviewCapabilityFragment,
} from "../../packages/hunk/src/session/reviewHttpProtocol";
import { MAX_REVIEW_NOTE_BYTES } from "../../packages/hunk/src/core/review/noteSize";
import { HUNK_REVIEW_PROTOCOL_VERSION } from "../../packages/hunk/src/session/reviewProtocol";
import { cleanupTestConfigHomes, createTestConfigHome } from "../helpers/config-home";
import { createTestRuntimeDir } from "../helpers/runtime-dir";

const repoRoot = process.cwd();
const sourceEntrypoint = join(repoRoot, "packages/hunk/src/main.tsx");
// Spawned hunk processes must assert built-in defaults, not the developer's ambient user config.
const testConfigHome = createTestConfigHome();
const {
  path: testRuntimeDir,
  env: testRuntimeEnv,
  cleanup: cleanupTestRuntimeDir,
} = createTestRuntimeDir("hunk-headless-runtime-");
const tempDirs: string[] = [];
const ports: number[] = [];
// Every headless process a test starts, so a failed or timed-out test cannot leak a session.
const sessions = new Set<Subprocess>();

afterAll(cleanupTestConfigHomes);
afterAll(async () => {
  // Sessions first, so none relaunches a daemon stopped below; `afterEach` normally already did.
  await stopTestSessions();
  // Stop every daemon a headless session auto-started for this suite, found through this suite's
  // own launch metadata rather than the public health endpoint.
  for (const port of ports) {
    const pid = readLaunchedDaemonPid(port);
    if (pid) {
      try {
        process.kill(pid);
      } catch {
        // Already gone.
      }
    }
  }
  cleanupTestRuntimeDir();
});
afterEach(async () => {
  try {
    await stopTestSessions();
  } finally {
    for (const dir of tempDirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

/** SIGKILL every headless process a test started that is still running, and wait for each. */
async function stopTestSessions() {
  const running = [...sessions];
  sessions.clear();
  await Promise.all(
    running.map(async (proc) => {
      if (proc.exitCode === null && proc.signalCode === null) proc.kill("SIGKILL");
      await proc.exited.catch(() => undefined);
    }),
  );
}

/** Read the PID of the daemon this suite launched on one port, from its launch metadata. */
function readLaunchedDaemonPid(port: number) {
  try {
    const metadata = JSON.parse(
      readFileSync(join(testRuntimeDir, "hunk-mcp", `daemon-127-0-0-1-${port}.json`), "utf8"),
    ) as { pid?: unknown };
    return typeof metadata.pid === "number" && metadata.pid > 0 ? metadata.pid : null;
  } catch {
    return null;
  }
}

/** Environment every spawned Hunk process in this suite shares. */
function testEnv(port: number) {
  return {
    ...process.env,
    XDG_CONFIG_HOME: testConfigHome,
    XDG_DATA_HOME: testConfigHome,
    ...testRuntimeEnv,
    HUNK_MCP_PORT: String(port),
    HUNK_DISABLE_UPDATE_NOTICE: "1",
  };
}

/** Reserve one free loopback port for this test's private daemon. */
async function reserveLoopbackPort() {
  const listener = createServer();
  await new Promise<void>((resolve, reject) => {
    listener.once("error", reject);
    listener.listen(0, "127.0.0.1", () => resolve());
  });
  const address = listener.address();
  const port = typeof address === "object" && address ? address.port : 0;
  await new Promise<void>((resolve) => listener.close(() => resolve()));
  if (!port) throw new Error("Failed to reserve a loopback port.");
  ports.push(port);
  return port;
}

/** Poll until a value is available or the deadline passes. */
async function waitUntil<T>(
  label: string,
  fn: () => Promise<T | null> | T | null,
  timeoutMs = 20_000,
  intervalMs = 150,
) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await fn();
    if (value !== null) return value;
    if (Date.now() >= deadline) throw new Error(`Timed out waiting for ${label}.`);
    await Bun.sleep(intervalMs);
  }
}

/** Run one git command in a fixture repository. */
function git(dir: string, args: string[]) {
  const result = Bun.spawnSync(["git", ...args], {
    cwd: dir,
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "Hunk Test",
      GIT_AUTHOR_EMAIL: "hunk@example.invalid",
      GIT_COMMITTER_NAME: "Hunk Test",
      GIT_COMMITTER_EMAIL: "hunk@example.invalid",
    },
  });
  if (result.exitCode !== 0) {
    throw new Error(`git ${args.join(" ")} failed: ${Buffer.from(result.stderr).toString()}`);
  }
}

/**
 * Create a repository with two commits and an uncommitted two-hunk change to `values.ts`.
 *
 * `hunk diff` reviews the working tree; `hunk show HEAD` reviews `notes.ts`, a different input.
 */
function createTestFixture() {
  const dir = mkdtempSync(join(tmpdir(), "hunk-headless-"));
  tempDirs.push(dir);
  const lines = Array.from(
    { length: 30 },
    (_, index) => `export const value${index + 1} = ${index + 1};`,
  );
  git(dir, ["init", "-q"]);
  writeFileSync(join(dir, "values.ts"), `${lines.join("\n")}\n`);
  git(dir, ["add", "values.ts"]);
  git(dir, ["commit", "-q", "-m", "values"]);
  writeFileSync(join(dir, "notes.ts"), "export const note = true;\n");
  git(dir, ["add", "notes.ts"]);
  git(dir, ["commit", "-q", "-m", "notes"]);
  const after = [...lines];
  after[1] = "export const value2 = 200;";
  after[25] = "export const value26 = 2600;";
  writeFileSync(join(dir, "values.ts"), `${after.join("\n")}\n`);
  return dir;
}

/** Run one `hunk session` command against this test's daemon. */
function session(port: number, args: string[], stdin?: string) {
  const proc = Bun.spawnSync(["bun", "run", sourceEntrypoint, "session", ...args], {
    cwd: repoRoot,
    stdin: stdin === undefined ? "ignore" : Buffer.from(stdin),
    stdout: "pipe",
    stderr: "pipe",
    env: testEnv(port),
  });
  return {
    exitCode: proc.exitCode,
    stdout: Buffer.from(proc.stdout).toString("utf8"),
    stderr: Buffer.from(proc.stderr).toString("utf8"),
  };
}

/** Run one session command that must succeed and parse its `--json` output. */
function sessionJson<T = Record<string, unknown>>(port: number, args: string[], stdin?: string) {
  // `--json` belongs to the session command, before any `--` that starts a reload input.
  const separator = args.indexOf("--");
  const withJson =
    separator < 0
      ? [...args, "--json"]
      : [...args.slice(0, separator), "--json", ...args.slice(separator)];
  const result = session(port, withJson, stdin);
  if (result.exitCode !== 0) {
    throw new Error(`hunk session ${args.join(" ")} failed: ${result.stderr}${result.stdout}`);
  }
  return JSON.parse(result.stdout) as T;
}

/** Start one headless review and wait for its URL and daemon registration. */
async function startHeadlessReview(dir: string, port: number, extraArgs: string[] = []) {
  // `--no-open`: `--web` now opens a browser, which a test must never do.
  const proc = Bun.spawn(
    ["bun", "run", sourceEntrypoint, "diff", "--web", "--no-open", "--experimental", ...extraArgs],
    {
      cwd: dir,
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
      env: testEnv(port),
    },
  );
  sessions.add(proc);
  let stdout = "";
  // Drain stdout continuously; the URL is its only line.
  void (async () => {
    const decoder = new TextDecoder();
    const reader = proc.stdout.getReader();
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) return;
      stdout += decoder.decode(chunk.value);
    }
  })();
  const url = await waitUntil("the printed review URL", () => {
    const line = stdout.split("\n").find((entry) => entry.startsWith("http://"));
    return line ?? null;
  });
  const sessionId = await waitUntil("the registered headless session", () => {
    const result = session(port, ["list", "--json"]);
    if (result.exitCode !== 0) return null;
    const listed = JSON.parse(result.stdout) as { sessions: Array<{ sessionId: string }> };
    return listed.sessions[0]?.sessionId ?? null;
  });
  return { proc, url, sessionId };
}

/** Read one process's user plus system CPU time in clock ticks from procfs (Linux only). */
function readCpuTicks(pid: number) {
  const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
  // Fields after the parenthesized command name; utime and stime are fields 14 and 15.
  const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
  return Number(fields[11]) + Number(fields[12]);
}

/** Present the URL's capability to one review API route. */
function reviewApi(url: string, sessionId: string, route: string, init: RequestInit = {}) {
  const parsed = new URL(url);
  const capability = parseReviewCapabilityFragment(parsed.hash);
  return fetch(`${parsed.origin}/review-api/${encodeURIComponent(sessionId)}/${route}`, {
    ...init,
    headers: {
      ...(capability ? { [HUNK_REVIEW_CAPABILITY_HEADER]: capability } : {}),
      ...(init.headers as Record<string, string> | undefined),
    },
  });
}

// Spawns real Hunk processes and a real daemon; POSIX signal delivery for SIGINT is Unix-only,
// so the suite is skipped on Windows, where `process.kill(pid, "SIGINT")` cannot reach a child.
describe.skipIf(process.platform === "win32")("headless review session", () => {
  test("serves every hunk session command and shuts down cleanly on SIGINT", async () => {
    const dir = createTestFixture();
    const port = await reserveLoopbackPort();
    const { proc, url, sessionId } = await startHeadlessReview(dir, port);

    try {
      expect(url).toContain(`/review/${sessionId}/#capability=`);

      const got = sessionJson<{ session: { sessionId: string } }>(port, ["get", sessionId]);
      expect(got.session.sessionId).toBe(sessionId);
      expect(JSON.stringify(sessionJson(port, ["context", sessionId]))).toContain("values.ts");

      const review = sessionJson<{ review: { files: Array<{ path: string; patch?: string }> } }>(
        port,
        ["review", sessionId],
      );
      expect(review.review.files.map((file) => file.path)).toEqual(["values.ts"]);
      const withPatch = sessionJson<{ review: { files: Array<{ patch?: string }> } }>(port, [
        "review",
        sessionId,
        "--include-patch",
      ]);
      expect(withPatch.review.files[0]?.patch).toContain("value26 = 2600");

      const navigated = sessionJson<{ result: Record<string, unknown> }>(port, [
        "navigate",
        sessionId,
        "--file",
        "values.ts",
        "--new-line",
        "26",
      ]);
      expect(navigated.result).toMatchObject({
        filePath: "values.ts",
        hunkIndex: 1,
        revealed: "hunk",
      });
      expect(
        sessionJson<{ result: Record<string, unknown> }>(port, [
          "navigate",
          sessionId,
          "--file",
          "values.ts",
          "--hunk",
          "1",
        ]).result,
      ).toMatchObject({ hunkIndex: 0 });

      const added = sessionJson<{ result: { commentId: string; markupWidth?: number } }>(port, [
        "comment",
        "add",
        sessionId,
        "--file",
        "values.ts",
        "--new-line",
        "2",
        "--summary",
        "Check this value",
        "--markup",
        "<b>bold</b>",
      ]);
      expect(added.result.markupWidth).toBeGreaterThan(0);
      // The comment reaches a browser through the shared-state snapshot.
      const stateBody = await waitUntil("the comment in the shared state", async () => {
        const response = await reviewApi(url, sessionId, "state");
        if (response.status !== 200) return null;
        const body = (await response.json()) as {
          state: { notes: Array<{ origin: string; note: { id: string; summary: string } }> };
        };
        return body.state.notes.some((entry) => entry.note.id === added.result.commentId)
          ? body
          : null;
      });
      expect(
        stateBody.state.notes.find((entry) => entry.note.id === added.result.commentId),
      ).toMatchObject({ origin: "live", note: { summary: "Check this value" } });
      const applied = sessionJson<{ result: { applied: Array<{ commentId: string }> } }>(
        port,
        ["comment", "apply", sessionId, "--stdin"],
        JSON.stringify({
          comments: [{ filePath: "values.ts", newLine: 26, summary: "Second note" }],
        }),
      );
      expect(applied.result.applied).toHaveLength(1);
      const listed = sessionJson<{ comments: Array<{ commentId: string }> }>(port, [
        "comment",
        "list",
        sessionId,
      ]);
      expect(listed.comments).toHaveLength(2);
      expect(
        sessionJson<{ result: Record<string, unknown> }>(port, [
          "navigate",
          sessionId,
          "--next-comment",
        ]).result,
      ).toMatchObject({ filePath: "values.ts" });

      // An edit replaces only the named field, in place, and reaches the browser's shared state.
      const noteId = added.result.commentId;
      const listNotes = () =>
        sessionJson<{ comments: Array<Record<string, unknown> & { noteId: string }> }>(port, [
          "comment",
          "list",
          sessionId,
          "--type",
          "all",
        ]).comments;
      const beforeEdit = listNotes();
      const edited = session(port, [
        "comment",
        "edit",
        sessionId,
        noteId,
        "--summary",
        "Check this value again",
      ]);
      expect(edited.stderr).toBe("");
      expect(edited.stdout).toBe(`Edited live comment ${noteId} in session ${sessionId}.\n`);
      const afterEdit = await waitUntil("the edited comment in the session snapshot", () => {
        const notes = listNotes();
        return notes.some((note) => note.body === "Check this value again") ? notes : null;
      });
      expect(afterEdit).toEqual(
        beforeEdit.map((note) =>
          note.noteId === noteId
            ? { ...note, body: "Check this value again", updatedAt: expect.any(String) }
            : note,
        ),
      );
      const editedState = (await (await reviewApi(url, sessionId, "state")).json()) as {
        state: { notes: Array<{ note: { id: string } }> };
      };
      expect(editedState.state.notes.find((entry) => entry.note.id === noteId)).toMatchObject({
        note: { summary: "Check this value again", markup: "<b>bold</b>" },
      });
      const missing = session(port, ["comment", "edit", sessionId, "mcp:gone", "--author", "Pi"]);
      expect(missing.exitCode).toBe(1);
      expect(missing.stderr).toContain("No live comment matches id mcp:gone.");

      sessionJson(port, ["comment", "rm", sessionId, added.result.commentId]);
      expect(
        sessionJson<{ result: { removedCount: number } }>(port, [
          "comment",
          "clear",
          sessionId,
          "--yes",
        ]).result.removedCount,
      ).toBe(1);

      const marked = sessionJson<{ result: { fileMarkCount: number } }>(port, [
        "highlight",
        "add",
        sessionId,
        "--file",
        "values.ts",
        "--new-line",
        "2",
        "--start",
        "0",
        "--end",
        "6",
      ]);
      expect(marked.result.fileMarkCount).toBe(1);
      expect(
        sessionJson<{ result: { removedCount: number } }>(port, ["highlight", "clear", sessionId])
          .result.removedCount,
      ).toBe(1);

      // `hunk session open --no-open` asks the session for its URL: the same capability the
      // process printed, as exactly one stdout line, and it authorizes the review API.
      const opened = session(port, ["open", sessionId, "--no-open"]);
      expect(opened.exitCode).toBe(0);
      expect(opened.stdout).toBe(`${url}\n`);
      expect((await reviewApi(opened.stdout.trim(), sessionId, "publication")).status).toBe(200);

      // The printed capability authorizes the review API, and brokered actions apply.
      const unauthorized = await fetch(
        `${new URL(url).origin}/review-api/${encodeURIComponent(sessionId)}/publication`,
      );
      expect(unauthorized.status).toBe(401);
      const publication = await reviewApi(url, sessionId, "publication");
      expect(publication.status).toBe(200);
      const {
        publication: { generation },
      } = (await publication.json()) as { publication: { generation: string } };
      const action = await reviewApi(url, sessionId, "actions", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          protocolVersion: HUNK_REVIEW_PROTOCOL_VERSION,
          generation,
          actor: { clientId: "headless-test", kind: "browser" },
          action: { type: "notes/set-visibility", visible: true },
        }),
      });
      expect(action.status).toBe(200);
      await waitUntil("the action to reach the session snapshot", () => {
        const context = JSON.stringify(sessionJson(port, ["get", sessionId]));
        return context.includes('"showAgentNotes":true') ? true : null;
      });

      // A browser's refresh reloads the session's own input, with no arguments.
      const refreshed = await reviewApi(url, sessionId, "refresh", { method: "POST" });
      expect(refreshed.status).toBe(200);
      const refreshBody = (await refreshed.json()) as { publication: { generation: string } };
      expect(refreshBody.publication.generation).not.toBe(generation);

      // Same-input and new-input reloads replace the review without a terminal.
      const sameInput = sessionJson<{ result: { fileCount: number } }>(port, [
        "reload",
        sessionId,
        "--",
        "diff",
      ]);
      expect(sameInput.result.fileCount).toBe(1);
      sessionJson(port, ["reload", sessionId, "--", "show", "HEAD"]);
      const reloaded = sessionJson<{ review: { files: Array<{ path: string }> } }>(port, [
        "review",
        sessionId,
      ]);
      expect(reloaded.review.files.map((file) => file.path)).toEqual(["notes.ts"]);
      expect((await reviewApi(url, sessionId, "publication")).status).toBe(200);

      proc.kill("SIGINT");
      expect(await proc.exited).toBe(0);
      await waitUntil("the session to leave the daemon", () => {
        const listedAfter = session(port, ["list", "--json"]);
        if (listedAfter.exitCode !== 0) return null;
        const parsed = JSON.parse(listedAfter.stdout) as { sessions: unknown[] };
        return parsed.sessions.length === 0 ? true : null;
      });
    } finally {
      if (proc.exitCode === null) {
        proc.kill();
        await proc.exited.catch(() => undefined);
      }
    }
  }, 120_000);

  // A launch sidecar far larger than the websocket frame: the snapshot's sidecar summaries are
  // bounded by bytes as well as count, so the session registers, publishes, and stays.
  test("keeps a session registered with a sidecar larger than the snapshot frame", async () => {
    const dir = createTestFixture();
    const sidecar = join(dir, "sidecar.json");
    writeFileSync(
      sidecar,
      JSON.stringify({
        version: 1,
        files: [
          {
            path: "values.ts",
            annotations: Array.from({ length: 40 }, (_unused, index) => ({
              newRange: [2, 2],
              summary: `Sidecar ${index} ${"s".repeat(250 * 1024)}`,
            })),
          },
        ],
      }),
    );
    const port = await reserveLoopbackPort();
    const { proc, url, sessionId } = await startHeadlessReview(dir, port, [
      "--agent-context",
      sidecar,
    ]);

    try {
      const notes = await waitUntil("the sidecar notes in the session snapshot", () => {
        const result = session(port, ["review", sessionId, "--include-notes", "--json"]);
        if (result.exitCode !== 0) return null;
        return result.stdout.includes("Sidecar 0 ") ? result.stdout : null;
      });
      expect(notes).not.toContain("Sidecar 39 ");
      const state = (await (await reviewApi(url, sessionId, "state")).json()) as {
        state: { omittedSidecarNotes?: number };
      };
      expect(state.state.omittedSidecarNotes).toBeGreaterThan(0);
      const listed = sessionJson<{ sessions: Array<{ sessionId: string }> }>(port, ["list"]);
      expect(listed.sessions.map((entry) => entry.sessionId)).toEqual([sessionId]);
    } finally {
      if (proc.exitCode === null) {
        proc.kill();
        await proc.exited.catch(() => undefined);
      }
    }
  }, 120_000);

  // D1: the session snapshot parsed note text at the broker's 4,096-byte string bound while
  // the model admits 256 KiB notes, so one legal 6,000-byte browser note made the daemon refuse
  // the snapshot and drop the session. A note at the model's own bound must survive too.
  test("keeps a session registered with a large note and serves the whole note", async () => {
    const dir = createTestFixture();
    const port = await reserveLoopbackPort();
    const { proc, url, sessionId } = await startHeadlessReview(dir, port);

    /** Post one browser note on the review's only file and return the response. */
    async function addBrowserNote(body: string) {
      const stateResponse = await reviewApi(url, sessionId, "state");
      const { state } = (await stateResponse.json()) as {
        state: { generation: string; files: Array<{ key: string }> };
      };
      return reviewApi(url, sessionId, "actions", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          protocolVersion: HUNK_REVIEW_PROTOCOL_VERSION,
          generation: state.generation,
          actor: { clientId: "headless-test", kind: "browser" },
          action: { type: "notes/add-user", fileKey: state.files[0]!.key, hunkIndex: 0, body },
        }),
      });
    }

    /** Wait until the agent surface reports a note with exactly this body. */
    function waitForNoteBody(body: string) {
      return waitUntil("the note in the session snapshot", () => {
        const result = session(port, ["review", sessionId, "--include-notes", "--json"]);
        if (result.exitCode !== 0) return null;
        return result.stdout.includes(JSON.stringify(body)) ? true : null;
      });
    }

    try {
      const large = `Six thousand bytes: ${"x".repeat(6_000)}`;
      const added = await addBrowserNote(large);
      expect(added.status).toBe(200);
      await waitForNoteBody(large);
      const state = (await (await reviewApi(url, sessionId, "state")).json()) as {
        state: { notes: Array<{ note: { summary: string } }> };
      };
      expect(state.state.notes.map((entry) => entry.note.summary)).toContain(large);

      // A note measured exactly at the model's bound: the same framing as the note above
      // (ids and timestamps keep their width), so one more body byte is refused.
      const stored = state.state.notes.find((entry) => entry.note.summary === large)!.note;
      const framing = Buffer.byteLength(JSON.stringify(stored)) - Buffer.byteLength(large);
      const boundBody = MAX_REVIEW_NOTE_BYTES - framing;
      const over = await addBrowserNote("y".repeat(boundBody + 1));
      expect(await over.json()).toMatchObject({ ok: false, code: "note-too-large" });
      expect((await addBrowserNote("y".repeat(boundBody))).status).toBe(200);
      const atBound = "y".repeat(boundBody);
      await waitForNoteBody(atBound);

      // Still registered, and the daemon still answers for it.
      const listed = sessionJson<{ sessions: Array<{ sessionId: string }> }>(port, ["list"]);
      expect(listed.sessions.map((entry) => entry.sessionId)).toEqual([sessionId]);
      expect((await reviewApi(url, sessionId, "state")).status).toBe(200);
    } finally {
      if (proc.exitCode === null) {
        proc.kill();
        await proc.exited.catch(() => undefined);
      }
    }
  }, 120_000);

  // Agents write through the same model: a command parser bound smaller than a note refused any
  // comment past 4,096 characters, and with it the whole batch, naming no reason.
  test("accepts agent comments as large as a note and explains a larger one", async () => {
    const dir = createTestFixture();
    const port = await reserveLoopbackPort();
    const { sessionId } = await startHeadlessReview(dir, port);
    const target = { filePath: "values.ts", newLine: 2 };
    const long = `Long: ${"é".repeat(20_000)}`;
    const batch = (...comments: object[]) =>
      session(port, ["comment", "apply", sessionId, "--stdin"], JSON.stringify({ comments }));

    const applied = batch(
      { ...target, summary: long },
      { ...target, summary: "Short", rationale: long, markup: `<text>${long}</text>` },
    );
    expect(applied.stderr).toBe("");
    expect(applied.exitCode).toBe(0);

    const refused = batch(
      { ...target, summary: "Not stored" },
      { ...target, summary: "x".repeat(200_000), rationale: "y".repeat(200_000) },
    );
    expect(refused.exitCode).not.toBe(0);
    expect(refused.stderr).toContain("The review note exceeds the shared note size limit.");

    const listed = await waitUntil("both long comments in the session snapshot", () => {
      const { comments } = sessionJson<{
        comments: Array<{ summary: string; rationale?: string }>;
      }>(port, ["comment", "list", sessionId]);
      return comments.length > 0 ? comments : null;
    });
    expect(listed.map(({ summary, rationale }) => [summary, rationale])).toEqual([
      [long, undefined],
      ["Short", long],
    ]);
  }, 120_000);

  // A URL is only worth printing once a daemon will serve it. Another program on the daemon
  // port means none ever will: the command says so and exits instead of serving nothing.
  test("exits with an error and prints no URL when another program holds the daemon port", async () => {
    const dir = createTestFixture();
    const port = await reserveLoopbackPort();
    const squatter = createServer((_request, response) => {
      response.writeHead(404, { "content-type": "text/plain" });
      response.end("not hunk");
    });
    await new Promise<void>((resolve, reject) => {
      squatter.once("error", reject);
      squatter.listen(port, "127.0.0.1", () => resolve());
    });

    try {
      const startedAt = Date.now();
      const proc = Bun.spawn(
        [
          "bun",
          "run",
          sourceEntrypoint,
          "diff",
          "--web",
          "--no-open",
          "--no-watch",
          "--experimental",
        ],
        { cwd: dir, stdin: "ignore", stdout: "pipe", stderr: "pipe", env: testEnv(port) },
      );
      sessions.add(proc);
      const [exitCode, stdout, stderr] = await Promise.all([
        proc.exited,
        new Response(proc.stdout).text(),
        new Response(proc.stderr).text(),
      ]);

      expect(exitCode).not.toBe(0);
      expect(stdout).toBe("");
      expect(stderr).toContain(
        `hunk: could not serve this review through the session daemon on 127.0.0.1:${port}.`,
      );
      expect(stderr).toContain("is already in use by another process");
      expect(stderr).toContain("HUNK_MCP_PORT");
      // The registration bound is 6 s; leave room for Bun startup on a loaded machine.
      expect(Date.now() - startedAt).toBeLessThan(20_000);
    } finally {
      await new Promise<void>((resolve) => squatter.close(() => resolve()));
    }
  }, 60_000);

  // The daemon refuses an oversized registration after the hello, by closing the socket, so a URL
  // printed at the hello led to a page that could never load. 3,100 changed text files declare
  // more catalog resources than the daemon parses, whatever the paths are, so the review is
  // refused before any daemon starts, with its size and a remedy instead of a URL.
  test("exits with its size and a remedy, and no URL, when the review is too large to serve", async () => {
    const dir = mkdtempSync(join(tmpdir(), "hunk-headless-large-"));
    tempDirs.push(dir);
    const fileCount = 3_100;
    git(dir, ["init", "-q"]);
    for (let index = 0; index < fileCount; index += 1) {
      writeFileSync(join(dir, `f${index}.ts`), "a\n");
    }
    git(dir, ["add", "-A"]);
    git(dir, ["commit", "-q", "-m", "files"]);
    for (let index = 0; index < fileCount; index += 1) {
      writeFileSync(join(dir, `f${index}.ts`), "b\n");
    }
    const port = await reserveLoopbackPort();

    const proc = Bun.spawn(
      ["bun", "run", sourceEntrypoint, "diff", "--web", "--no-open", "--no-watch"],
      { cwd: dir, stdin: "ignore", stdout: "pipe", stderr: "pipe", env: testEnv(port) },
    );
    sessions.add(proc);
    const [exitCode, stdout, stderr] = await Promise.all([
      proc.exited,
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
    ]);

    expect(exitCode).toBe(1);
    expect(stdout).toBe("");
    expect(stderr).toContain(
      `hunk: could not serve this review through the session daemon on 127.0.0.1:${port}. This review has 3,100 files, more than the session daemon can hold (about `,
    );
    expect(stderr).toContain("Narrow it to fewer files with `-- <pathspec>`.");
    expect(readLaunchedDaemonPid(port)).toBeNull();
  }, 120_000);

  // Once its daemon died, a session had nothing referenced left in Bun's event loop and polled it
  // with a zero timeout: sessions leaked by this suite ran at 100% CPU for hours. Linux-only: CPU
  // time is read from procfs, in the 100 Hz clock ticks Linux reports.
  test.skipIf(process.platform !== "linux")(
    "idles while its daemon is gone instead of spinning the event loop",
    async () => {
      const dir = createTestFixture();
      const port = await reserveLoopbackPort();
      const { proc } = await startHeadlessReview(dir, port, ["--no-watch"]);
      const daemonPid = readLaunchedDaemonPid(port);
      expect(daemonPid).not.toBeNull();

      // Hold the launch lock as this live test process so the session cannot relaunch a daemon,
      // then kill the one it started: the session stays disconnected for the whole sample.
      const lockDir = join(testRuntimeDir, "hunk-mcp");
      const lockPath = join(lockDir, `daemon-127-0-0-1-${port}.lock`);
      mkdirSync(lockDir, { recursive: true });
      writeFileSync(
        lockPath,
        JSON.stringify({
          ownerPid: process.pid,
          host: "127.0.0.1",
          port,
          acquiredAt: new Date().toISOString(),
        }),
      );
      try {
        process.kill(daemonPid!, "SIGKILL");
        await Bun.sleep(1_000);

        const before = readCpuTicks(proc.pid);
        await Bun.sleep(2_000);
        const ticks = readCpuTicks(proc.pid) - before;
        // A spinning session burns ~200 ticks in 2 s; an idle one a handful while it reconnects.
        expect(ticks).toBeLessThan(50);
        expect(proc.exitCode).toBeNull();

        proc.kill("SIGINT");
        expect(await proc.exited).toBe(0);
      } finally {
        rmSync(lockPath, { force: true });
      }
    },
    60_000,
  );
});

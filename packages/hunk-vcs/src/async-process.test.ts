import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { runAbortableCommand } from "./async-process";

const originalTemporaryRoot = process.env.TMPDIR;
const testDirectories: string[] = [];
const testChildPids: number[] = [];

afterEach(() => {
  if (originalTemporaryRoot === undefined) delete process.env.TMPDIR;
  else process.env.TMPDIR = originalTemporaryRoot;
  // Only a failed test leaves one running.
  for (const pid of testChildPids.splice(0)) {
    if (isTestProcessRunning(pid)) process.kill(pid, "SIGKILL");
  }
  for (const directory of testDirectories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

/** Create one directory the test owns and removes afterwards. */
function createTestDirectory() {
  const directory = mkdtempSync(join(tmpdir(), "hunk-async-process-"));
  testDirectories.push(directory);
  return directory;
}

/** Return whether one process still runs. */
function isTestProcessRunning(pid: number) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** Wait for one condition, and return whether it came true in time. */
async function waitForTestCondition(condition: () => boolean, timeoutMs = 4_000) {
  const deadline = Date.now() + timeoutMs;
  while (!condition() && Date.now() < deadline) await Bun.sleep(10);
  return condition();
}

/** Start a process that runs spooled children which never finish, and wait for their pids. */
async function startTestSpoolOwner({ children = 1, beforeStart = "", whenStarted = "" } = {}) {
  const directory = createTestDirectory();
  const childScript = `require("node:fs").writeFileSync(${JSON.stringify(directory)} + "/" + process.pid + ".pid", ""); setInterval(() => process.stdout.write("x"), 10)`;
  const owner = Bun.spawn(
    [
      process.execPath,
      "-e",
      `const { runAbortableCommand } = await import(${JSON.stringify(resolve(import.meta.dir, "async-process.ts"))});
       const { readdirSync } = require("node:fs");
       ${beforeStart}
       for (let index = 0; index < ${children}; index += 1) {
         runAbortableCommand([process.execPath, "-e", ${JSON.stringify(childScript)}], { cwd: process.cwd(), spoolStdout: true }).catch(() => {});
       }
       while (readdirSync(${JSON.stringify(directory)}).length < ${children}) await Bun.sleep(5);
       ${whenStarted}`,
    ],
    { stdout: "pipe", stderr: "pipe" },
  );
  const childPids = () => readdirSync(directory).map((name) => Number.parseInt(name, 10));
  expect(await waitForTestCondition(() => childPids().length === children)).toBe(true);
  testChildPids.push(...childPids());
  return { owner, childPids: childPids() };
}

describe("abortable bundled VCS subprocesses", () => {
  test("does not spawn after cancellation already won", async () => {
    const abort = new AbortController();
    abort.abort(new Error("cancelled before spawn"));
    await expect(
      runAbortableCommand([process.execPath, "-e", "process.exit(99)"], {
        cwd: process.cwd(),
        signal: abort.signal,
      }),
    ).rejects.toThrow("cancelled before spawn");
  });

  test("terminates, escalates, and reaps a command that ignores graceful cancellation", async () => {
    const abort = new AbortController();
    const startedAt = Date.now();
    const pending = runAbortableCommand(
      [
        process.execPath,
        "-e",
        'process.on("SIGTERM",()=>{}); process.stdout.write("started\\n"); setTimeout(()=>process.stdout.write("late\\n"),5000)',
      ],
      { cwd: process.cwd(), signal: abort.signal, terminationGraceMs: 25 },
    );
    setTimeout(() => abort.abort(new Error("provider cancelled")), 20);
    await expect(pending).rejects.toThrow("provider cancelled");
    expect(Date.now() - startedAt).toBeLessThan(2_000);
  });

  test("bounds combined output and reaps an overflowing child", async () => {
    await expect(
      runAbortableCommand(
        [
          process.execPath,
          "-e",
          'process.stdout.write("x".repeat(4096)); setInterval(()=>{},1000)',
        ],
        { cwd: process.cwd(), maxOutputBytes: 1024, terminationGraceMs: 25 },
      ),
    ).rejects.toThrow("output bytes");
  });

  test("times out and escalates a child that ignores termination", async () => {
    const start = Date.now();
    await expect(
      runAbortableCommand(
        [process.execPath, "-e", 'process.on("SIGTERM",()=>{}); setInterval(()=>{},1000)'],
        { cwd: process.cwd(), timeoutMs: 100, terminationGraceMs: 25 },
      ),
    ).rejects.toThrow("timeout");
    expect(Date.now() - start).toBeLessThan(2000);
  });

  test("refuses invalid UTF-8 machine output without rejecting a literal replacement character", async () => {
    await expect(
      runAbortableCommand([process.execPath, "-e", "process.stdout.write(Buffer.from([255]))"], {
        cwd: process.cwd(),
        strictUtf8: true,
      }),
    ).rejects.toThrow();
    expect(
      (
        await runAbortableCommand([process.execPath, "-e", 'process.stdout.write("\\ufffd")'], {
          cwd: process.cwd(),
          strictUtf8: true,
        })
      ).stdout,
    ).toBe("\ufffd");
  });

  test("collects output and exit status on normal completion", async () => {
    const result = await runAbortableCommand(
      [process.execPath, "-e", 'process.stdout.write("ok"); process.stderr.write("note")'],
      { cwd: process.cwd() },
    );
    expect(result).toEqual({ stdout: "ok", stderr: "note", exitCode: 0 });
  });

  test("returns spooled output exactly and leaves no file behind", async () => {
    const temporaryRoot = createTestDirectory();
    process.env.TMPDIR = temporaryRoot;

    const result = await runAbortableCommand(
      [
        process.execPath,
        "-e",
        'process.stdout.write("é".repeat(100_000)); process.stderr.write("note")',
      ],
      { cwd: process.cwd(), spoolStdout: true },
    );

    expect(result).toEqual({ stdout: "é".repeat(100_000), stderr: "note", exitCode: 0 });
    expect(readdirSync(temporaryRoot)).toEqual([]);
  });

  test.skipIf(process.platform === "win32")(
    "spools to a file only this user can open and that has no name",
    async () => {
      const { stdout } = await runAbortableCommand(
        [
          process.execPath,
          "-e",
          'const { mode, nlink } = require("node:fs").fstatSync(1); process.stdout.write(`${(mode & 0o777).toString(8)} ${nlink}`)',
        ],
        { cwd: process.cwd(), spoolStdout: true },
      );

      expect(stdout).toBe("600 0");
    },
  );

  // Windows cannot unlink an open file, so it keeps reading a pipe.
  test.skipIf(process.platform === "win32")(
    "lets a spooled child finish while this thread is busy",
    async () => {
      const marker = join(createTestDirectory(), "finished");
      const pending = runAbortableCommand(
        [
          process.execPath,
          "-e",
          `require("node:fs").writeSync(1, "x".repeat(1_000_000)); require("node:fs").writeFileSync(${JSON.stringify(marker)}, "")`,
        ],
        { cwd: process.cwd(), spoolStdout: true },
      );

      // Never yields, so a pipe would fill and hold the child at its write.
      const deadline = Date.now() + 4_000;
      while (!existsSync(marker) && Date.now() < deadline) Bun.sleepSync(10);

      expect(existsSync(marker)).toBe(true);
      expect((await pending).stdout).toHaveLength(1_000_000);
    },
  );

  test("bounds spooled output and reaps an overflowing child", async () => {
    await expect(
      runAbortableCommand(
        [
          process.execPath,
          "-e",
          'process.stdout.write("x".repeat(4096)); setInterval(()=>{},1000)',
        ],
        { cwd: process.cwd(), maxOutputBytes: 1024, terminationGraceMs: 25, spoolStdout: true },
      ),
    ).rejects.toThrow("output bytes");
  });

  // Windows reads a pipe, and a child writing to one ends with its reader.
  describe.skipIf(process.platform === "win32")("when this process ends first", () => {
    test.each(["SIGINT", "SIGTERM", "SIGHUP"] as const)(
      "stops every spooled child on %s and still ends by that signal",
      async (signal) => {
        const { owner, childPids } = await startTestSpoolOwner({ children: 2 });

        owner.kill(signal);
        await owner.exited;

        expect(owner.signalCode).toBe(signal);
        expect(await waitForTestCondition(() => !childPids.some(isTestProcessRunning))).toBe(true);
      },
    );

    test("lets another listener decide, and stops the child when that exits", async () => {
      const { owner, childPids } = await startTestSpoolOwner({
        beforeStart: 'process.once("SIGTERM", () => setTimeout(() => process.exit(7), 50));',
      });

      owner.kill("SIGTERM");

      expect(await owner.exited).toBe(7);
      expect(await waitForTestCondition(() => !childPids.some(isTestProcessRunning))).toBe(true);
    });

    test("ends on a second signal once the app's own listener is gone", async () => {
      // Quitting removes the app's listeners and then waits for a refresh that is still running.
      const { owner, childPids } = await startTestSpoolOwner({
        beforeStart: 'process.once("SIGINT", () => console.log("quitting"));',
      });
      const output = owner.stdout.getReader();

      owner.kill("SIGINT");
      expect(new TextDecoder().decode((await output.read()).value)).toContain("quitting");
      expect(childPids.every(isTestProcessRunning)).toBe(true);
      owner.kill("SIGINT");
      await owner.exited;

      expect(owner.signalCode).toBe("SIGINT");
      expect(await waitForTestCondition(() => !childPids.some(isTestProcessRunning))).toBe(true);
    });

    test("stops a spooled child when this process exits", async () => {
      const { owner, childPids } = await startTestSpoolOwner({ whenStarted: "process.exit(3);" });

      expect(await owner.exited).toBe(3);
      expect(await waitForTestCondition(() => !childPids.some(isTestProcessRunning))).toBe(true);
    });
  });

  test("leaves a signal to whoever already handles it", async () => {
    let handled = 0;
    const onSignal = () => {
      handled += 1;
    };
    process.on("SIGTERM", onSignal);
    try {
      const pending = runAbortableCommand([process.execPath, "-e", 'process.stdout.write("ok")'], {
        cwd: process.cwd(),
        spoolStdout: true,
      });
      process.emit("SIGTERM", "SIGTERM");

      expect((await pending).stdout).toBe("ok");
      expect(handled).toBe(1);
    } finally {
      process.off("SIGTERM", onSignal);
    }
  });

  test("stops listening for signals once the last spooled child is reaped", async () => {
    const before = process.listenerCount("SIGINT") + process.listenerCount("exit");
    const run = () =>
      runAbortableCommand([process.execPath, "-e", ""], { cwd: process.cwd(), spoolStdout: true });

    await Promise.all([run(), run()]);

    expect(process.listenerCount("SIGINT") + process.listenerCount("exit")).toBe(before);
  });

  test.skipIf(process.platform === "win32")(
    "reads a pipe and keeps no file open when its spool folder cannot be removed at once",
    async () => {
      const temporaryRoot = createTestDirectory();
      // Named imports are bound when a module loads, so the failure needs a process of its own.
      const owner = Bun.spawn(
        [
          process.execPath,
          "-e",
          `const fs = require("node:fs");
           const { closeSync, openSync, rmSync } = fs;
           const open = new Set();
           let removals = 0;
           fs.openSync = (...args) => { const fd = openSync(...args); open.add(fd); return fd; };
           fs.closeSync = (fd) => { closeSync(fd); open.delete(fd); };
           fs.rmSync = (...args) => {
             removals += 1;
             if (removals === 1) throw new Error("directory not empty");
             rmSync(...args);
           };
           const { runAbortableCommand } = await import(${JSON.stringify(resolve(import.meta.dir, "async-process.ts"))});
           const { stdout } = await runAbortableCommand([process.execPath, "-e", "process.stdout.write('ok')"], { cwd: process.cwd(), spoolStdout: true });
           console.log(JSON.stringify({ stdout, removals, open: open.size }));`,
        ],
        { env: { ...process.env, TMPDIR: temporaryRoot }, stdout: "pipe", stderr: "pipe" },
      );

      expect(await new Response(owner.stderr).text()).toBe("");
      expect(await new Response(owner.stdout).json()).toEqual({
        stdout: "ok",
        removals: 2,
        open: 0,
      });
      expect(readdirSync(temporaryRoot)).toEqual([]);
    },
  );

  test("reads a pipe when no spool file can be created", async () => {
    process.env.TMPDIR = join(createTestDirectory(), "missing");

    const result = await runAbortableCommand(
      [process.execPath, "-e", 'process.stdout.write("ok")'],
      { cwd: process.cwd(), spoolStdout: true },
    );

    expect(result).toEqual({ stdout: "ok", stderr: "", exitCode: 0 });
  });
});

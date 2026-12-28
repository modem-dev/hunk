import { afterEach, describe, expect, test } from "bun:test";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const WRAPPER = join(process.cwd(), "packages", "hunk", "bin", "hunk.cjs");

const cleanups: Array<() => void> = [];

afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
});

/** Poll until `read` returns a value, failing after a bounded wait. */
async function waitForTestValue<T>(read: () => T | undefined, what: string): Promise<T> {
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    const value = read();
    if (value !== undefined) return value;
    await Bun.sleep(20);
  }
  throw new Error(`Timed out waiting for ${what}`);
}

/** Report whether a process still exists. */
function isTestProcessAlive(pid: number) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/**
 * Create a stand-in for Hunk that logs each signal and takes a moment to end, so a repeated signal
 * is seen. `started` resolves with its pid.
 */
function createTestTarget(exitCode: number) {
  const dir = mkdtempSync(join(tmpdir(), "hunk-wrapper-signals-"));
  const log = join(dir, "log");
  const target = join(dir, "hunk");
  writeFileSync(
    target,
    `#!/usr/bin/env node
const fs = require("node:fs");
const log = (line) => fs.appendFileSync(${JSON.stringify(log)}, line + "\\n");
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP", "SIGQUIT"]) {
  process.on(signal, () => { log(signal); setTimeout(() => process.exit(${exitCode}), 200); });
}
setInterval(() => {}, 1000);
log("pid " + process.pid);
`,
    { mode: 0o755 },
  );

  const lines = () => {
    try {
      return readFileSync(log, "utf8").trim().split("\n");
    } catch {
      return [];
    }
  };
  const findPid = () => {
    const line = lines().find((entry) => entry.startsWith("pid "));
    return line === undefined ? undefined : Number(line.slice(4));
  };
  cleanups.push(() => {
    const pid = findPid();
    if (pid !== undefined && isTestProcessAlive(pid)) process.kill(pid, "SIGKILL");
    rmSync(dir, { recursive: true, force: true });
  });

  return {
    env: { ...process.env, HUNK_BIN_PATH: target },
    started: () => waitForTestValue(findPid, "the stand-in to start"),
    signals: () => lines().slice(1),
  };
}

/** Start the wrapper in a session of its own, which has no controlling terminal. */
async function startTestWrapper(exitCode: number) {
  const target = createTestTarget(exitCode);
  const wrapper = spawn("node", [WRAPPER, "diff"], {
    detached: true,
    stdio: "ignore",
    env: target.env,
  });
  cleanups.push(() => wrapper.kill("SIGKILL"));
  return { wrapper, pid: await target.started(), signals: target.signals };
}

/** Wait for the wrapper to end and return its exit code. */
function testWrapperExit(wrapper: ChildProcess) {
  return waitForTestValue(() => wrapper.exitCode ?? undefined, "the wrapper to exit");
}

// Windows terminates a process outright, so the wrapper has nothing to forward there.
describe.skipIf(process.platform === "win32")("npm wrapper signals", () => {
  for (const signal of ["SIGTERM", "SIGINT", "SIGHUP", "SIGQUIT"] as const) {
    test(`${signal} sent to the wrapper ends Hunk once and returns its status`, async () => {
      const { wrapper, pid, signals } = await startTestWrapper(7);

      wrapper.kill(signal);

      expect(await testWrapperExit(wrapper)).toBe(7);
      expect(signals()).toEqual([signal]);
      expect(isTestProcessAlive(pid)).toBe(false);
    });
  }

  test("Ctrl+C in a terminal reaches Hunk once", async () => {
    const target = createTestTarget(7);
    const wrapper = Bun.spawn(["node", WRAPPER, "diff"], {
      env: target.env,
      terminal: { cols: 80, rows: 24 },
    });
    cleanups.push(() => wrapper.kill("SIGKILL"));
    const pid = await target.started();

    wrapper.terminal!.write("\x03");

    expect(await wrapper.exited).toBe(7);
    expect(target.signals()).toEqual(["SIGINT"]);
    expect(isTestProcessAlive(pid)).toBe(false);
  });

  test("reports a Hunk that a signal killed as 128 plus the signal number", async () => {
    const { wrapper, pid } = await startTestWrapper(0);

    process.kill(pid, "SIGKILL");

    expect(await testWrapperExit(wrapper)).toBe(137);
  });
});

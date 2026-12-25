import { closeSync, fstatSync, mkdtempSync, openSync, readSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const DEFAULT_TERMINATION_GRACE_MS = 250;
/** How often a spooled command's size is checked against its output bound. */
const SPOOL_CHECK_INTERVAL_MS = 50;

/**
 * Open a private file with no name for one child's stdout.
 *
 * Unlinking it before the child writes means nothing is left behind however this process ends.
 * Returns nothing where that is impossible, and the caller reads a pipe instead.
 */
function openSpoolFile() {
  // Windows cannot unlink a file that is still open.
  if (process.platform === "win32") return undefined;
  let directory: string | undefined;
  let fd: number | undefined;
  try {
    directory = mkdtempSync(join(tmpdir(), "hunk-"));
    fd = openSync(join(directory, "stdout"), "wx+", 0o600);
    rmSync(directory, { recursive: true, force: true });
    return fd;
  } catch {
    // A network filesystem can refuse to remove the folder of an open file, so close it and retry.
    if (fd !== undefined) closeSync(fd);
    try {
      if (directory) rmSync(directory, { recursive: true, force: true });
    } catch {
      // The private folder stays behind, but the command can still run through a pipe.
    }
    return undefined;
  }
}

/** Signals that end this process by default, and that a terminal or supervisor sends to stop it. */
const ENDING_SIGNALS = ["SIGINT", "SIGTERM", "SIGHUP", "SIGQUIT"] as const;

/** Stops for the spooled children now running. */
const spooledChildren = new Set<() => void>();

/** Stop every running spooled child. */
function stopSpooledChildren() {
  for (const stop of spooledChildren) stop();
}

/**
 * Stop the spooled children, then let one signal end this process as it would have.
 *
 * Another listener decides instead while there is one. An app that is shutting down has removed its
 * own, so a second Ctrl+C ends the process here.
 */
function endOnSignal(signal: NodeJS.Signals) {
  if (process.listenerCount(signal) > 1) return;
  stopSpooledChildren();
  releaseProcessEnd();
  process.kill(process.pid, signal);
}

/** Stop listening for the end of this process. */
function releaseProcessEnd() {
  process.off("exit", stopSpooledChildren);
  for (const signal of ENDING_SIGNALS) process.off(signal, endOnSignal);
}

/**
 * Stop one spooled child if this process ends first. Returns a function that forgets the child.
 *
 * A child writing to a pipe dies on its next write once the reader is gone. One writing to a file
 * would run to completion unseen, in a process group that Ctrl+C does not reach. SIGKILL cannot be
 * handled: the child then finishes its output, and the unlinked file goes with it.
 */
function stopWithProcess(stop: () => void) {
  if (spooledChildren.size === 0) {
    process.on("exit", stopSpooledChildren);
    // First in line, because a `once` listener removes itself before it runs and would go uncounted.
    for (const signal of ENDING_SIGNALS) process.prependListener(signal, endOnSignal);
  }
  spooledChildren.add(stop);

  return () => {
    spooledChildren.delete(stop);
    if (spooledChildren.size === 0) releaseProcessEnd();
  };
}

/** Read one spooled output from its start, leaving the child's shared write position alone. */
function readSpoolFile(fd: number) {
  const output = Buffer.allocUnsafe(fstatSync(fd).size);
  let length = 0;
  while (length < output.length) {
    const read = readSync(fd, output, length, output.length - length, length);
    if (read === 0) break;
    length += read;
  }
  return output.subarray(0, length);
}

export class CommandOutputLimitError extends Error {
  constructor(maxBytes: number) {
    super(`Command exceeded ${maxBytes} output bytes.`);
  }
}

export interface AsyncCommandResult {
  stdout: string;
  stderr: string;
  exitCode: number;
}

/** Run one provider command without blocking renderer input and reap it after cancellation. */
export async function runAbortableCommand(
  command: string[],
  {
    cwd,
    env,
    signal,
    terminationGraceMs = DEFAULT_TERMINATION_GRACE_MS,
    maxOutputBytes,
    timeoutMs,
    strictUtf8 = false,
    spoolStdout = false,
  }: {
    cwd: string;
    env?: Record<string, string | undefined>;
    signal?: AbortSignal;
    terminationGraceMs?: number;
    /** Bound combined stdout/stderr bytes; exceeding this rejects after reaping the child. */
    maxOutputBytes?: number;
    timeoutMs?: number;
    /** Refuse undecodable machine paths instead of replacing their bytes with U+FFFD. */
    strictUtf8?: boolean;
    /**
     * Let the child write stdout to a file, where the platform allows it, instead of a pipe.
     *
     * A pipe holds 64 KiB, so a child with megabytes to say advances only while this thread reads.
     * Ask for this when the caller has other work to do meanwhile.
     */
    spoolStdout?: boolean;
  },
): Promise<AsyncCommandResult> {
  signal?.throwIfAborted();
  for (const value of [maxOutputBytes, timeoutMs]) {
    if (value !== undefined && (!Number.isSafeInteger(value) || value <= 0)) {
      throw new Error("Command bounds must be positive integers.");
    }
  }
  const ownsProcessGroup = process.platform !== "win32";
  let stopSpooledChild = () => {};
  // Registered first, because a signal during the next steps would leave the file's folder behind
  // or the child running.
  const releaseSpooledChild = spoolStdout ? stopWithProcess(() => stopSpooledChild()) : undefined;
  const spool = spoolStdout ? openSpoolFile() : undefined;
  if (spool === undefined) releaseSpooledChild?.();
  let proc: Bun.Subprocess<"ignore", number | "pipe", "pipe">;
  try {
    proc = Bun.spawn(command, {
      cwd,
      env,
      detached: ownsProcessGroup,
      stdin: "ignore",
      stdout: spool ?? "pipe",
      stderr: "pipe",
    });
  } catch (error) {
    releaseSpooledChild?.();
    if (spool !== undefined) closeSync(spool);
    throw error;
  }

  let killTimer: ReturnType<typeof setTimeout> | undefined;
  let terminating = false;
  const treeTerminationTasks: Promise<unknown>[] = [];
  const kill = (signal: "SIGTERM" | "SIGKILL") => {
    if (ownsProcessGroup) {
      try {
        process.kill(-proc.pid, signal);
        return;
      } catch {
        // Fall back when the child exited before its process group was signalled.
      }
    }
    if (process.platform === "win32") {
      // Bun cannot signal a Windows process group. taskkill owns the complete descendant
      // tree so helpers that inherited our pipes cannot keep stream collection pending.
      const task = Bun.spawn(
        ["taskkill", "/pid", String(proc.pid), "/t", ...(signal === "SIGKILL" ? ["/f"] : [])],
        { stdin: "ignore", stdout: "ignore", stderr: "ignore" },
      );
      treeTerminationTasks.push(task.exited.catch(() => undefined));
      return;
    }
    proc.kill(signal);
  };
  const abort = () => {
    if (terminating) return;
    terminating = true;
    try {
      kill("SIGTERM");
    } catch {
      // The process may already have exited between the abort and this handler.
    }
    killTimer = setTimeout(() => {
      try {
        kill("SIGKILL");
      } catch {
        // Reaping below remains authoritative when the process already exited.
      }
    }, terminationGraceMs);
    killTimer.unref?.();
  };
  stopSpooledChild = () => {
    try {
      kill("SIGTERM");
    } catch {
      // The child may already have exited.
    }
  };
  signal?.addEventListener("abort", abort, { once: true });
  // Close the race between the pre-spawn check and listener registration.
  if (signal?.aborted) abort();

  let failure: Error | undefined;
  let outputBytes = 0;
  const timeout =
    timeoutMs === undefined
      ? undefined
      : setTimeout(() => {
          failure ??= new Error(`Command exceeded ${timeoutMs}ms timeout.`);
          abort();
        }, timeoutMs);
  const decode = (output: Buffer) =>
    strictUtf8 ? new TextDecoder("utf-8", { fatal: true }).decode(output) : output.toString("utf8");
  /** Drain terminated pipes without retaining output beyond the shared byte budget. */
  const collect = async (stream: ReadableStream<Uint8Array>) => {
    const reader = stream.getReader();
    const chunks: Uint8Array[] = [];
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        outputBytes += value.byteLength;
        if (maxOutputBytes !== undefined && outputBytes > maxOutputBytes) {
          failure ??= new CommandOutputLimitError(maxOutputBytes);
          abort();
        }
        if (!failure) chunks.push(value);
      }
      return decode(Buffer.concat(chunks));
    } catch (error) {
      abort();
      throw error;
    } finally {
      reader.releaseLock();
    }
  };
  /** Wait for a spooled child, stopping one that outgrows the byte budget. */
  const collectSpool = async (fd: number) => {
    const check = () => {
      if (maxOutputBytes === undefined || outputBytes + fstatSync(fd).size <= maxOutputBytes)
        return;
      failure ??= new Error(`Command exceeded ${maxOutputBytes} output bytes.`);
      abort();
    };
    const checks = setInterval(check, SPOOL_CHECK_INTERVAL_MS);
    try {
      await proc.exited;
      check();
      return failure || terminating ? "" : decode(readSpoolFile(fd));
    } finally {
      clearInterval(checks);
      closeSync(fd);
    }
  };
  const stdoutResult =
    spool === undefined ? collect(proc.stdout as ReadableStream) : collectSpool(spool);
  const stderrResult = collect(proc.stderr);
  try {
    const [stdout, stderr, exitCode] = await Promise.all([stdoutResult, stderrResult, proc.exited]);
    signal?.throwIfAborted();
    if (failure) throw failure;
    return { stdout, stderr, exitCode };
  } catch (error) {
    if (signal?.aborted) signal.throwIfAborted();
    throw error;
  } finally {
    signal?.removeEventListener("abort", abort);
    if (timeout) clearTimeout(timeout);
    // Keep escalation live until both pipes and the process are reaped, including read errors.
    await Promise.allSettled([stdoutResult, stderrResult, proc.exited]);
    releaseSpooledChild?.();
    if (killTimer) clearTimeout(killTimer);
    // Windows tree-kill helpers may have been added by escalation while reaping.
    await Promise.all(treeTerminationTasks);
  }
}

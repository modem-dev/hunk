import { dlopen, FFIType, ptr, type Library } from "bun:ffi";
import { read } from "node:fs";

const OPENPTY_LIBRARIES =
  process.platform === "darwin"
    ? ["/usr/lib/libSystem.B.dylib"]
    : ["libutil.so.1", "libc.so.6", "libc.so"];

const OPENPTY_SYMBOLS = {
  openpty: {
    args: [FFIType.ptr, FFIType.ptr, FFIType.ptr, FFIType.ptr, FFIType.ptr],
    returns: FFIType.i32,
  },
} as const;

/**
 * Allocate a PTY pair the test owns both ends of.
 *
 * A test that holds the master itself can drop it while the child keeps the slave, and can read
 * the child's output byte for byte, including escape sequences a terminal emulator would consume.
 */
export function openTestPtyPair({ rows = 24, columns = 140 } = {}) {
  let libc: Library<typeof OPENPTY_SYMBOLS> | undefined;
  for (const candidate of OPENPTY_LIBRARIES) {
    try {
      libc = dlopen(candidate, OPENPTY_SYMBOLS);
      break;
    } catch {
      // Try the next platform candidate.
    }
  }
  if (!libc) {
    throw new Error(`No libc with openpty found (tried ${OPENPTY_LIBRARIES.join(", ")}).`);
  }

  try {
    const fds = new Int32Array(2);
    const winsize = new Uint16Array([rows, columns, 0, 0]);
    const result = libc.symbols.openpty(
      ptr(fds),
      ptr(fds, Int32Array.BYTES_PER_ELEMENT),
      null,
      null,
      ptr(winsize),
    );
    if (result !== 0) {
      throw new Error(`openpty failed with ${result}.`);
    }

    return { master: fds[0]!, slave: fds[1]! };
  } finally {
    libc.close();
  }
}

/**
 * Collect everything a child writes to a PTY, from the first byte until the PTY closes.
 *
 * Reading never stops, so the child cannot block on a full PTY buffer, and the collected text
 * holds raw escape sequences for tests that assert on what was sent rather than what was drawn.
 */
export function collectTestPtyOutput(master: number) {
  const buffer = Buffer.alloc(64 * 1024);
  let text = "";
  let closed = false;

  const next = () => {
    read(master, buffer, 0, buffer.length, null, (error, bytesRead) => {
      if (error || bytesRead === 0) {
        closed = true;
        return;
      }
      text += buffer.subarray(0, bytesRead).toString("utf8");
      next();
    });
  };
  next();

  return {
    /** Everything read so far. */
    text: () => text,
    /** Wait until the collected output satisfies `predicate`, and return the output. */
    async waitFor(predicate: (text: string) => boolean, what: string, timeoutMs = 20_000) {
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        if (predicate(text)) {
          return text;
        }
        if (closed) {
          break;
        }
        await Bun.sleep(20);
      }
      if (predicate(text)) {
        return text;
      }
      throw new Error(`Timed out waiting for ${what} on the PTY. Saw:\n${JSON.stringify(text)}`);
    },
  };
}

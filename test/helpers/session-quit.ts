/** The part of a spawned test session that quitting it needs. */
interface TestQuitProcess {
  stdin: { write(text: string): unknown; flush(): unknown };
}

/**
 * Press q in a test session that an earlier q may already be closing. Its input can close just
 * before its exit is visible, so a broken pipe means it is quitting; the caller still checks how
 * it exited.
 */
export async function pressTestQuitAgain(proc: TestQuitProcess) {
  try {
    proc.stdin.write("q");
    await proc.stdin.flush();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EPIPE") throw error;
  }
}

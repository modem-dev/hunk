import { spyOn } from "bun:test";

/** One animation frame at the renderer's usual 60 frames per second, rounded up. */
export const TEST_FRAME_MS = 17;

/**
 * Hold `performance.now()` still until the test steps it.
 *
 * The renderer advances animations by this clock, so a test that steps it before each drawn frame
 * sees the same frames however busy the machine is. Real timers keep running.
 */
export function holdTestFrameClock() {
  let now = performance.now();
  const clock = spyOn(performance, "now").mockImplementation(() => now);
  return {
    advance: (milliseconds = TEST_FRAME_MS) => {
      now += milliseconds;
    },
    release: () => clock.mockRestore(),
  };
}

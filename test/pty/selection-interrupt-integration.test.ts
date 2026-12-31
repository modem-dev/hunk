import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { createPtyHarness, dragMouse, lineIndexOf } from "./harness";

const harness = createPtyHarness();

/** Allow source startup and terminal redraws on slower CI machines. */
setDefaultTimeout(30_000);

afterEach(() => harness.cleanup());

for (const input of ["mouse", "keyboard"] as const) {
  test(`raw Ctrl-C copies a ${input} selection without losing a live note, then interrupts`, async () => {
    const fixture = harness.createScrollableFilePair();
    const session = await harness.launchHunk({
      args: ["diff", "--files", fixture.before, fixture.after, "--mode", "unified"],
      cols: 120,
      rows: 30,
    });

    try {
      await session.waitForText(/export const line06/, { timeout: 15_000 });
      await harness.pressAndWaitForText(session, "c", /Draft note/, { timeout: 5_000 });
      await session.type("Review note survives VTE copy");
      await harness.pressAndWaitForText(session, ["ctrl", "s"], /Your note/, { timeout: 5_000 });

      if (input === "mouse") {
        const frame = await session.text({ immediate: true });
        const startRow = lineIndexOf(frame, "export const line02") - 1;
        const endRow = lineIndexOf(frame, "export const line06") - 1;
        expect(startRow).toBeGreaterThan(0);
        expect(endRow).toBeGreaterThan(startRow);
        await dragMouse(session, 35, startRow, 45, endRow);
      } else {
        // Saving the note leaves hunk focus; acquire a source-line cursor before visual mode.
        await session.press("j");
        await session.press("v");
        await session.press("j");
      }
      await session.waitForText(/c Comment/, { timeout: 5_000 });

      // VTE sends Ctrl-Shift-C as the same raw ETX byte as Ctrl-C.
      session.writeRaw("\x03");
      expect(await session.waitForExit(200)).toBe(false);
      const copiedFrame = await harness.waitForSnapshot(
        session,
        (text) =>
          !text.includes("c Comment") && /Copied selection|Clipboard copy unsupported/.test(text),
        5_000,
      );
      expect(session.isDead).toBe(false);
      expect(copiedFrame).toContain("Review note survives VTE copy");

      session.writeRaw("\x03");
      expect(await session.waitForExit(5_000)).toBe(true);
    } finally {
      session.close();
    }
  });
}

test("raw Ctrl-C without a selection retains the ordinary interrupt", async () => {
  const fixture = harness.createScrollableFilePair();
  const session = await harness.launchHunk({
    args: ["diff", "--files", fixture.before, fixture.after, "--mode", "unified"],
    cols: 120,
    rows: 24,
  });

  try {
    await session.waitForText(/export const line06/, { timeout: 15_000 });
    session.writeRaw("\x03");
    expect(await session.waitForExit(5_000)).toBe(true);
  } finally {
    session.close();
  }
});

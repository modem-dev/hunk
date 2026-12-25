import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { createPtyHarness } from "./harness";

const harness = createPtyHarness();

/** Allow real terminal startup and resize acknowledgement on slower CI hosts. */
setDefaultTimeout(30_000);

afterEach(() => {
  harness.cleanup();
});

for (const { name, mode, startsSplit } of [
  { name: "the terminal widens", mode: "split", startsSplit: true },
  { name: "auto layout flips from unified to split", mode: "auto", startsSplit: false },
]) {
  test(`an open note draft keeps taking input when ${name}`, async () => {
    const fixture = harness.createLongWrapFilePair();
    const session = await harness.launchHunk({
      args: ["diff", "--files", fixture.before, fixture.after, "--mode", mode],
      cols: 120,
      rows: 24,
    });

    /** Return whether a changed line is painted as two side-by-side cells. */
    const isSplit = (text: string) => /▌.*▌/.test(text);

    try {
      await harness.waitForSnapshot(
        session,
        (text) => text.includes("message") && isSplit(text) === startsSplit,
      );
      await harness.pressAndWaitForSnapshot(session, "c", (text) => text.includes("Draft note"));
      await session.type("before after");
      await session.waitForText(/before after/);
      for (let index = 0; index < "after".length; index += 1) {
        await session.press("left");
      }

      session.resize({ cols: 220, rows: 24 });
      // Only a repaint reaches the new columns. Shrinking would not prove one, because the
      // terminal truncates the old frame to the narrower width by itself.
      await harness.waitForSnapshot(
        session,
        (text) => isSplit(text) && text.split("\n").some((line) => line.trimEnd().length > 200),
      );

      await session.type("resize ");
      const frame = await session.waitForText(/before resize after/);
      expect(frame).toContain("Draft note");
    } finally {
      session.close();
    }
  });
}

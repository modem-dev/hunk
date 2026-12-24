import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { createPtyHarness } from "./harness";

const harness = createPtyHarness();

/** Give PTY-backed startup and redraws enough headroom for slower CI machines. */
setDefaultTimeout(30_000);

afterEach(() => {
  harness.cleanup();
});

/** Write a sidecar with two id-less notes, the first with the given text. */
function writeTestSidecar(path: string, firstSummary: string) {
  writeFileSync(
    path,
    JSON.stringify({
      version: 1,
      files: [
        {
          path: "note.txt",
          annotations: [
            { newRange: [1, 1], summary: firstSummary },
            { newRange: [2, 2], summary: "SECOND NOTE" },
          ],
        },
      ],
    }),
  );
}

test("D dismisses an agent-context note until its text changes, and the menu restores it", async () => {
  const fixture = harness.createGitRepoFixture([
    { path: "note.txt", before: "old one\nold two\n", after: "new one\nnew two\n" },
  ]);
  const sidecar = join(fixture.dir, ".git", "sidecar.json");
  writeTestSidecar(sidecar, "FIRST NOTE");
  const session = await harness.launchHunk({
    args: ["diff", "--watch", "--mode", "unified", "--agent-notes", "--agent-context", sidecar],
    cwd: fixture.dir,
    cols: 120,
    rows: 35,
  });

  try {
    await session.waitForText(/SECOND NOTE/);
    // Down through both deleted lines and the first added line, onto the card below it.
    for (let step = 0; step < 3; step += 1) await session.press("down");
    const focused = await session.waitForText(/● Agent note/);
    expect(focused).toContain("FIRST NOTE");
    expect(focused).toContain("D dismiss");

    await session.type("D");
    const dismissed = await harness.waitForSnapshot(
      session,
      (text) => !text.includes("FIRST NOTE") && text.includes("SECOND NOTE"),
      5_000,
    );
    expect(dismissed).toContain("new one");

    // A watch reload of the diff keeps the unchanged note dismissed.
    writeFileSync(join(fixture.dir, "note.txt"), "new one\nnew two\nwatched addition\n");
    const reloaded = await session.waitForText(/watched addition/);
    expect(reloaded).toContain("SECOND NOTE");
    expect(reloaded).not.toContain("FIRST NOTE");

    // Restoring from the Agent menu brings the card back, focused.
    await harness.pressAndWaitForText(session, "f10", /Reload/);
    for (let menu = 0; menu < 3; menu += 1) await session.press("right");
    await session.waitForText(/Restore dismissed note/);
    await session.press("down");
    await session.press("enter");
    const restored = await session.waitForText(/FIRST NOTE/);
    expect(restored).toContain("● Agent note");

    await session.type("D");
    await harness.waitForSnapshot(session, (text) => !text.includes("FIRST NOTE"), 5_000);

    // Rewording the note in the sidecar is a new note to read.
    writeTestSidecar(sidecar, "FIRST NOTE, REWORDED");
    await session.waitForText(/FIRST NOTE, REWORDED/, { timeout: 10_000 });
  } finally {
    session.close();
  }
});

import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createPtyHarness } from "./harness";

const harness = createPtyHarness();
const WALKTHROUGH_EXTENSION = resolve(
  fileURLToPath(new URL("../../examples/extensions/walkthrough", import.meta.url)),
);

/** Give PTY-backed startup headroom on slower CI machines. */
setDefaultTimeout(30_000);

afterEach(() => {
  harness.cleanup();
});

describe("PTY walkthrough extension", () => {
  test("opens unchanged files in tour order with their notes beside the code", async () => {
    const unchanged = (path: string, text: string) => ({ path, before: text, after: text });
    const fixture = harness.createGitRepoFixture([
      unchanged("alpha.ts", "export const alphaValue = 1;\n"),
      unchanged("zeta.ts", "// intro\nexport const zetaValue = 2;\n// outro\n"),
    ]);
    writeFileSync(
      join(fixture.dir, "tour.json"),
      JSON.stringify({
        title: "Two values",
        stops: [{ file: "zeta.ts", lines: "2-2", note: "Zeta comes first." }, { file: "alpha.ts" }],
      }),
    );

    const session = await harness.launchHunk({
      args: ["--extension", WALKTHROUGH_EXTENSION, "walk", "--tour", "tour.json"],
      cwd: fixture.dir,
      cols: 120,
      rows: 24,
    });

    try {
      const frame = await session.waitForText(/alphaValue/, { timeout: 20_000 });
      expect(frame).toContain("walkthrough-two-values");
      expect(frame).toContain("Zeta comes first.");
      expect(frame).not.toContain("// outro");
      expect(frame.indexOf("zetaValue")).toBeLessThan(frame.indexOf("alphaValue"));
    } finally {
      session.close();
    }
  });
});

import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { writeSystemClipboard } from "./systemClipboard";

const tempDir = mkdtempSync(join(tmpdir(), "hunk-clipboard-test-"));
const fakeToolPath = join(tempDir, "fake-clipboard-tool.js");
const outputPath = join(tempDir, "clipboard.txt");

// A stand-in clipboard tool: it stores its stdin in the output file, like wl-copy stores its input.
writeFileSync(
  fakeToolPath,
  "const fs = require('node:fs'); fs.writeFileSync(process.argv[2], fs.readFileSync(0));\n",
);

afterAll(() => {
  rmSync(tempDir, { recursive: true, force: true });
});

describe("writeSystemClipboard", () => {
  test("pipes the text into the first clipboard tool that succeeds", async () => {
    const copied = await writeSystemClipboard("hunk selection", [
      { command: "hunk-missing-clipboard-tool", args: [] },
      { command: process.execPath, args: [fakeToolPath, outputPath] },
    ]);

    expect(copied).toBe(true);
    expect(readFileSync(outputPath, "utf8")).toBe("hunk selection");
  });

  test("resolves false when no clipboard tool is installed", async () => {
    const copied = await writeSystemClipboard("hunk selection", [
      { command: "hunk-missing-clipboard-tool", args: [] },
    ]);

    expect(copied).toBe(false);
  });
});

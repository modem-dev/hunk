import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadAppBootstrap } from "./loaders";

const directories: string[] = [];

afterEach(() => {
  for (const directory of directories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

/** Load one test file exactly as `hunk open <file> --web` does. */
async function loadTestWholeFile(contents: string | Uint8Array, label = "src/example.ts") {
  const directory = mkdtempSync(join(tmpdir(), "hunk-whole-file-"));
  directories.push(directory);
  const path = join(directory, "example.ts");
  writeFileSync(path, contents);
  const bootstrap = await loadAppBootstrap({
    kind: "diff",
    left: path,
    right: path,
    wholeFileLabel: label,
    options: {},
  });
  expect(bootstrap.changeset.title).toBe(label);
  expect(bootstrap.changeset.files).toHaveLength(1);
  return bootstrap.changeset.files[0]!;
}

describe("whole-file changesets", () => {
  test("shows every line as context in one hunk", async () => {
    const file = await loadTestWholeFile("one\n-- two\n@@ three\n");

    expect(file.path).toBe("src/example.ts");
    expect(file.previousPath).toBeUndefined();
    expect(file.stats).toEqual({ additions: 0, deletions: 0 });
    expect(file.metadata.hunks).toHaveLength(1);
    expect(file.metadata.hunks[0]).toMatchObject({
      additionStart: 1,
      additionCount: 3,
      deletionStart: 1,
      deletionCount: 3,
    });
    expect(file.metadata.additionLines.join("")).toBe("one\n-- two\n@@ three\n");
    expect(await file.sourceFetcher?.getFullText("new")).toBe("one\n-- two\n@@ three\n");
  });

  test("keeps a last line without a newline and reads CRLF files", async () => {
    const file = await loadTestWholeFile("one\r\ntwo");

    expect(file.metadata.hunks[0]?.additionCount).toBe(2);
    expect(file.patch).toContain("\\ No newline at end of file");
  });

  test("shows an empty file without hunks", async () => {
    const file = await loadTestWholeFile("");

    expect(file.metadata.hunks).toHaveLength(0);
  });

  test("keeps the exact label of a path that patch headers must escape", async () => {
    const file = await loadTestWholeFile("one\n", 'src/a "b"\tc.ts');

    expect(file.path).toBe('src/a "b"\tc.ts');
  });

  test("uses placeholders for binary and oversized files", async () => {
    const binary = await loadTestWholeFile(new Uint8Array([0, 1, 2, 0]), "image.bin");
    const large = await loadTestWholeFile("line\n".repeat(30_000), "large.txt");

    expect(binary.isBinary).toBe(true);
    expect(large.isTooLarge).toBe(true);
    expect(large.stats).toEqual({ additions: 0, deletions: 0 });
  });
});

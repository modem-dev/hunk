import { afterEach, describe, expect, spyOn, test } from "bun:test";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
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

  test.skipIf(process.platform === "win32")(
    "refuses a file replaced by a symlink after it was opened",
    async () => {
      const directory = mkdtempSync(join(tmpdir(), "hunk-whole-file-"));
      directories.push(directory);
      const path = join(directory, "notes.txt");
      writeFileSync(path, "shown\n");
      writeFileSync(join(directory, ".env"), "SECRET=1\n");
      const load = () =>
        loadAppBootstrap({
          kind: "diff",
          left: path,
          right: path,
          wholeFileLabel: "notes.txt",
          options: {},
        });
      const opened = (await load()).changeset.files[0]!;
      symlinkSync(join(directory, ".env"), join(directory, "link"));
      renameSync(join(directory, "link"), path);

      await expect(load()).rejects.toThrow("not a regular file");
      // The review already open reads its source lazily, so it must not follow the link either.
      expect(await opened.sourceFetcher?.getFullText("new")).not.toContain("SECRET");
    },
  );

  test.skipIf(process.platform === "win32")(
    "refuses a file whose parent directory was replaced by a symlink",
    async () => {
      const directory = mkdtempSync(join(tmpdir(), "hunk-whole-file-"));
      directories.push(directory);
      for (const name of ["docs", "outside"]) mkdirSync(join(directory, name));
      for (const file of ["notes.txt", "image.bin"]) {
        writeFileSync(join(directory, "docs", file), file === "notes.txt" ? "shown\n" : "\0a");
        writeFileSync(
          join(directory, "outside", file),
          file === "notes.txt" ? "SECRET\n" : "\0SECRET",
        );
      }
      const load = async (file: string) => {
        const path = join(directory, "docs", file);
        const { changeset } = await loadAppBootstrap({
          kind: "diff",
          left: path,
          right: path,
          wholeFileLabel: file,
          wholeFileDirectory: openedDirectory,
          options: {},
        });
        return changeset.files[0]!;
      };
      const openedDirectory = realpathSync(join(directory, "docs"));
      const text = await load("notes.txt");
      const binary = await load("image.bin");
      renameSync(join(directory, "docs"), join(directory, "moved"));
      symlinkSync(join(directory, "outside"), join(directory, "docs"));

      await expect(load("notes.txt")).rejects.toThrow("different directory");
      // The page reads both of these after the load, for previews and rendered Markdown.
      expect(await text.sourceFetcher?.getFullText("new")).toBeNull();
      expect(await binary.byteFetcher?.getBytes("new")).toBeNull();
    },
  );

  // Root reads any file, and Windows has no read bit to clear.
  test.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
    "reports an unreadable file without logging a stack",
    async () => {
      const directory = mkdtempSync(join(tmpdir(), "hunk-whole-file-"));
      directories.push(directory);
      const path = join(directory, "locked.txt");
      writeFileSync(path, "one\n");
      chmodSync(path, 0o000);
      const logged = spyOn(console, "error").mockImplementation(() => {});

      try {
        await expect(
          loadAppBootstrap({
            kind: "diff",
            left: path,
            right: path,
            wholeFileLabel: "locked.txt",
            options: {},
          }),
        ).rejects.toThrow("permission to read");
        expect(logged).not.toHaveBeenCalled();
      } finally {
        logged.mockRestore();
      }
    },
  );

  test("uses placeholders for binary and oversized files", async () => {
    const binary = await loadTestWholeFile(new Uint8Array([0, 1, 2, 0]), "image.bin");
    const large = await loadTestWholeFile("line\n".repeat(30_000), "large.txt");

    expect(binary.isBinary).toBe(true);
    expect(await binary.byteFetcher?.getBytes("old")).toBeNull();
    expect((await binary.byteFetcher?.getBytes("new"))?.byteLength).toBe(4);
    expect(large.isTooLarge).toBe(true);
    expect(large.stats).toEqual({ additions: 0, deletions: 0 });
  });
});

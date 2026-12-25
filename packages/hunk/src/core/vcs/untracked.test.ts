import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { diffMessage } from "../../ui/diff/plannedRowText";
import { buildFilesystemUntrackedDiffFile } from "./untracked";

const testDirectories: string[] = [];

/** Create one disposable repository root for filesystem-backed synthesis tests. */
function createTestRepoRoot() {
  const root = mkdtempSync(join(tmpdir(), "hunk-untracked-synthesis-"));
  testDirectories.push(root);
  return root;
}

afterEach(() => {
  while (testDirectories.length > 0) {
    rmSync(testDirectories.pop()!, { recursive: true, force: true });
  }
});

describe("buildFilesystemUntrackedDiffFile", () => {
  test("keeps an empty untracked file as a zero-line addition", () => {
    const repoRoot = createTestRepoRoot();
    writeFileSync(join(repoRoot, "empty.txt"), "");

    const file = buildFilesystemUntrackedDiffFile(repoRoot, "empty.txt", 0, repoRoot);

    expect(file.metadata.type).toBe("new");
    expect(file.metadata.hunks).toHaveLength(0);
    expect(file.patch).toBe(
      [
        "diff --git a/empty.txt b/empty.txt",
        "new file mode 100644",
        "--- /dev/null\t",
        "+++ b/empty.txt",
        "",
      ].join("\n"),
    );
  });

  test("keeps a listed file that cannot be read as a placeholder", () => {
    const repoRoot = createTestRepoRoot();

    // Git reports a name that is not valid UTF-8 with a replacement character, which matches
    // nothing on disk. An unreadable or deleted file fails the same read.
    const file = buildFilesystemUntrackedDiffFile(repoRoot, "bad\uFFFD.txt", 0, repoRoot);

    expect(file.path).toBe("bad\uFFFD.txt");
    expect(file.isUntracked).toBe(true);
    expect(file.metadata.type).toBe("new");
    expect(file.metadata.hunks).toHaveLength(0);
    expect(diffMessage(file)).toBe("Contents not shown because the file could not be read.");
    expect(file.patch).toBe("Skipped file that could not be read: bad\uFFFD.txt\n");
    expect(file.sourceFetcher).toBeUndefined();
  });

  test("normalizes CRLF and marks a missing final newline", () => {
    const repoRoot = createTestRepoRoot();
    writeFileSync(join(repoRoot, "notes.txt"), "first\r\nsecond");

    const file = buildFilesystemUntrackedDiffFile(repoRoot, "notes.txt", 0, repoRoot);

    expect(file.patch).toContain("@@ -0,0 +1,2 @@\n+first\n+second\n");
    expect(file.patch).toEndWith("\\ No newline at end of file\n");
    expect(file.patch).not.toContain("\r");
  });

  test("does not mark newline-terminated contents as unterminated", () => {
    const repoRoot = createTestRepoRoot();
    writeFileSync(join(repoRoot, "notes.txt"), "first\r\nsecond\r\n");

    const file = buildFilesystemUntrackedDiffFile(repoRoot, "notes.txt", 0, repoRoot);

    expect(file.patch).toContain("@@ -0,0 +1,2 @@\n+first\n+second\n");
    expect(file.patch).not.toContain("No newline at end of file");
    expect(file.patch).not.toContain("\r");
  });

  // Windows needs Developer Mode or elevation to create symlinks, so the swap is Unix-only here.
  test.skipIf(process.platform === "win32")(
    "never reads through a symlink swapped in after the untracked file loaded",
    async () => {
      const repoRoot = createTestRepoRoot();
      const outside = createTestRepoRoot();
      const secret = join(outside, "secret.md");
      writeFileSync(secret, "outside secret\n");
      writeFileSync(join(repoRoot, "notes.md"), "reviewed\n");

      const file = buildFilesystemUntrackedDiffFile(repoRoot, "notes.md", 0, repoRoot);
      expect(file.patch).toContain("+reviewed");

      rmSync(join(repoRoot, "notes.md"));
      symlinkSync(secret, join(repoRoot, "notes.md"));

      // The fetcher built before the swap reads the entry with blob semantics, not its target.
      expect(await file.sourceFetcher?.getFullText("new")).toBe(secret);

      // A reload diffs the link as Git does and attaches no source at all.
      const reloaded = buildFilesystemUntrackedDiffFile(repoRoot, "notes.md", 0, repoRoot);
      expect(reloaded.patch).toContain(`+${secret}`);
      expect(reloaded.sourceFetcher).toBeUndefined();
      expect(reloaded.byteFetcher).toBeUndefined();
    },
  );
});

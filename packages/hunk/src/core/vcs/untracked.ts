import fs from "node:fs";
import { join } from "node:path";
import type { FileDiffMetadata } from "@pierre/diffs";
import { createSkippedBinaryMetadata, isProbablyBinaryFile } from "../changeset/binary";
import { buildDiffFile, createSkippedLargeMetadata } from "../changeset/diffFile";
import { createFileByteFetcher, createFileSourceFetcher } from "../changeset/fileSource";
import { inspectLargeUntrackedFile, type LargeFileCheck } from "@hunk/vcs/large-file";
import { escapeUntrackedPatchPath } from "../../lib/patchPath";
import { parseSingleFilePatch } from "../patch/singleFile";

/**
 * Host-side synthesis of untracked files into reviewable diffs.
 *
 * This is the half of the `untrackedPaths` contract Hunk owns: an adapter says
 * which paths its VCS considers unknown, and everything below turns each one
 * into an added-file diff — or a placeholder when it is binary, too large, or unreadable.
 */

/** Build a skipped placeholder for one untracked file that is too large to render. */
export function buildSkippedLargeUntrackedDiffFile(
  filePath: string,
  index: number,
  sourcePrefix: string,
  largeFileCheck: LargeFileCheck,
) {
  return buildDiffFile(createSkippedLargeMetadata(filePath, "new"), "", index, sourcePrefix, null, {
    isTooLarge: true,
    isUntracked: true,
    stats: largeFileCheck.stats,
    statsTruncated: largeFileCheck.statsTruncated,
  });
}

/**
 * Build a placeholder for one untracked file whose contents cannot be read.
 *
 * The VCS lists files it never opens, so a listed path can still be unreadable: another user owns
 * it, its name is not valid UTF-8 and no longer matches the file on disk, or it was deleted after
 * the listing. The file keeps its review slot instead of failing the whole load.
 */
function buildUnreadableUntrackedDiffFile(filePath: string, index: number, sourcePrefix: string) {
  const metadata: FileDiffMetadata = {
    name: filePath,
    type: "new",
    hunks: [],
    splitLineCount: 0,
    unifiedLineCount: 0,
    isPartial: true,
    additionLines: [],
    deletionLines: [],
    cacheKey: `${filePath}:unreadable-skipped`,
  };

  return buildDiffFile(
    metadata,
    `Skipped file that could not be read: ${filePath}\n`,
    index,
    sourcePrefix,
    null,
    // Truncated stats tell every surface that no rows does not mean an empty file.
    { isUntracked: true, stats: { additions: 0, deletions: 0 }, statsTruncated: true },
  );
}

/** Build the linear added-file patch every patch consumer parses. */
function buildUntrackedPatchText(safePath: string, mode: string, contents: string) {
  const normalizedContents = contents.replaceAll("\r\n", "\n");
  const endsWithNewline = normalizedContents.endsWith("\n");
  const lines = normalizedContents === "" ? [] : normalizedContents.split("\n");
  if (endsWithNewline) {
    lines.pop();
  }

  const patch = [
    `diff --git a/${safePath} b/${safePath}`,
    `new file mode ${mode}`,
    "--- /dev/null\t",
    `+++ b/${safePath}`,
  ];
  if (lines.length > 0) {
    patch.push(`@@ -0,0 +1,${lines.length} @@`, ...lines.map((line) => `+${line}`));
    if (!endsWithNewline) {
      patch.push("\\ No newline at end of file");
    }
  }

  // A new file has no matching lines to diff, so direct linear synthesis avoids
  // generic LCS work while preserving jsdiff's normalized patch shape.
  return `${patch.join("\n")}\n`;
}

/** Build one filesystem-backed untracked file diff from its current contents. */
export function buildFilesystemUntrackedDiffFile(
  repoRoot: string,
  filePath: string,
  index: number,
  sourcePrefix: string,
) {
  const absolutePath = join(repoRoot, filePath);
  const safePath = escapeUntrackedPatchPath(filePath);

  // Diff a symlink as Git does — mode 120000 whose one line is the link target —
  // instead of dereferencing it. This also keeps dangling symlinks reviewable
  // rather than failing the whole load on the missing target.
  let linkTarget: string | null = null;
  try {
    if (fs.lstatSync(absolutePath).isSymbolicLink()) {
      linkTarget = fs.readlinkSync(absolutePath);
    }
  } catch {
    // A path that vanished after being listed falls through to the regular
    // read below, which keeps it as an unreadable placeholder.
  }
  if (linkTarget !== null) {
    const patch = buildUntrackedPatchText(safePath, "120000", linkTarget);
    // No source fetcher: reading the path would dereference the link, and the
    // patch already carries the only content a symlink has.
    return buildDiffFile(parseSingleFilePatch(patch, filePath), patch, index, sourcePrefix, null, {
      isUntracked: true,
    });
  }

  const largeFileCheck = inspectLargeUntrackedFile(repoRoot, filePath);
  if (largeFileCheck.shouldSkip) {
    return buildSkippedLargeUntrackedDiffFile(filePath, index, sourcePrefix, largeFileCheck);
  }

  if (isProbablyBinaryFile(absolutePath)) {
    return buildDiffFile(
      createSkippedBinaryMetadata(filePath, "new"),
      `Binary file skipped: ${filePath}\n`,
      index,
      sourcePrefix,
      null,
      {
        isBinary: true,
        isUntracked: true,
        // The working copy is the untracked file's only version, so file views read it directly.
        byteFetcherBuilder: () =>
          createFileByteFetcher({
            old: { kind: "none" },
            new: { kind: "worktree", repoRoot, path: filePath },
          }),
      },
    );
  }

  // Git records exactly two regular-file modes: 100755 when any execute bit
  // is set, 100644 otherwise.
  let mode = "100644";
  try {
    if (fs.statSync(absolutePath).mode & 0o111) {
      mode = "100755";
    }
  } catch {
    // A vanished path becomes an unreadable placeholder at the read below.
  }

  let contents: string;
  try {
    contents = fs.readFileSync(absolutePath, "utf8");
  } catch {
    return buildUnreadableUntrackedDiffFile(filePath, index, sourcePrefix);
  }
  const patch = buildUntrackedPatchText(safePath, mode, contents);

  return buildDiffFile(parseSingleFilePatch(patch, filePath), patch, index, sourcePrefix, null, {
    isUntracked: true,
    // An added file has no old side; the new side reads the working copy so
    // source-backed features treat synthesized untracked files like any other.
    // The worktree read never follows a symlink swapped in after this load.
    sourceFetcherBuilder: (file) =>
      file.isBinary
        ? undefined
        : createFileSourceFetcher({
            old: { kind: "none" },
            new: { kind: "worktree", repoRoot, path: filePath },
          }),
  });
}

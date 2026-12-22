/**
 * Builds the one-file changeset `hunk open <file> --web` serves: the complete file, unchanged.
 *
 * The file becomes one hunk of context lines, so the browser review shows, annotates, and watches
 * it exactly as it does a diff. Binary and oversized files keep the placeholders other reviews
 * use, and a watched file that grows past the limit becomes one instead of ending the review.
 */
import { basename, dirname } from "node:path";
import { inspectLargeUntrackedFile } from "@hunk/vcs/large-file";
import { escapeUntrackedPatchPath } from "../../lib/patchPath";
import { parseSingleFilePatch } from "../patch/singleFile";
import { createSkippedBinaryMetadata, isProbablyBinaryFile } from "./binary";
import { buildDiffFile, createSkippedLargeMetadata } from "./diffFile";
import { createFileByteFetcher, createFileSourceFetcher, type FileSourceSpec } from "./fileSource";
import type { Changeset, DiffFile, SidecarContext } from "./model";

/** Build a patch whose only hunk holds every line of `contents` as context. */
function buildWholeFilePatchText(displayPath: string, contents: string) {
  const safePath = escapeUntrackedPatchPath(displayPath);
  const normalized = contents.replaceAll("\r\n", "\n");
  const endsWithNewline = normalized.endsWith("\n");
  const lines = normalized === "" ? [] : normalized.split("\n");
  if (endsWithNewline) lines.pop();

  const patch = [
    `diff --git a/${safePath} b/${safePath}`,
    `--- a/${safePath}`,
    `+++ b/${safePath}`,
  ];
  if (lines.length > 0) {
    patch.push(`@@ -1,${lines.length} +1,${lines.length} @@`, ...lines.map((line) => ` ${line}`));
    if (!endsWithNewline) patch.push("\\ No newline at end of file");
  }
  return `${patch.join("\n")}\n`;
}

/** Build the complete view of one file, or its placeholder when it cannot be shown as text. */
async function buildWholeDiffFile(
  absolutePath: string,
  displayPath: string,
  sidecar: SidecarContext | null,
): Promise<DiffFile> {
  const source: FileSourceSpec = { kind: "fs", absolutePath };

  // Binary goes first: a large image still has a byte preview, which a size placeholder has not.
  if (isProbablyBinaryFile(absolutePath)) {
    return buildDiffFile(
      createSkippedBinaryMetadata(displayPath, "change"),
      `Binary file skipped: ${displayPath}\n`,
      0,
      displayPath,
      sidecar,
      {
        isBinary: true,
        byteFetcherBuilder: () => createFileByteFetcher({ old: source, new: source }),
      },
    );
  }

  const large = inspectLargeUntrackedFile(dirname(absolutePath), basename(absolutePath));
  if (large.shouldSkip) {
    return buildDiffFile(
      createSkippedLargeMetadata(displayPath, "change"),
      "",
      0,
      displayPath,
      sidecar,
      // The inspected counts are the file's lines, not additions, so the view claims no changes.
      { isTooLarge: true, stats: { additions: 0, deletions: 0 } },
    );
  }

  const patch = buildWholeFilePatchText(displayPath, await Bun.file(absolutePath).text());
  return buildDiffFile(parseSingleFilePatch(patch, displayPath), patch, 0, displayPath, sidecar, {
    sourceFetcherBuilder: () => createFileSourceFetcher({ old: source, new: source }),
  });
}

/** Build the changeset that shows one complete file under `displayPath`. */
export async function loadWholeFileChangeset(
  absolutePath: string,
  displayPath: string,
  sidecar: SidecarContext | null,
): Promise<Changeset> {
  return {
    id: `file:${displayPath}`,
    sourceLabel: "complete file",
    title: displayPath,
    agentSummary: sidecar?.summary,
    files: [await buildWholeDiffFile(absolutePath, displayPath, sidecar)],
  };
}

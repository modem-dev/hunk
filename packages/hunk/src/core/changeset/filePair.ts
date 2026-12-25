/** Builds the changeset for a direct comparison of two files on disk. */
import { processFile, type FileContents, type FileDiffMetadata } from "@pierre/diffs";
import { resolve as resolvePath } from "node:path";
import { createFilePairPatch } from "../patch/filePairPatch";
import type { DiffToolCommandInput, FileCommandInput } from "../run/commandInputs";
import { createSkippedBinaryMetadata, isProbablyBinaryFile } from "./binary";
import { buildDiffFile, type BuildDiffFileOptions, type DiffFileSourceContext } from "./diffFile";
import { displayBasename } from "./diffPaths";
import { createFileByteFetcher, createFileSourceFetcher, type FileSourceSpec } from "./fileSource";
import type { Changeset, SidecarContext } from "./model";

interface ResolvedFileSourceSpecs {
  old: FileSourceSpec;
  new: FileSourceSpec;
}

/** Build a binary-aware source-fetcher factory from per-file source specs. */
function createSourceFetcherBuilder(
  resolveSpecs: (file: DiffFileSourceContext) => ResolvedFileSourceSpecs | undefined,
): NonNullable<BuildDiffFileOptions["sourceFetcherBuilder"]> {
  return (file) => {
    if (file.isBinary) {
      return undefined;
    }

    const specs = resolveSpecs(file);
    return specs ? createFileSourceFetcher(specs) : undefined;
  };
}

/** Return the change type to show when direct file comparison skips binary contents. */
function resolveBinaryComparisonType(
  leftPath: string,
  rightPath: string,
): FileDiffMetadata["type"] {
  if (leftPath === "/dev/null") {
    return "new";
  }

  if (rightPath === "/dev/null") {
    return "deleted";
  }

  return "change";
}

/** Build a placeholder changeset for direct file comparisons that include binary content. */
function buildBinaryFileDiffChangeset(
  input: FileCommandInput | DiffToolCommandInput,
  displayPath: string,
  title: string,
  leftPath: string,
  rightPath: string,
  sidecar: SidecarContext | null,
) {
  return {
    id: `pair:${displayPath}`,
    sourceLabel: input.kind === "difftool" ? "git difftool" : "file compare",
    title,
    agentSummary: sidecar?.summary,
    files: [
      buildDiffFile(
        createSkippedBinaryMetadata(displayPath, resolveBinaryComparisonType(leftPath, rightPath)),
        `Binary file skipped: ${displayBasename(input.left)} ↔ ${displayBasename(input.right)}\n`,
        0,
        displayPath,
        sidecar,
        {
          previousPath: displayBasename(input.left),
          isBinary: true,
          byteFetcherBuilder: () =>
            createFileByteFetcher({
              old: { kind: "fs", absolutePath: leftPath },
              new: { kind: "fs", absolutePath: rightPath },
            }),
        },
      ),
    ],
  } satisfies Changeset;
}

/** Return whether a file starts with the UTF-8 byte order mark. */
function hasByteOrderMark(bytes: Buffer) {
  return bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf;
}

/**
 * Read both sides of a file pair without hiding differences that UTF-8 decoding would erase.
 *
 * Bytes that are not valid UTF-8 (a Latin-1 file, for example) all decode to the same replacement
 * character, so such a pair is compared by its bytes. A byte order mark stays out of the shown
 * text unless only one side has it, when it is itself a change.
 */
async function readFilePair(leftPath: string, rightPath: string) {
  const [left, right] = await Promise.all(
    [leftPath, rightPath].map(async (path) => Buffer.from(await Bun.file(path).arrayBuffer())),
  );
  const keepMark = hasByteOrderMark(left!) !== hasByteOrderMark(right!);
  const decoder = new TextDecoder("utf-8", { ignoreBOM: keepMark });
  const leftText = decoder.decode(left);
  const rightText = decoder.decode(right);
  const isLossy = leftText.includes("\ufffd") && rightText.includes("\ufffd");
  // The compared bytes leave out a shared mark too, so they line up with the shown text.
  const markLength = !keepMark && hasByteOrderMark(left!) ? 3 : 0;

  return {
    leftText,
    rightText,
    // Latin-1 maps every byte to its own character, and a newline byte always decodes to a newline.
    compare: isLossy
      ? {
          oldText: left!.toString("latin1", markLength),
          newText: right!.toString("latin1", markLength),
        }
      : undefined,
  };
}

/** Build a changeset by diffing two concrete files on disk. */
export async function loadFilePairChangeset(
  input: FileCommandInput | DiffToolCommandInput,
  sidecar: SidecarContext | null,
  cwd = process.cwd(),
) {
  const leftPath = resolvePath(cwd, input.left);
  const rightPath = resolvePath(cwd, input.right);
  const displayPath =
    input.kind === "difftool"
      ? (input.path ?? displayBasename(input.right))
      : displayBasename(input.right);
  const title =
    input.kind === "difftool"
      ? `git difftool: ${displayPath}`
      : input.left === input.right
        ? displayPath
        : `${displayBasename(input.left)} ↔ ${displayBasename(input.right)}`;

  if (isProbablyBinaryFile(leftPath) || isProbablyBinaryFile(rightPath)) {
    return buildBinaryFileDiffChangeset(input, displayPath, title, leftPath, rightPath, sidecar);
  }

  const { leftText, rightText, compare } = await readFilePair(leftPath, rightPath);
  const oldFile: FileContents = { name: displayPath, contents: leftText };
  const newFile: FileContents = { name: displayPath, contents: rightText };

  // Pierre's own file-pair entry point diffs internally and keeps the patch to itself. Parsing our
  // patch instead gives the model and the displayed patch text one diff.
  const patch = createFilePairPatch(displayPath, leftText, rightText, { context: 3, compare });
  const metadata = processFile(patch, {
    cacheKey: JSON.stringify(["file-pair", leftPath, rightPath]),
    isGitDiff: false,
    oldFile,
    newFile,
    throwOnError: true,
  });
  if (!metadata) {
    throw new Error(`Could not parse the generated patch for ${displayPath}.`);
  }

  return {
    id: `pair:${displayPath}`,
    sourceLabel: input.kind === "difftool" ? "git difftool" : "file compare",
    title,
    agentSummary: sidecar?.summary,
    files: [
      buildDiffFile(metadata, patch, 0, displayPath, sidecar, {
        previousPath: displayBasename(input.left),
        sourceFetcherBuilder: createSourceFetcherBuilder(() => ({
          old: { kind: "fs", absolutePath: leftPath },
          new: { kind: "fs", absolutePath: rightPath },
        })),
      }),
    ],
  } satisfies Changeset;
}

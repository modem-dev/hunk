/**
 * Acquires a changeset from whichever source the CLI selected, and assembles the app's
 * bootstrap around it.
 *
 * One loader per source shape — a VCS review, a direct file comparison, a patch file or
 * stdin — and each ends by handing text to `changesetFromPatch`. This module owns the I/O
 * (spawning, reading, stat-ing); the model it produces is built next door.
 */
import { processFile, type FileContents, type FileDiffMetadata } from "@pierre/diffs";
import { resolve as resolvePath } from "node:path";
import { findSidecarFileContext, loadSidecarContext } from "./sidecar";
import { createSkippedBinaryMetadata, isProbablyBinaryFile } from "./binary";
import { buildDiffFile, type BuildDiffFileOptions, type DiffFileSourceContext } from "./diffFile";
import { createFileByteFetcher, createFileSourceFetcher, type FileSourceSpec } from "./fileSource";
import { changesetFromPatch } from "./fromPatch";
import { loadWholeFileChangeset } from "./wholeFile";
import { createFilePairPatch } from "../patch/filePairPatch";

import { HunkUserError } from "../run/errors";
import { DEFAULT_FILE_GAP, DEFAULT_HUNK_GAP } from "../run/reviewGap";
import { DEFAULT_EXPAND_STEP } from "../run/expandStep";
import { DEFAULT_SCROLL_OFF } from "../run/scrollOff";
import { DEFAULT_TAB_WIDTH } from "../run/tabWidth";
import { DEFAULT_WHEEL_SCROLL_LINES } from "../run/wheelScrollLines";
import {
  getConfiguredVcsAdapter,
  isVcsReviewInput,
  loadVcsReview,
  operationFromInput,
} from "../vcs";
import type { VcsCatalog } from "../vcs/types";
import { buildFilesystemUntrackedDiffFile } from "../vcs/untracked";
import { computeWatchSignature } from "../watch/signature";
import type { NamedCustomThemeConfig } from "../../extension-api/types";
import type { AppBootstrap } from "../bootstrap";
import type {
  CliInput,
  DiffToolCommandInput,
  FileCommandInput,
  PatchCommandInput,
  VcsShowCommandInput,
  VcsDiffCommandInput,
  VcsStashShowCommandInput,
} from "../run/commandInputs";
import type { SidecarContext, Changeset, DiffFile } from "./model";

export interface LoadAppBootstrapOptions {
  cwd?: string;
  /** Selectable custom themes for this session, already merged into menu order. */
  customThemes?: readonly NamedCustomThemeConfig[];
  /** Complete adapter catalog composed by the app for this session. */
  vcsCatalog?: VcsCatalog;
  /** Cancel provider-backed review loading before it mutates mounted state. */
  signal?: AbortSignal;
}

/** Return the final path segment for display-oriented labels. */
function basename(path: string) {
  return path.split(/[\\/]/).filter(Boolean).pop() ?? path;
}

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

/** Reorder files to follow agent-context narrative order when a sidecar provides one. */
export function orderDiffFiles(files: DiffFile[], sidecar: SidecarContext | null) {
  if (!sidecar || sidecar.files.length === 0) {
    return files;
  }

  const ranks = new Map<string, number>();

  sidecar.files.forEach((file, index) => {
    if (!ranks.has(file.path)) {
      ranks.set(file.path, index);
    }
  });

  return files
    .map((file, index) => {
      const rankCandidates = [file.path, file.previousPath]
        .filter((path): path is string => Boolean(path))
        .map((path) => ranks.get(path))
        .filter((rank): rank is number => rank !== undefined);

      return {
        file,
        index,
        rank: rankCandidates.length > 0 ? Math.min(...rankCandidates) : Number.POSITIVE_INFINITY,
      };
    })
    .sort((left, right) => {
      if (left.rank !== right.rank) {
        return left.rank - right.rank;
      }

      return left.index - right.index;
    })
    .map((entry) => entry.file);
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
        `Binary file skipped: ${basename(input.left)} ↔ ${basename(input.right)}\n`,
        0,
        displayPath,
        sidecar,
        {
          previousPath: basename(input.left),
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
async function loadFileDiffChangeset(
  input: FileCommandInput | DiffToolCommandInput,
  sidecar: SidecarContext | null,
  cwd = process.cwd(),
) {
  const leftPath = resolvePath(cwd, input.left);
  const rightPath = resolvePath(cwd, input.right);
  const displayPath =
    input.kind === "difftool" ? (input.path ?? basename(input.right)) : basename(input.right);
  const title =
    input.kind === "difftool"
      ? `git difftool: ${displayPath}`
      : input.left === input.right
        ? displayPath
        : `${basename(input.left)} ↔ ${basename(input.right)}`;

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
        previousPath: basename(input.left),
        sourceFetcherBuilder: createSourceFetcherBuilder(() => ({
          old: { kind: "fs", absolutePath: leftPath },
          new: { kind: "fs", absolutePath: rightPath },
        })),
      }),
    ],
  } satisfies Changeset;
}

/** Build a changeset from an adapter-backed VCS review operation. */
async function loadVcsChangeset(
  input: VcsDiffCommandInput | VcsShowCommandInput | VcsStashShowCommandInput,
  sidecar: SidecarContext | null,
  cwd: string,
  vcsCatalog: VcsCatalog,
  signal?: AbortSignal,
) {
  const adapter = getConfiguredVcsAdapter(input.options.vcs, vcsCatalog);
  const operation = operationFromInput(input);
  const result = await loadVcsReview(adapter, operation, { cwd, signal }, vcsCatalog);
  const parsedChangeset = changesetFromPatch(
    result.patchText,
    result.title,
    result.sourceLabel,
    sidecar,
    {
      sourceFetcherBuilder: result.sourceFetcherBuilder,
      byteFetcherBuilder: result.byteFetcherBuilder,
    },
  );
  // Two published ways to review a file the patch does not contain, and both
  // land here: `untrackedPaths`, where an adapter names what its VCS considers
  // unknown and Hunk synthesizes the added-file diffs, and `extraFiles`, where
  // the adapter described the file itself and the conversion boundary already
  // turned each entry into a diff file. Adapter-described files come first, so
  // an adapter that uses both keeps its own ordering.
  const untrackedFiles = (result.untrackedPaths ?? []).map((filePath, index) =>
    buildFilesystemUntrackedDiffFile(
      result.repoRoot,
      filePath,
      (result.extraFiles?.length ?? 0) + index,
      result.repoRoot,
    ),
  );
  const adapterFiles = [...(result.extraFiles ?? []), ...untrackedFiles].map((file, index) => ({
    ...file,
    id: `${file.id}:extra:${index}`,
    agent: findSidecarFileContext(sidecar, file.path, file.previousPath),
  }));
  return {
    changeset: {
      ...parsedChangeset,
      files: [...parsedChangeset.files, ...adapterFiles],
    } satisfies Changeset,
    repoRoot: result.repoRoot,
    review: result.review,
  };
}

/** Build a changeset from patch text supplied by file or stdin. */
async function loadPatchChangeset(
  input: PatchCommandInput,
  sidecar: SidecarContext | null,
  cwd = process.cwd(),
) {
  const patchText =
    input.text ??
    (!input.file || input.file === "-"
      ? await new Response(Bun.stdin.stream()).text()
      : await Bun.file(resolvePath(cwd, input.file)).text());

  const label = input.file && input.file !== "-" ? input.file : "stdin patch";
  const changeset = changesetFromPatch(
    patchText,
    `Patch review: ${basename(label)}`,
    label,
    sidecar,
  );

  // Explicit patch input must not disguise an upstream error as a successful empty review.
  // Empty input remains valid; binary and metadata-only patches have recognized files too.
  if (patchText.trim() && changeset.files.length === 0) {
    throw new HunkUserError(`No recognizable file changes in patch input (${label}).`, [
      "Provide a unified diff, or check the command producing the patch.",
    ]);
  }

  return changeset;
}

/** Resolve CLI input into the fully loaded app bootstrap state. */
export async function loadAppBootstrap(
  input: CliInput,
  { cwd = process.cwd(), customThemes, vcsCatalog, signal }: LoadAppBootstrapOptions = {},
): Promise<AppBootstrap> {
  signal?.throwIfAborted();
  // Capture before loading content so watch mode can detect mutations that race initial loading.
  let initialWatchSignature: string | undefined;
  if (input.options.watch) {
    try {
      if (vcsCatalog || !isVcsReviewInput(input)) {
        initialWatchSignature = await computeWatchSignature(input, { cwd, vcsCatalog, signal });
      }
    } catch {
      // A transient signature failure must not prevent an otherwise valid initial review.
    }
  }

  signal?.throwIfAborted();
  const sidecar = await loadSidecarContext(input.options.agentContext, { cwd });
  signal?.throwIfAborted();

  let changeset: Changeset;
  let repoRoot: string | undefined;
  let review: AppBootstrap["review"];

  switch (input.kind) {
    case "vcs":
    case "show":
    case "stash-show":
      {
        if (!vcsCatalog) {
          throw new Error("VCS-backed reviews require a composed VCS catalog.");
        }
        const result = await loadVcsChangeset(input, sidecar, cwd, vcsCatalog, signal);
        changeset = result.changeset;
        repoRoot = result.repoRoot;
        review = result.review;
      }
      break;
    case "diff":
      changeset =
        input.wholeFileLabel === undefined
          ? await loadFileDiffChangeset(input, sidecar, cwd)
          : await loadWholeFileChangeset(
              resolvePath(cwd, input.right),
              input.wholeFileLabel,
              sidecar,
              input.wholeFileDirectory,
            );
      break;
    case "patch":
      changeset = await loadPatchChangeset(input, sidecar, cwd);
      break;
    case "difftool":
      changeset = await loadFileDiffChangeset(input, sidecar, cwd);
      break;
  }

  signal?.throwIfAborted();
  changeset = {
    ...changeset,
    files: orderDiffFiles(changeset.files, sidecar),
  };

  return {
    input,
    reloadContext: { cwd, repoRoot, initialWatchSignature, vcsCatalog },
    changeset,
    review,
    ...(review ? { reviewSource: "provider" as const } : {}),
    initialMode: input.options.mode ?? "auto",
    initialTheme: input.options.theme,
    customThemes,
    initialShowLineNumbers: input.options.lineNumbers ?? true,
    initialTabWidth: input.options.tabWidth ?? DEFAULT_TAB_WIDTH,
    initialFileGap: input.options.fileGap ?? DEFAULT_FILE_GAP,
    initialHunkGap: input.options.hunkGap ?? DEFAULT_HUNK_GAP,
    initialWheelScrollLines: input.options.wheelScrollLines ?? DEFAULT_WHEEL_SCROLL_LINES,
    initialScrollOff: input.options.scrollOff ?? DEFAULT_SCROLL_OFF,
    initialExpandStep: input.options.expandStep ?? DEFAULT_EXPAND_STEP,
    initialWrapLines: input.options.wrapLines ?? false,
    initialShowHunkHeaders: input.options.hunkHeaders ?? true,
    initialShowMenuBar: input.options.menuBar ?? true,
    initialSidebar: input.options.sidebar ?? "auto",
    initialShowAgentNotes: input.options.agentNotes ?? false,
    initialCopyDecorations: input.options.copyDecorations ?? false,
    initialCursorLine: input.options.cursorLine ?? "row",
  };
}

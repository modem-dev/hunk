/**
 * Acquires a changeset from whichever source the CLI selected, and assembles the app's
 * bootstrap around it.
 *
 * One loader per source shape — a VCS review, a direct file comparison (`filePair.ts`), a patch
 * file or stdin — and each ends by handing text to the diff engine. This module owns the I/O
 * (spawning, reading, stat-ing); the model it produces is built next door.
 *
 * Everything that parses is imported on use. The diff engine takes longer to load than Git takes
 * to answer for a small review, so a VCS load starts its subprocesses before paying for it.
 */
import { resolve as resolvePath } from "node:path";
import { displayBasename } from "./diffPaths";
import { findSidecarFileContext, loadSidecarContext } from "./sidecar";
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
import { computeWatchSignature } from "../watch/signature";
import type { NamedCustomThemeConfig } from "../../extension-api/types";
import type { AppBootstrap } from "../bootstrap";
import type {
  CliInput,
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
  const [{ changesetFromPatch }, { buildFilesystemUntrackedDiffFile }] = await Promise.all([
    import("./fromPatch"),
    import("../vcs/untracked"),
  ]);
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

  const { changesetFromPatch } = await import("./fromPatch");
  const label = input.file && input.file !== "-" ? input.file : "stdin patch";
  const changeset = changesetFromPatch(
    patchText,
    `Patch review: ${displayBasename(label)}`,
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
          ? await (await import("./filePair")).loadFilePairChangeset(input, sidecar, cwd)
          : await (
              await import("./wholeFile")
            ).loadWholeFileChangeset(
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
      changeset = await (await import("./filePair")).loadFilePairChangeset(input, sidecar, cwd);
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

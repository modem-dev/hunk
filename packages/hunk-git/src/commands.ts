import fs from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import {
  HunkExtensionUserError,
  type ExtensionVcsDiffInput,
  type ExtensionVcsShowInput,
  type ExtensionVcsStashShowInput,
} from "hunkdiff/extension";
import { LARGE_DIFF_FILE_MAX_BYTES, LARGE_DIFF_FILE_MAX_LINES } from "@hunk/vcs/large-file";
import { normalizePathForOS } from "@hunk/vcs/path";
import { describeDiffRange, describeDiffTargets } from "@hunk/vcs/diff-target";
import { CommandOutputLimitError, runAbortableCommand } from "@hunk/vcs/async-process";

/**
 * Every Git command Hunk runs, and the failures they translate into.
 *
 * This is the implementation layer behind the bundled Git backend. Nothing here
 * reaches into core, the diff engine, or the adapter registry — user-facing failures are raised as the
 * published `HunkExtensionUserError`, which is exactly what a third-party
 * backend would throw.
 */

export type GitBackedInput =
  | ExtensionVcsDiffInput
  | ExtensionVcsShowInput
  | ExtensionVcsStashShowInput;

export interface RunGitTextOptions {
  input: GitBackedInput;
  args: string[];
  cwd?: string;
  gitExecutable?: string;
  preventOptionalLocks?: boolean;
  signal?: AbortSignal;
}

interface RunGitCommandResult {
  stderr: string;
  stdout: string;
  exitCode: number;
}

interface RunGitCommandOptions extends RunGitTextOptions {
  acceptedExitCodes?: number[];
  /** Give up on a command whose output outgrows this many bytes. */
  maxOutputBytes?: number;
  /** Fail on an object missing from a partial clone instead of downloading it. */
  preventLazyFetch?: boolean;
  /** Let Git write a large result without waiting for this thread to read it. */
  spoolStdout?: boolean;
}

export interface GitColorMovedOptions {
  mode: string;
  whitespaceMode?: string;
}

/** Append Git pathspec arguments only when the caller requested them. */
function appendGitPathspecs(args: string[], pathspecs?: string[]) {
  if (!pathspecs || pathspecs.length === 0) {
    return;
  }

  args.push("--", ...pathspecs);
}

/**
 * Return one caller-supplied revision or range argument, refusing option-like values.
 * Revisions and ranges never start with `-`, so a leading dash is injected content (for
 * example `--output=<path>`) that Git would parse as a flag; it fails closed here instead
 * of reaching the spawned command.
 */
function requireGitRevisionArg(input: GitBackedInput, value: string) {
  if (value.length === 0) {
    throw new HunkExtensionUserError(
      `\`${formatGitCommandLabel(input)}\` refused an empty revision.`,
      {
        suggestions: ["Pass a non-empty revision or range and try again."],
      },
    );
  }
  if (value.startsWith("-")) {
    throw new HunkExtensionUserError(
      `\`${formatGitCommandLabel(input)}\` refused revision \`${value}\` because it looks like a Git option.`,
      { suggestions: ["Pass a plain revision or range, such as `HEAD` or `main..feature`."] },
    );
  }

  return value;
}

/** Validate each explicit Git endpoint before joining them into Git's A..B spelling. */
function requireGitDiffRangeArg(input: ExtensionVcsDiffInput) {
  if (input.rangeEndpoints) {
    const from = requireGitRevisionArg(input, input.rangeEndpoints.from);
    const to = requireGitRevisionArg(input, input.rangeEndpoints.to);
    return `${from}..${to}`;
  }

  return input.range ? requireGitRevisionArg(input, input.range) : undefined;
}

// @pierre/diffs currently assumes git-style a/ and b/ prefixes when parsing patch headers.
// Force byte-safe path quoting and canonical prefixes so user/repo git config cannot replace raw
// non-UTF-8 bytes during stdout decoding or break the shared parser's expected side prefixes.
// Relative output is off because it drops files outside the current directory, and the path prefixes
// that the repo-root source readers need.
const DIFF_PREFIX_NORMALIZATION_ARGS = [
  "-c",
  "core.quotePath=true",
  "-c",
  "diff.noprefix=false",
  "-c",
  "diff.mnemonicPrefix=false",
  "-c",
  "diff.srcPrefix=a/",
  "-c",
  "diff.dstPrefix=b/",
  "-c",
  "diff.relative=false",
];

// Pin ordinary line colors too: a user's cyan or magenta would read as a moved line.
const GIT_MOVED_LINE_COLOR_CONFIG = [
  "-c",
  "color.diff.old=red",
  "-c",
  "color.diff.new=green",
  "-c",
  "color.diff.oldMoved=magenta bold",
  "-c",
  "color.diff.oldMovedAlternative=magenta bold",
  "-c",
  "color.diff.oldMovedDimmed=magenta dim",
  "-c",
  "color.diff.oldMovedAlternativeDimmed=magenta dim",
  "-c",
  "color.diff.newMoved=cyan bold",
  "-c",
  "color.diff.newMovedAlternative=cyan bold",
  "-c",
  "color.diff.newMovedDimmed=cyan dim",
  "-c",
  "color.diff.newMovedAlternativeDimmed=cyan dim",
];

function withNormalizedDiffPrefixes(args: string[]) {
  return [...DIFF_PREFIX_NORMALIZATION_ARGS, ...args];
}

/** Return Git color flags for patch commands, enabling ANSI only when Hunk needs move classes. */
function gitPatchColorArgs(colorMoved: GitColorMovedOptions | null) {
  if (!colorMoved) {
    return ["--no-color"];
  }

  return [
    "--color=always",
    `--color-moved=${colorMoved.mode}`,
    ...(colorMoved.whitespaceMode ? [`--color-moved-ws=${colorMoved.whitespaceMode}`] : []),
  ];
}

/**
 * Return the flag that asks Git for submodule changes as parseable patches.
 *
 * `diff.submodule=log` prints a commit list with no patch, which would drop the submodule from the
 * review. `diff.submodule=diff` already prints patches, so only the log format is overridden.
 */
function gitSubmoduleArgs(overrideSubmoduleLog: boolean) {
  return overrideSubmoduleLog ? ["--submodule=short"] : [];
}

/** Add deterministic moved-line colors so the parser can classify Git's ANSI output reliably. */
function withGitMovedLineColorConfig(args: string[], colorMoved: GitColorMovedOptions | null) {
  if (!colorMoved) {
    return args;
  }

  return [...GIT_MOVED_LINE_COLOR_CONFIG, ...args];
}

/** Build the exact `git diff` arguments used for the shared working-tree and range review path. */
export function buildGitDiffArgs(
  input: ExtensionVcsDiffInput,
  excludedPathspecs: string[] = [],
  colorMoved: GitColorMovedOptions | null = null,
  overrideSubmoduleLog = false,
) {
  const args = [
    "diff",
    "--no-ext-diff",
    "--find-renames",
    ...gitPatchColorArgs(colorMoved),
    ...gitSubmoduleArgs(overrideSubmoduleLog),
  ];

  if (input.staged) {
    args.push("--staged");
  }

  const range = requireGitDiffRangeArg(input);
  if (range) {
    args.push(range);
  }

  if (excludedPathspecs.length > 0) {
    args.push(
      "--",
      ...(input.pathspecs ?? []),
      // Numstat paths start at the repository root, wherever Git runs, and are never patterns.
      ...excludedPathspecs.map((path) => `:(top,exclude,literal)${path}`),
    );
  } else {
    appendGitPathspecs(args, input.pathspecs);
  }

  return withNormalizedDiffPrefixes(withGitMovedLineColorConfig(args, colorMoved));
}

/** Build the cheap tracked-file stats query used to skip huge file diffs before patch output. */
export function buildGitDiffNumstatArgs(input: ExtensionVcsDiffInput) {
  const args = ["diff", "--no-ext-diff", "--find-renames", "--no-color", "--numstat", "-z"];

  if (input.staged) {
    args.push("--staged");
  }

  const range = requireGitDiffRangeArg(input);
  if (range) {
    args.push(range);
  }

  appendGitPathspecs(args, input.pathspecs);
  return withNormalizedDiffPrefixes(args);
}

export interface GitNumstatFile {
  path: string;
  additions: number;
  deletions: number;
}

/** Parse `git diff --numstat -z` output for normal path entries. */
export function parseGitNumstat(text: string): GitNumstatFile[] {
  return text
    .split("\0")
    .filter(Boolean)
    .flatMap((entry) => {
      const [additionsText, deletionsText, path] = entry.split("\t");
      if (!additionsText || !deletionsText || !path) {
        return [];
      }

      const additions = Number.parseInt(additionsText, 10);
      const deletions = Number.parseInt(deletionsText, 10);
      if (!Number.isFinite(additions) || !Number.isFinite(deletions)) {
        return [];
      }

      return [{ path, additions, deletions }];
    });
}

/** For large sources, check the patch itself with a bounded Git read. */
export async function shouldSkipLargeTrackedDiff(
  file: GitNumstatFile,
  worktreeRoot: string | undefined,
  input: ExtensionVcsDiffInput,
  {
    colorMoved = null,
    gitExecutable = "git",
    signal,
  }: {
    colorMoved?: GitColorMovedOptions | null;
    gitExecutable?: string;
    signal?: AbortSignal;
  } = {},
) {
  if (file.additions + file.deletions > LARGE_DIFF_FILE_MAX_LINES) {
    return true;
  }
  // Without a worktree the same path could name one of Git's own files, such as `packed-refs`.
  if (worktreeRoot === undefined) {
    return false;
  }

  try {
    // lstat: a tracked symlink's content is its short link text, not the size of its target.
    if (fs.lstatSync(join(worktreeRoot, file.path)).size <= LARGE_DIFF_FILE_MAX_BYTES) return false;
  } catch {
    return false;
  }

  const args = buildGitDiffArgs(
    { ...input, pathspecs: [`:(top,literal)${file.path}`] },
    [],
    colorMoved,
  );
  try {
    const result = await runAbortableCommand([gitExecutable, ...args], {
      cwd: worktreeRoot,
      signal,
      maxOutputBytes: LARGE_DIFF_FILE_MAX_BYTES,
    });
    if (result.exitCode !== 0) throw translateGitExitFailure(input, result.stderr);
    return false;
  } catch (error) {
    if (error instanceof CommandOutputLimitError) return true;
    throw error;
  }
}

/** Build the porcelain status query used to discover untracked files for working-tree review. */
export function buildGitStatusArgs(input: ExtensionVcsDiffInput) {
  const args = ["--no-optional-locks", "status", "--porcelain=v1", "-z", "--untracked-files=all"];

  appendGitPathspecs(args, input.pathspecs);
  return args;
}

/** Build the read-only query that asks Git for collapsed ignored directory entries. */
export function buildGitIgnoredDirectoryArgs() {
  return [
    "ls-files",
    "--full-name",
    "--others",
    "--ignored",
    "--exclude-standard",
    "--directory",
    "-z",
  ];
}

/** Build the exact `git show` arguments used for commit review. */
export function buildGitShowArgs(
  input: ExtensionVcsShowInput,
  colorMoved: GitColorMovedOptions | null = null,
  overrideSubmoduleLog = false,
) {
  const args = [
    "show",
    "--format=",
    "--no-ext-diff",
    "--find-renames",
    ...gitPatchColorArgs(colorMoved),
    ...gitSubmoduleArgs(overrideSubmoduleLog),
  ];

  if (input.ref) {
    args.push(requireGitRevisionArg(input, input.ref));
  }

  appendGitPathspecs(args, input.pathspecs);
  return withNormalizedDiffPrefixes(withGitMovedLineColorConfig(args, colorMoved));
}

/** Build the exact `git stash show -p` arguments used for stash review. */
export function buildGitStashShowArgs(
  input: ExtensionVcsStashShowInput,
  colorMoved: GitColorMovedOptions | null = null,
  overrideSubmoduleLog = false,
) {
  const args = [
    "stash",
    "show",
    "-p",
    "--no-ext-diff",
    "--find-renames",
    ...gitPatchColorArgs(colorMoved),
    ...gitSubmoduleArgs(overrideSubmoduleLog),
  ];

  if (input.ref) {
    args.push(requireGitRevisionArg(input, input.ref));
  }

  return withNormalizedDiffPrefixes(withGitMovedLineColorConfig(args, colorMoved));
}

/** Name the commit behind one stash entry, reading a bare number as Git's own stash commands do. */
export function resolveGitStashRevision(ref = "0") {
  return /^\d+$/.test(ref) ? `stash@{${ref}}` : ref;
}

function formatGitCommandLabel(input: GitBackedInput) {
  switch (input.kind) {
    case "vcs": {
      if (input.mergeBase) {
        const flags = input.staged ? "--staged --merge-base" : "--merge-base";
        return `hunk diff ${flags} ${input.range ?? ""}`.trimEnd();
      }
      if (input.staged) {
        return "hunk diff --staged";
      }

      const targets = describeDiffTargets(input);
      return targets ? `hunk diff ${targets}` : "hunk diff";
    }
    case "show":
      return input.ref ? `hunk show ${input.ref}` : "hunk show";
    case "stash-show":
      return input.ref ? `hunk stash show ${input.ref}` : "hunk stash show";
  }
}

function getMissingRepoHelp(input: GitBackedInput) {
  if (input.kind === "vcs") {
    return [
      "Run the command from a Git checkout, or compare files directly instead:",
      "  hunk diff --files <before-file> <after-file>",
      "  hunk patch <file.patch>",
    ];
  }

  return ["Run the command from a Git checkout."];
}

function trimGitPrefix(message: string) {
  return message.replace(/^(fatal|error):\s*/i, "").trim();
}

function firstGitErrorLine(stderr: string) {
  const line = stderr
    .split("\n")
    .map((entry) => entry.trim())
    .find(Boolean);

  return trimGitPrefix((line ?? stderr.trim()) || "Git command failed.");
}

function isMissingGitRepoMessage(stderr: string) {
  return stderr.includes("not a git repository");
}

function isUnknownRevisionMessage(stderr: string) {
  return [
    "bad revision",
    "unknown revision or path not in the working tree",
    "ambiguous argument",
    "Needed a single revision",
  ].some((fragment) => stderr.includes(fragment));
}

function isNoStashEntriesMessage(stderr: string) {
  return ["No stash entries found.", "log for 'stash' only has"].some((fragment) =>
    stderr.includes(fragment),
  );
}

function createMissingGitExecutableError(input: GitBackedInput, gitExecutable: string) {
  return new HunkExtensionUserError(
    `Git is required for \`${formatGitCommandLabel(input)}\`, but \`${gitExecutable}\` was not found in PATH.`,
    { suggestions: ["Install Git or make it available on PATH, then try again."] },
  );
}

function createMissingRepoError(input: GitBackedInput) {
  return new HunkExtensionUserError(
    `\`${formatGitCommandLabel(input)}\` must be run inside a Git repository.`,
    { suggestions: getMissingRepoHelp(input) },
  );
}

/** Explain that a review of uncommitted changes has no working tree to read. */
function createMissingWorktreeError(input: GitBackedInput) {
  return new HunkExtensionUserError(
    `\`${formatGitCommandLabel(input)}\` needs a working tree, and there is none here.`,
    {
      suggestions: [
        "Run it from a checkout, or review commits instead:",
        "  hunk show <ref>",
        "  hunk diff <from> <to>",
      ],
    },
  );
}

function createInvalidRevisionError(input: ExtensionVcsDiffInput | ExtensionVcsShowInput) {
  if (input.kind === "vcs") {
    const endpoints = input.rangeEndpoints;
    return new HunkExtensionUserError(
      `\`${formatGitCommandLabel(input)}\` could not resolve Git revision or range \`${describeDiffRange(input)}\`.`,
      {
        suggestions: [
          "Check the revision or range and try again.",
          ...(endpoints
            ? [
                `To limit the review to a path, separate it: \`hunk diff ${endpoints.from} -- ${endpoints.to}\`.`,
              ]
            : []),
        ],
      },
    );
  }

  const ref = input.ref ?? "HEAD";
  return new HunkExtensionUserError(
    `\`${formatGitCommandLabel(input)}\` could not resolve Git ref \`${ref}\`.`,
    { suggestions: ["Check the ref name and try again."] },
  );
}

function createMissingStashError(input: ExtensionVcsStashShowInput) {
  if (input.ref) {
    return new HunkExtensionUserError(
      `\`${formatGitCommandLabel(input)}\` could not resolve stash entry \`${input.ref}\`.`,
      { suggestions: ["List available stashes with `git stash list`, then try again."] },
    );
  }

  return new HunkExtensionUserError("`hunk stash show` could not find a stash entry to show.", {
    suggestions: [
      "Create one with `git stash push`, or pass an explicit stash ref like `hunk stash show stash@{0}`.",
    ],
  });
}

function createGenericGitError(input: GitBackedInput, stderr: string) {
  return new HunkExtensionUserError(`\`${formatGitCommandLabel(input)}\` failed.`, {
    suggestions: [firstGitErrorLine(stderr)],
  });
}

function translateGitSpawnFailure(
  input: GitBackedInput,
  error: unknown,
  gitExecutable: string,
): Error {
  if (error instanceof HunkExtensionUserError) {
    return error;
  }

  if (error instanceof Error && error.message.includes("Executable not found in $PATH")) {
    return createMissingGitExecutableError(input, gitExecutable);
  }

  return error instanceof Error ? error : new Error(String(error));
}

function translateGitExitFailure(input: GitBackedInput, stderr: string) {
  if (isMissingGitRepoMessage(stderr)) {
    return createMissingRepoError(input);
  }

  if (
    input.kind === "stash-show" &&
    (isNoStashEntriesMessage(stderr) || isUnknownRevisionMessage(stderr))
  ) {
    return createMissingStashError(input);
  }

  if (input.kind === "vcs" && describeDiffRange(input) && isUnknownRevisionMessage(stderr)) {
    return createInvalidRevisionError(input);
  }

  if (input.kind === "show" && isUnknownRevisionMessage(stderr)) {
    return createInvalidRevisionError(input);
  }

  if (input.kind === "stash-show" && input.ref && isUnknownRevisionMessage(stderr)) {
    return createMissingStashError(input);
  }

  if (stderr.includes("must be run in a work tree")) {
    return createMissingWorktreeError(input);
  }

  return createGenericGitError(input, stderr);
}

/** Spawn one Git command and accept only the exit codes the caller declared as non-errors. */
function runGitCommand({
  input,
  args,
  cwd = process.cwd(),
  gitExecutable = "git",
  preventOptionalLocks = false,
  acceptedExitCodes = [0],
}: RunGitCommandOptions): RunGitCommandResult {
  let proc: ReturnType<typeof Bun.spawnSync>;

  try {
    proc = Bun.spawnSync([gitExecutable, ...args], {
      cwd,
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
      env: preventOptionalLocks ? { ...process.env, GIT_OPTIONAL_LOCKS: "0" } : undefined,
    });
  } catch (error) {
    throw translateGitSpawnFailure(input, error, gitExecutable);
  }

  const stdout = Buffer.from(proc.stdout ?? []).toString("utf8");
  const stderr = Buffer.from(proc.stderr ?? []).toString("utf8");

  if (!acceptedExitCodes.includes(proc.exitCode)) {
    throw translateGitExitFailure(
      input,
      stderr.trim() || `Command failed: ${gitExecutable} ${args.join(" ")}`,
    );
  }

  return {
    stderr,
    stdout,
    exitCode: proc.exitCode,
  };
}

/** Run a git command and translate common failures into user-facing Hunk errors. */
export function runGitText(options: RunGitTextOptions) {
  return runGitCommand(options).stdout;
}

/** Run one Git command asynchronously so embedded review preparation remains cancellable. */
async function runGitCommandAsync({
  input,
  args,
  cwd = process.cwd(),
  gitExecutable = "git",
  preventOptionalLocks = false,
  signal,
  acceptedExitCodes = [0],
  maxOutputBytes,
  preventLazyFetch = false,
  spoolStdout,
}: RunGitCommandOptions): Promise<RunGitCommandResult> {
  let result: Awaited<ReturnType<typeof runAbortableCommand>>;
  try {
    result = await runAbortableCommand([gitExecutable, ...args], {
      cwd,
      signal,
      maxOutputBytes,
      spoolStdout,
      env:
        preventOptionalLocks || preventLazyFetch
          ? {
              ...process.env,
              ...(preventOptionalLocks ? { GIT_OPTIONAL_LOCKS: "0" } : {}),
              ...(preventLazyFetch ? { GIT_NO_LAZY_FETCH: "1" } : {}),
            }
          : undefined,
    });
  } catch (error) {
    if (signal?.aborted) signal.throwIfAborted();
    throw translateGitSpawnFailure(input, error, gitExecutable);
  }
  if (!acceptedExitCodes.includes(result.exitCode)) {
    throw translateGitExitFailure(
      input,
      result.stderr.trim() || `Command failed: ${gitExecutable} ${args.join(" ")}`,
    );
  }
  return result;
}

/** Run one Git command asynchronously and return its decoded stdout. */
export async function runGitTextAsync(options: RunGitTextOptions): Promise<string> {
  return (await runGitCommandAsync(options)).stdout;
}

/** Patch bytes held for a diff that may still turn out to need files excluded. */
const MAX_UNCHECKED_PATCH_BYTES = 64 * 1024 * 1024;

export interface GitReviewDiff {
  patchText: string;
  /** Changed files left out of the patch because they are too large to render. */
  largeFiles: GitNumstatFile[];
}

/**
 * Load one diff's patch, leaving out files too large to render.
 *
 * Only the stats say which files those are, and collecting them costs Git as much as the patch
 * itself. Both start together: nearly every diff has no such file, so its patch is already the
 * right one. When a file is too large, or the unchecked patch outgrows its bound, that patch is
 * dropped and Git runs again with the exclusions.
 */
export async function loadGitReviewDiff({
  input,
  patchInput,
  colorMoved,
  submoduleLog,
  worktreeRoot,
  signal,
  ...options
}: Omit<RunGitTextOptions, "args"> & {
  /** The diff to render, which may name resolved endpoints in place of the user's range. */
  patchInput: ExtensionVcsDiffInput;
  colorMoved: GitColorMovedOptions | null;
  /** Whether Git is configured to print submodule changes as commit lists, not patches. */
  submoduleLog: boolean;
  /** Where changed files can be measured, when the review has a worktree. */
  worktreeRoot: string | undefined;
}): Promise<GitReviewDiff> {
  const uncheckedPatch = new AbortController();
  // Any failure here falls through to the authoritative run below, which reports it.
  const unchecked = runGitCommandAsync({
    ...options,
    input,
    args: buildGitDiffArgs(patchInput, [], colorMoved, submoduleLog),
    maxOutputBytes: MAX_UNCHECKED_PATCH_BYTES,
    // The stats need the same objects, and both runs would download them. This one fails instead,
    // and the run below finds them already fetched.
    preventLazyFetch: true,
    // Only a terminal review has an interface to load meanwhile.
    spoolStdout: process.stdout.isTTY === true,
    signal: signal ? AbortSignal.any([signal, uncheckedPatch.signal]) : uncheckedPatch.signal,
  }).then(
    (result) => result.stdout,
    () => undefined,
  );

  try {
    const numstat = await runGitTextAsync({
      ...options,
      input,
      args: buildGitDiffNumstatArgs(patchInput),
      signal,
    });
    const largeFiles: GitNumstatFile[] = [];
    for (const file of parseGitNumstat(numstat)) {
      if (
        await shouldSkipLargeTrackedDiff(file, worktreeRoot, patchInput, {
          colorMoved,
          gitExecutable: options.gitExecutable,
          signal,
        })
      ) {
        largeFiles.push(file);
      }
    }
    if (largeFiles.length === 0) {
      const patchText = await unchecked;
      if (patchText !== undefined) return { patchText, largeFiles };
    }

    uncheckedPatch.abort();
    const patchText = await runGitTextAsync({
      ...options,
      input,
      args: buildGitDiffArgs(
        patchInput,
        largeFiles.map((file) => file.path),
        colorMoved,
        submoduleLog,
      ),
      signal,
    });
    return { patchText, largeFiles };
  } finally {
    // Reap the unchecked child on every path so it never outlives this load.
    uncheckedPatch.abort();
    await unchecked;
  }
}

const GIT_BOOLEAN_TRUE_VALUES = new Set(["true", "yes", "on", "1", "always"]);
const GIT_BOOLEAN_FALSE_VALUES = new Set(["false", "no", "off", "0", "never"]);

/** Normalize Git's diff.colorMoved config into the mode Hunk should request from Git. */
function normalizeGitColorMovedMode(value: string | undefined) {
  if (!value) {
    return undefined;
  }

  const normalized = value.toLowerCase();
  if (GIT_BOOLEAN_FALSE_VALUES.has(normalized) || normalized === "no") {
    return null;
  }

  if (GIT_BOOLEAN_TRUE_VALUES.has(normalized)) {
    return "zebra";
  }

  return value;
}

/** Read one Git config value, or undefined when it is unset or empty. */
async function readGitConfigAsync(
  input: GitBackedInput,
  key: string,
  options: Omit<RunGitTextOptions, "input" | "args">,
) {
  const result = await runGitCommandAsync({
    input,
    args: ["config", "--get", key],
    ...options,
    acceptedExitCodes: [0, 1],
  });
  return result.exitCode === 0 ? result.stdout.trim() || undefined : undefined;
}

/** Return whether Git is configured to print submodule changes as commit lists, not patches. */
export async function resolveGitSubmoduleLogAsync(
  input: GitBackedInput,
  options: Omit<RunGitTextOptions, "input" | "args"> = {},
) {
  return (await readGitConfigAsync(input, "diff.submodule", options)) === "log";
}

/** Resolve moved-line configuration without blocking an embedded renderer. */
export async function resolveGitColorMovedOptionsAsync(
  input: GitBackedInput,
  options: Omit<RunGitTextOptions, "input" | "args"> = {},
): Promise<GitColorMovedOptions | null> {
  const gitMode = normalizeGitColorMovedMode(
    await readGitConfigAsync(input, "diff.colorMoved", options),
  );
  if (gitMode === null) return null;
  const mode = gitMode ?? (input.options.colorMoved ? "zebra" : undefined);
  if (!mode) return null;
  return { mode, whitespaceMode: await readGitConfigAsync(input, "diff.colorMovedWS", options) };
}

/**
 * Return whether one `hunk diff` input still compares against the live working tree.
 *
 * Plain `hunk diff <ref>` keeps the working tree on one side, so untracked files should still
 * appear. Explicit revision-set expressions like `a..b`, `a...b`, or `rev^!` expand into positive
 * and negative revisions and should stay commit-to-commit only.
 */
const workingTreeGitDiffInputCache = new Map<string, boolean>();

function isWorkingTreeGitDiffInput(
  input: ExtensionVcsDiffInput,
  {
    cwd = process.cwd(),
    gitExecutable = "git",
    repoRoot,
    preventOptionalLocks = false,
  }: Pick<RunGitTextOptions, "cwd" | "gitExecutable" | "preventOptionalLocks"> & {
    repoRoot?: string;
  } = {},
) {
  if (input.staged) {
    return false;
  }

  const range = requireGitDiffRangeArg(input);
  if (!range) {
    return true;
  }

  const cacheKey = `${gitExecutable}\0${repoRoot ?? cwd}\0${range}`;
  const cached = workingTreeGitDiffInputCache.get(cacheKey);
  if (cached !== undefined) {
    return cached;
  }

  const revs = runGitText({
    input,
    args: ["rev-parse", "--revs-only", requireGitRevisionArg(input, range)],
    cwd,
    gitExecutable,
    preventOptionalLocks,
  })
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);

  const positiveRevs = revs.filter((line) => !line.startsWith("^"));
  const negativeRevs = revs.filter((line) => line.startsWith("^"));
  const includesWorkingTree = positiveRevs.length === 1 && negativeRevs.length === 0;

  workingTreeGitDiffInputCache.set(cacheKey, includesWorkingTree);
  return includesWorkingTree;
}

/** Return whether working-tree review should synthesize untracked files into the patch stream. */
function shouldIncludeUntrackedFiles(
  input: ExtensionVcsDiffInput,
  options: Pick<RunGitTextOptions, "cwd" | "gitExecutable" | "preventOptionalLocks"> & {
    repoRoot?: string;
  } = {},
) {
  return input.options.excludeUntracked !== true && isWorkingTreeGitDiffInput(input, options);
}

/** Parse porcelain status output down to repo-root-relative untracked file paths. */
function parseUntrackedFilePaths(statusText: string) {
  return statusText
    .split("\0")
    .filter(Boolean)
    .flatMap((entry) => (entry.startsWith("?? ") ? [entry.slice(3)] : []));
}

/** Parse Git's NUL output into absolute roots only for collapsed directory entries. */
export function parseGitIgnoredDirectoryRoots(output: string, repoRoot: string) {
  const roots = output
    .split("\0")
    .filter((entry) => entry.endsWith("/"))
    .map((entry) => normalizePathForOS(resolve(repoRoot, entry.slice(0, -1))));
  return [...new Set(roots)];
}

/** Discover Git-ignored directory roots, falling back to no pruning when optimization fails. */
export function listGitIgnoredDirectoryRoots(
  input: GitBackedInput,
  {
    cwd = process.cwd(),
    repoRoot,
    gitExecutable = "git",
  }: Omit<RunGitTextOptions, "input" | "args" | "preventOptionalLocks"> & {
    repoRoot?: string;
  } = {},
) {
  try {
    const normalizedRepoRoot =
      repoRoot ?? resolveGitRepoRoot(input, { cwd, gitExecutable, preventOptionalLocks: true });
    const output = runGitText({
      input,
      args: buildGitIgnoredDirectoryArgs(),
      cwd: normalizedRepoRoot,
      gitExecutable,
      preventOptionalLocks: true,
    });
    return parseGitIgnoredDirectoryRoots(output, normalizedRepoRoot);
  } catch {
    // Ignore discovery only reduces observer work; it must never make watch mode unavailable.
    return [];
  }
}

/** Return whether one untracked path can be synthesized into a file diff. */
function isReviewableUntrackedPath(repoRoot: string, filePath: string) {
  const absolutePath = join(repoRoot, filePath);

  let pathInfo: fs.Stats;
  try {
    pathInfo = fs.lstatSync(absolutePath);
  } catch {
    // Keep a path `git status` listed but Hunk cannot stat; synthesis shows it as unreadable.
    return true;
  }

  if (pathInfo.isDirectory()) {
    return false;
  }

  if (!pathInfo.isSymbolicLink()) {
    return true;
  }

  try {
    // Git reports directory symlinks as untracked paths, but Hunk cannot
    // synthesize a file patch from a directory's contents.
    return !fs.statSync(absolutePath).isDirectory();
  } catch {
    // Broken symlinks still diff as reviewable path entries, so keep them.
    return true;
  }
}

/** Return the repo-root-relative untracked files for a working-tree review input. */
export function listGitUntrackedFiles(
  input: ExtensionVcsDiffInput,
  {
    cwd = process.cwd(),
    repoRoot,
    gitExecutable = "git",
    preventOptionalLocks = false,
  }: Omit<RunGitTextOptions, "input" | "args"> & { repoRoot?: string } = {},
) {
  if (!shouldIncludeUntrackedFiles(input, { cwd, gitExecutable, preventOptionalLocks })) {
    return [];
  }

  const statusText = runGitText({
    input,
    args: buildGitStatusArgs(input),
    cwd,
    gitExecutable,
    preventOptionalLocks,
  });

  const untrackedFiles = parseUntrackedFilePaths(statusText);
  if (untrackedFiles.length === 0) {
    return [];
  }

  const normalizedRepoRoot =
    repoRoot ?? resolveGitRepoRoot(input, { cwd, gitExecutable, preventOptionalLocks });
  return untrackedFiles.filter((filePath) =>
    isReviewableUntrackedPath(normalizedRepoRoot, filePath),
  );
}

/** Return untracked files without blocking review preparation. */
export async function listGitUntrackedFilesAsync(
  input: ExtensionVcsDiffInput,
  {
    cwd = process.cwd(),
    repoRoot,
    gitExecutable = "git",
    preventOptionalLocks = false,
    signal,
  }: Omit<RunGitTextOptions, "input" | "args"> & { repoRoot?: string } = {},
) {
  if (input.staged || input.options.excludeUntracked === true) return [];
  const range = requireGitDiffRangeArg(input);
  if (range) {
    const revs = (
      await runGitTextAsync({
        input,
        args: ["rev-parse", "--revs-only", requireGitRevisionArg(input, range)],
        cwd: repoRoot ?? cwd,
        gitExecutable,
        preventOptionalLocks,
        signal,
      })
    )
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean);
    if (
      revs.filter((line) => !line.startsWith("^")).length !== 1 ||
      revs.some((line) => line.startsWith("^"))
    ) {
      return [];
    }
  }
  const statusText = await runGitTextAsync({
    input,
    args: buildGitStatusArgs(input),
    cwd,
    gitExecutable,
    preventOptionalLocks,
    signal,
  });
  const untrackedFiles = parseUntrackedFilePaths(statusText);
  if (untrackedFiles.length === 0) return [];
  const normalizedRepoRoot =
    repoRoot ??
    (await resolveGitRepoRootAsync(input, {
      cwd,
      gitExecutable,
      preventOptionalLocks,
      signal,
    }));
  return untrackedFiles.filter((filePath) =>
    isReviewableUntrackedPath(normalizedRepoRoot, filePath),
  );
}

export interface GitMetadata {
  repoRoot: string;
  gitDir: string;
  commonDir: string;
}

/**
 * Resolve repository, per-worktree, and shared Git metadata directories.
 *
 * Watch mode asks after every reload and blocks the UI while it waits, so one process answers all
 * three. Git before 2.31 echoes `--path-format` back instead of applying it, and a path can hold a
 * newline; any answer that is not three absolute paths is asked again one directory at a time.
 */
export function resolveGitMetadata(
  input: GitBackedInput,
  options: Omit<RunGitTextOptions, "input" | "args"> = {},
): GitMetadata {
  const combined = runGitCommand({
    input,
    args: [
      "rev-parse",
      "--show-toplevel",
      "--absolute-git-dir",
      "--path-format=absolute",
      "--git-common-dir",
    ],
    ...options,
    // Without a working tree Git refuses `--show-toplevel`; the separate queries handle that.
    acceptedExitCodes: [0, 128],
  });
  const directories = combined.stdout.replace(/\r?\n$/, "").split(/\r?\n/);
  if (
    combined.exitCode === 0 &&
    directories.length === 3 &&
    directories.every((directory) => isAbsolute(directory))
  ) {
    const [repoRoot, gitDir, commonDir] = directories.map((directory) =>
      normalizePathForOS(directory),
    ) as [string, string, string];
    return { repoRoot, gitDir, commonDir };
  }

  return resolveGitMetadataSeparately(input, options);
}

/** Resolve each metadata directory with its own Git process, for any Git and any path. */
function resolveGitMetadataSeparately(
  input: GitBackedInput,
  options: Omit<RunGitTextOptions, "input" | "args">,
): GitMetadata {
  const cwd = options.cwd ?? process.cwd();
  const repoRoot = resolveGitRepoRoot(input, options);
  const gitDir = normalizePathForOS(
    runGitText({ input, args: ["rev-parse", "--absolute-git-dir"], ...options }).trim(),
  );
  const absoluteCommon = runGitCommand({
    input,
    args: ["rev-parse", "--path-format=absolute", "--git-common-dir"],
    ...options,
    acceptedExitCodes: [0, 128, 129],
  });
  const commonOutput =
    absoluteCommon.exitCode === 0
      ? absoluteCommon.stdout.trim()
      : runGitText({ input, args: ["rev-parse", "--git-common-dir"], ...options }).trim();
  const commonDir = normalizePathForOS(
    isAbsolute(commonOutput) ? commonOutput : resolve(cwd, commonOutput),
  );

  return { repoRoot, gitDir, commonDir };
}

/** Return whether an input can only name changes to an index or working tree. */
function requiresGitWorktree(input: GitBackedInput) {
  return (
    input.kind === "stash-show" ||
    (input.kind === "vcs" && (input.staged || !requireGitDiffRangeArg(input)))
  );
}

/**
 * Resolve the directory a review runs Git from: the worktree root, or the Git directory when a
 * review of committed objects runs where there is no worktree, such as a bare repository.
 */
export function resolveGitRepoRoot(
  input: GitBackedInput,
  options: Omit<RunGitTextOptions, "input" | "args"> = {},
) {
  const worktree = runGitCommand({
    input,
    args: ["rev-parse", "--show-toplevel"],
    ...options,
    acceptedExitCodes: requiresGitWorktree(input) ? [0] : [0, 128],
  });
  // Outside any repository this second query fails with the usual missing-repository error.
  const repoRoot =
    worktree.exitCode === 0
      ? worktree.stdout
      : runGitText({ input, args: ["rev-parse", "--absolute-git-dir"], ...options });
  return normalizePathForOS(repoRoot.trim());
}

/** Resolve one commit-ish ref to the exact commit object used for later blob reads. */
function resolveGitCommitRef(
  input: GitBackedInput,
  ref: string,
  options: Omit<RunGitTextOptions, "input" | "args"> = {},
) {
  return runGitText({
    input,
    args: ["rev-parse", "--verify", "--end-of-options", `${ref}^{commit}`],
    ...options,
  })
    .split("\n")[0]!
    .trim();
}

/** Resolve a commit-ish ref, returning null when that ref does not exist. */
function tryResolveGitCommitRef(
  input: GitBackedInput,
  ref: string,
  options: Omit<RunGitTextOptions, "input" | "args"> = {},
) {
  const result = runGitCommand({
    input,
    args: ["rev-parse", "--verify", "--end-of-options", `${ref}^{commit}`],
    ...options,
    acceptedExitCodes: [0, 1, 128],
  });

  if (result.exitCode === 0) {
    return result.stdout.split("\n")[0]!.trim();
  }

  if (isUnknownRevisionMessage(result.stderr)) {
    return null;
  }

  throw translateGitExitFailure(input, result.stderr.trim() || `Could not resolve Git ref ${ref}.`);
}

export type GitDiffEndpoint =
  | { kind: "none" }
  | { kind: "git-ref"; ref: string }
  | { kind: "index" }
  | { kind: "worktree" };

/** Endpoints describing what each diff side compares for one VCS diff input. */
export interface GitDiffEndpoints {
  old: GitDiffEndpoint;
  new: GitDiffEndpoint;
}

/** Parse "A...B" into its two refs, defaulting empty sides to HEAD as Git does. */
function parseSymmetricDiffRange(range: string): { left: string; right: string } | null {
  // Runs of four or more dots are not a valid range; bail rather than
  // silently treating the first three as a symmetric-diff separator.
  if (/\.{4,}/.test(range)) {
    return null;
  }

  const parts = range.split("...");
  if (parts.length !== 2) {
    return null;
  }

  return { left: parts[0] || "HEAD", right: parts[1] || "HEAD" };
}

/** Resolve rev-parse output into positive and negative revisions for one diff range. */
function resolveRangeRevisions(
  input: ExtensionVcsDiffInput,
  range: string,
  {
    cwd = process.cwd(),
    gitExecutable = "git",
    repoRoot,
  }: Omit<RunGitTextOptions, "input" | "args"> & { repoRoot?: string } = {},
): { positives: string[]; negatives: string[] } {
  const revs = runGitText({
    input,
    args: ["rev-parse", "--revs-only", requireGitRevisionArg(input, range)],
    cwd: repoRoot ?? cwd,
    gitExecutable,
  })
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);

  return {
    positives: revs.filter((rev) => !rev.startsWith("^")),
    negatives: revs.filter((rev) => rev.startsWith("^")).map((rev) => rev.slice(1)),
  };
}

/**
 * Resolve the old/new endpoints implied by a `hunk diff` invocation.
 *
 * Returns `null` when the range maps to a shape we cannot represent as a
 * single old/new pair. Callers should treat that as "do not attempt to read
 * source by ref" rather than silently falling back to the working tree.
 */
export function resolveGitDiffEndpoints(
  input: ExtensionVcsDiffInput,
  {
    cwd = process.cwd(),
    gitExecutable = "git",
    repoRoot,
  }: Omit<RunGitTextOptions, "input" | "args"> & { repoRoot?: string } = {},
): GitDiffEndpoints | null {
  const range = requireGitDiffRangeArg(input);

  if (input.staged) {
    if (!range) {
      const headRef = tryResolveGitCommitRef(input, "HEAD", {
        cwd: repoRoot ?? cwd,
        gitExecutable,
      });

      return {
        old: headRef ? { kind: "git-ref", ref: headRef } : { kind: "none" },
        new: { kind: "index" },
      };
    }

    const { positives, negatives } = resolveRangeRevisions(input, range, {
      cwd,
      gitExecutable,
      repoRoot,
    });

    if (positives.length === 1 && negatives.length === 0) {
      return { old: { kind: "git-ref", ref: positives[0]! }, new: { kind: "index" } };
    }

    return null;
  }

  if (!range) {
    return { old: { kind: "index" }, new: { kind: "worktree" } };
  }

  // `git diff A...B` compares merge-base(A, B) against B, not HEAD or the
  // working tree. Resolve the merge base explicitly so expanded source rows
  // read from the same revisions the diff was computed from.
  const symmetric = parseSymmetricDiffRange(range);
  if (symmetric) {
    const mergeBase = runGitText({
      input,
      args: ["merge-base", symmetric.left, symmetric.right],
      cwd: repoRoot ?? cwd,
      gitExecutable,
    })
      .split("\n")[0]
      ?.trim();
    if (!mergeBase) {
      return null;
    }

    const rightRef = resolveGitCommitRef(input, symmetric.right, {
      cwd: repoRoot ?? cwd,
      gitExecutable,
    });

    return {
      old: { kind: "git-ref", ref: mergeBase },
      new: { kind: "git-ref", ref: rightRef },
    };
  }

  // Real rev-parse failures (bogus refs, missing repo) propagate to the caller
  // so the user sees a clear error instead of a silent working-tree fallback.
  const { positives, negatives } = resolveRangeRevisions(input, range, {
    cwd,
    gitExecutable,
    repoRoot,
  });

  if (positives.length === 1 && negatives.length === 0) {
    // Single revision diffs against the working tree.
    return { old: { kind: "git-ref", ref: positives[0]! }, new: { kind: "worktree" } };
  }

  if (positives.length === 1 && negatives.length === 1) {
    return {
      old: { kind: "git-ref", ref: negatives[0]! },
      new: { kind: "git-ref", ref: positives[0]! },
    };
  }

  // Multi-revision ranges that succeeded rev-parse but don't fit a simple
  // old/new pair (octopus merges, multi-positive sets) have no safe mapping.
  // Returning null disables source-by-ref reads so we never render source
  // from the wrong revision.
  return null;
}

/**
 * Resolve `resolveGitRepoRoot`'s directory without blocking renderer input, and say whether it is
 * a worktree whose files belong to the review.
 */
export async function resolveGitReviewRootAsync(
  input: GitBackedInput,
  options: Omit<RunGitTextOptions, "input" | "args"> = {},
) {
  const worktree = await runGitCommandAsync({
    input,
    args: ["rev-parse", "--show-toplevel"],
    ...options,
    acceptedExitCodes: requiresGitWorktree(input) ? [0] : [0, 128],
  });
  const hasWorktree = worktree.exitCode === 0;
  const repoRoot = hasWorktree
    ? worktree.stdout
    : await runGitTextAsync({ input, args: ["rev-parse", "--absolute-git-dir"], ...options });
  return { repoRoot: normalizePathForOS(repoRoot.trim()), hasWorktree };
}

/** Resolve only the directory from `resolveGitReviewRootAsync`. */
export async function resolveGitRepoRootAsync(
  input: GitBackedInput,
  options: Omit<RunGitTextOptions, "input" | "args"> = {},
) {
  return (await resolveGitReviewRootAsync(input, options)).repoRoot;
}

/** Resolve one exact commit ref without blocking renderer input. */
export async function resolveGitCommitRefAsync(
  input: GitBackedInput,
  ref: string,
  options: Omit<RunGitTextOptions, "input" | "args"> = {},
) {
  return (
    await runGitTextAsync({
      input,
      args: ["rev-parse", "--verify", "--end-of-options", `${ref}^{commit}`],
      ...options,
    })
  )
    .split("\n")[0]!
    .trim();
}

/** Resolve one tree-ish ref to the exact tree object used for later blob reads. */
async function resolveGitTreeRefAsync(
  input: GitBackedInput,
  ref: string,
  options: Omit<RunGitTextOptions, "input" | "args"> = {},
) {
  return (
    await runGitTextAsync({
      input,
      args: ["rev-parse", "--verify", "--end-of-options", `${ref}^{tree}`],
      ...options,
    })
  )
    .split("\n")[0]!
    .trim();
}

/** Resolve old/new Git endpoints asynchronously for review-load source capabilities. */
export async function resolveGitDiffEndpointsAsync(
  input: ExtensionVcsDiffInput,
  {
    cwd = process.cwd(),
    gitExecutable = "git",
    repoRoot,
    signal,
  }: Omit<RunGitTextOptions, "input" | "args"> & { repoRoot?: string } = {},
): Promise<GitDiffEndpoints | null> {
  const range = requireGitDiffRangeArg(input);
  const commandCwd = repoRoot ?? cwd;
  const resolveRef = (ref: string) =>
    resolveGitTreeRefAsync(input, ref, { cwd: commandCwd, gitExecutable, signal });
  const resolveRevisions = async (value: string) => {
    const revs = (
      await runGitTextAsync({
        input,
        args: ["rev-parse", "--revs-only", requireGitRevisionArg(input, value)],
        cwd: commandCwd,
        gitExecutable,
        signal,
      })
    )
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean);
    return {
      positives: revs.filter((rev) => !rev.startsWith("^")),
      negatives: revs.filter((rev) => rev.startsWith("^")).map((rev) => rev.slice(1)),
    };
  };

  if (input.staged) {
    if (!range) {
      const result = await runGitCommandAsync({
        input,
        args: ["rev-parse", "--verify", "--end-of-options", "HEAD^{commit}"],
        cwd: commandCwd,
        gitExecutable,
        signal,
        acceptedExitCodes: [0, 1, 128],
      });
      const headRef = result.exitCode === 0 ? result.stdout.split("\n")[0]!.trim() : null;
      if (!headRef && !isUnknownRevisionMessage(result.stderr)) {
        throw translateGitExitFailure(
          input,
          result.stderr.trim() || "Could not resolve Git ref HEAD.",
        );
      }
      return {
        old: headRef ? { kind: "git-ref", ref: headRef } : { kind: "none" },
        new: { kind: "index" },
      };
    }
    const { positives, negatives } = await resolveRevisions(range);
    return positives.length === 1 && negatives.length === 0
      ? { old: { kind: "git-ref", ref: positives[0]! }, new: { kind: "index" } }
      : null;
  }
  if (!range) return { old: { kind: "index" }, new: { kind: "worktree" } };
  const symmetric = parseSymmetricDiffRange(range);
  if (symmetric) {
    const mergeBase = (
      await runGitTextAsync({
        input,
        args: ["merge-base", symmetric.left, symmetric.right],
        cwd: commandCwd,
        gitExecutable,
        signal,
      })
    )
      .split("\n")[0]
      ?.trim();
    if (!mergeBase) return null;
    return {
      old: { kind: "git-ref", ref: mergeBase },
      new: { kind: "git-ref", ref: await resolveRef(symmetric.right) },
    };
  }
  const { positives, negatives } = await resolveRevisions(range);
  if (positives.length === 1 && negatives.length === 0) {
    return { old: { kind: "git-ref", ref: positives[0]! }, new: { kind: "worktree" } };
  }
  if (positives.length === 1 && negatives.length === 1) {
    return {
      old: { kind: "git-ref", ref: negatives[0]! },
      new: { kind: "git-ref", ref: positives[0]! },
    };
  }
  return null;
}

/**
 * Replaces a `--merge-base` request with the plain diff against the merge base it names now.
 *
 * Every other helper then takes its ordinary single-ref path, so the patch, stats, source reads,
 * and untracked files of one load share one old side. Call it once per load or watch probe and
 * never retain the result: the merge base moves when the branch is rebased or merges its base.
 * Like `git diff --merge-base`, it refuses ranges and histories with several merge bases.
 * Inputs without `mergeBase` pass through unchanged.
 */
export async function pinGitMergeBaseAsync(
  input: ExtensionVcsDiffInput,
  options: Omit<RunGitTextOptions, "input" | "args"> = {},
): Promise<ExtensionVcsDiffInput> {
  if (!input.mergeBase) return input;

  const label = formatGitCommandLabel(input);
  if (!input.range) {
    throw new HunkExtensionUserError(`\`${label}\` needs a ref to find the merge base with.`, {
      suggestions: ["Name the base branch, such as `hunk diff --merge-base main`."],
    });
  }

  const ref = requireGitRevisionArg(input, input.range);
  const revision = await resolveGitMergeBaseRevisionAsync(input, ref, options);

  // Exit code 1 with no output is Git's answer for unrelated histories, not a failure.
  const result = await runGitCommandAsync({
    input,
    args: ["merge-base", "--all", revision, "HEAD"],
    ...options,
    acceptedExitCodes: [0, 1],
  });
  const mergeBases = splitLines(result.stdout);
  if (mergeBases.length === 0) {
    throw new HunkExtensionUserError(
      `\`${label}\` found no merge base between \`${ref}\` and HEAD.`,
      {
        suggestions: [
          "The two histories share no commit. In a shallow clone, fetch more history with `git fetch --unshallow`.",
        ],
      },
    );
  }
  if (mergeBases.length > 1) {
    throw new HunkExtensionUserError(
      `\`${label}\` found several merge bases between \`${ref}\` and HEAD.`,
      { suggestions: [`Pick one and compare against it: ${mergeBases.join(", ")}.`] },
    );
  }

  return { ...input, range: mergeBases[0]!, mergeBase: undefined };
}

/**
 * Resolves the one revision a `--merge-base` request names, refusing ranges and revision sets.
 *
 * `rev-parse --verify` decides, because a set such as `HEAD^@` can expand to exactly one other
 * commit, which would silently review a different comparison. The ref is passed without a
 * `^{commit}` suffix, which would become part of the search text of `:/message` revisions.
 */
async function resolveGitMergeBaseRevisionAsync(
  input: ExtensionVcsDiffInput,
  ref: string,
  options: Omit<RunGitTextOptions, "input" | "args">,
) {
  const verified = await runGitCommandAsync({
    input,
    args: ["rev-parse", "--verify", "--end-of-options", ref],
    ...options,
    acceptedExitCodes: [0, 128],
  });
  const revision = verified.stdout.trim();
  // `--verify` accepts the exclusion `^main`, which names no commit to compare with.
  if (verified.exitCode === 0 && !revision.startsWith("^")) return revision;

  // Git reports a set and an unknown ref alike; only the set expands to revisions.
  const expanded = await runGitTextAsync({
    input,
    args: ["rev-parse", "--revs-only", ref],
    ...options,
  });
  if (splitLines(expanded).length === 0) throw createInvalidRevisionError(input);
  throw new HunkExtensionUserError(
    `\`${formatGitCommandLabel(input)}\` needs a single ref, but \`${ref}\` is a revision range.`,
    { suggestions: ["Pass one branch or commit, such as `hunk diff --merge-base main`."] },
  );
}

/** Split Git output into its non-empty trimmed lines. */
function splitLines(output: string) {
  return output
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
}

/** Resolve a direct diff to two commits when neither side is live working state. */
export async function resolveGitComparisonEndpointsAsync(
  input: ExtensionVcsDiffInput,
  {
    cwd = process.cwd(),
    gitExecutable = "git",
    repoRoot,
    signal,
  }: Omit<RunGitTextOptions, "input" | "args"> & { repoRoot?: string } = {},
): Promise<{ base: string; head: string } | null> {
  const range = requireGitDiffRangeArg(input);
  if (input.staged || !range) return null;
  const commandCwd = repoRoot ?? cwd;

  const symmetric = parseSymmetricDiffRange(range);
  if (symmetric) {
    const base = (
      await runGitTextAsync({
        input,
        args: ["merge-base", symmetric.left, symmetric.right],
        cwd: commandCwd,
        gitExecutable,
        signal,
      })
    )
      .split("\n")[0]
      ?.trim();
    if (!base) return null;
    const head = await resolveGitCommitRefAsync(input, symmetric.right, {
      cwd: commandCwd,
      gitExecutable,
      signal,
    });
    return { base, head };
  }

  const revisions = (
    await runGitTextAsync({
      input,
      args: ["rev-parse", "--revs-only", requireGitRevisionArg(input, range)],
      cwd: commandCwd,
      gitExecutable,
      signal,
    })
  )
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
  const positives = revisions.filter((revision) => !revision.startsWith("^"));
  const negatives = revisions
    .filter((revision) => revision.startsWith("^"))
    .map((revision) => revision.slice(1));
  if (positives.length !== 1 || negatives.length !== 1) return null;

  try {
    const [base, head] = await Promise.all([
      resolveGitCommitRefAsync(input, negatives[0]!, {
        cwd: commandCwd,
        gitExecutable,
        signal,
      }),
      resolveGitCommitRefAsync(input, positives[0]!, {
        cwd: commandCwd,
        gitExecutable,
        signal,
      }),
    ]);
    return { base, head };
  } catch (error) {
    if (signal?.aborted) throw error;
    return null;
  }
}

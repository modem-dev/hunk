import fs from "node:fs";
import { join } from "node:path";
import {
  HunkExtensionUserError,
  type ExtensionVcsDiffInput,
  type ExtensionVcsShowInput,
} from "hunkdiff/extension";
import { normalizePathForOS } from "@hunk/vcs/path";
import { describeDiffTargets } from "@hunk/vcs/diff-target";
import { runAbortableCommand } from "@hunk/vcs/async-process";

export type SlBackedInput = ExtensionVcsDiffInput | ExtensionVcsShowInput;

export interface RunSlTextOptions {
  input: SlBackedInput;
  args: string[];
  cwd?: string;
  slExecutable?: string;
  signal?: AbortSignal;
}

/** Reject a Sapling revision that could be interpreted as a command option. */
function requireSlRevisionArg(input: SlBackedInput, value: string) {
  if (value.length === 0) {
    throw new HunkExtensionUserError(
      `\`${formatSlCommandLabel(input)}\` refused an empty revision.`,
      {
        suggestions: ["Pass a non-empty revision or revset and try again."],
      },
    );
  }
  if (value.startsWith("-")) {
    throw new HunkExtensionUserError(
      `\`${formatSlCommandLabel(input)}\` refused revision \`${value}\` because it looks like a Sapling option.`,
      { suggestions: ["Pass a plain revision or revset and try again."] },
    );
  }
  return value;
}

/** Validate both structured endpoints before any Sapling probe or diff command handles them. */
function validateSlDiffEndpoints(input: ExtensionVcsDiffInput) {
  if (!input.rangeEndpoints) return;
  requireSlRevisionArg(input, input.rangeEndpoints.from);
  requireSlRevisionArg(input, input.rangeEndpoints.to);
}

/** Append Sapling pathspec arguments only when the caller requested path filtering. */
function appendSlPathspecs(args: string[], pathspecs?: string[]) {
  if (!pathspecs || pathspecs.length === 0) {
    return;
  }

  args.push("--", ...pathspecs);
}

/** Build the `sl diff --git` arguments for working-copy and revset reviews. */
export function buildSlDiffArgs(input: ExtensionVcsDiffInput) {
  validateSlDiffEndpoints(input);
  const args = ["diff", "--git"];

  if (input.rangeEndpoints) {
    // Sapling's `..` is a revset range, while a `-r` per side compares the two trees.
    args.push("-r", input.rangeEndpoints.from, "-r", input.rangeEndpoints.to);
  } else if (input.range) {
    args.push("-r", input.range);
  }

  appendSlPathspecs(args, input.pathspecs);
  return args;
}

/** Build the `sl diff --git --change` arguments used for `hunk show` in Sapling mode. */
export function buildSlShowArgs(input: ExtensionVcsShowInput) {
  const args = ["diff", "--git", "--change", input.ref ?? "."];

  appendSlPathspecs(args, input.pathspecs);
  return args;
}

/** Build the status query used to discover Sapling unknown files for working-copy review. */
function buildSlStatusArgs(input: ExtensionVcsDiffInput) {
  const args = ["status", "--unknown", "--print0", "--root-relative"];

  appendSlPathspecs(args, input.pathspecs);
  return args;
}

/** Format a user-facing label for the Sapling command being run. */
function formatSlCommandLabel(input: SlBackedInput) {
  if (input.kind === "vcs") {
    if (input.staged) {
      return "hunk diff --staged";
    }

    const targets = describeDiffTargets(input);
    return targets ? `hunk diff ${targets}` : "hunk diff";
  }

  return input.ref ? `hunk show ${input.ref}` : "hunk show";
}

function trimSlPrefix(message: string) {
  return message.replace(/^(abort|error):\s*/i, "").trim();
}

function firstSlErrorLine(stderr: string) {
  const line = stderr
    .split("\n")
    .map((entry) => entry.trim())
    .find(Boolean);

  return trimSlPrefix((line ?? stderr.trim()) || "Sapling command failed.");
}

function isMissingSlRepoMessage(stderr: string) {
  return ["is not inside a repository", "not in a repository", "no repository found"].some(
    (fragment) => stderr.toLowerCase().includes(fragment.toLowerCase()),
  );
}

function isInvalidRevsetMessage(stderr: string) {
  return [
    "unknown revision",
    "ambiguous identifier",
    "can't find revision",
    "is not a valid revision",
    "revision not found",
    "syntax error in revset",
  ].some((fragment) => stderr.toLowerCase().includes(fragment.toLowerCase()));
}

function createMissingSlExecutableError(input: SlBackedInput, slExecutable: string) {
  return new HunkExtensionUserError(
    `Sapling is required for \`${formatSlCommandLabel(input)}\` when \`vcs = "sl"\`, but \`${slExecutable}\` was not found in PATH.`,
    { suggestions: ['Install Sapling or set `vcs = "git"` in Hunk config, then try again.'] },
  );
}

function createMissingSlRepoError(input: SlBackedInput) {
  return new HunkExtensionUserError(
    `\`${formatSlCommandLabel(input)}\` must be run inside a Sapling repository when \`vcs = "sl"\`.`,
    {
      suggestions: [
        'Run the command from a Sapling checkout, or set `vcs = "git"` in Hunk config.',
      ],
    },
  );
}

/** Return the user-facing error when `--staged` is used with Sapling. */
export function createSlStagedError(input: ExtensionVcsDiffInput) {
  return new HunkExtensionUserError(
    `\`${formatSlCommandLabel(input)}\` requires Git VCS mode because Sapling has no staging area.`,
    { suggestions: ['Remove `--staged`, or set `vcs = "git"` in Hunk config.'] },
  );
}

/** Return the user-facing error when `--merge-base` is used with Sapling. */
export function createSlMergeBaseError() {
  return new HunkExtensionUserError(
    "`hunk diff --merge-base` requires Git VCS mode; Hunk does not support it for Sapling.",
    { suggestions: ['Remove `--merge-base`, or set `vcs = "git"` in Hunk config.'] },
  );
}

function createInvalidRevsetError(input: SlBackedInput) {
  if (input.kind === "vcs" && input.rangeEndpoints) {
    const { from, to } = input.rangeEndpoints;
    return new HunkExtensionUserError(
      `\`${formatSlCommandLabel(input)}\` could not resolve Sapling revisions \`${from}\` and \`${to}\`.`,
      { suggestions: ["Check both revisions and try again."] },
    );
  }

  const revset = input.kind === "vcs" ? input.range : (input.ref ?? ".");
  return new HunkExtensionUserError(
    `\`${formatSlCommandLabel(input)}\` could not resolve Sapling revset \`${revset}\`.`,
    { suggestions: ["Check the revset and try again."] },
  );
}

function createGenericSlError(input: SlBackedInput, stderr: string) {
  return new HunkExtensionUserError(`\`${formatSlCommandLabel(input)}\` failed.`, {
    suggestions: [firstSlErrorLine(stderr)],
  });
}

function translateSlSpawnFailure(
  input: SlBackedInput,
  error: unknown,
  slExecutable: string,
): Error {
  if (error instanceof HunkExtensionUserError) {
    return error;
  }

  if (error instanceof Error && error.message.includes("Executable not found in $PATH")) {
    return createMissingSlExecutableError(input, slExecutable);
  }

  return error instanceof Error ? error : new Error(String(error));
}

function translateSlExitFailure(input: SlBackedInput, stderr: string) {
  if (isMissingSlRepoMessage(stderr)) {
    return createMissingSlRepoError(input);
  }

  if (isInvalidRevsetMessage(stderr)) {
    return createInvalidRevsetError(input);
  }

  return createGenericSlError(input, stderr);
}

/** Spawn one Sapling command and accept only declared non-error exit codes. */
function runSlCommand({ input, args, cwd = process.cwd(), slExecutable = "sl" }: RunSlTextOptions) {
  let proc: ReturnType<typeof Bun.spawnSync>;
  const command = [slExecutable, "--noninteractive", "--color", "never", ...args];

  try {
    proc = Bun.spawnSync(command, {
      cwd,
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
    });
  } catch (error) {
    throw translateSlSpawnFailure(input, error, slExecutable);
  }

  const stdout = Buffer.from(proc.stdout ?? []).toString("utf8");
  const stderr = Buffer.from(proc.stderr ?? []).toString("utf8");

  if (proc.exitCode !== 0) {
    throw translateSlExitFailure(input, stderr.trim() || `Command failed: ${command.join(" ")}`);
  }

  return {
    stdout,
    exitCode: proc.exitCode,
  };
}

/** Run a Sapling command and translate common failures into user-facing Hunk errors. */
export function runSlText(options: RunSlTextOptions) {
  return runSlCommand(options).stdout;
}

/** Run a Sapling command asynchronously so embedded review preparation stays cancellable. */
export async function runSlTextAsync({
  input,
  args,
  cwd = process.cwd(),
  slExecutable = "sl",
  signal,
}: RunSlTextOptions): Promise<string> {
  const command = [slExecutable, "--noninteractive", "--color", "never", ...args];
  let result: Awaited<ReturnType<typeof runAbortableCommand>>;
  try {
    result = await runAbortableCommand(command, { cwd, signal });
  } catch (error) {
    if (signal?.aborted) signal.throwIfAborted();
    throw translateSlSpawnFailure(input, error, slExecutable);
  }
  if (result.exitCode !== 0) {
    throw translateSlExitFailure(
      input,
      result.stderr.trim() || `Command failed: ${command.join(" ")}`,
    );
  }
  return result.stdout;
}

/** Return whether working-copy review should synthesize unknown Sapling files into the patch stream. */
function shouldIncludeUntrackedFiles(input: ExtensionVcsDiffInput) {
  return !input.staged && !input.rangeEndpoints && input.options.excludeUntracked !== true;
}

/** Parse `sl status --unknown --print0` output down to repo-root-relative file paths. */
function parseUntrackedFilePaths(statusText: string) {
  return statusText
    .split("\0")
    .filter(Boolean)
    .flatMap((entry) => (entry.startsWith("? ") ? [entry.slice(2)] : []));
}

/** Return whether one untracked path can be synthesized into a file diff. */
function isReviewableUntrackedPath(repoRoot: string, filePath: string) {
  const absolutePath = join(repoRoot, filePath);

  let pathInfo: fs.Stats;
  try {
    pathInfo = fs.lstatSync(absolutePath);
  } catch {
    return true;
  }

  if (pathInfo.isDirectory()) {
    return false;
  }

  if (!pathInfo.isSymbolicLink()) {
    return true;
  }

  try {
    return !fs.statSync(absolutePath).isDirectory();
  } catch {
    return true;
  }
}

/** Return the repo-root-relative unknown files for a working-copy Sapling review. */
export function listSlUntrackedFiles(
  input: ExtensionVcsDiffInput,
  {
    cwd = process.cwd(),
    repoRoot,
    slExecutable = "sl",
  }: Omit<RunSlTextOptions, "input" | "args"> & { repoRoot?: string } = {},
) {
  validateSlDiffEndpoints(input);
  if (!shouldIncludeUntrackedFiles(input)) {
    return [];
  }

  const statusText = runSlText({
    input,
    args: buildSlStatusArgs(input),
    cwd,
    slExecutable,
  });

  const untrackedFiles = parseUntrackedFilePaths(statusText);
  if (untrackedFiles.length === 0) {
    return [];
  }

  const normalizedRepoRoot = repoRoot ?? resolveSlRepoRoot(input, { cwd, slExecutable });
  return untrackedFiles.filter((filePath) =>
    isReviewableUntrackedPath(normalizedRepoRoot, filePath),
  );
}

/** Return unknown files without blocking review preparation. */
export async function listSlUntrackedFilesAsync(
  input: ExtensionVcsDiffInput,
  {
    cwd = process.cwd(),
    repoRoot,
    slExecutable = "sl",
    signal,
  }: Omit<RunSlTextOptions, "input" | "args"> & { repoRoot?: string } = {},
) {
  validateSlDiffEndpoints(input);
  if (!shouldIncludeUntrackedFiles(input)) return [];
  const statusText = await runSlTextAsync({
    input,
    args: buildSlStatusArgs(input),
    cwd,
    slExecutable,
    signal,
  });
  const untrackedFiles = parseUntrackedFilePaths(statusText);
  if (untrackedFiles.length === 0) return [];
  const normalizedRepoRoot =
    repoRoot ?? (await resolveSlRepoRootAsync(input, { cwd, slExecutable, signal }));
  return untrackedFiles.filter((filePath) =>
    isReviewableUntrackedPath(normalizedRepoRoot, filePath),
  );
}

/** Resolve the repo root by running `sl root`. */
export function resolveSlRepoRoot(
  input: SlBackedInput,
  options: Omit<RunSlTextOptions, "input" | "args"> = {},
) {
  const repoRoot = runSlText({
    input,
    args: ["root"],
    ...options,
  }).trim();
  return normalizePathForOS(repoRoot);
}

/** Resolve the Sapling repository root without blocking renderer input. */
export async function resolveSlRepoRootAsync(
  input: SlBackedInput,
  options: Omit<RunSlTextOptions, "input" | "args"> = {},
) {
  return normalizePathForOS((await runSlTextAsync({ input, args: ["root"], ...options })).trim());
}

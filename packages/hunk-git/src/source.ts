import type {
  ExtensionVcsFileBytesResult,
  ExtensionVcsFileSourceResult,
  ExtensionVcsFileSourceTooLarge,
} from "hunkdiff/extension";
import {
  DEFAULT_SOURCE_BYTES_MAX_BYTES,
  DEFAULT_SOURCE_TEXT_MAX_BYTES,
  logSourceDiagnostic,
  readStreamBytesWithLimit,
  readStreamTextWithLimit,
  readWorktreeEntryBytesWithLimit,
  readWorktreeEntryTextWithLimit,
  terminateSourceSubprocess,
} from "@hunk/vcs/source";
import type { GitDiffEndpoint } from "./commands";

/** A provider-local signal converted to the public structural result at this boundary. */
class GitSourceTooLargeError extends Error {
  constructor(readonly maxBytes: number) {
    super(`Source text exceeds ${maxBytes} bytes.`);
    this.name = "GitSourceTooLargeError";
  }
}

/**
 * Source locations Git can resolve without consulting Hunk core internals.
 *
 * A `worktree` side reads the checkout with blob semantics: a symlink yields its link target
 * text, never the file it points to, matching the patch and the `git-blob`/`git-index` sides.
 */
export type GitFileSourceSpec =
  | { kind: "none" }
  | { kind: "worktree"; repoRoot: string; path: string }
  | { kind: "git-blob"; repoRoot: string; ref: string; path: string }
  | { kind: "git-index"; repoRoot: string; path: string };

type GitObjectSourceSpec = Extract<GitFileSourceSpec, { kind: "git-blob" | "git-index" }>;

const GIT_SUBMODULE_MODE = "160000";

export interface GitFileSourceOptions {
  gitExecutable?: string;
  maxSourceBytes?: number;
}

export interface GitFileBytesOptions {
  gitExecutable?: string;
  maxBytes?: number;
}

/** Convert one Git diff endpoint into the corresponding source lookup. */
export function gitEndpointSourceSpec(
  endpoint: GitDiffEndpoint,
  repoRoot: string,
  filePath: string,
): GitFileSourceSpec {
  switch (endpoint.kind) {
    case "none":
      return { kind: "none" };
    case "git-ref":
      return { kind: "git-blob", repoRoot, ref: endpoint.ref, path: filePath };
    case "index":
      return { kind: "git-index", repoRoot, path: filePath };
    case "worktree":
      return { kind: "worktree", repoRoot, path: filePath };
  }
}

/** Return whether a Git failure is an expected missing source side/path. */
function isExpectedMissingGitSource(stderr: string) {
  const normalized = stderr.toLowerCase();
  return [
    "exists on disk, but not in",
    "does not exist in",
    // A conflicted path has only the numbered stages, so it has no staged text to read.
    "is in the index, but not at stage 0",
    "invalid object name",
    "needed a single revision",
    "unknown revision or path not in the working tree",
  ].some((fragment) => normalized.includes(fragment));
}

/**
 * Return whether a revision or index entry is a submodule, which names a commit in another
 * repository and so has no source text here.
 */
async function isGitSubmoduleEntry(spec: GitObjectSourceSpec, gitExecutable: string) {
  const query =
    spec.kind === "git-blob"
      ? ["ls-tree", "-z", spec.ref, "--", spec.path]
      : ["ls-files", "--stage", "-z", "--", spec.path];

  try {
    const proc = Bun.spawn([gitExecutable, "--literal-pathspecs", ...query], {
      cwd: spec.repoRoot,
      stdin: "ignore",
      stdout: "pipe",
      stderr: "ignore",
    });
    const [exitCode, entry] = await Promise.all([proc.exited, new Response(proc.stdout).text()]);
    return exitCode === 0 && entry.startsWith(`${GIT_SUBMODULE_MODE} `);
  } catch {
    // The failed read is reported when its entry cannot be classified.
    return false;
  }
}

/** Represent an exceeded resource limit through the public extension contract. */
function tooLarge(maxBytes: number): ExtensionVcsFileSourceTooLarge {
  return { kind: "too-large", maxBytes };
}

/** Read one committed or staged blob as text. */
async function readGitObjectText(
  spec: GitObjectSourceSpec,
  gitExecutable: string,
  maxSourceBytes: number,
): Promise<ExtensionVcsFileSourceResult> {
  const result = await readGitObjectBytes(spec, gitExecutable, maxSourceBytes);
  return result instanceof Uint8Array ? new TextDecoder().decode(result) : result;
}

/** Read one committed or staged blob's exact bytes, `null` when missing, or too-large. */
async function readGitObjectBytes(
  spec: GitObjectSourceSpec,
  gitExecutable: string,
  maxBytes: number,
): Promise<ExtensionVcsFileBytesResult> {
  const objectName = spec.kind === "git-blob" ? `${spec.ref}:${spec.path}` : `:${spec.path}`;
  let proc: Bun.ReadableSubprocess;

  try {
    proc = Bun.spawn([gitExecutable, "cat-file", "blob", objectName], {
      cwd: spec.repoRoot,
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
    });
  } catch (error) {
    logSourceDiagnostic(`failed to run Git while reading source ${objectName}`, error);
    return null;
  }

  let output: [number, Uint8Array, string];
  try {
    output = await Promise.all([
      proc.exited,
      readStreamBytesWithLimit(
        proc.stdout,
        maxBytes,
        () => proc.kill(),
        (limit) => new GitSourceTooLargeError(limit),
      ),
      readStreamTextWithLimit(
        proc.stderr,
        64 * 1024,
        undefined,
        (limit) => new Error(`Git source diagnostics exceeded ${limit} bytes.`),
      ),
    ]);
  } catch (error) {
    await terminateSourceSubprocess(proc);
    if (error instanceof GitSourceTooLargeError) {
      return tooLarge(error.maxBytes);
    }

    logSourceDiagnostic(`failed to collect Git source ${objectName}`, error);
    return null;
  }

  const [exitCode, stdout, stderr] = output;
  if (exitCode !== 0) {
    if (!isExpectedMissingGitSource(stderr) && !(await isGitSubmoduleEntry(spec, gitExecutable))) {
      logSourceDiagnostic(`failed to read Git source ${objectName} in ${spec.repoRoot}`, stderr);
    }
    return null;
  }

  return stdout;
}

/** Read the full text one resolved Git source spec names. */
export function readGitFileSource(
  spec: GitFileSourceSpec,
  {
    gitExecutable = "git",
    maxSourceBytes = DEFAULT_SOURCE_TEXT_MAX_BYTES,
  }: Readonly<GitFileSourceOptions> = {},
): Promise<ExtensionVcsFileSourceResult> {
  switch (spec.kind) {
    case "none":
      return Promise.resolve(null);
    case "worktree":
      return readWorktreeEntryTextWithLimit(spec.repoRoot, spec.path, maxSourceBytes);
    case "git-index":
    case "git-blob":
      return readGitObjectText(spec, gitExecutable, maxSourceBytes);
  }
}

/** Read the exact bytes one resolved Git source spec names. */
export function readGitFileBytes(
  spec: GitFileSourceSpec,
  {
    gitExecutable = "git",
    maxBytes = DEFAULT_SOURCE_BYTES_MAX_BYTES,
  }: Readonly<GitFileBytesOptions> = {},
): Promise<ExtensionVcsFileBytesResult> {
  switch (spec.kind) {
    case "none":
      return Promise.resolve(null);
    case "worktree":
      return readWorktreeEntryBytesWithLimit(spec.repoRoot, spec.path, maxBytes);
    case "git-index":
    case "git-blob":
      return readGitObjectBytes(spec, gitExecutable, maxBytes);
  }
}

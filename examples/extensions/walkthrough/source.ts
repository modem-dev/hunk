/**
 * Resolves walk stops to real files and reads them.
 *
 * Owns every refusal: paths outside the review root, links, directories without Git, binary
 * content, and size limits. A file named directly fails loudly; one found by expanding a directory
 * is skipped and reported, so a stray image does not end a walk of `src/`.
 */
import { execFile } from "node:child_process";
import { lstat, readFile, realpath } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { promisify } from "node:util";
import { HunkExtensionUserError } from "hunkdiff/extension";
import type { WalkFile, WalkNote } from "./document";
import type { LineRange, WalkStop } from "./targets";

/** The per-file limits match the ones past which Hunk lists a file instead of drawing it. */
export const MAX_FILE_BYTES = 1_000_000;
export const MAX_FILE_LINES = 20_000;
export const MAX_FILES = 100;

const run = promisify(execFile);

export interface WalkSources {
  readonly files: readonly WalkFile[];
  /** Files a directory contained that cannot be shown, each with the reason. */
  readonly skipped: readonly string[];
}

/** Returns the Git worktree root, or the working directory outside a repository. */
export async function findReviewRoot(
  cwd: string,
  signal: AbortSignal,
): Promise<{ root: string; isGit: boolean }> {
  try {
    const { stdout } = await run("git", ["rev-parse", "--show-toplevel"], { cwd, signal });
    return { root: await realpath(stdout.replace(/\r?\n$/, "")), isGit: true };
  } catch {
    signal.throwIfAborted();
    return { root: await realpath(cwd), isGit: false };
  }
}

/** Reports whether a `relative()` result leaves the directory it was measured from. */
function leavesBase(path: string) {
  return path === ".." || path.startsWith(`..${sep}`) || isAbsolute(path);
}

/**
 * Rewrites an absolute path so that it starts with the root as the root itself is spelled.
 *
 * A link or a Windows short name can lead to the root under another name. The outermost parent that
 * really is the root wins, so links inside the repository stay in the path and are still refused.
 */
async function respellFromRoot(root: string, path: string) {
  let respelled = path;
  for (let parent = path; ; parent = dirname(parent)) {
    const real = await realpath(parent).catch(() => null);
    if (real === root) respelled = join(root, relative(parent, path));
    if (dirname(parent) === parent) return respelled;
  }
}

/** Resolves one user path to a root-relative path that stays inside the root and follows no link. */
async function resolveInsideRoot(root: string, cwd: string, path: string) {
  const absolute = isAbsolute(path)
    ? await respellFromRoot(root, resolve(path))
    : resolve(await realpath(cwd), path);
  const inside = relative(root, absolute);
  if (leavesBase(inside)) {
    throw new HunkExtensionUserError(`${path} is outside ${root}.`, {
      suggestions: ["Run hunk walk from the repository that holds the file."],
    });
  }
  // Newlines and tabs would forge or break patch headers.
  // oxlint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(inside)) {
    throw new HunkExtensionUserError("Cannot walk a path that contains control characters.");
  }

  const stats = await lstat(absolute).catch(() => null);
  if (!stats) throw new HunkExtensionUserError(`${path} does not exist.`);
  // Comparing the whole real path also catches a linked parent directory.
  if (stats.isSymbolicLink() || relative(await realpath(absolute), absolute) !== "") {
    throw new HunkExtensionUserError(`${path} is or sits behind a symbolic link.`, {
      suggestions: ["Name the file it points to instead."],
    });
  }
  return { absolute, inside: inside.split(sep).join("/"), stats };
}

/** Reads one regular file as text, or returns why Hunk cannot show it. */
async function readSource(absolute: string): Promise<{ text: string } | { refusal: string }> {
  const stats = await lstat(absolute).catch(() => null);
  if (!stats?.isFile()) return { refusal: "is not a regular file" };
  if (stats.size > MAX_FILE_BYTES) return { refusal: "is larger than 1 MB" };

  const bytes = await readFile(absolute);
  if (bytes.includes(0)) return { refusal: "is binary" };
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return { refusal: "is not UTF-8 text" };
  }
  if (text === "") return { refusal: "is empty" };
  if (text.split("\n").length > MAX_FILE_LINES + 1) {
    return { refusal: `is longer than ${MAX_FILE_LINES.toLocaleString("en-US")} lines` };
  }
  return { text };
}

/** Lists the tracked files below one directory in Git's path order. */
async function listTrackedFiles(root: string, directory: string, signal: AbortSignal) {
  const pathspec = directory === "" ? "." : `:(top,literal)${directory}`;
  const { stdout } = await run("git", ["ls-files", "-z", "--full-name", "--", pathspec], {
    cwd: root,
    signal,
    maxBuffer: 16 * 1024 * 1024,
  });
  return stdout.split("\0").filter(Boolean);
}

/**
 * Reads every stop in walk order.
 *
 * Files keep the position of their first mention, and later stops in the same file add ranges to
 * it, because a review shows each file once.
 */
export async function loadWalkSources(
  stops: readonly WalkStop[],
  { root, isGit, cwd, signal }: { root: string; isGit: boolean; cwd: string; signal: AbortSignal },
): Promise<WalkSources> {
  const files = new Map<
    string,
    { text: string; whole: boolean; ranges: LineRange[]; notes: WalkNote[] }
  >();
  const skipped: string[] = [];

  /** Adds one stop to a file, reading it on first mention; returns why it cannot be shown. */
  async function addFile(absolute: string, path: string, stop: WalkStop) {
    signal.throwIfAborted();
    let file = files.get(path);
    if (!file) {
      const source = await readSource(absolute);
      if ("refusal" in source) return source.refusal;
      if (files.size === MAX_FILES) {
        throw new HunkExtensionUserError(`A walk can hold ${MAX_FILES} files.`, {
          suggestions: ["Name fewer files or a narrower directory."],
        });
      }
      file = { text: source.text, whole: false, ranges: [], notes: [] };
      files.set(path, file);
    }

    if (stop.range) file.ranges.push(stop.range);
    else file.whole = true;
    if (stop.note) {
      file.notes.push({ range: stop.range, summary: stop.note, detail: stop.detail });
    }
    return null;
  }

  for (const stop of stops) {
    const target = await resolveInsideRoot(root, cwd, stop.path);
    if (!target.stats.isDirectory()) {
      const refusal = await addFile(target.absolute, target.inside, stop);
      if (refusal) throw new HunkExtensionUserError(`${stop.path} ${refusal}.`);
      continue;
    }

    if (stop.range || stop.note) {
      throw new HunkExtensionUserError(
        `${stop.path} is a directory, so it cannot have line numbers or a note.`,
      );
    }
    if (!isGit) {
      throw new HunkExtensionUserError(`${stop.path} is a directory outside a Git repository.`, {
        suggestions: ["Name the files instead."],
      });
    }
    for (const path of await listTrackedFiles(root, target.inside, signal)) {
      const refusal = await addFile(join(root, ...path.split("/")), path, { path });
      if (refusal) skipped.push(`${path} ${refusal}`);
    }
  }

  if (files.size === 0) {
    throw new HunkExtensionUserError("There are no readable tracked files to walk through.", {
      suggestions: skipped.slice(0, 5),
    });
  }
  return {
    files: [...files].map(([path, { text, whole, ranges, notes }]) => ({
      path,
      text,
      ranges: whole ? [] : ranges,
      notes,
    })),
    skipped,
  };
}

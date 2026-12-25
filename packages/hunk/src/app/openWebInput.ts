/**
 * Turns `hunk open <file> --web` into the review input the headless review runner serves.
 *
 * The terminal document browser owns directories and stays separate. A browser page shows one
 * file, under the same rule as the terminal: a regular file, never through a symlink.
 */
import { lstat, realpath } from "node:fs/promises";
import { basename, dirname, isAbsolute, relative, resolve, sep } from "node:path";
import type { FileCommandInput, OpenCommandInput } from "../core/run/commandInputs";
import { HunkUserError } from "../core/run/errors";

/** Name the file relative to where Hunk runs, or by its name alone when it lies elsewhere. */
function wholeFileLabel(absolutePath: string, cwd: string) {
  const fromCwd = relative(cwd, absolutePath);
  const outside = fromCwd === ".." || fromCwd.startsWith(`..${sep}`) || isAbsolute(fromCwd);
  return outside ? basename(absolutePath) : fromCwd.split(sep).join("/");
}

/** Resolve the file to serve, or explain why the page cannot show the path. */
export async function resolveOpenWebInput(
  input: OpenCommandInput,
  cwd: string,
): Promise<FileCommandInput> {
  const path = resolve(cwd, input.path);
  const stats = await lstat(path).catch(() => undefined);
  if (!stats) {
    throw new HunkUserError(`Cannot open ${input.path}: path is missing or unreadable.`);
  }
  if (stats.isDirectory()) {
    throw new HunkUserError("`hunk open --web` shows one file, not a directory.", [
      "Name a file, or drop `--web` to browse the directory in a terminal.",
    ]);
  }
  if (!stats.isFile()) {
    throw new HunkUserError(`Cannot open ${input.path}: it is not a regular file.`);
  }
  return {
    kind: "diff",
    left: path,
    right: path,
    wholeFileLabel: wholeFileLabel(path, cwd),
    wholeFileDirectory: await realpath(dirname(path)),
    ...(input.line === undefined ? {} : { wholeFileLine: input.line }),
    options: input.options,
  };
}

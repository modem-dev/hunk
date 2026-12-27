import { accessSync, constants, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";
import { HunkUserError } from "../run/errors";
import { isBunfsPath } from "./relaunch";

const LIBRARY_LOAD_FAILURE = /Failed to open library "([^"]+)": (.*)/s;
/** The glibc loader's message when the filesystem refuses executable mappings. */
const EXECUTABLE_MAPPING_REFUSED = "failed to map segment from shared object";

/** Return the directory where a compiled Hunk unpacks its embedded native library. */
function resolveUnpackDirectory(env: NodeJS.ProcessEnv) {
  // Bun reads its own variable first, then the platform's usual temp directory variables.
  return resolve(env.BUN_TMPDIR || tmpdir());
}

/** Describe why nothing could be unpacked into a directory. */
function describeUnpackFailure(directory: string) {
  try {
    if (!statSync(directory).isDirectory()) return "is not a directory";
    accessSync(directory, constants.W_OK | constants.X_OK);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    return code === "ENOENT" || code === "ENOTDIR" ? "does not exist" : "is not writable";
  }

  return "could not be written to (it may be full)";
}

/**
 * Replaces a compiled binary's failure to load OpenTUI's native library with its real cause.
 *
 * Bun unpacks the embedded library into the temp directory before loading it. When unpacking
 * fails, Bun reports only the virtual path inside the executable; when the directory is mounted
 * `noexec`, the loader reports a mapping error. Every other error, including a library that
 * unpacked but does not suit this system, is returned unchanged.
 */
export function explainNativeLibraryError(
  error: unknown,
  env: NodeJS.ProcessEnv = process.env,
): unknown {
  const match = error instanceof Error ? LIBRARY_LOAD_FAILURE.exec(error.message) : null;
  if (!match) return error;

  const [, libraryPath, reason] = match as unknown as [string, string, string];
  const directory = resolveUnpackDirectory(env);
  let problem: string;
  if (isBunfsPath(libraryPath)) {
    problem = describeUnpackFailure(directory);
  } else if (
    reason.includes(EXECUTABLE_MAPPING_REFUSED) &&
    resolve(dirname(libraryPath)) === directory
  ) {
    problem = "does not allow loading libraries (it may be mounted noexec)";
  } else {
    return error;
  }

  return new HunkUserError(
    `Could not load the terminal UI library: the temporary directory ${directory} ${problem}.`,
    [
      "Hunk unpacks this library into the temporary directory before opening its interface.",
      "Set BUN_TMPDIR to an existing directory that you can write to and that is not mounted noexec.",
    ],
  );
}

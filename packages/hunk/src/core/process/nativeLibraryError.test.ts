import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { formatCliError } from "../run/errors";
import { explainNativeLibraryError } from "./nativeLibraryError";

let root: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "hunk-native-library-error-test-"));
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

/** Create the error OpenTUI throws when its native library cannot be loaded. */
function createTestLoadError(path: string, reason: string) {
  return new Error(
    `Failed to initialize OpenTUI render library: Failed to open library "${path}": ${path}: ${reason}`,
  );
}

/** Create the error of a compiled binary whose library was never unpacked. */
function createTestUnpackError() {
  return createTestLoadError(
    "/$bunfs/root/libopentui-8p8dhmn6.so",
    "cannot open shared object file: No such file or directory",
  );
}

/** Format an explained error as the CLI prints it, with a chosen unpack directory. */
function explainWithTestDirectory(error: Error, directory: string) {
  return formatCliError(explainNativeLibraryError(error, { BUN_TMPDIR: directory }));
}

describe("explainNativeLibraryError", () => {
  test("names a missing temp directory and how to choose another", () => {
    const missing = join(root, "missing");
    const output = explainWithTestDirectory(createTestUnpackError(), missing);

    expect(output).toContain(`the temporary directory ${missing} does not exist.`);
    expect(output).toContain("Set BUN_TMPDIR to an existing directory");
    expect(output).not.toContain("$bunfs");
  });

  test("recognizes the virtual path of a Windows binary", () => {
    const missing = join(root, "missing");
    const error = createTestLoadError("B:\\~BUN\\root\\opentui-8p8dhmn6.dll", "error code 126");

    expect(explainWithTestDirectory(error, missing)).toContain(`${missing} does not exist.`);
  });

  test("names a temp path that is not a directory", () => {
    const file = join(root, "file");
    writeFileSync(file, "");

    expect(explainWithTestDirectory(createTestUnpackError(), file)).toContain(
      `${file} is not a directory.`,
    );
  });

  // Root ignores permission bits, and Windows does not apply them to directories.
  test.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
    "names a temp directory that is not writable",
    () => {
      const readOnly = join(root, "read-only");
      mkdirSync(readOnly);
      chmodSync(readOnly, 0o555);

      expect(explainWithTestDirectory(createTestUnpackError(), readOnly)).toContain(
        `${readOnly} is not writable.`,
      );
    },
  );

  test("does not blame permissions when the directory looks usable", () => {
    expect(explainWithTestDirectory(createTestUnpackError(), root)).toContain(
      `${root} could not be written to (it may be full).`,
    );
  });

  test("falls back to the platform temp directory when BUN_TMPDIR is empty", () => {
    expect(explainWithTestDirectory(createTestUnpackError(), "")).toContain(
      `the temporary directory ${tmpdir()} `,
    );
  });

  test("names a temp directory that refuses executable mappings", () => {
    const error = createTestLoadError(
      join(root, ".bun-1000-aa62161cdda97318.so"),
      "failed to map segment from shared object",
    );

    expect(explainWithTestDirectory(error, root)).toContain(
      `${root} does not allow loading libraries (it may be mounted noexec).`,
    );
  });

  test("leaves other failures unchanged", () => {
    const incompatible = createTestLoadError(
      join(root, ".bun-1000-aa62161cdda97318.so"),
      "version `GLIBC_2.38' not found",
    );
    const outsideTemp = createTestLoadError(
      join(root, "node_modules", "libopentui.so"),
      "failed to map segment from shared object",
    );
    const unrelated = new Error("boom");

    for (const error of [incompatible, outsideTemp, unrelated, "text"]) {
      expect(explainNativeLibraryError(error, { BUN_TMPDIR: root })).toBe(error);
    }
  });
});

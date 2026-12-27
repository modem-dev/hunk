import { describe, expect, test } from "bun:test";
import { sanitizeGitPatch, sanitizeGitPatchText } from "./gitFormat";

/** Build a one-file `diff --git` block with the given header and body lines. */
function patch(...lines: string[]) {
  return lines.join("\n");
}

describe("sanitizeGitPatchText", () => {
  test("returns text untouched when it contains no git header", () => {
    const text = "hello\nworld\n--- not a real header";
    expect(sanitizeGitPatchText(text)).toBe(text);
  });

  test("leaves already-canonical a/ b/ headers unchanged", () => {
    const input = patch(
      "diff --git a/foo.ts b/foo.ts",
      "--- a/foo.ts",
      "+++ b/foo.ts",
      "@@ -1 +1 @@",
      "-a",
      "+b",
    );
    expect(sanitizeGitPatchText(input)).toBe(input);
  });

  test("adds a/ b/ prefixes to a noprefix non-rename block", () => {
    const input = patch(
      "diff --git foo.ts foo.ts",
      "--- foo.ts",
      "+++ foo.ts",
      "@@ -1 +1 @@",
      "-a",
      "+b",
    );
    expect(sanitizeGitPatchText(input)).toBe(
      patch(
        "diff --git a/foo.ts b/foo.ts",
        "--- a/foo.ts",
        "+++ b/foo.ts",
        "@@ -1 +1 @@",
        "-a",
        "+b",
      ),
    );
  });

  test("rewrites mnemonic-prefixed paths into canonical a/ b/ form", () => {
    const input = patch(
      "diff --git i/foo.ts w/foo.ts",
      "--- i/foo.ts",
      "+++ w/foo.ts",
      "@@ -1 +1 @@",
      "-a",
      "+b",
    );
    expect(sanitizeGitPatchText(input)).toBe(
      patch(
        "diff --git a/foo.ts b/foo.ts",
        "--- a/foo.ts",
        "+++ b/foo.ts",
        "@@ -1 +1 @@",
        "-a",
        "+b",
      ),
    );
  });

  test("adds prefixes to a two-token noprefix rename and updates its file headers", () => {
    const input = patch(
      "diff --git old.ts new.ts",
      "rename from old.ts",
      "rename to new.ts",
      "--- old.ts",
      "+++ new.ts",
    );
    expect(sanitizeGitPatchText(input)).toBe(
      patch(
        "diff --git a/old.ts b/new.ts",
        "rename from old.ts",
        "rename to new.ts",
        "--- a/old.ts",
        "+++ b/new.ts",
      ),
    );
  });

  test("unquotes already-prefixed quoted paths into Pierre's unquoted form", () => {
    const input = patch(
      'diff --git "a/foo bar.ts" "b/foo bar.ts"',
      '--- "a/foo bar.ts"',
      '+++ "b/foo bar.ts"',
    );
    expect(sanitizeGitPatchText(input)).toBe(
      patch("diff --git a/foo bar.ts b/foo bar.ts", "--- a/foo bar.ts", "+++ b/foo bar.ts"),
    );
  });

  // Moving a file between top-level folders named `a` and `b` looks prefixed already.
  test.each(["rename", "copy"])(
    "adds prefixes to a noprefix %s from folder a to folder b",
    (kind) => {
      expect(
        sanitizeGitPatch(
          patch(
            "diff --git a/old.ts b/new.ts",
            "similarity index 100%",
            `${kind} from a/old.ts`,
            `${kind} to b/new.ts`,
          ),
        ).text,
      ).toBe(
        patch(
          "diff --git a/a/old.ts b/b/new.ts",
          "similarity index 100%",
          `${kind} from a/old.ts`,
          `${kind} to b/new.ts`,
        ),
      );
    },
  );

  // The header reads as `a/k b/k` at first sight, but the path is `a/k b/k` on both sides.
  test("adds prefixes to a noprefix path that itself looks like a prefixed pair", () => {
    expect(sanitizeGitPatchText("diff --git a/k b/k a/k b/k")).toBe(
      "diff --git a/a/k b/k b/a/k b/k",
    );
  });

  test("adds prefixes to quoted noprefix paths containing spaces", () => {
    const input = patch('diff --git "foo bar.ts" "foo bar.ts"', "--- foo bar.ts", "+++ foo bar.ts");
    expect(sanitizeGitPatchText(input)).toBe(
      patch("diff --git a/foo bar.ts b/foo bar.ts", "--- a/foo bar.ts", "+++ b/foo bar.ts"),
    );
  });

  test("decodes Git-quoted UTF-8 octets in diff and unified headers", () => {
    const escapedPath = String.raw`\345\233\275\351\232\233\345\214\226/\346\227\245\346\234\254\350\252\236-\353\263\200\352\262\275-\360\237\247\252.txt`;
    const input = patch(
      `diff --git "a/${escapedPath}" "b/${escapedPath}"`,
      `--- "a/${escapedPath}"`,
      `+++ "b/${escapedPath}"`,
    );

    expect(sanitizeGitPatchText(input)).toBe(
      patch(
        "diff --git a/国際化/日本語-변경-🧪.txt b/国際化/日本語-변경-🧪.txt",
        "--- a/国際化/日本語-변경-🧪.txt",
        "+++ b/国際化/日本語-변경-🧪.txt",
      ),
    );
  });

  test("decodes Git-quoted UTF-8 octets in rename metadata", () => {
    const escapedOldPath = String.raw`\346\227\245\346\234\254\350\252\236.txt`;
    const escapedNewPath = String.raw`\355\225\234\352\265\255\354\226\264\360\237\247\252.txt`;
    const input = patch(
      `diff --git "a/${escapedOldPath}" "b/${escapedNewPath}"`,
      "similarity index 100%",
      `rename from "${escapedOldPath}"`,
      `rename to "${escapedNewPath}"`,
    );

    expect(sanitizeGitPatchText(input)).toBe(
      patch(
        "diff --git a/日本語.txt b/한국어🧪.txt",
        "similarity index 100%",
        "rename from 日本語.txt",
        "rename to 한국어🧪.txt",
      ),
    );
  });

  // Git quotes each side separately, so only the non-ASCII name of a rename is quoted.
  test.each([
    ["new side, canonical", "cafe.txt", "café.txt", "a/", "b/"],
    ["old side, canonical", "café.txt", "cafe.txt", "a/", "b/"],
    ["new side, noprefix", "cafe.txt", "café.txt", "", ""],
    ["old side, noprefix", "café.txt", "cafe.txt", "", ""],
    ["new side, mnemonic", "cafe.txt", "café.txt", "i/", "w/"],
    ["old side with spaces, canonical", "café au lait.txt", "plain name.txt", "a/", "b/"],
    ["new side with spaces, noprefix", "plain name.txt", "café au lait.txt", "", ""],
    ["old side with spaces, mnemonic", "café au lait.txt", "plain name.txt", "c/", "i/"],
  ])("reads a rename with one quoted path (%s)", (_label, from, to, srcPrefix, dstPrefix) => {
    const quote = (path: string) =>
      path.includes("é") ? `"${path.replace("é", String.raw`\303\251`)}"` : path;
    const input = patch(
      `diff --git ${quote(srcPrefix + from)} ${quote(dstPrefix + to)}`,
      "similarity index 83%",
      `rename from ${quote(from)}`,
      `rename to ${quote(to)}`,
      `--- ${quote(srcPrefix + from)}`,
      `+++ ${quote(dstPrefix + to)}`,
      "@@ -1 +1 @@",
      "-a",
      "+b",
    );

    expect(sanitizeGitPatch(input)).toEqual({
      text: patch(
        `diff --git a/${from} b/${to}`,
        "similarity index 83%",
        `rename from ${from}`,
        `rename to ${to}`,
        `--- a/${from}`,
        `+++ b/${to}`,
        "@@ -1 +1 @@",
        "-a",
        "+b",
      ),
      filePaths: [{ path: to, previousPath: from }],
    });
  });

  test("preserves a real top-level a directory in quoted noprefix paths", () => {
    const path = String.raw`a/tab\t.txt`;
    const normalized = sanitizeGitPatch(
      patch(`diff --git "${path}" "${path}"`, `--- "${path}"`, `+++ "${path}"`),
    );

    expect(normalized.text).toBe(
      patch(
        String.raw`diff --git a/a/tab\t.txt b/a/tab\t.txt`,
        String.raw`--- a/a/tab\t.txt`,
        String.raw`+++ b/a/tab\t.txt`,
      ),
    );
    expect(normalized.filePaths).toEqual([{ path: "a/tab\t.txt" }]);
  });

  test("uses copy metadata to preserve real mnemonic-looking directories", () => {
    const escapedOldPath = String.raw`i/\346\227\245\346\234\254\350\252\236.txt`;
    const escapedNewPath = String.raw`w/\355\225\234\352\265\255\354\226\264.txt`;
    const normalized = sanitizeGitPatch(
      patch(
        `diff --git "${escapedOldPath}" "${escapedNewPath}"`,
        "similarity index 100%",
        `copy from "${escapedOldPath}"`,
        `copy to "${escapedNewPath}"`,
      ),
    );

    expect(normalized.text).toBe(
      patch(
        "diff --git a/i/日本語.txt b/w/한국어.txt",
        "similarity index 100%",
        "copy from i/日本語.txt",
        "copy to w/한국어.txt",
      ),
    );
    expect(normalized.filePaths).toEqual([{ path: "w/한국어.txt", previousPath: "i/日本語.txt" }]);
  });

  test("retains exact C-style decoded paths beside parser-safe patch text", () => {
    const escapedPath = String.raw`a/\345\233\275\351\232\233\345\214\226/tab\tquote\"back\\\360\237\247\252.txt`;
    const normalized = sanitizeGitPatch(
      patch(
        `diff --git "${escapedPath}" "${escapedPath.replace("a/", "b/")}"`,
        `--- "${escapedPath}"`,
        `+++ "${escapedPath.replace("a/", "b/")}"`,
      ),
    );

    expect(normalized.text).toContain(`${String.raw`tab\tquote\"back\\`}🧪.txt`);
    expect(normalized.filePaths).toEqual([{ path: '国際化/tab\tquote"back\\🧪.txt' }]);
  });

  test("keeps decoded path metadata aligned across multiple file blocks", () => {
    const firstPath = String.raw`\346\227\245\346\234\254\350\252\236.txt`;
    const secondPath = String.raw`\355\225\234\352\265\255\354\226\264.txt`;
    const normalized = sanitizeGitPatch(
      patch(
        `diff --git "a/${firstPath}" "b/${firstPath}"`,
        `--- "a/${firstPath}"`,
        `+++ "b/${firstPath}"`,
        "@@ -1 +1 @@",
        "-one",
        "+two",
        `diff --git "a/${secondPath}" "b/${secondPath}"`,
        `--- "a/${secondPath}"`,
        `+++ "b/${secondPath}"`,
        "@@ -1 +1 @@",
        "-three",
        "+four",
      ),
    );

    expect(normalized.filePaths).toEqual([{ path: "日本語.txt" }, { path: "한국어.txt" }]);
  });

  test("preserves non-UTF-8 octets and protected literal backslashes", () => {
    const invalidPath = String.raw`a/bad\377-overflow\433-csi\302\233-name\\345.txt`;
    const input = patch(
      `diff --git "${invalidPath}" "${invalidPath.replace("a/", "b/")}"`,
      `--- "${invalidPath}"`,
      `+++ "${invalidPath.replace("a/", "b/")}"`,
    );

    expect(sanitizeGitPatchText(input)).toBe(
      patch(
        String.raw`diff --git a/bad\377-overflow\433-csi\302\233-name\\345.txt b/bad\377-overflow\433-csi\302\233-name\\345.txt`,
        String.raw`--- a/bad\377-overflow\433-csi\302\233-name\\345.txt`,
        String.raw`+++ b/bad\377-overflow\433-csi\302\233-name\\345.txt`,
      ),
    );
  });

  test("never rewrites hunk-body lines that merely look like file headers", () => {
    const input = patch(
      "diff --git foo.ts foo.ts",
      "--- foo.ts",
      "+++ foo.ts",
      "@@ -1 +1 @@",
      "-diff --git x y",
      "+changed",
    );
    expect(sanitizeGitPatchText(input)).toBe(
      patch(
        "diff --git a/foo.ts b/foo.ts",
        "--- a/foo.ts",
        "+++ b/foo.ts",
        "@@ -1 +1 @@",
        // The deletion line is body content and must survive verbatim.
        "-diff --git x y",
        "+changed",
      ),
    );
  });

  test("preserves /dev/null file headers when prefixing a new file", () => {
    const input = patch(
      "diff --git new.ts new.ts",
      "--- /dev/null",
      "+++ new.ts",
      "@@ -0,0 +1 @@",
      "+a",
    );
    expect(sanitizeGitPatchText(input)).toBe(
      patch("diff --git a/new.ts b/new.ts", "--- /dev/null", "+++ b/new.ts", "@@ -0,0 +1 @@", "+a"),
    );
  });

  // Untouched blocks are copied as slices, so the text around a rewritten block has to line up.
  test("rewrites one block without disturbing the canonical text around it", () => {
    const before = patch(
      "Subject: rename one",
      "",
      "diff --git a/one.ts b/one.ts",
      "--- a/one.ts",
      "+++ b/one.ts",
      "@@ -1 +1 @@",
      "-rename from x",
      "+diff --git a/x b/x",
    );
    const after =
      "diff --git a/last.ts b/last.ts\n--- a/last.ts\n+++ b/last.ts\n@@ -1 +1 @@\n-p\n+q";

    expect(
      sanitizeGitPatch(
        patch(
          before,
          'diff --git "a/\\303\\251.ts" "b/\\303\\251.ts"',
          '--- "a/\\303\\251.ts"',
          '+++ "b/\\303\\251.ts"',
          after,
        ),
      ),
    ).toEqual({
      text: patch(before, "diff --git a/é.ts b/é.ts", "--- a/é.ts", "+++ b/é.ts", after),
      filePaths: [undefined, { path: "é.ts" }, undefined],
    });
  });

  test("normalizes every block in a multi-file patch independently", () => {
    const input = patch(
      "diff --git one.ts one.ts",
      "--- one.ts",
      "+++ one.ts",
      "@@ -1 +1 @@",
      "-x",
      "+y",
      "diff --git a/two.ts b/two.ts",
      "--- a/two.ts",
      "+++ b/two.ts",
      "@@ -1 +1 @@",
      "-p",
      "+q",
    );
    expect(sanitizeGitPatchText(input)).toBe(
      patch(
        "diff --git a/one.ts b/one.ts",
        "--- a/one.ts",
        "+++ b/one.ts",
        "@@ -1 +1 @@",
        "-x",
        "+y",
        "diff --git a/two.ts b/two.ts",
        "--- a/two.ts",
        "+++ b/two.ts",
        "@@ -1 +1 @@",
        "-p",
        "+q",
      ),
    );
  });
});

describe("unquoted rename and copy headers with spaces", () => {
  const body = ["@@ -1 +1 @@", "-a", "+b"];

  test.each([
    ["noprefix", "old.ts", "new name.ts", "", ""],
    ["noprefix with spaces in both paths", "old name.ts", "new name.ts", "", ""],
    ["mnemonic c/w", "old.ts", "new name.ts", "c/", "w/"],
    ["mnemonic i/w", "old name.ts", "new name.ts", "i/", "w/"],
    ["mnemonic 1/2", "old.ts", "new name.ts", "1/", "2/"],
    ["noprefix with apparent mnemonic halves", "c/old.ts", "new w/dir name.ts", "", ""],
    ["mnemonic with an apparent prefix inside the path", "old.ts", "new w/dir name.ts", "c/", "i/"],
    ["noprefix with a trailing space", "old.ts", "new name.ts ", "", ""],
    ["mnemonic with a trailing space", "old.ts", "new name.ts ", "c/", "i/"],
  ])("takes %s rename paths from metadata", (_label, from, to, srcPrefix, dstPrefix) => {
    const pure = patch(
      `diff --git ${srcPrefix}${from} ${dstPrefix}${to}`,
      "similarity index 100%",
      `rename from ${from}`,
      `rename to ${to}`,
    );
    expect(sanitizeGitPatch(pure)).toEqual({
      text: patch(
        `diff --git a/${from} b/${to}`,
        "similarity index 100%",
        `rename from ${from}`,
        `rename to ${to}`,
      ),
      filePaths: [{ path: to, previousPath: from }],
    });

    const edited = patch(
      `diff --git ${srcPrefix}${from} ${dstPrefix}${to}`,
      "similarity index 80%",
      `rename from ${from}`,
      `rename to ${to}`,
      "index 1111111..2222222 100644",
      `--- ${srcPrefix}${from}`,
      `+++ ${dstPrefix}${to}`,
      ...body,
    );
    expect(sanitizeGitPatchText(edited)).toBe(
      patch(
        `diff --git a/${from} b/${to}`,
        "similarity index 80%",
        `rename from ${from}`,
        `rename to ${to}`,
        "index 1111111..2222222 100644",
        `--- a/${from}`,
        `+++ b/${to}`,
        ...body,
      ),
    );
  });

  test.each([
    ["noprefix", "", ""],
    ["mnemonic", "c/", "w/"],
  ])("takes %s copy paths from metadata", (_label, srcPrefix, dstPrefix) => {
    const input = patch(
      `diff --git ${srcPrefix}old.ts ${dstPrefix}new name.ts`,
      "similarity index 90%",
      "copy from old.ts",
      "copy to new name.ts",
      `--- ${srcPrefix}old.ts`,
      `+++ ${dstPrefix}new name.ts`,
      ...body,
    );
    expect(sanitizeGitPatchText(input)).toBe(
      patch(
        "diff --git a/old.ts b/new name.ts",
        "similarity index 90%",
        "copy from old.ts",
        "copy to new name.ts",
        "--- a/old.ts",
        "+++ b/new name.ts",
        ...body,
      ),
    );
  });

  test("leaves the header untouched when metadata paths use quoted-path syntax", () => {
    for (const path of ['we"ird name.ts', "back\\slash name.ts", "tab\tname x.ts"]) {
      const input = patch(`diff --git old.ts ${path}`, "rename from old.ts", `rename to ${path}`);
      expect(sanitizeGitPatchText(input)).toBe(input);
    }
  });

  test("leaves a header whose paths disagree with the metadata untouched", () => {
    const input = patch(
      "diff --git old.ts other name.ts",
      "rename from old.ts",
      "rename to new name.ts",
    );
    expect(sanitizeGitPatchText(input)).toBe(input);
  });
});

describe("combined Git patch normalization", () => {
  test("converts a two-parent conflict diff into a first-parent unified diff", () => {
    const combinedPatch = [
      "diff --cc notes.txt",
      "index 0459513,a7453f0..0000000",
      "--- a/notes.txt",
      "+++ b/notes.txt",
      "@@@ -1,1 -1,1 +1,5 @@@",
      "++<<<<<<< HEAD",
      " +upstream",
      "++=======",
      "+ feature",
      "++>>>>>>> topic",
      "",
    ].join("\n");

    expect(sanitizeGitPatchText(combinedPatch)).toBe(
      [
        "diff --git a/notes.txt b/notes.txt",
        "index 0459513,a7453f0..0000000",
        "--- a/notes.txt",
        "+++ b/notes.txt",
        "@@ -1,1 +1,5 @@",
        "+<<<<<<< HEAD",
        " upstream",
        "+=======",
        "+feature",
        "+>>>>>>> topic",
        "",
      ].join("\n"),
    );
  });

  test("omits lines deleted only from another parent", () => {
    const combinedPatch = [
      "diff --cc notes.txt",
      "index 1111111,2222222..0000000",
      "--- a/notes.txt",
      "+++ b/notes.txt",
      "@@@ -1,3 -1,3 +1,3 @@@",
      "- main",
      " -topic",
      "++resolved",
      "  common",
      "  tail",
      "",
    ].join("\n");

    expect(sanitizeGitPatchText(combinedPatch)).toBe(
      [
        "diff --git a/notes.txt b/notes.txt",
        "index 1111111,2222222..0000000",
        "--- a/notes.txt",
        "+++ b/notes.txt",
        "@@ -1,3 +1,3 @@",
        "-main",
        "+resolved",
        " common",
        " tail",
        "",
      ].join("\n"),
    );
  });

  test("rewrites binary combined entries without unified file headers", () => {
    const combinedPatch = [
      "diff --cc data.bin",
      "index ff69e82,fdd5296..0000000",
      "Binary files differ",
      "",
    ].join("\n");

    expect(sanitizeGitPatchText(combinedPatch)).toBe(
      [
        "diff --git a/data.bin b/data.bin",
        "index ff69e82,fdd5296..0000000",
        "Binary files differ",
        "",
      ].join("\n"),
    );
  });

  test("keeps only the first parent path in combined-all-paths headers", () => {
    const combinedPatch = [
      "diff --cc renamed.txt",
      "index 1111111,2222222..0000000",
      "--- a/first-name.txt",
      "--- a/second-name.txt",
      "+++ b/renamed.txt",
      "@@@ -1,1 -1,1 +1,1 @@@",
      "-old",
      "++new",
      "",
    ].join("\n");

    expect(sanitizeGitPatchText(combinedPatch)).toBe(
      [
        "diff --git a/first-name.txt b/renamed.txt",
        "index 1111111,2222222..0000000",
        "--- a/first-name.txt",
        "+++ b/renamed.txt",
        "@@ -1,1 +1,1 @@",
        "-old",
        "+new",
        "",
      ].join("\n"),
    );
  });

  test("normalizes combined headers with quoted paths and multiple parents", () => {
    const combinedPatch = [
      'diff --combined "notes copy.txt"',
      "index 1111111,2222222,3333333..4444444",
      '--- "a/notes copy.txt"',
      '+++ "b/notes copy.txt"',
      "@@@@ -1,1 -1,1 -1,1 +1,2 @@@@",
      "   old",
      "+++new",
      "",
    ].join("\n");

    expect(sanitizeGitPatchText(combinedPatch)).toBe(
      [
        "diff --git a/notes copy.txt b/notes copy.txt",
        "index 1111111,2222222,3333333..4444444",
        "--- a/notes copy.txt",
        "+++ b/notes copy.txt",
        "@@ -1,1 +1,2 @@",
        " old",
        "+new",
        "",
      ].join("\n"),
    );
  });

  test.each(["a/data.bin", "b/data.bin", '"a/tab\\t.bin"'])(
    "preserves unprefixed binary combined path %s",
    (path) => {
      const normalized = sanitizeGitPatch(
        `diff --cc ${path}\nindex 1111111,2222222..0000000\nBinary files differ\n`,
      );
      const expectedPath = path === '"a/tab\\t.bin"' ? "a/tab\t.bin" : path;
      if (normalized.filePaths[0]) {
        expect(normalized.filePaths[0].path).toBe(expectedPath);
      } else {
        expect(normalized.text).toContain(`diff --git a/${path} b/${path}`);
      }
    },
  );

  test.each([
    ["a/notes.txt", "a/notes.txt"],
    ["i/a/notes.txt", "w/a/notes.txt"],
  ])("normalizes combined unified-header pair %s / %s", (oldPath, newPath) => {
    const input = [
      "diff --cc a/notes.txt",
      `--- ${oldPath}`,
      `+++ ${newPath}`,
      "@@@ -1 -1 +1 @@@",
      "--old",
      "++new",
      "",
    ].join("\n");
    expect(sanitizeGitPatchText(input)).toBe(
      [
        "diff --git a/a/notes.txt b/a/notes.txt",
        "--- a/a/notes.txt",
        "+++ b/a/notes.txt",
        "@@ -1 +1 @@",
        "-old",
        "+new",
        "",
      ].join("\n"),
    );
  });

  test("leaves ordinary unified patches unchanged", () => {
    const patch = "diff --git a/a.txt b/a.txt\n@@ -1 +1 @@\n-old\n+new\n";

    expect(sanitizeGitPatchText(patch)).toBe(patch);
  });
});

describe("reversed Git patch prefixes", () => {
  // `git diff -R` swaps the side prefixes, so the old path starts with b/ and the new one with a/.
  test.each([
    ["plain path", "a.txt"],
    ["path with a space", "with space.txt"],
    ["real a/ directory", "a/x.txt"],
    ["real b/ directory", "b/x.txt"],
  ])("moves swapped prefixes back onto their sides (%s)", (_label, path) => {
    const body = ["@@ -1 +1 @@", "-b/old", "+a/new"];

    expect(
      sanitizeGitPatchText(
        patch(`diff --git b/${path} a/${path}`, `--- b/${path}`, `+++ a/${path}`, ...body),
      ),
    ).toBe(patch(`diff --git a/${path} b/${path}`, `--- a/${path}`, `+++ b/${path}`, ...body));
  });

  test("reads quoted, added, and deleted files", () => {
    expect(
      sanitizeGitPatch(
        patch(
          String.raw`diff --git "b/\303\251.txt" "a/\303\251.txt"`,
          String.raw`--- "b/\303\251.txt"`,
          "+++ /dev/null",
          "diff --git b/gone.txt a/gone.txt",
          "new file mode 100644",
          "--- /dev/null",
          "+++ a/gone.txt",
        ),
      ),
    ).toEqual({
      text: patch(
        "diff --git a/é.txt b/é.txt",
        "--- a/é.txt",
        "+++ /dev/null",
        "diff --git a/gone.txt b/gone.txt",
        "new file mode 100644",
        "--- /dev/null",
        "+++ b/gone.txt",
      ),
      filePaths: [{ path: "é.txt" }, undefined],
    });
  });

  test.each([
    ["new.txt", "old.txt"],
    ["new name.txt", "old.txt"],
    ["b/new.txt", "a/old.txt"],
  ])("reads a reversed rename from %s to %s", (from, to) => {
    const metadata = ["similarity index 90%", `rename from ${from}`, `rename to ${to}`];

    expect(
      sanitizeGitPatchText(
        patch(`diff --git b/${from} a/${to}`, ...metadata, `--- b/${from}`, `+++ a/${to}`),
      ),
    ).toBe(patch(`diff --git a/${from} b/${to}`, ...metadata, `--- a/${from}`, `+++ b/${to}`));
  });

  test("keeps a noprefix rename between real b/ and a/ directories", () => {
    const metadata = ["similarity index 90%", "rename from b/x.txt", "rename to a/x.txt"];

    expect(
      sanitizeGitPatchText(
        patch("diff --git b/x.txt a/x.txt", ...metadata, "--- b/x.txt", "+++ a/x.txt"),
      ),
    ).toBe(patch("diff --git a/b/x.txt b/a/x.txt", ...metadata, "--- a/b/x.txt", "+++ b/a/x.txt"));
  });
});

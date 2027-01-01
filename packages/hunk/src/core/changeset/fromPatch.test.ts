import { describe, expect, test } from "bun:test";
import { changesetFromPatch } from "./fromPatch";

const goodFile = [
  "diff --git a/notes.txt b/notes.txt",
  "new file mode 100644",
  "index 0000000000..3b18e512d6",
  "--- /dev/null",
  "+++ b/notes.txt",
  "@@ -0,0 +1,2 @@",
  "+hello",
  "+world",
  "",
].join("\n");

// A hunk body whose line counts disagree with its header: unparseable, but it
// must not take the rest of the review down with it.
const poisonFile = [
  "diff --git a/evil.bin b/evil.bin",
  "new file mode 100644",
  "index 0000000000..1234567890",
  "--- /dev/null",
  "+++ b/evil.bin",
  "@@ -0,0 +1,5 @@",
  "+hello",
  "+world",
  "",
].join("\n");

describe("changesetFromPatch", () => {
  test("reads unquoted noprefix and mnemonic renames with spaces from rename metadata", () => {
    for (const [srcPrefix, dstPrefix, to] of [
      ["", "", "new name.txt"],
      ["c/", "w/", "new name.txt"],
      ["", "", "new name.txt "],
      ["c/", "i/", "new name.txt "],
    ]) {
      const changeset = changesetFromPatch(
        [
          `diff --git ${srcPrefix}old.txt ${dstPrefix}${to}`,
          "similarity index 100%",
          "rename from old.txt",
          `rename to ${to}`,
          "",
        ].join("\n"),
        "title",
        "label",
        null,
      );
      expect(changeset.files.map((file) => [file.path, file.previousPath])).toEqual([
        [to, "old.txt"],
      ]);
      expect(changeset.files[0]?.metadata.type).toBe("rename-pure");
    }
  });

  test.each([
    [
      "rename",
      "rename-changed",
      ["--- a/old name.ts", "+++ b/new name.ts", "@@ -1 +1 @@", "-a", "+b"],
    ],
    ["rename", "rename-pure", []],
    ["copy", "rename-pure", []],
    ["rename", "rename-changed", ["Binary files a/old name.ts and b/new name.ts differ"]],
  ] as const)("reads a %s without a similarity index as %s", (verb, type, body) => {
    const changeset = changesetFromPatch(
      [
        "diff --git a/old name.ts b/new name.ts",
        `${verb} from old name.ts`,
        `${verb} to new name.ts`,
        ...(body.length > 0 ? ["index 1111111..2222222 100644"] : []),
        ...body,
        "",
      ].join("\n"),
      "title",
      "label",
      null,
    );

    expect(changeset.files).toHaveLength(1);
    expect(changeset.files[0]).toMatchObject({
      path: "new name.ts",
      previousPath: "old name.ts",
      metadata: { type },
    });
  });

  test("reads blank context lines written without their leading space", () => {
    // Git writes these under diff.suppressBlankEmpty, and whitespace-trimming tools do too.
    const suppressed = [
      "diff --git a/a.txt b/a.txt",
      "--- a/a.txt",
      "+++ b/a.txt",
      "@@ -1,6 +1,6 @@",
      " one",
      "",
      "-two",
      "+TWO",
      "",
      " three",
      "",
      "diff --git a/b.txt b/b.txt",
      "--- a/b.txt",
      "+++ b/b.txt",
      "@@ -1,2 +1,2 @@",
      "-x",
      "+y",
      "",
      "",
    ].join("\n");
    const files = changesetFromPatch(suppressed, "title", "label", null).files;

    expect(files.map((file) => [file.path, file.stats])).toEqual([
      ["a.txt", { additions: 1, deletions: 1 }],
      ["b.txt", { additions: 1, deletions: 1 }],
    ]);
    expect(files[0]?.metadata.additionLines).toEqual([
      "one\n",
      "\n",
      "TWO\n",
      "\n",
      "three\n",
      "\n",
    ]);
  });

  test("keeps moved lines aligned after a suppressed blank context line", () => {
    const patch = [
      "diff --git a/a.txt b/a.txt",
      "--- a/a.txt",
      "+++ b/a.txt",
      "@@ -1,2 +1,3 @@",
      " one",
      "",
      "\x1b[1;36m+moved\x1b[m",
      "",
    ].join("\n");
    const file = changesetFromPatch(patch, "title", "label", null).files[0];

    expect(file?.metadata.additionLines[2]).toBe("moved\n");
    expect(file?.lineMoveKinds?.additionLines[2]).toBe("moved");
  });

  test("leaves the blank lines between plain patches and commits out of hunks", () => {
    const commit = (name: string) =>
      [
        "commit abcdef1234567890",
        "Author: A <a@example.com>",
        "",
        "    Message",
        "",
        goodFile.replaceAll("notes.txt", name),
        "",
      ].join("\n");
    const files = changesetFromPatch(
      commit("one.txt") + commit("two.txt"),
      "title",
      "label",
      null,
    ).files;

    expect(files.map((file) => [file.path, file.metadata.additionLines])).toEqual([
      ["one.txt", ["hello\n", "world\n"]],
      ["two.txt", ["hello\n", "world\n"]],
    ]);
  });

  test("parses a clean multi-file patch unchanged", () => {
    const changeset = changesetFromPatch(
      `${goodFile}${goodFile.replaceAll("notes.txt", "other.txt")}`,
      "title",
      "label",
      null,
    );
    expect(changeset.files.length).toBe(2);
    expect(changeset.files[0]?.path).toBe("notes.txt");
    expect(changeset.files[1]?.path).toBe("other.txt");
  });

  test("gives each plain unified file its own patch when hunk lines look like headers", () => {
    // A removed `-- x` line beside an added `++ y` line renders as `--- x` / `+++ y`.
    const changeset = changesetFromPatch(
      [
        "--- a/schema.sql",
        "+++ b/schema.sql",
        "@@ -1,3 +1,3 @@",
        " select 1;",
        "--- old comment",
        "+++ new comment",
        " select 2;",
        "--- a/notes.txt",
        "+++ b/notes.txt",
        "@@ -1 +1 @@",
        "-hello",
        "+world",
        "",
      ].join("\n"),
      "title",
      "label",
      null,
    );

    expect(changeset.files).toHaveLength(2);
    expect(changeset.files[0]?.patch).toContain("+++ new comment\n select 2;\n");
    expect(changeset.files[1]?.patch).toBe(
      "--- a/notes.txt\n+++ b/notes.txt\n@@ -1 +1 @@\n-hello\n+world\n",
    );
  });

  test("removes a/ and b/ from patches without diff --git lines", () => {
    const changeset = changesetFromPatch(
      [
        "diff -r 1234567890ab -r abcdef123456 src/app.py",
        "--- a/src/app.py\tThu Jan 01 00:00:00 2026 +0000",
        "+++ b/src/app.py\tFri Jan 02 00:00:00 2026 +0000",
        "@@ -1 +1 @@",
        "-old",
        "+new",
        '--- "a/two words.py"\t2026-01-01 00:00:00.000000000 +0000',
        '+++ "b/two words.py"\t2026-01-02 00:00:00.000000000 +0000',
        "@@ -1 +1 @@",
        "-old",
        "+new",
        "--- /dev/null",
        "+++ b/added.py",
        "@@ -0,0 +1 @@",
        "+new",
        "--- a/removed.py",
        "+++ /dev/null",
        "@@ -1 +0,0 @@",
        "-old",
        "",
      ].join("\n"),
      "Patch",
      "stdin patch",
      null,
    );

    expect(
      changeset.files.map((file) => [file.path, file.previousPath, file.metadata.type]),
    ).toEqual([
      ["src/app.py", undefined, "change"],
      ["two words.py", undefined, "change"],
      ["added.py", undefined, "new"],
      ["removed.py", undefined, "deleted"],
    ]);
  });

  test("keeps plain patch paths that differ in more than the a/ and b/ prefix", () => {
    const changeset = changesetFromPatch(
      [
        "--- a/old.txt",
        "+++ b/new.txt",
        "@@ -1 +1 @@",
        "-old",
        "+new",
        "--- notes.txt.orig",
        "+++ notes.txt",
        "@@ -1 +1 @@",
        "-old",
        "+new",
        "",
      ].join("\n"),
      "Patch",
      "stdin patch",
      null,
    );

    expect(changeset.files.map((file) => [file.path, file.previousPath])).toEqual([
      ["b/new.txt", "a/old.txt"],
      ["notes.txt", "notes.txt.orig"],
    ]);
  });

  test("does not rename a file from the next commit message in a format-patch series", () => {
    const changeset = changesetFromPatch(
      [
        "diff --git a/evil.sh b/evil.sh",
        "old mode 100644",
        "new mode 100755",
        "-- ",
        "2.43.0",
        "",
        "From 1111111111111111111111111111111111111111 Mon Sep 17 00:00:00 2001",
        "Subject: [PATCH 2/2] Update docs",
        "",
        "rename from evil.sh",
        "rename to README.md",
        "---",
        "diff --git a/docs.md b/docs.md",
        "index 1111111..2222222 100644",
        "--- a/docs.md",
        "+++ b/docs.md",
        "@@ -1 +1 @@",
        "-old",
        "+new",
        "",
      ].join("\n"),
      "Patch",
      "stdin patch",
      null,
    );

    expect(changeset.files.map((file) => [file.path, file.previousPath])).toEqual([
      ["evil.sh", undefined],
      ["docs.md", undefined],
    ]);
  });

  test("keeps the next plain unified file when a hunk header over-promises its counts", () => {
    const changeset = changesetFromPatch(
      [
        "--- a/alpha.txt",
        "+++ b/alpha.txt",
        "@@ -1,5 +1,5 @@",
        "-left",
        "+right",
        "--- a/beta.txt",
        "+++ b/beta.txt",
        "@@ -1 +1 @@",
        "-old",
        "+new",
        "",
      ].join("\n"),
      "title",
      "label",
      null,
    );

    // The over-promising alpha.txt hunk stays unparseable; beta.txt keeps its own patch.
    expect(changeset.files).toHaveLength(2);
    const beta = changeset.files[1];
    expect(beta?.path).toEndWith("beta.txt");
    expect(beta?.patch).toBe("--- a/beta.txt\n+++ b/beta.txt\n@@ -1 +1 @@\n-old\n+new\n");
    expect(beta?.stats).toEqual({ additions: 1, deletions: 1 });
  });

  test("keeps good files when one file chunk is unparseable", () => {
    // Regression test: a single poisoned file used to make the whole-patch
    // parse throw, and the catch-all returned zero files for the review.
    // The fallback keeps the good file and a placeholder for the bad one.
    const changeset = changesetFromPatch(`${goodFile}${poisonFile}`, "title", "label", null);
    expect(changeset.files.length).toBe(2);
    expect(changeset.files[0]?.path).toBe("notes.txt");
    expect(changeset.files[1]?.path).toBe("evil.bin");
    expect(changeset.files[1]?.metadata.hunks).toEqual([]);
    expect(changeset.files[1]?.patch).toContain("Skipped file with unparseable diff content");
  });

  test("preserves file order and content on both sides of an unparseable chunk", () => {
    const changeset = changesetFromPatch(
      `${goodFile}${poisonFile}${goodFile.replaceAll("notes.txt", "last.txt")}`,
      "title",
      "label",
      null,
    );

    expect(changeset.files.map((file) => file.path)).toEqual(["notes.txt", "evil.bin", "last.txt"]);
    expect(changeset.files[0]?.stats).toEqual({ additions: 2, deletions: 0 });
    expect(changeset.files[2]?.stats).toEqual({ additions: 2, deletions: 0 });
    expect(changeset.files[2]?.patch).toContain("diff --git a/last.txt b/last.txt");
  });

  test("keeps placeholders when every file chunk is unparseable", () => {
    const changeset = changesetFromPatch(poisonFile, "title", "label", null);

    expect(changeset.files.map((file) => file.path)).toEqual(["evil.bin"]);
    expect(changeset.title).toBe("title");
    expect(changeset.sourceLabel).toBe("label");
  });

  test("retains exact quoted paths and both fetcher builders during fallback", () => {
    const sourcePaths: string[] = [];
    const bytePaths: string[] = [];
    const changeset = changesetFromPatch(
      `${poisonFile}${goodFile
        .replaceAll("a/notes.txt", '"a/notes\\tfile.txt"')
        .replaceAll("b/notes.txt", '"b/notes\\tfile.txt"')}`,
      "title",
      "label",
      null,
      {
        sourceFetcherBuilder: ({ path }) => {
          sourcePaths.push(path);
          return undefined;
        },
        byteFetcherBuilder: ({ path }) => {
          bytePaths.push(path);
          return undefined;
        },
      },
    );

    expect(changeset.files.map((file) => file.path)).toEqual(["evil.bin", "notes\tfile.txt"]);
    expect(sourcePaths).toEqual(["evil.bin", "notes\tfile.txt"]);
    expect(bytePaths).toEqual(sourcePaths);
  });
});

/**
 * A hunk body line is always exactly one sign char plus its content, so a content line
 * that happens to start with `++` or `--` (e.g. `++i;`, `--flag`) reads `+++…`/`---…`
 * in the patch. File headers never appear inside a hunk, so content lines decide their
 * own index in the per-side line arrays.
 */
const ADDITION_PLUS_PREFIX_PATCH = [
  "diff --git a/add_plus.txt b/add_plus.txt",
  "index 0000000..1111111 100644",
  "--- a/add_plus.txt",
  "+++ b/add_plus.txt",
  "@@ -1,3 +1,4 @@",
  " one",
  "\u001b[1;35m-two\u001b[m",
  "\u001b[32m+++ plus\u001b[m",
  "\u001b[36m+three\u001b[m",
  " four",
  "",
].join("\n");

const DELETION_MINUS_PREFIX_PATCH = [
  "diff --git a/del_minus.txt b/del_minus.txt",
  "index 0000000..2222222 100644",
  "--- a/del_minus.txt",
  "+++ b/del_minus.txt",
  "@@ -1,3 +1,3 @@",
  " one",
  "\u001b[1;35m--- flag\u001b[m",
  "\u001b[36m+two\u001b[m",
  " three",
  "",
].join("\n");

describe("collectLineMoveKinds", () => {
  test("indexes an added content line that starts with ++', not its following lines' move kind", () => {
    const changeset = changesetFromPatch(ADDITION_PLUS_PREFIX_PATCH, "t", "probe", null);
    const file = changeset.files.find((entry) => entry.path === "add_plus.txt")!;

    expect(file.metadata.additionLines).toEqual(["one\n", "++ plus\n", "three\n", "four\n"]);
    expect(file.lineMoveKinds?.additionLines).toEqual([undefined, undefined, "moved", undefined]);
  });

  test("indexes a deleted content line that starts with --', keeping its move kind", () => {
    const changeset = changesetFromPatch(DELETION_MINUS_PREFIX_PATCH, "t", "probe", null);
    const file = changeset.files.find((entry) => entry.path === "del_minus.txt")!;

    expect(file.metadata.deletionLines).toEqual(["one\n", "-- flag\n", "three\n"]);
    expect(file.lineMoveKinds?.deletionLines).toEqual([undefined, "moved", undefined]);
  });
});

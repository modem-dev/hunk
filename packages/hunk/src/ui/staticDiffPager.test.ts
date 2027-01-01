import { describe, expect, test } from "bun:test";
import stringWidth from "string-width";
import { renderStaticDiffPager } from "./staticDiffPager";

function stripAnsi(text: string) {
  return text.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, "");
}

/** Remove Hunk's intentional color and line-fill codes while leaving unsafe controls visible. */
function stripIntentionalAnsi(text: string) {
  return text.replace(/\x1b(?:\[[0-9;]*m|\[K)/g, "");
}

const OSC52_CLIPBOARD = "\x1b]52;c;SGVsbG8=\x07";
const CSI_CLEAR_SCREEN = "\x1b[2J";
const DCS_PAYLOAD = "\x1bPqpayload\x1b\\";
const APC_PAYLOAD = "\x1b_payload\x1b\\";
const PM_PAYLOAD = "\x1b^payload\x1b\\";
const SOS_PAYLOAD = "\x1bXpayload\x1b\\";

function expectNoUnsafeTerminalControls(text: string) {
  expect(text).not.toContain(OSC52_CLIPBOARD);
  expect(text).not.toContain(CSI_CLEAR_SCREEN);
  expect(text).not.toContain(DCS_PAYLOAD);
  expect(text).not.toContain(APC_PAYLOAD);
  expect(text).not.toContain(PM_PAYLOAD);
  expect(text).not.toContain(SOS_PAYLOAD);
  expect(text).not.toContain("\x07");
  expect(text).not.toContain("\r");
  expect(text).not.toContain("\b");
  expect(text).not.toContain("\x1b");
}

describe("static diff pager", () => {
  test("renders diff-like stdin as non-interactive ANSI output", async () => {
    const patchText =
      "diff --git a/a.ts b/a.ts\n--- a/a.ts\n+++ b/a.ts\n@@ -1 +1 @@\n-const value = 1;\n+const value = 2;\n";

    const output = await renderStaticDiffPager(patchText);

    const plain = stripAnsi(output);

    expect(plain).toContain("a.ts modified +1 -1");
    expect(plain).toContain("▌@@ -1 +1 @@\n");
    expect(plain).toContain("▌1   -  const value = 1;");
    expect(plain).toContain("▌  1 +  const value = 2;");
    expect(output).toContain("\x1b[38;2;");
    expect(output).not.toContain("\x1b[?1049h");
  });

  test("renders Git combined conflict diffs instead of reporting an empty review", async () => {
    const patchText = [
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

    const plain = stripAnsi(await renderStaticDiffPager(patchText));

    expect(plain).toContain("notes.txt modified +4 -0");
    expect(plain).toContain("<<<<<<< HEAD");
    expect(plain).toContain("upstream");
    expect(plain).toContain("feature");
    expect(plain).not.toContain("No files match the current filter.");
  });

  test("renders partially resolved combined conflicts without parent-only deletions", async () => {
    const patchText = [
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

    const plain = stripAnsi(await renderStaticDiffPager(patchText));

    expect(plain).toContain("notes.txt modified +1 -1");
    expect(plain).toContain("resolved");
    expect(plain).not.toContain("topic");
    expect(plain).not.toContain("No files match the current filter.");
  });

  test("renders binary combined conflicts as binary file metadata", async () => {
    const patchText = [
      "diff --cc data.bin",
      "index ff69e82,fdd5296..0000000",
      "Binary files differ",
      "",
    ].join("\n");

    const plain = stripAnsi(await renderStaticDiffPager(patchText));

    expect(plain).toContain("data.bin modified +0 -0");
    expect(plain).toContain("No textual changes.");
    expect(plain).not.toContain("No files match the current filter.");
  });

  test.each(["a/data.bin", "b/data.bin"])(
    "renders the exact combined binary path %s",
    async (path) => {
      const plain = stripAnsi(
        await renderStaticDiffPager(
          `diff --cc ${path}\nindex 1111111,2222222..0000000\nBinary files differ\n`,
        ),
      );
      expect(plain).toContain(`${path} modified +0 -0`);
    },
  );

  test.each([
    ["a/notes.txt", "a/notes.txt"],
    ["i/a/notes.txt", "w/a/notes.txt"],
  ])("renders combined path prefixes %s / %s", async (oldPath, newPath) => {
    const plain = stripAnsi(
      await renderStaticDiffPager(
        [
          "diff --cc a/notes.txt",
          `--- ${oldPath}`,
          `+++ ${newPath}`,
          "@@@ -1 -1 +1 @@@",
          "--old",
          "++new",
          "",
        ].join("\n"),
      ),
    );
    expect(plain).toContain("a/notes.txt modified +1 -1");
    expect(plain).toContain("new");
  });

  test("honors configured hidden line numbers and hunk headers", async () => {
    const patchText =
      "diff --git a/a.ts b/a.ts\n--- a/a.ts\n+++ b/a.ts\n@@ -1 +1 @@\n-const value = 1;\n+const value = 2;\n";

    const plain = stripAnsi(
      await renderStaticDiffPager(patchText, { lineNumbers: false, hunkHeaders: false }),
    );

    expect(plain).not.toContain("@@ -1 +1 @@");
    expect(plain).toContain("▌- const value = 1;");
    expect(plain).toContain("▌+ const value = 2;");
  });

  test("honors configured tab stops", async () => {
    const patchText =
      "diff --git a/a.txt b/a.txt\n--- a/a.txt\n+++ b/a.txt\n@@ -1 +1 @@\n-a\tb\n+a\tc\n";

    const width4 = stripAnsi(await renderStaticDiffPager(patchText, { tabWidth: 4 }));
    const width8 = stripAnsi(await renderStaticDiffPager(patchText, { tabWidth: 8 }));

    expect(width4).toContain("a   c");
    expect(width8).toContain("a       c");
  });

  test("honors explicit split mode in static pager output", async () => {
    const patchText =
      "diff --git a/a.ts b/a.ts\n--- a/a.ts\n+++ b/a.ts\n@@ -1 +1 @@\n-const value = 1;\n+const value = 2;\n";

    const plain = stripAnsi(
      await renderStaticDiffPager(
        patchText,
        { mode: "split" },
        { terminalColumns: 80, stderr: { write: () => true } },
      ),
    );
    const changedLine = plain.split("\n").find((line) => line.includes("const value"));

    expect(changedLine).toBeDefined();
    expect(changedLine).toContain("▌1 - const value = 1;");
    expect(changedLine).toContain("▌1 + const value = 2;");
    expect(plain).not.toContain("▌  1 +  const value = 2;");
  });

  test("clips split rows at a wide glyph instead of drawing the next highlighted span", async () => {
    const wide = "漢".repeat(60);
    const patchText = `diff --git a/a.txt b/a.txt\n--- a/a.txt\n+++ b/a.txt\n@@ -1,2 +1,2 @@\n-old ${wide}|a\n-old 👍🏻|\n+new ${wide}|b\n+new 👍🏽|\n`;

    const plain = stripAnsi(
      await renderStaticDiffPager(
        patchText,
        { mode: "split" },
        { terminalColumns: 81, stderr: { write: () => true } },
      ),
    );
    const lines = plain.split("\n");
    const clipped = lines.find((line) => line.includes("漢"))!;
    const emoji = lines.find((line) => line.includes("👍🏻"))!;

    expect(clipped).not.toMatch(/漢[|ab]/);
    expect(stringWidth(clipped)).toBe(81);
    expect(stringWidth(emoji)).toBe(81);
  });

  test("preserves redirected split lines without padding every row to the longest line", async () => {
    const shortLines = Array.from({ length: 100 }, (_, index) => `line ${index}`);
    const oldLines = [`${"x".repeat(1_000)}OLDTAIL`, ...shortLines];
    const newLines = [`${"x".repeat(1_000)}NEWTAIL`, ...shortLines];
    const patchText = [
      "diff --git a/a.txt b/a.txt",
      "--- a/a.txt",
      "+++ b/a.txt",
      "@@ -1,101 +1,101 @@",
      ...oldLines.map((line) => `-${line}`),
      ...newLines.map((line) => `+${line}`),
      "",
    ].join("\n");

    const output = await renderStaticDiffPager(
      patchText,
      { mode: "split" },
      { color: false, preserveFullLines: true, stderr: { write: () => true } },
    );

    expect(output).toContain("OLDTAIL");
    expect(output).toContain("NEWTAIL");
    expect(output.length).toBeLessThan(50_000);
  });

  test("keeps auto mode unified in static pager output", async () => {
    const patchText =
      "diff --git a/a.ts b/a.ts\n--- a/a.ts\n+++ b/a.ts\n@@ -1 +1 @@\n-const value = 1;\n+const value = 2;\n";

    const plain = stripAnsi(
      await renderStaticDiffPager(
        patchText,
        { mode: "auto" },
        { terminalColumns: 200, stderr: { write: () => true } },
      ),
    );

    expect(plain).toContain("▌1   -  const value = 1;");
    expect(plain).toContain("▌  1 +  const value = 2;");
  });

  test("extends unified row backgrounds to the host panel edge", async () => {
    const patchText =
      "diff --git a/a.ts b/a.ts\n--- a/a.ts\n+++ b/a.ts\n@@ -1 +1 @@\n-short\n+also short\n";

    const output = await renderStaticDiffPager(patchText);
    const changedLines = output.split("\n").filter((line) => stripAnsi(line).includes("short"));
    const backgroundFill = /\x1b\[48;2;\d+;\d+;\d+m\x1b\[K\x1b\[0m$/;

    expect(changedLines).toHaveLength(2);
    expect(changedLines.every((line) => backgroundFill.test(line))).toBe(true);
  });

  test("uses configured custom themes in static pager output", async () => {
    const patchText =
      "diff --git a/a.ts b/a.ts\n--- a/a.ts\n+++ b/a.ts\n@@ -1 +1 @@\n-const value = 1;\n+const value = 2;\n";

    const output = await renderStaticDiffPager(
      patchText,
      { theme: "custom" },
      { customThemes: [{ id: "custom", base: "github-dark-default", text: "#123456" }] },
    );

    expect(stripAnsi(output)).toContain("a.ts modified +1 -1");
    expect(output).toContain("\x1b[38;2;18;52;86m");
  });

  test("paints modified theme colors on split replacements only", async () => {
    const patchText = [
      "diff --git a/a.txt b/a.txt",
      "--- a/a.txt",
      "+++ b/a.txt",
      "@@ -1 +1,2 @@",
      "-value one",
      "+value two",
      "+extra line",
      "",
    ].join("\n");
    const customTheme = { id: "custom", base: "github-dark-default" };
    const modified = "\x1b[48;2;37;50;62m";
    /** Render the patch with one custom theme and return its colored rows. */
    const renderRows = async (mode: "split" | "unified", theme: typeof customTheme) =>
      (
        await renderStaticDiffPager(
          patchText,
          { mode, theme: "custom" },
          { customThemes: [theme], terminalColumns: 80, stderr: { write: () => true } },
        )
      ).split("\n");

    const styled = { ...customTheme, modifiedBg: "#25323e" };
    const splitRows = await renderRows("split", styled);
    const replacedRow = splitRows.find((line) => stripAnsi(line).includes("value"));
    const extraRow = splitRows.find((line) => stripAnsi(line).includes("extra line"));

    expect(replacedRow?.split(modified).length).toBeGreaterThan(4);
    expect(extraRow).toBeDefined();
    expect(extraRow).not.toContain(modified);
    expect(await renderRows("unified", styled)).toEqual(await renderRows("unified", customTheme));
  });

  test("translates deprecated semantic comment colors in static pager output", async () => {
    const patchText =
      "diff --git a/a.ts b/a.ts\n--- a/a.ts\n+++ b/a.ts\n@@ -1 +1,2 @@\n+// visible comment\n const value = 1;\n";

    const output = await renderStaticDiffPager(
      patchText,
      { theme: "custom" },
      {
        customThemes: [
          {
            id: "custom",
            base: "nord",
            syntax: { comment: "#ff00ff" },
          },
        ],
      },
    );

    expect(stripAnsi(output)).toContain("// visible comment");
    expect(output).toContain("\x1b[38;2;255;0;255m");
  });

  test("applies raw Shiki comment scopes in static pager output", async () => {
    const patchText =
      "diff --git a/a.ts b/a.ts\n--- a/a.ts\n+++ b/a.ts\n@@ -1 +1,2 @@\n+// visible comment\n const value = 1;\n";

    const output = await renderStaticDiffPager(
      patchText,
      { theme: "custom" },
      {
        customThemes: [
          {
            id: "custom",
            base: "nord",
            syntaxScopes: {
              comment: "#ff00ff",
              "punctuation.definition.comment": "#ff00ff",
            },
          },
        ],
      },
    );

    expect(stripAnsi(output)).toContain("// visible comment");
    expect(output).toContain("\x1b[38;2;255;0;255m");
  });

  test("keeps only added/removed backgrounds when transparent background is requested", async () => {
    const patchText =
      "diff --git a/a.ts b/a.ts\n--- a/a.ts\n+++ b/a.ts\n@@ -1,3 +1,3 @@\n const a = 1;\n-const value = 1;\n+const value = 2;\n const z = 3;\n";

    const output = await renderStaticDiffPager(patchText, { transparentBackground: true });
    const lines = output.split("\n");
    const lineWith = (text: string) => lines.find((line) => stripAnsi(line).includes(text)) ?? "";

    expect(stripAnsi(output)).toContain("a.ts modified +1 -1");
    expect(output).toContain("\x1b[38;2;");
    expect(lineWith("@@ -1,3 +1,3 @@")).not.toContain("\x1b[48;2;");
    expect(lineWith("const a = 1;")).not.toContain("\x1b[48;2;");
    expect(lineWith("const z = 3;")).not.toContain("\x1b[48;2;");
    expect(lineWith("const value = 1;")).toContain("\x1b[48;2;");
    expect(lineWith("const value = 2;")).toContain("\x1b[48;2;");
  });

  test("shows semantic file metadata without raw patch headers", async () => {
    const patchText = [
      "diff --git a/new.txt b/new.txt",
      "new file mode 100644",
      "index 0000000..587be6b",
      "--- /dev/null",
      "+++ b/new.txt",
      "@@ -0,0 +1 @@",
      "+hello",
      "",
    ].join("\n");

    const plain = stripAnsi(await renderStaticDiffPager(patchText));

    expect(plain).toContain("new.txt new file 100644 +1 -0");
    expect(plain).not.toContain("diff --git");
    expect(plain).not.toContain("index 0000000");
  });

  test("falls back to original text with a diagnostic when the patch cannot be parsed", async () => {
    const text = "not a patch\n";
    let warning = "";

    await expect(
      renderStaticDiffPager(
        text,
        {},
        {
          stderr: {
            write: (chunk) => {
              warning += String(chunk);
              return true;
            },
          },
        },
      ),
    ).resolves.toBe(text);
    expect(warning).toContain("hunk: static pager render failed");
    expect(warning).toContain("falling back to raw diff");
  });

  test("does not pass terminal control sequences through malformed pager fallback", async () => {
    const text = [
      "diff --git incomplete",
      `clipboard ${OSC52_CLIPBOARD}`,
      `clear-screen ${CSI_CLEAR_SCREEN}`,
      `device-control ${DCS_PAYLOAD}`,
      "bell \x07",
      "carriage\rspoof",
      "backspace\bspoof",
      "bare-escape \x1b",
      "",
    ].join("\n");

    const output = stripIntentionalAnsi(
      await renderStaticDiffPager(text, {}, { stderr: { write: () => true } }),
    );

    expectNoUnsafeTerminalControls(output);
  });

  test("does not pass terminal controls through malformed file placeholders", async () => {
    const payload = `${OSC52_CLIPBOARD}${CSI_CLEAR_SCREEN}${DCS_PAYLOAD}${APC_PAYLOAD}${PM_PAYLOAD}${SOS_PAYLOAD}\x07\rspoof\bhidden\x1b`;
    const patchText = [
      `diff --git a/evil${payload}.ts b/evil${payload}.ts`,
      `--- a/evil${payload}.ts`,
      `+++ b/evil${payload}.ts`,
      `@@ -1 +1 @@ ${payload}`,
      "-const value = 1;",
      "+const value = 2;",
      "",
    ].join("\n");

    const output = stripIntentionalAnsi(await renderStaticDiffPager(patchText));

    expect(output).toContain("evil");
    expect(output).toContain("No textual changes.");
    expectNoUnsafeTerminalControls(output);
  });

  test("does not pass terminal controls through parsed file paths or hunk headers", async () => {
    // Keep the header parseable so this checks rendered hunks, not a skipped-file placeholder.
    const payload = `${OSC52_CLIPBOARD}${CSI_CLEAR_SCREEN}${DCS_PAYLOAD}${APC_PAYLOAD}${PM_PAYLOAD}${SOS_PAYLOAD}`;
    const patchText = [
      `diff --git a/evil${payload}.ts b/evil${payload}.ts`,
      `--- a/evil${payload}.ts`,
      `+++ b/evil${payload}.ts`,
      `@@ -1 +1 @@ ${payload}`,
      "-const value = 1;",
      "+const value = 2;",
      "",
    ].join("\n");

    const output = stripIntentionalAnsi(await renderStaticDiffPager(patchText));

    expect(output).toContain("evil");
    expect(output).toContain("@@ -1 +1 @@");
    expectNoUnsafeTerminalControls(output);
  });

  test("does not pass terminal control sequences through parsed diff content", async () => {
    const patchText = [
      "diff --git a/a.ts b/a.ts",
      "--- a/a.ts",
      "+++ b/a.ts",
      "@@ -1 +1 @@",
      `-safe${OSC52_CLIPBOARD}${CSI_CLEAR_SCREEN}${DCS_PAYLOAD}\x07\rspoof\bhidden\x1b`,
      "+const value = 2;",
      "",
    ].join("\n");

    const output = stripIntentionalAnsi(await renderStaticDiffPager(patchText));

    expectNoUnsafeTerminalControls(output);
  });
});

describe("static diff pager diff line metadata", () => {
  const HANDSHAKE = "\x1b]1717;1\x1b\\";
  // Two deletions replaced by one line, then an addition: §5.3's shared new-line case.
  const patchText = [
    "diff --git a/a.txt b/a.txt",
    "--- a/a.txt",
    "+++ b/a.txt",
    "@@ -1,5 +1,5 @@",
    " one",
    "-two",
    "-three",
    "+TWO",
    " four",
    " five",
    "+six",
    "",
  ].join("\n");
  const deps = { terminalColumns: 80, stderr: { write: () => true }, diffLineMetadata: true };

  /** Lists each row's OSC 1717 records in order, so tests read like the spec's examples. */
  function testRowRecords(output: string) {
    return output
      .split("\n")
      .map((row) => [...row.matchAll(/\x1b\]1717;([^\x1b]*)\x1b\\/g)].map((match) => match[1]));
  }

  test("tags unified rows with file, hunk, and patch-space line records", async () => {
    const output = await renderStaticDiffPager(patchText, {}, deps);

    expect(output.startsWith(`${HANDSHAKE}\x1b]1717;1;f;;;a.txt\x1b\\`)).toBe(true);
    expect(testRowRecords(output.slice(HANDSHAKE.length))).toEqual([
      ["1;f;;;a.txt"],
      ["1;h;1;;a.txt"],
      ["1;c;1;;a.txt"],
      ["1;d;2;2;a.txt"],
      ["1;d;2;3;a.txt"],
      ["1;a;2;;a.txt"],
      ["1;c;3;;a.txt"],
      ["1;c;4;;a.txt"],
      ["1;a;5;;a.txt"],
      [],
    ]);
  });

  test("tags each split column and leaves the blank half of an add or delete untagged", async () => {
    const output = await renderStaticDiffPager(patchText, { mode: "split" }, deps);

    expect(testRowRecords(output.slice(HANDSHAKE.length))).toEqual([
      ["1;f;;;a.txt"],
      ["1;h;1;;a.txt"],
      ["1;c;1;;a.txt", "1;c;1;;a.txt"],
      ["1;d;2;2;a.txt", "1;a;2;;a.txt"],
      ["1;d;2;3;a.txt"],
      ["1;c;3;;a.txt", "1;c;3;;a.txt"],
      ["1;c;4;;a.txt", "1;c;4;;a.txt"],
      ["1;a;5;;a.txt"],
      [],
    ]);
  });

  test("puts deleted-file lines at new line 0", async () => {
    const deletedFile =
      "diff --git a/gone.txt b/gone.txt\ndeleted file mode 100644\n--- a/gone.txt\n+++ /dev/null\n@@ -1,2 +0,0 @@\n-a\n-b\n";

    const records = testRowRecords(await renderStaticDiffPager(deletedFile, {}, deps)).flat();

    expect(records).toContain("1;h;0;;gone.txt");
    expect(records).toContain("1;d;0;1;gone.txt");
    expect(records).toContain("1;d;0;2;gone.txt");
  });

  test("still writes the handshake first when rendering falls back to the raw patch", async () => {
    const output = await renderStaticDiffPager("not a diff\n", {}, deps);

    expect(output).toBe(`${HANDSHAKE}not a diff\n`);
  });

  test("emits no metadata unless the host negotiated it", async () => {
    const output = await renderStaticDiffPager(patchText, {}, { stderr: { write: () => true } });

    expect(output).not.toContain("\x1b]1717");
  });
});

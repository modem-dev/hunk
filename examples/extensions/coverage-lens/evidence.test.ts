import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { ExtensionDiffFile } from "hunkdiff/extension";
import { analyzeFile, findingRange, type EvidenceItem } from "./evidence";
import { loadReports, readSettings } from "./reports";
import type { Finding } from "./sarif";
import { describeSummary, stepItem, summarize } from "./summary";

let root: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "hunk-coverage-lens-"));
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

/** Write a file in the test checkout with an explicit modification time in seconds. */
function writeTestFile(path: string, text: string, modifiedAt: number) {
  const target = join(root, path);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, text);
  utimesSync(target, modifiedAt, modifiedAt);
}

/** Describe an untracked file whose every line is added. */
function createTestAddedFile(path: string, lines: string[]) {
  return {
    id: path,
    path,
    changeType: "new",
    patch: `@@ -0,0 +1,${lines.length} @@\n${lines.map((line) => `+${line}\n`).join("")}`,
  } satisfies Partial<ExtensionDiffFile>;
}

/** Load reports with the given config. */
function loadTestReports(config: Record<string, unknown> = {}) {
  return loadReports(root, readSettings(config));
}

const lines = ["one();", "", "  two();", "three();"];
const lcov = "SF:src/a.ts\nDA:1,1\nDA:3,0\nDA:4,0\nend_of_record\n";

describe("matching reports to a review", () => {
  test("marks added lines no test ran and groups neighbours into one stop", async () => {
    writeTestFile("src/a.ts", lines.join("\r\n"), 100);
    writeTestFile("coverage/lcov.info", lcov, 200);

    const evidence = await analyzeFile(
      await loadTestReports(),
      createTestAddedFile("src/a.ts", lines),
    );

    expect(evidence).toMatchObject({ covered: 1, coverable: 3, withheld: [] });
    expect(evidence.items).toMatchObject([{ kind: "untested", line: 3, endLine: 4 }]);
    expect(evidence.marks.map(({ line, range }) => [line, range])).toEqual([
      [3, [2, 8]],
      [4, [0, 8]],
    ]);
  });

  test("withholds a report older than the file", async () => {
    writeTestFile("src/a.ts", lines.join("\n"), 300);
    writeTestFile("coverage/lcov.info", lcov, 200);

    const evidence = await analyzeFile(
      await loadTestReports(),
      createTestAddedFile("src/a.ts", lines),
    );

    expect(evidence.marks).toEqual([]);
    expect(evidence.withheld[0]).toContain("coverage/lcov.info is older");
    const text = describeSummary(summarize([{ path: "src/a.ts", evidence }]), true, false);
    expect(text).toEqual({ facts: "", gaps: "report skipped for 1 file" });
  });

  test("withholds reports when the review shows another version of the file", async () => {
    writeTestFile("src/a.ts", `// shifted\n${lines.join("\n")}`, 100);
    writeTestFile("coverage/lcov.info", lcov, 200);

    const evidence = await analyzeFile(
      await loadTestReports(),
      createTestAddedFile("src/a.ts", lines),
    );

    expect(evidence.marks).toEqual([]);
    expect(evidence.withheld[0]).toContain("different text");
  });

  test("names changed source files the coverage run never loaded, but not tests or prose", async () => {
    writeTestFile("coverage/lcov.info", lcov, 200);
    const reports = await loadTestReports();
    const unmeasured = await Promise.all(
      ["src/new.ts", "src/new.test.ts", "README.md"].map(
        async (path) => (await analyzeFile(reports, createTestAddedFile(path, lines))).unmeasured,
      ),
    );

    expect(unmeasured).toEqual([true, false, false]);
  });

  test("anchors a package's relative paths at the package", async () => {
    writeTestFile("packages/x/src/a.ts", lines.join("\n"), 100);
    writeTestFile("packages/x/coverage/lcov.info", lcov, 200);

    const { lcov: loaded } = await loadTestReports({ lcov: "packages/x/coverage/lcov.info" });
    expect([...loaded[0]!.report.files.keys()]).toEqual(["packages/x/src/a.ts"]);
  });
});

describe("loading reports", () => {
  test("explains malformed, missing, and invalid settings without throwing", async () => {
    writeTestFile("bad.info", "nope", 1);
    const { problems } = await loadTestReports({ lcov: ["bad.info", "gone.info"], sarif: 7 });

    expect(problems).toHaveLength(3);
    expect(problems.join("\n")).toContain('"sarif" must be');
    expect(problems.join("\n")).toContain("not an LCOV report");
    expect(problems.join("\n")).toContain("gone.info does not exist");
  });

  test("stays quiet when no default report exists", async () => {
    expect((await loadTestReports()).problems).toEqual([]);
  });

  test("refuses reports outside the repository", async () => {
    const outside = mkdtempSync(join(tmpdir(), "hunk-coverage-outside-"));
    try {
      writeFileSync(join(outside, "lcov.info"), lcov);
      const { problems, lcov: loaded } = await loadTestReports({
        lcov: join(outside, "lcov.info"),
      });
      expect(loaded).toEqual([]);
      expect(problems[0]).toContain("outside the repository");
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  });

  // Creating symlinks on Windows needs a privilege test machines may lack.
  test.skipIf(process.platform === "win32")(
    "refuses a symlink that leaves the repository",
    async () => {
      const outside = mkdtempSync(join(tmpdir(), "hunk-coverage-outside-"));
      try {
        writeFileSync(join(outside, "lcov.info"), lcov);
        symlinkSync(join(outside, "lcov.info"), join(root, "lcov.info"));
        expect((await loadTestReports()).problems[0]).toContain("outside the repository");
      } finally {
        rmSync(outside, { recursive: true, force: true });
      }
    },
  );
});

test("converts finding columns to UTF-16 offsets and widens empty regions", () => {
  const finding: Finding = {
    tool: "Lint",
    ruleId: "rule",
    level: "warning",
    message: "",
    startLine: 1,
    endLine: 1,
    startColumn: 3,
    endColumn: 4,
    columnUnit: "codePoint",
  };
  const line = { line: 1, text: "😀 x = 1", added: true };

  expect(findingRange(finding, line)).toEqual([3, 4]);
  expect(findingRange({ ...finding, columnUnit: "utf16" }, line)).toEqual([2, 3]);
  expect(findingRange({ ...finding, endColumn: 3 }, line)).toEqual([0, 8]);
  expect(findingRange(finding, { ...line, text: "  " })).toBeNull();
});

test("steps through every stop in review order, including two on one line", () => {
  /** Build one stop. */
  function createTestItem(fileId: string, line: number, text: string): EvidenceItem {
    return { fileId, path: fileId, line, endLine: line, kind: "warning", text };
  }

  const items = [
    createTestItem("b", 2, "b2"),
    createTestItem("a", 5, "first"),
    createTestItem("a", 5, "second"),
  ];
  const files = ["a", "b"].map((id) => ({ id })) as ExtensionDiffFile[];
  /** Select one line of one file. */
  function createTestSelection(file: ExtensionDiffFile, line: number) {
    return { file, files, hunkIndex: 0, currentLine: { side: "new" as const, line } };
  }

  const first = stepItem(items, createTestSelection(files[0]!, 1), 1, null)!;
  const second = stepItem(items, createTestSelection(files[0]!, 5), 1, first)!;
  const third = stepItem(items, createTestSelection(files[0]!, 5), 1, second)!;
  expect([first, second, third].map(({ text }) => text)).toEqual(["first", "second", "b2"]);
  expect(stepItem(items, createTestSelection(files[1]!, 2), 1, third)).toBe(first);
  expect(stepItem(items, createTestSelection(files[0]!, 1), -1, null)).toBe(third);
  expect(stepItem(items, { ...createTestSelection(files[0]!, 1), files: [] }, 1, null)).toBeNull();
});

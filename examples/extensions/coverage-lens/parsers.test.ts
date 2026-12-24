import { describe, expect, test } from "bun:test";
import { newSideLines } from "./addedLines";
import { parseLcov } from "./lcov";
import { resolveReportPath } from "./reportPaths";
import { parseSarif } from "./sarif";

const repository = ["/work/shop"];

/** Resolve paths against a test checkout at `/work/shop`. */
function resolveTestPath(path: string) {
  return resolveReportPath(path, { repository });
}

/** Build a one-run SARIF log around the given results. */
function createTestSarif(results: unknown[], run: Record<string, unknown> = {}) {
  return JSON.stringify({
    version: "2.1.0",
    runs: [{ tool: { driver: { name: "Lint" } }, results, ...run }],
  });
}

/** Build one SARIF result at a location. */
function createTestResult(artifactLocation: unknown, extra: Record<string, unknown> = {}) {
  return {
    ruleId: "rule",
    message: { text: "Problem" },
    locations: [{ physicalLocation: { artifactLocation, region: { startLine: 3 } } }],
    ...extra,
  };
}

describe("report paths", () => {
  test("maps absolute, relative, and Windows spellings to one repository path", () => {
    expect(resolveTestPath("/work/shop/src/a.ts")).toBe("src/a.ts");
    expect(resolveTestPath("./src/../src/a.ts")).toBe("src/a.ts");
    expect(resolveTestPath("src\\a.ts")).toBe("src/a.ts");
    expect(resolveReportPath("c:\\Work\\Shop\\src\\a.ts", { repository: ["C:\\Work\\Shop"] })).toBe(
      "src/a.ts",
    );
    expect(resolveReportPath("src/a.ts", { repository, relativeBase: "packages/x" })).toBe(
      "packages/x/src/a.ts",
    );
  });

  test("refuses paths outside the repository instead of matching their suffix", () => {
    expect(resolveTestPath("/ci/build/src/a.ts")).toBeNull();
    expect(resolveTestPath("/work/shop-two/src/a.ts")).toBeNull();
    expect(resolveTestPath("../other/a.ts")).toBeNull();
  });
});

describe("LCOV", () => {
  test("adds up repeated records for one file", () => {
    const report = parseLcov(
      "TN:one\r\nSF:src/a.ts\r\nDA:1,0\r\nDA:2,0,hash\r\nend_of_record\r\n" +
        "TN:two\nSF:/work/shop/src/a.ts\nDA:1,3\nend_of_record\nSF:/usr/lib/b.py\nDA:1,1\nend_of_record\n",
      resolveTestPath,
    );

    expect([...report.files.get("src/a.ts")!]).toEqual([
      [1, 3],
      [2, 0],
    ]);
    expect(report.unmatchedPaths).toBe(1);
    expect([...report.measuredExtensions]).toEqual([".ts", ".py"]);
  });

  test("rejects malformed and truncated reports", () => {
    expect(() => parseLcov("<html></html>", resolveTestPath)).toThrow("not an LCOV report");
    expect(() => parseLcov("SF:src/a.ts\nDA:1", resolveTestPath)).toThrow("line 2");
    expect(() => parseLcov("SF:src/a.ts\nDA:1,1\n", resolveTestPath)).toThrow("middle of a record");
  });
});

describe("SARIF", () => {
  test("resolves nested base ids, percent escapes, file URIs, and artifact indexes", () => {
    const report = parseSarif(
      createTestSarif(
        [
          createTestResult({ uri: "my%20file.ts", uriBaseId: "SRC" }),
          createTestResult({ uri: "file:///work/shop/src/b.ts" }),
          createTestResult({ uri: "src/c.ts", uriBaseId: "%SRCROOT%" }),
          createTestResult({ index: 0 }),
          createTestResult({ uri: "https://example.com/d.ts" }),
          createTestResult({ uri: "loop.ts", uriBaseId: "LOOP" }),
        ],
        {
          originalUriBaseIds: {
            ROOT: { uri: "file:///work/shop/" },
            SRC: { uri: "src/", uriBaseId: "ROOT" },
            LOOP: { uri: "x/", uriBaseId: "LOOP" },
          },
          artifacts: [{ location: { uri: "src/indexed.ts" } }],
        },
      ),
      resolveTestPath,
    );

    expect([...report.files.keys()].slice(0, 4)).toEqual([
      "src/my file.ts",
      "src/b.ts",
      "src/c.ts",
      "src/indexed.ts",
    ]);
    expect(report.unplaced).toBe(1);
  });

  test("keeps only open problems and takes level and message from the rule", () => {
    const location = { uri: "src/a.ts" };
    const report = parseSarif(
      createTestSarif(
        [
          createTestResult(location, {
            ruleIndex: 0,
            message: { id: "default", arguments: ["eval"] },
          }),
          createTestResult(location, { suppressions: [{ kind: "inSource" }] }),
          createTestResult(location, { baselineState: "absent" }),
          createTestResult(location, { kind: "pass" }),
          createTestResult(location, { level: "none" }),
          createTestResult(location, { suppressions: [{ status: "rejected" }], level: "note" }),
        ],
        {
          tool: {
            driver: {
              name: "Lint",
              rules: [
                {
                  id: "rule",
                  defaultConfiguration: { level: "error" },
                  messageStrings: { default: { text: "Avoid {0}" } },
                },
              ],
            },
          },
        },
      ),
      resolveTestPath,
    );

    expect(report.files.get("src/a.ts")!.map(({ level, message }) => [level, message])).toEqual([
      ["error", "Avoid eval"],
      ["note", "Problem"],
    ]);
  });

  test("rejects other JSON and other SARIF versions", () => {
    expect(() => parseSarif("{", resolveTestPath)).toThrow();
    expect(() => parseSarif("[]", resolveTestPath)).toThrow("not a SARIF log");
    expect(() => parseSarif('{"version":"1.0.0","runs":[]}', resolveTestPath)).toThrow("1.0.0");
  });
});

test("reads new-side lines by hunk counts, so code resembling headers stays code", () => {
  const patch = [
    "--- a/x",
    "+++ b/x",
    "@@ -1,2 +1,3 @@",
    " keep",
    "--- old comment",
    "+++ counter;",
    "+@@ -9 +9 @@",
    "\\ No newline at end of file",
    "@@ -10 +11 @@ fn",
    "-a",
    "+b",
    "",
  ].join("\n");

  expect(newSideLines(patch)).toEqual([
    { line: 1, text: "keep", added: false },
    { line: 2, text: "++ counter;", added: true },
    { line: 3, text: "@@ -9 +9 @@", added: true },
    { line: 11, text: "b", added: true },
  ]);
});

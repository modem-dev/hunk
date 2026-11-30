import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  completeCoverage,
  coverageArea,
  findExecutableLines,
  formatCoverageReport,
  isMeasuredSource,
  listMeasuredSources,
  main,
  meetsMinimum,
  readRecordedCoverage,
} from "./report";

const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

/** Write `files` under a temporary repository root and return the root. */
function createTestRepository(files: Record<string, string>) {
  const root = mkdtempSync(path.join(tmpdir(), "hunk-coverage-"));
  roots.push(root);
  for (const [name, content] of Object.entries(files)) {
    const file = path.join(root, name);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, content);
  }
  return root;
}

const MODULE = `import { join } from "./missing";
import type { Shape } from "./shape";

/** Not code. */
function unused(
  value: string,
): string {
  return join(value);
}

interface Local {
  shape: Shape;
}

export const answer = 42;
`;

describe("measured sources", () => {
  test("counts runtime modules under package sources only", () => {
    expect(isMeasuredSource("packages/hunk/src/ui/App.tsx")).toBe(true);
    expect(isMeasuredSource("packages/term-video/src/plan.mjs")).toBe(true);
    expect(isMeasuredSource("packages/hunk/src/core/install/latestRelease.ts")).toBe(true);
    expect(isMeasuredSource("packages/hunk/src/ui/App.test.tsx")).toBe(false);
    expect(isMeasuredSource("packages/hunk/src/lib/shikiWasmAssets.d.ts")).toBe(false);
    expect(isMeasuredSource("packages/hunk/src/web/page.css")).toBe(false);
    expect(isMeasuredSource("test/helpers/diff-helpers.ts")).toBe(false);
  });

  test("groups Hunk by source directory and other packages whole", () => {
    expect(coverageArea("packages/hunk/src/ui/lib/x.ts")).toBe("packages/hunk/src/ui");
    expect(coverageArea("packages/hunk/src/main.tsx")).toBe("packages/hunk/src");
    expect(coverageArea("packages/hunk-git/src/a/b.ts")).toBe("packages/hunk-git");
  });
});

describe("executable lines", () => {
  test("counts code the module never calls but not types, comments, or closing lines", async () => {
    const root = createTestRepository({ "module.ts": `${MODULE}export { unused };\n` });
    const lines = await findExecutableLines(path.join(root, "module.ts"));
    expect(lines).toContain(5);
    expect(lines).toContain(8);
    expect(lines).toContain(15);
    for (const line of [2, 4, 7, 9, 11, 12, 13]) expect(lines).not.toContain(line);
  });

  test("finds none in a module that only declares types", async () => {
    const root = createTestRepository({ "types.ts": "export interface Shape {\n  a: 1;\n}\n" });
    expect(await findExecutableLines(path.join(root, "types.ts"))).toEqual([]);
  });
});

describe("coverage totals", () => {
  // Intent: the total cannot rise because a module stopped being tested or a build dropped code.
  test("counts unloaded modules and unrecorded lines as uncovered", async () => {
    const root = createTestRepository({
      "packages/a/src/loaded.ts": "export const one = 1;\nexport const two = 2;\n",
      "packages/a/src/unloaded.ts": "export const three = 3;\n",
      "packages/a/src/unloaded.test.ts": "throw new Error('not measured');\n",
      "packages/a/src/types.ts": "export type T = string;\n",
      "coverage/bun/shard-1/lcov.info":
        "SF:packages/a/src/loaded.ts\nDA:1,1\nDA:99,1\nend_of_record\nSF:test/x.ts\nDA:1,1\nend_of_record\n",
      "coverage/lcov.info": "SF:packages/a/src/unloaded.ts\nDA:1,1\nend_of_record\n",
    });

    const { coverage: recorded, reports } = readRecordedCoverage(path.join(root, "coverage"));
    expect(reports.map((name) => name.replaceAll("\\", "/"))).toEqual(["bun/shard-1/lcov.info"]);

    const coverage = await completeCoverage(recorded, listMeasuredSources(root), root);
    expect(coverage).toEqual(
      new Map([
        [
          "packages/a/src/loaded.ts",
          new Map([
            [1, 1],
            [2, 0],
          ]),
        ],
        ["packages/a/src/unloaded.ts", new Map([[1, 0]])],
      ]),
    );

    const { report, total } = formatCoverageReport(coverage, 1);
    expect(total).toEqual({ name: "total", covered: 1, total: 3 });
    expect(report).toContain("33.33%");
    expect(report.match(/loaded\.ts/g)).toHaveLength(1);
  });

  test("compares exact counts with the minimum, not a rounded percentage", () => {
    expect(meetsMinimum({ name: "total", covered: 9, total: 10 }, 90)).toBe(true);
    expect(meetsMinimum({ name: "total", covered: 89_999, total: 100_000 }, 90)).toBe(false);
  });

  test("rejects a minimum that would disable the gate", async () => {
    for (const minimum of ["ninety", "", "-1"]) {
      await expect(main([`--min=${minimum}`])).rejects.toThrow("--min needs");
    }
  });
});

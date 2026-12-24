import { afterEach, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { ExtensionDiffFile } from "hunkdiff/extension";
import { buildRippleRows, ripplesInScope } from "./index";
import { findRipples, parseGrepOutput, readRepositoryFile, type RippleResult } from "./references";
import {
  extractChangedSymbols,
  isSearchableName,
  lineDefinition,
  type SymbolLanguage,
} from "./symbols";

const testDirs: string[] = [];

afterEach(() => {
  for (const dir of testDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** Run Git in a fixture repository, isolated from the developer's own configuration. */
function runTestGit(cwd: string, ...args: string[]): string {
  const result = spawnSync("git", args, {
    cwd,
    encoding: "utf8",
    env: { ...process.env, GIT_CONFIG_GLOBAL: join(cwd, "none"), GIT_CONFIG_NOSYSTEM: "1" },
  });
  if (result.status !== 0) throw new Error(result.stderr);
  return result.stdout;
}

/** Write fixture files, creating their directories. */
function writeTestFiles(dir: string, files: Readonly<Record<string, string>>) {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
}

/** Create a repository with one commit. */
function createTestRepo(files: Readonly<Record<string, string>>): string {
  const dir = mkdtempSync(join(tmpdir(), "hunk-ripple-"));
  testDirs.push(dir);
  runTestGit(dir, "init", "-q");
  runTestGit(dir, "config", "core.autocrlf", "false");
  writeTestFiles(dir, files);
  runTestGit(dir, "add", "-A");
  runTestGit(dir, "-c", "user.name=T", "-c", "user.email=t@example.com", "commit", "-qm", "one");
  return dir;
}

/** Build the public file view for one patch. */
function createTestFile(path: string, patch: string, deleted = false): ExtensionDiffFile {
  return {
    id: `id:${path}`,
    path,
    patch,
    stats: { additions: 0, deletions: 0 },
    metadata: null,
    agent: null,
    changeType: deleted ? "deleted" : "change",
  };
}

/** Read a repository's working-tree diff as public file views. */
function createTestReview(dir: string): ExtensionDiffFile[] {
  return runTestGit(dir, "diff", "--no-ext-diff", "--no-renames")
    .split(/^(?=diff --git )/m)
    .filter(Boolean)
    .map((patch) =>
      createTestFile(
        /^diff --git a\/(.*) b\//.exec(patch)![1]!,
        patch,
        /^deleted file/m.test(patch),
      ),
    );
}

/** Search a repository's current diff. */
function findTestRipples(dir: string, files = createTestReview(dir)): Promise<RippleResult> {
  return findRipples(dir, files, new AbortController().signal);
}

/** Reduce a result to readable `kind name: path:line` rows. */
function summarizeTestResult(result: RippleResult): string[] {
  if (result.status !== "ready") return [`unavailable: ${result.reason}`];
  return result.ripples.map(
    ({ symbol, references }) =>
      `${symbol.kind} ${symbol.name}: ${references.map((use) => `${use.path}:${use.line}`).join(" ")}`,
  );
}

describe("symbol extraction", () => {
  const cases: readonly [SymbolLanguage, string, string | null][] = [
    ["js", "export async function loadTasks(id: string) {", "loadTasks"],
    ["js", "export const TASK_LIMIT = 4;", "TASK_LIMIT"],
    ["js", "export default class TaskBoard extends Base {", "TaskBoard"],
    ["js", "  private async flushQueue(", "flushQueue"],
    ["js", "  readTask(id: string): Task {", "readTask"],
    ["js", "  if (isReady(task)) {", null],
    ["js", "  loadTasks(id);", null],
    ["js", "  const localValue = 1;", null],
    ["python", "    async def load_tasks(self):", "load_tasks"],
    ["python", "TASK_LIMIT = 4", "TASK_LIMIT"],
    ["python", "    def __init__(self):", null],
    ["go", "func (b *Board) LoadTasks(id string) error {", "LoadTasks"],
    ["go", "type taskBoard struct {", "taskBoard"],
    ["rust", "    pub(crate) async fn load_tasks(&self) {", "load_tasks"],
    ["rust", "pub struct TaskBoard {", "TaskBoard"],
    ["rust", "    let load_tasks = 1;", null],
  ];

  test.each(cases)("reads a %s definition from %p", (language, text, name) => {
    expect(lineDefinition(language, text)?.name ?? null).toBe(name);
  });

  test("follows one-word lowercase names only inside their own file", () => {
    expect(isSearchableName("observe", { reach: "repository", isMember: false })).toBe(false);
    expect(isSearchableName("observe", { reach: "file", isMember: false })).toBe(true);
    expect(isSearchableName("loadTasks", { reach: "repository", isMember: true })).toBe(true);
    expect(isSearchableName("Config", { reach: "repository", isMember: false })).toBe(false);
  });

  test("tells removed, moved, reshaped, and edited definitions apart", () => {
    const symbols = extractChangedSymbols([
      createTestFile(
        "a.ts",
        [
          "@@ -1,8 +1,6 @@",
          "-export function dropTask() {}",
          "-export function shiftTask() {}",
          "-export function loadTask(id: string) {",
          "+export function loadTask(id: string, deep: boolean) {",
          "   return id;",
          " }",
          " export function saveTask() {",
          "-  return 1;",
          "+  return 2;",
          " }",
        ].join("\n"),
      ),
      createTestFile("b.ts", "@@ -0,0 +1 @@\n+export function shiftTask() {}"),
    ]);
    expect(symbols.map(({ kind, name }) => `${kind} ${name}`)).toEqual([
      "removed dropTask",
      "moved shiftTask",
      "signature loadTask",
      "body saveTask",
    ]);
  });
});

describe("leftover uses", () => {
  test("ranks a removed name first and names its replacement", async () => {
    const dir = createTestRepo({
      "src/task.ts":
        "export function renderTask() {\n  return 1;\n}\nexport function loadTask(a: number) {\n  return a;\n}\n",
      "src/caller.ts":
        'import { loadTask, renderTask } from "./task";\nloadTask(1);\nrenderTask();\n',
      "docs/guide.md": "Call renderTask. Do not say pre-renderTask or loadTask.\n",
    });
    writeTestFiles(dir, {
      "src/task.ts":
        "export function drawTask() {\n  return 1;\n}\nexport function loadTask(a: string) {\n  return a;\n}\n",
    });

    const result = await findTestRipples(dir);
    expect(summarizeTestResult(result)).toEqual([
      "removed renderTask: src/caller.ts:1 src/caller.ts:3 docs/guide.md:1",
      "signature loadTask: src/caller.ts:1 src/caller.ts:2",
    ]);
    expect(result.status === "ready" && result.ripples[0]!.symbol.replacedBy).toBe("drawTask");
  });

  test("stays quiet when every caller was updated", async () => {
    const dir = createTestRepo({
      "task.ts": "export function renderTask() {}\n",
      "caller.ts": 'import { renderTask } from "./task";\nrenderTask();\n',
    });
    writeTestFiles(dir, {
      "task.ts": "export function drawTask() {}\n",
      "caller.ts": 'import { drawTask } from "./task";\ndrawTask();\n',
    });
    expect(summarizeTestResult(await findTestRipples(dir))).toEqual([]);
  });

  test("ignores files that define the same name and other languages", async () => {
    const dir = createTestRepo({
      "task.ts": "export const renderTask = 1;\n",
      "other.ts": "const renderTask = 2;\nconsole.log(renderTask);\n",
      "script.py": "renderTask()\n",
      "types.ts": 'import { type renderTask, other } from "./task";\n',
    });
    writeTestFiles(dir, { "task.ts": "\n" });
    expect(summarizeTestResult(await findTestRipples(dir))).toEqual([
      "removed renderTask: types.ts:1",
    ]);
  });

  test("keeps unexported names inside their file and skips re-exported moves", async () => {
    const dir = createTestRepo({
      "task.ts": "function hiddenTask() {}\nexport function shiftTask() {}\nhiddenTask();\n",
      "caller.ts": 'import { shiftTask } from "./task";\nshiftTask();\nhiddenTask();\n',
      "next.ts": "export {};\n",
    });
    writeTestFiles(dir, {
      "task.ts": 'export { shiftTask } from "./next";\nhiddenTask();\n',
      "next.ts": "export function shiftTask() {}\n",
    });
    expect(summarizeTestResult(await findTestRipples(dir))).toEqual([
      "removed hiddenTask: task.ts:2",
    ]);
  });

  test("declines a review the working tree does not hold", async () => {
    const dir = createTestRepo({ "task.ts": "export const taskLimit = 1;\n" });
    const file = createTestFile(
      "task.ts",
      "@@ -1 +1 @@\n-export const taskLimit = 1;\n+export const taskCount = 1;",
    );
    expect(summarizeTestResult(await findTestRipples(dir, [file]))[0]).toContain(
      "does not match your working tree (task.ts differs)",
    );
  });

  test("declines outside a Git working tree", async () => {
    const dir = mkdtempSync(join(tmpdir(), "hunk-ripple-"));
    testDirs.push(dir);
    expect(summarizeTestResult(await findTestRipples(dir, []))[0]).toContain(
      "not a Git working tree",
    );
  });

  test("rejects once its search is cancelled", async () => {
    const dir = createTestRepo({ "task.ts": "export const taskLimit = 1;\n" });
    const search = new AbortController();
    search.abort();
    expect(findRipples(dir, [], search.signal)).rejects.toThrow();
  });

  test("never reads outside the repository", () => {
    const dir = createTestRepo({ "inside.ts": "ok\n" });
    const outside = mkdtempSync(join(tmpdir(), "hunk-ripple-"));
    testDirs.push(outside);
    writeTestFiles(outside, { "secret.ts": "secret\n" });

    expect(readRepositoryFile(dir, "inside.ts")).toBe("ok\n");
    expect(readRepositoryFile(dir, join(outside, "secret.ts"))).toBeNull();
    // Creating links needs extra privileges on Windows.
    if (process.platform !== "win32") {
      symlinkSync(join(outside, "secret.ts"), join(dir, "link.ts"));
      symlinkSync(outside, join(dir, "linked"));
      expect(readRepositoryFile(dir, "link.ts")).toBeNull();
      expect(readRepositoryFile(dir, "linked/secret.ts")).toBeNull();
    }
  });

  test("drops a grep record cut off by a limit", () => {
    expect(parseGrepOutput("a.ts\u00003\u0000loadTask()\nb.ts\u000012\u0000load")).toEqual([
      { path: "a.ts", line: 3, text: "loadTask()", isCode: true },
    ]);
  });
});

test("the review scope hides body edits that the hunk scope shows", async () => {
  const dir = createTestRepo({
    "task.ts": "export function loadTask() {\n  return 1;\n}\n",
    "caller.ts": 'import { loadTask } from "./task";\nloadTask();\n',
  });
  writeTestFiles(dir, { "task.ts": "export function loadTask() {\n  return 2;\n}\n" });
  const result = await findTestRipples(dir);
  if (result.status !== "ready") throw new Error(result.reason);

  const selection = { fileId: "id:task.ts", hunkIndex: 0 };
  expect(ripplesInScope(result.ripples, "review", selection)).toEqual([]);
  const rows = buildRippleRows(ripplesInScope(result.ripples, "hunk", selection));
  expect(rows.map((row) => (row.kind === "reference" ? row.focusIndex : row.kind))).toEqual([
    "symbol",
    0,
    1,
  ]);
  expect(ripplesInScope(result.ripples, "hunk", { ...selection, hunkIndex: 1 })).toEqual([]);
});

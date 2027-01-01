import { afterEach, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { changesetFromPatch } from "../../../packages/hunk/src/core/changeset/fromPatch";
import { buildWalkPatch, buildWalkSidecar, mergeRanges, type WalkFile } from "./document";
import { walkPatchName } from "./index";
import { findReviewRoot, loadWalkSources, MAX_FILE_BYTES, MAX_FILES } from "./source";
import { parseTarget, parseTour, parseWalkArguments, type WalkStop } from "./targets";

const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** Build numbered text whose every line names itself. */
function createTestText(lineCount: number): string {
  return Array.from({ length: lineCount }, (_, index) => `line ${index + 1}\n`).join("");
}

/** Build one loaded file with only the fields a test cares about. */
function createTestWalkFile(overrides: Partial<WalkFile> = {}): WalkFile {
  return { path: "src/a.ts", text: createTestText(10), ranges: [], notes: [], ...overrides };
}

/** Parse a generated patch the way built-in `hunk patch` does. */
function parseTestPatch(patch: string) {
  return changesetFromPatch(patch, "walkthrough", "walkthrough", null).files;
}

/** Create a Git worktree with every given file tracked. */
function createTestRepo(files: Record<string, string | Uint8Array>): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "hunk-walk-test-")));
  tempDirs.push(dir);
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(join(dir, path, ".."), { recursive: true });
    writeFileSync(join(dir, path), content);
  }
  for (const args of [
    ["init", "-q"],
    ["add", "."],
  ]) {
    expect(spawnSync("git", args, { cwd: dir }).status).toBe(0);
  }
  return dir;
}

/** Load stops from a test repository. */
async function loadTestStops(dir: string, stops: WalkStop[], cwd = dir) {
  const { signal } = new AbortController();
  const { root, isGit } = await findReviewRoot(cwd, signal);
  return loadWalkSources(stops, { root, isGit, cwd, signal });
}

describe("walk arguments", () => {
  test("splits a trailing range from a path without mistaking a drive letter for one", () => {
    expect(parseTarget("src/a.ts:4-9")).toEqual({ path: "src/a.ts", range: { start: 4, end: 9 } });
    expect(parseTarget("src/a.ts:4-")).toEqual({
      path: "src/a.ts",
      range: { start: 4, end: Infinity },
    });
    expect(parseTarget("C:\\src\\a.ts")).toEqual({ path: "C:\\src\\a.ts" });
  });

  test("refuses reversed, zero, and single-number ranges", () => {
    for (const token of ["a.ts:9-4", "a.ts:0-4", "a.ts:9"]) {
      expect(() => parseTarget(token)).toThrow("Cannot read the line range");
    }
  });

  test("hands everything after -- to the review", () => {
    expect(parseWalkArguments(["b.ts", "a.ts", "--", "--wrap"])).toMatchObject({
      stops: [{ path: "b.ts" }, { path: "a.ts" }],
      reviewArgs: ["--wrap"],
    });
    expect(() => parseWalkArguments(["a.ts", "--wrap"])).toThrow("Unknown option --wrap");
    expect(() => parseWalkArguments([])).toThrow("Name at least one file");
    expect(() => parseWalkArguments(["--tour", "t.json", "a.ts"])).toThrow("not both");
  });

  test("reads an ordered tour and names the stop that is wrong", () => {
    const tour = parseTour(
      JSON.stringify({ title: "Bus", stops: [{ file: "a.ts", lines: "2-3", note: "Here" }] }),
    );
    expect(tour.stops).toEqual([
      { path: "a.ts", range: { start: 2, end: 3 }, note: "Here", detail: undefined },
    ]);
    expect(() => parseTour('{"stops":[{"file":"a.ts"},{}]}')).toThrow('stops[1] needs a "file"');
    expect(() => parseTour('{"stops":[]}')).toThrow("non-empty");
    expect(() => parseTour("{")).toThrow("not valid JSON");
  });

  test("names the review after the tour", () => {
    expect(walkPatchName("How the bus works!")).toBe("walkthrough-how-the-bus-works");
    expect(walkPatchName(undefined)).toBe("walkthrough");
    expect(walkPatchName("../..")).toBe("walkthrough");
  });
});

describe("walk patch", () => {
  test("shows unchanged files in the given order with their real line numbers", () => {
    const files = parseTestPatch(
      buildWalkPatch([
        createTestWalkFile({ path: "src/z.ts", ranges: [{ start: 4, end: 6 }] }),
        createTestWalkFile({ path: "src/a b.ts" }),
      ]),
    );

    expect(files.map((file) => file.path)).toEqual(["src/z.ts", "src/a b.ts"]);
    expect(files.map((file) => file.stats)).toEqual([
      { additions: 0, deletions: 0 },
      { additions: 0, deletions: 0 },
    ]);
    expect(files[0]!.metadata.hunks).toHaveLength(1);
    expect(files[0]!.metadata.hunks[0]).toMatchObject({
      additionStart: 4,
      additionCount: 3,
      deletionStart: 4,
      deletionCount: 3,
    });
  });

  test("keeps source lines that look like patch syntax", () => {
    const text = "diff --git a/x b/x\n--- a/x\n+++ b/x\n@@ -1 +1 @@\n\nlast";
    const files = parseTestPatch(buildWalkPatch([createTestWalkFile({ text })]));

    expect(files).toHaveLength(1);
    expect(files[0]!.metadata.hunks[0]!.additionCount).toBe(6);
  });

  test("joins overlapping and touching ranges, whatever order they were given in", () => {
    expect(
      mergeRanges([
        { start: 20, end: 30 },
        { start: 1, end: 4 },
        { start: 5, end: 8 },
        { start: 25, end: 26 },
      ]),
    ).toEqual([
      { start: 1, end: 8 },
      { start: 20, end: 30 },
    ]);
  });

  test("clamps an open range and refuses one past the end", () => {
    const open = createTestWalkFile({ ranges: [{ start: 8, end: Infinity }] });
    expect(buildWalkPatch([open])).toContain("@@ -8,3 +8,3 @@");

    const past = createTestWalkFile({ ranges: [{ start: 11, end: 12 }] });
    expect(() => buildWalkPatch([past])).toThrow("has 10 lines");
  });

  test("writes a sidecar only when a stop has a note", () => {
    expect(buildWalkSidecar([createTestWalkFile()])).toBeNull();

    const noted = createTestWalkFile({
      notes: [{ range: { start: 2, end: 3 }, summary: "Look", detail: "Why" }, { summary: "Top" }],
    });
    expect(JSON.parse(buildWalkSidecar([noted], "claude")!).files[0].annotations).toEqual([
      { newRange: [2, 3], summary: "Look", rationale: "Why", author: "claude" },
      { newRange: [1, 1], summary: "Top", author: "claude" },
    ]);
  });
});

describe("walk sources", () => {
  test("keeps first-mention order, joins stops in one file, and expands tracked directories", async () => {
    const dir = createTestRepo({ "src/a.ts": "a\nb\n", "src/b.ts": "b\n", "z.ts": "z\n" });
    writeFileSync(join(dir, "src", "untracked.ts"), "no\n");

    const walk = await loadTestStops(dir, [
      { path: "z.ts" },
      { path: "src/b.ts", range: { start: 1, end: 1 } },
      { path: "src" },
    ]);

    expect(walk.files.map((file) => file.path)).toEqual(["z.ts", "src/b.ts", "src/a.ts"]);
    // The directory asked for the whole file, which wins over the earlier range.
    expect(walk.files[1]!.ranges).toEqual([]);
  });

  test("resolves paths from a subdirectory but reports them from the root", async () => {
    const dir = createTestRepo({ "src/a.ts": "a\n" });
    const walk = await loadTestStops(dir, [{ path: "a.ts" }], join(dir, "src"));
    expect(walk.files[0]!.path).toBe("src/a.ts");
  });

  test("accepts a working directory that is spelled differently from the repository root", async () => {
    const dir = createTestRepo({ "src/a.ts": "a\n" });
    const linkParent = mkdtempSync(join(tmpdir(), "hunk-walk-link-"));
    tempDirs.push(linkParent);
    const linked = join(linkParent, "repo");
    const otherLink = join(linkParent, "other");
    symlinkSync(dir, linked, "junction");
    symlinkSync(dir, otherLink, "junction");

    const roots = [linked, otherLink, dir];
    for (const path of ["a.ts", ...roots.map((root) => join(root, "src", "a.ts"))]) {
      const walk = await loadTestStops(dir, [{ path }], join(linked, "src"));
      expect(walk.files[0]!.path).toBe("src/a.ts");
    }
  });

  test("refuses an unreadable named file but skips it inside a directory", async () => {
    const dir = createTestRepo({
      "src/a.ts": "a\n",
      "src/big.ts": "x".repeat(MAX_FILE_BYTES + 1),
      "src/image.png": new Uint8Array([0x89, 0, 1]),
      "src/latin1.ts": new Uint8Array([0x63, 0xe9]),
    });

    await expect(loadTestStops(dir, [{ path: "src/image.png" }])).rejects.toThrow("is binary");
    await expect(loadTestStops(dir, [{ path: "src/big.ts" }])).rejects.toThrow("larger than 1 MB");
    await expect(loadTestStops(dir, [{ path: "src/latin1.ts" }])).rejects.toThrow("not UTF-8");

    const walk = await loadTestStops(dir, [{ path: "src" }]);
    expect(walk.files.map((file) => file.path)).toEqual(["src/a.ts"]);
    expect(walk.skipped).toHaveLength(3);
  });

  test("refuses missing paths and paths outside the repository", async () => {
    const dir = createTestRepo({ "a.ts": "a\n" });
    await expect(loadTestStops(dir, [{ path: "nope.ts" }])).rejects.toThrow("does not exist");
    await expect(loadTestStops(dir, [{ path: join("..", "a.ts") }])).rejects.toThrow("is outside");
  });

  test("stops a directory that holds too many files", async () => {
    const entries = Array.from({ length: MAX_FILES + 1 }, (_, index) => [`src/${index}.ts`, "x\n"]);
    const dir = createTestRepo(Object.fromEntries(entries));
    await expect(loadTestStops(dir, [{ path: "src" }])).rejects.toThrow(`${MAX_FILES} files`);
  });

  // Creating links needs extra privileges on Windows.
  test.skipIf(process.platform === "win32")(
    "refuses links, including a linked parent directory",
    async () => {
      const dir = createTestRepo({ "real/a.ts": "a\n" });
      symlinkSync(join(dir, "real", "a.ts"), join(dir, "link.ts"));
      symlinkSync(join(dir, "real"), join(dir, "linked"));

      await expect(loadTestStops(dir, [{ path: "link.ts" }])).rejects.toThrow("symbolic link");
      await expect(loadTestStops(dir, [{ path: "linked/a.ts" }])).rejects.toThrow("symbolic link");
    },
  );
});

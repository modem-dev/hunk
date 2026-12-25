import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import {
  chmodSync,
  appendFileSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { platform, tmpdir } from "node:os";
import { join } from "node:path";
import { replaceExtensionFileLanguages } from "../documents/fileLanguage";
import { SourceTextTooLargeError } from "./fileSource";
import { getBundledVcsCatalog } from "../../app/vcsCatalog";
import { createGitVcsAdapter } from "@hunk/git";
import { toInternalVcsAdapter } from "../../extensions/runExtension";
import { createVcsCatalog } from "../vcs";
import { loadAppBootstrap as loadCoreAppBootstrap, type LoadAppBootstrapOptions } from "./loaders";
import type { CliInput } from "../run/commandInputs";
import type { VcsAdapter } from "../vcs/types";
import { computeWatchSignature } from "../watch/signature";

const tempDirs: string[] = [];

// This integration-like suite starts many real VCS processes. Hosted Windows runners can spend
// more than Bun's default five seconds on one test while the suite remains bounded overall.
setDefaultTimeout(30_000);

/** Load through the same bundled catalog the app composes in production. */
function loadAppBootstrap(input: CliInput, options: LoadAppBootstrapOptions = {}) {
  return loadCoreAppBootstrap(input, { vcsCatalog: getBundledVcsCatalog(), ...options });
}

// Jujutsu subprocess setup can exceed Bun's default 5s test timeout on Windows CI.
const JjLoaderIntegrationTestTimeoutMs = 20_000;
// Sapling subprocess setup can exceed Bun's default 5s test timeout on slower machines.
const SlLoaderIntegrationTestTimeoutMs = 20_000;

function cleanupTempDirs() {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
}

function createTempDir(prefix: string) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  tempDirs.push(dir);
  return dir;
}

/** Normalize Windows short/long temp path spellings before path equality assertions. */
function normalizeComparablePath(path: string) {
  const resolvedPath = platform() === "win32" ? realpathSync.native(path) : path;
  return resolvedPath.replace(/\\/g, "/");
}

function git(cwd: string, ...cmd: string[]) {
  const proc = Bun.spawnSync(["git", ...cmd], {
    cwd,
    stdout: "pipe",
    stderr: "pipe",
    stdin: "ignore",
  });

  if (proc.exitCode !== 0) {
    const stderr = Buffer.from(proc.stderr).toString("utf8");
    throw new Error(stderr.trim() || `git ${cmd.join(" ")} failed`);
  }

  return Buffer.from(proc.stdout).toString("utf8");
}

function jj(cwd: string, ...cmd: string[]) {
  const proc = Bun.spawnSync(
    [
      "jj",
      "--config",
      "signing.behavior=drop",
      "--config",
      'user.name="Test User"',
      "--config",
      "user.email=test@example.com",
      ...cmd,
    ],
    {
      cwd,
      stdout: "pipe",
      stderr: "pipe",
      stdin: "ignore",
    },
  );

  if (proc.exitCode !== 0) {
    const stderr = Buffer.from(proc.stderr).toString("utf8");
    throw new Error(stderr.trim() || `jj ${cmd.join(" ")} failed`);
  }

  return Buffer.from(proc.stdout).toString("utf8");
}

function sl(cwd: string, ...cmd: string[]) {
  const proc = Bun.spawnSync(["sl", "--noninteractive", "--color", "never", ...cmd], {
    cwd,
    stdout: "pipe",
    stderr: "pipe",
    stdin: "ignore",
  });

  if (proc.exitCode !== 0) {
    const stderr = Buffer.from(proc.stderr).toString("utf8");
    throw new Error(stderr.trim() || `sl ${cmd.join(" ")} failed`);
  }

  return Buffer.from(proc.stdout).toString("utf8");
}

/** Create a Git fixture without paying for separate config subprocesses. */
function createTempRepo(prefix: string) {
  const dir = createTempDir(prefix);

  git(dir, "init", "--initial-branch", "master");
  appendFileSync(
    join(dir, ".git", "config"),
    "\n[user]\n\tname = Test User\n\temail = test@example.com\n[commit]\n\tgpgsign = false\n",
  );

  return dir;
}

function createTempJjRepo(prefix: string) {
  const dir = createTempDir(prefix);

  jj(tmpdir(), "git", "init", "--colocate", dir);

  return dir;
}

function createTempSlRepo(prefix: string) {
  const dir = createTempDir(prefix);

  sl(dir, "init", "--git");
  sl(dir, "config", "--local", "ui.username", "Test User <test@example.com>");

  return dir;
}

// Keep jj-backed loader coverage opt-in on machines that have the external CLI installed.
const jjTest = Bun.which("jj") ? test : test.skip;
// Keep sl-backed loader coverage opt-in on machines that have the external CLI installed.
const slTest = Bun.which("sl") ? test : test.skip;

async function runWithHome<T>(home: string, task: () => Promise<T>) {
  const previousHome = process.env.HOME;
  process.env.HOME = home;

  try {
    return await task();
  } finally {
    if (previousHome === undefined) {
      delete process.env.HOME;
    } else {
      process.env.HOME = previousHome;
    }
  }
}

async function loadFromCwd(cwd: string, input: CliInput) {
  const previousCwd = process.cwd();
  process.chdir(cwd);

  try {
    return await loadAppBootstrap(input);
  } finally {
    process.chdir(previousCwd);
  }
}

async function loadFromRepo(dir: string, input: CliInput) {
  return loadFromCwd(dir, input);
}

async function runFromProcessCwd<T>(cwd: string, task: () => Promise<T>) {
  const previousCwd = process.cwd();
  process.chdir(cwd);

  try {
    return await task();
  } finally {
    process.chdir(previousCwd);
  }
}

afterEach(() => {
  cleanupTempDirs();
  replaceExtensionFileLanguages([]);
});

describe("loadAppBootstrap", () => {
  test("refuses an already-cancelled embedded review load", async () => {
    const abort = new AbortController();
    abort.abort();
    await expect(
      loadAppBootstrap({ kind: "show", ref: "opaque", options: {} }, { signal: abort.signal }),
    ).rejects.toThrow();
  });

  test("synthesizes untracked file diffs an adapter reported by path", async () => {
    const dir = createTempDir("hunk-adapter-untracked-");
    writeFileSync(join(dir, "note.txt"), "hello\n");

    // The published contract lets an adapter list untracked paths instead of
    // fabricating patch text, so this exercises the host half of that deal.
    const adapter: VcsAdapter = {
      id: "demo",
      name: "Demo VCS",
      detect: () => null,
      operations: {
        "working-tree-diff": {
          load: async () => ({
            repoRoot: dir,
            sourceLabel: dir,
            title: "demo working copy",
            patchText: "",
            untrackedPaths: ["note.txt"],
          }),
        },
      },
    };

    const bootstrap = await loadAppBootstrap(
      { kind: "vcs", staged: false, options: { vcs: "demo" } },
      { cwd: dir, vcsCatalog: createVcsCatalog([adapter], "demo", []) },
    );

    expect(bootstrap.changeset.files.map((file) => file.path)).toEqual(["note.txt"]);
    expect(bootstrap.changeset.files[0]?.isUntracked).toBe(true);
    expect(bootstrap.changeset.files[0]?.patch).toContain("+hello");
    // Watch planning has to resolve the same extension adapter the load used.
    expect(bootstrap.reloadContext.vcsCatalog?.adapters).toEqual([adapter]);
  });

  test("keeps the rest of a review when one untracked file cannot be read", async () => {
    const dir = createTempDir("hunk-unreadable-untracked-");
    writeFileSync(join(dir, "note.txt"), "hello\n");

    // A path deleted after the listing fails the same read as one another user owns.
    const adapter: VcsAdapter = {
      id: "demo",
      name: "Demo VCS",
      detect: () => null,
      operations: {
        "working-tree-diff": {
          load: async () => ({
            repoRoot: dir,
            sourceLabel: dir,
            title: "demo working copy",
            patchText: "",
            untrackedPaths: ["gone.txt", "note.txt"],
          }),
        },
      },
    };

    const bootstrap = await loadAppBootstrap(
      { kind: "vcs", staged: false, options: { vcs: "demo" } },
      { cwd: dir, vcsCatalog: createVcsCatalog([adapter], "demo", []) },
    );

    expect(bootstrap.changeset.files.map((file) => file.path)).toEqual(["gone.txt", "note.txt"]);
    expect(bootstrap.changeset.files[0]?.metadata.hunks).toHaveLength(0);
    expect(bootstrap.changeset.files[1]?.patch).toContain("+hello");
  });

  test("carries provider review metadata into direct CLI review bootstraps", async () => {
    const dir = createTempDir("hunk-adapter-review-info-");
    const adapter: VcsAdapter = {
      id: "demo",
      name: "Demo VCS",
      detect: () => null,
      operations: {
        "revision-show": {
          load: async () => ({
            repoRoot: dir,
            sourceLabel: dir,
            title: "demo show",
            patchText: "",
            review: {
              kind: "commit",
              provider: "Demo VCS",
              title: "Direct commit",
              revision: "abc123",
              displayRevision: "abc123",
            },
          }),
        },
      },
    };

    const bootstrap = await loadAppBootstrap(
      { kind: "show", ref: "tip", options: { vcs: "demo" } },
      { cwd: dir, vcsCatalog: createVcsCatalog([adapter], "demo", []) },
    );

    expect(bootstrap.review).toEqual({
      kind: "commit",
      provider: "Demo VCS",
      title: "Direct commit",
      revision: "abc123",
      displayRevision: "abc123",
    });
    expect(bootstrap.reviewSource).toBe("provider");
  });

  test("captures a watched signature before content loading", async () => {
    const dir = createTempDir("hunk-watch-bootstrap-");
    const left = join(dir, "before.ts");
    const right = join(dir, "after.ts");
    writeFileSync(left, "export const value = 1;\n");
    writeFileSync(right, "export const value = 2;\n");

    const originalBunFile = Bun.file;
    Bun.file = ((path: string | URL | number, options?: BlobPropertyBag) => {
      const file =
        typeof path === "number" ? originalBunFile(path, options) : originalBunFile(path, options);
      if (String(path) === right) {
        file.arrayBuffer = async () => {
          // Change the byte size as well as content: filesystems can retain an identical mtime here.
          writeFileSync(right, "export const value = 300;\n");
          return new TextEncoder().encode("export const value = 300;\n").buffer;
        };
      }
      return file;
    }) as typeof Bun.file;

    try {
      const bootstrap = await loadAppBootstrap(
        { kind: "diff", left: "before.ts", right: "after.ts", options: { watch: true } },
        { cwd: dir },
      );

      expect(bootstrap.reloadContext.cwd).toBe(dir);
      expect(bootstrap.reloadContext.initialWatchSignature).toBeDefined();
      expect(await computeWatchSignature(bootstrap.input, bootstrap.reloadContext)).not.toBe(
        bootstrap.reloadContext.initialWatchSignature,
      );
    } finally {
      Bun.file = originalBunFile;
    }
  });

  test("awaits the initial provider signature before loading content", async () => {
    const order: string[] = [];
    const abort = new AbortController();
    const adapter: VcsAdapter = {
      id: "demo",
      name: "Demo",
      detect: () => null,
      operations: {
        "working-tree-diff": {
          async watchSignature(_input, { signal }) {
            expect(signal).toBe(abort.signal);
            await Promise.resolve();
            order.push("signature");
            return "before-load";
          },
          async load() {
            order.push("load");
            return { repoRoot: process.cwd(), sourceLabel: "demo", title: "demo", patchText: "" };
          },
        },
      },
    };
    const bootstrap = await loadAppBootstrap(
      { kind: "vcs", staged: false, options: { watch: true, vcs: "demo" } },
      { vcsCatalog: createVcsCatalog([adapter], "demo", []), signal: abort.signal },
    );
    expect(order).toEqual(["signature", "load"]);
    expect(bootstrap.reloadContext.initialWatchSignature).toBe("vcs\n---\nbefore-load");
  });

  test("does not fail a valid initial load when best-effort watch signing fails", async () => {
    const bootstrap = await loadAppBootstrap({
      kind: "patch",
      file: "-",
      text: "diff --git a/a.ts b/a.ts\n--- a/a.ts\n+++ b/a.ts\n@@ -1 +1 @@\n-one\n+two\n",
      options: { watch: true },
    });

    expect(bootstrap.changeset.files).toHaveLength(1);
    expect(bootstrap.reloadContext.initialWatchSignature).toBeUndefined();
  });

  test("shows file-pair changes that UTF-8 decoding would hide", async () => {
    const dir = createTempDir("hunk-diff-encoding-");
    const mark = [0xef, 0xbb, 0xbf];
    const ascii = [...Buffer.from("same\n")];
    const compare = async (left: number[], right: number[]) => {
      writeFileSync(join(dir, "left.txt"), Uint8Array.from(left));
      writeFileSync(join(dir, "right.txt"), Uint8Array.from(right));
      const { changeset } = await loadAppBootstrap(
        { kind: "diff", left: "left.txt", right: "right.txt", options: {} },
        { cwd: dir },
      );
      return changeset.files[0]!;
    };

    // Latin-1 é and è are different bytes that are both invalid UTF-8.
    const latin1 = await compare([...ascii, 0xe9, 0x0a], [...ascii, 0xe8, 0x0a]);
    expect(latin1.stats).toEqual({ additions: 1, deletions: 1 });
    expect(latin1.metadata.additionLines).toEqual(["same\n", "\ufffd\n"]);

    const addedMark = await compare(ascii, [...mark, ...ascii]);
    expect(addedMark.stats).toEqual({ additions: 1, deletions: 1 });

    const sharedMark = await compare([...mark, ...ascii], [...mark, ...ascii, 0x78, 0x0a]);
    expect(sharedMark.stats).toEqual({ additions: 1, deletions: 0 });
    expect(sharedMark.metadata.additionLines).toEqual(["same\n", "x\n"]);

    // A shared mark stays out of the byte comparison too, so inserting a first line is one change.
    const invalid = [0xe9, 0x0a];
    const insertedFirst = await compare(
      [...mark, ...ascii, ...invalid],
      [...mark, 0x78, 0x0a, ...ascii, ...invalid],
    );
    expect(insertedFirst.stats).toEqual({ additions: 1, deletions: 0 });
  });

  test("loads file-pair diffs and agent context", async () => {
    const dir = mkdtempSync(join(tmpdir(), "hunk-diff-"));
    tempDirs.push(dir);

    const left = join(dir, "before.ts");
    const right = join(dir, "after.ts");
    const agent = join(dir, "agent.json");

    writeFileSync(left, "export const answer = 41;\n");
    writeFileSync(right, "export const answer = 42;\nexport const bonus = true;\n");
    writeFileSync(
      agent,
      JSON.stringify({
        version: 1,
        summary: "Agent added the bonus export.",
        files: [
          {
            path: "after.ts",
            annotations: [{ newRange: [2, 2], summary: "Introduces the bonus flag." }],
          },
        ],
      }),
    );

    const bootstrap = await loadAppBootstrap({
      kind: "diff",
      left,
      right,
      options: {
        mode: "auto",
        agentContext: agent,
      },
    });

    expect(bootstrap.changeset.files).toHaveLength(1);
    expect(bootstrap.changeset.agentSummary).toBe("Agent added the bonus export.");
    expect(bootstrap.changeset.files[0]?.stats.additions).toBeGreaterThan(0);
    expect(bootstrap.changeset.files[0]?.agent?.annotations).toHaveLength(1);
  });

  test("loads git changes and relative agent context from an explicit cwd override", async () => {
    const dir = createTempRepo("hunk-git-cwd-");
    const nested = join(dir, "nested");
    writeFileSync(join(dir, "example.ts"), "export const value = 1;\n");
    git(dir, "add", "example.ts");
    git(dir, "commit", "-m", "initial");

    writeFileSync(join(dir, "example.ts"), "export const value = 2;\n");
    mkdirSync(nested, { recursive: true });
    writeFileSync(
      join(nested, "agent.json"),
      JSON.stringify({
        files: [
          {
            path: "example.ts",
            annotations: [{ newRange: [1, 1], summary: "updated" }],
          },
        ],
      }),
    );

    const bootstrap = await runFromProcessCwd(dir, () =>
      loadAppBootstrap(
        {
          kind: "vcs",
          staged: false,
          options: {
            mode: "auto",
            agentContext: "agent.json",
            watch: true,
          },
        },
        { cwd: nested },
      ),
    );

    expect(normalizeComparablePath(bootstrap.changeset.sourceLabel)).toBe(
      normalizeComparablePath(dir),
    );
    expect(normalizeComparablePath(bootstrap.reloadContext.cwd)).toBe(
      normalizeComparablePath(nested),
    );
    expect(normalizeComparablePath(bootstrap.reloadContext.repoRoot!)).toBe(
      normalizeComparablePath(dir),
    );
    expect(bootstrap.changeset.files[0]?.path).toBe("example.ts");
    expect(bootstrap.changeset.files[0]?.agent?.annotations).toHaveLength(1);
    expect(await computeWatchSignature(bootstrap.input, bootstrap.reloadContext)).toBe(
      bootstrap.reloadContext.initialWatchSignature!,
    );
  });

  test.each([
    "src/a\tb.ts",
    "a\nb.ts",
    "a\rb.ts",
    '"quoted".ts',
    "back\\slash.ts",
    "a b.ts",
    " spaced.ts",
    "\u00a0nbsp.ts",
    "\ufeffbom.ts",
    "é.ts",
  ])("keeps the exact file-pair path %j", async (path) => {
    const dir = mkdtempSync(join(tmpdir(), "hunk-pair-path-"));
    tempDirs.push(dir);
    const left = join(dir, "before.ts");
    const right = join(dir, "after.ts");
    writeFileSync(left, "const value = 1;\n");
    writeFileSync(right, "const value = 2;\n");

    // Difftool passes the path as text, so names Windows cannot store are covered everywhere.
    const bootstrap = await loadAppBootstrap({
      kind: "difftool",
      left,
      right,
      path,
      options: { mode: "auto" },
    });

    expect(bootstrap.changeset.files[0]?.path).toBe(path);
    expect(bootstrap.changeset.files[0]?.language).toBe("typescript");
  });

  test("skips binary file-pair diffs instead of reading their contents", async () => {
    const dir = mkdtempSync(join(tmpdir(), "hunk-binary-diff-"));
    tempDirs.push(dir);

    const left = join(dir, "before.png");
    const right = join(dir, "after.png");

    writeFileSync(left, Buffer.from([0, 1, 2, 3, 4, 5]));
    writeFileSync(right, Buffer.from([0, 1, 2, 9, 8, 7]));

    const bootstrap = await loadAppBootstrap({
      kind: "diff",
      left,
      right,
      options: {
        mode: "auto",
      },
    });

    expect(bootstrap.changeset.files).toHaveLength(1);
    expect(bootstrap.changeset.files[0]?.path).toBe("after.png");
    expect(bootstrap.changeset.files[0]?.previousPath).toBe("before.png");
    expect(bootstrap.changeset.files[0]?.isBinary).toBe(true);
    expect(bootstrap.changeset.files[0]?.metadata.hunks).toHaveLength(0);
  });

  test("marks git binary diffs as skipped binary content", async () => {
    const dir = createTempRepo("hunk-git-binary-");
    const file = join(dir, "image.png");

    writeFileSync(file, Buffer.from([0, 1, 2, 3, 4]));
    git(dir, "add", "image.png");
    git(dir, "commit", "-m", "initial");

    writeFileSync(file, Buffer.from([0, 1, 9, 3, 4, 5]));

    const bootstrap = await loadFromRepo(dir, {
      kind: "vcs",
      staged: false,
      options: { mode: "auto" },
    });

    expect(bootstrap.changeset.files).toHaveLength(1);
    expect(bootstrap.changeset.files[0]?.path).toBe("image.png");
    expect(bootstrap.changeset.files[0]?.isBinary).toBe(true);
    expect(bootstrap.changeset.files[0]?.metadata.hunks).toHaveLength(0);
  });

  test("loads git working tree changes from a temporary repo", async () => {
    const dir = createTempRepo("hunk-git-");

    writeFileSync(join(dir, "example.ts"), "export const value = 1;\n");
    git(dir, "add", "example.ts");
    git(dir, "commit", "-m", "initial");

    writeFileSync(join(dir, "example.ts"), "export const value = 2;\nexport const extra = true;\n");

    const bootstrap = await loadFromRepo(dir, {
      kind: "vcs",
      staged: false,
      options: { mode: "auto" },
    });

    expect(bootstrap.changeset.files).toHaveLength(1);
    expect(bootstrap.changeset.files[0]?.path).toBe("example.ts");
    expect(bootstrap.changeset.files[0]?.stats.additions).toBeGreaterThan(0);
  });

  test("includes untracked files in working tree reviews by default", async () => {
    const dir = createTempRepo("hunk-git-untracked-");

    writeFileSync(join(dir, "example.ts"), "export const value = 1;\n");
    git(dir, "add", "example.ts");
    git(dir, "commit", "-m", "initial");

    writeFileSync(join(dir, "example.ts"), "export const value = 2;\n");
    writeFileSync(join(dir, "new-file.ts"), "export const added = true;\n");

    const bootstrap = await loadFromRepo(dir, {
      kind: "vcs",
      staged: false,
      options: { mode: "auto" },
    });

    expect(bootstrap.changeset.files.map((file) => file.path)).toEqual([
      "example.ts",
      "new-file.ts",
    ]);
    expect(bootstrap.changeset.files[1]?.metadata.type).toBe("new");
    expect(bootstrap.changeset.files[1]?.patch).toContain("+export const added = true;");
  });

  slTest(
    "includes Sapling unknown files in working copy reviews",
    async () => {
      const dir = createTempSlRepo("hunk-sl-untracked-");

      writeFileSync(join(dir, "tracked.ts"), "export const value = 1;\n");
      sl(dir, "add", "tracked.ts");
      sl(dir, "commit", "-m", "initial");

      writeFileSync(join(dir, "new-file.ts"), "export const added = true;\n");

      const bootstrap = await loadFromRepo(dir, {
        kind: "vcs",
        staged: false,
        options: { mode: "auto", vcs: "sl" },
      });

      const file = bootstrap.changeset.files[0];
      expect(bootstrap.changeset.files.map((entry) => entry.path)).toEqual(["new-file.ts"]);
      expect(file?.isUntracked).toBe(true);
    },
    SlLoaderIntegrationTestTimeoutMs,
  );

  test("keeps generated large tracked diffs as skipped placeholders", async () => {
    const dir = createTempRepo("hunk-git-large-tracked-");

    writeFileSync(join(dir, "large.txt"), "original\n");
    git(dir, "add", "large.txt");
    git(dir, "commit", "-m", "initial");
    writeFileSync(join(dir, "large.txt"), `${"x\n".repeat(100_000)}widest generated line\n`);

    const bootstrap = await loadFromRepo(dir, {
      kind: "vcs",
      staged: false,
      options: { mode: "auto" },
    });

    expect(bootstrap.changeset.files).toHaveLength(1);
    expect(bootstrap.changeset.files[0]?.path).toBe("large.txt");
    expect(bootstrap.changeset.files[0]?.isTooLarge).toBe(true);
    expect(bootstrap.changeset.files[0]?.stats).toEqual({
      additions: 100_001,
      deletions: 1,
    });
    expect(bootstrap.changeset.files[0]?.metadata.hunks).toHaveLength(0);
    expect(bootstrap.changeset.files[0]?.sourceFetcher).toBeUndefined();
  });

  test("keeps generated large untracked files as skipped placeholders", async () => {
    const dir = createTempRepo("hunk-git-large-untracked-");

    writeFileSync(join(dir, "tracked.ts"), "export const value = 1;\n");
    git(dir, "add", "tracked.ts");
    git(dir, "commit", "-m", "initial");
    writeFileSync(join(dir, "large.txt"), `${"x\n".repeat(100_000)}widest generated line\n`);

    const bootstrap = await loadFromRepo(dir, {
      kind: "vcs",
      staged: false,
      options: { mode: "auto" },
    });

    expect(bootstrap.changeset.files).toHaveLength(1);
    expect(bootstrap.changeset.files[0]?.path).toBe("large.txt");
    expect(bootstrap.changeset.files[0]?.isTooLarge).toBe(true);
    expect(bootstrap.changeset.files[0]?.stats).toEqual({
      additions: 100_001,
      deletions: 0,
    });
    expect(bootstrap.changeset.files[0]?.statsTruncated).toBe(false);
    expect(bootstrap.changeset.files[0]?.metadata.hunks).toHaveLength(0);
    expect(bootstrap.changeset.files[0]?.sourceFetcher).toBeUndefined();
  });

  test("caps skipped untracked-file stats when byte-size detection would require a full huge read", async () => {
    const dir = createTempRepo("hunk-git-byte-large-untracked-");

    writeFileSync(join(dir, "tracked.ts"), "export const value = 1;\n");
    git(dir, "add", "tracked.ts");
    git(dir, "commit", "-m", "initial");
    writeFileSync(join(dir, "large-single-line.txt"), "x".repeat(1_000_001));

    const bootstrap = await loadFromRepo(dir, {
      kind: "vcs",
      staged: false,
      options: { mode: "auto" },
    });

    expect(bootstrap.changeset.files).toHaveLength(1);
    expect(bootstrap.changeset.files[0]?.path).toBe("large-single-line.txt");
    expect(bootstrap.changeset.files[0]?.isTooLarge).toBe(true);
    expect(bootstrap.changeset.files[0]?.stats).toEqual({
      additions: 1,
      deletions: 0,
    });
    expect(bootstrap.changeset.files[0]?.statsTruncated).toBe(true);
    expect(bootstrap.changeset.files[0]?.metadata.hunks).toHaveLength(0);
  });

  test("skips untracked symlinks to directories while loading the rest of the review", async () => {
    const dir = createTempRepo("hunk-git-untracked-dir-symlink-");

    writeFileSync(join(dir, "tracked.ts"), "export const tracked = 1;\n");
    git(dir, "add", "tracked.ts");
    git(dir, "commit", "-m", "initial");

    writeFileSync(join(dir, "tracked.ts"), "export const tracked = 2;\n");
    writeFileSync(join(dir, "new-file.ts"), "export const added = true;\n");
    mkdirSync(join(dir, "targetdir"), { recursive: true });
    symlinkSync("targetdir", join(dir, "linkdir"));

    const bootstrap = await loadFromRepo(dir, {
      kind: "vcs",
      staged: false,
      options: { mode: "auto" },
    });

    expect(bootstrap.changeset.files.map((file) => file.path)).toEqual([
      "tracked.ts",
      "new-file.ts",
    ]);
  });

  test("reviews untracked file symlinks as links without following their targets", async () => {
    const dir = createTempRepo("hunk-git-untracked-file-symlink-");

    writeFileSync(join(dir, "target.txt"), "real contents\n");
    git(dir, "add", "target.txt");
    git(dir, "commit", "-m", "initial");

    symlinkSync("target.txt", join(dir, "good-link"));
    symlinkSync("missing-file", join(dir, "dangling-link"));

    const bootstrap = await loadFromRepo(dir, {
      kind: "vcs",
      staged: false,
      options: { mode: "auto" },
    });

    const good = bootstrap.changeset.files.find((file) => file.path === "good-link");
    expect(good?.metadata.type).toBe("new");
    expect(good?.patch).toContain("new file mode 120000");
    expect(good?.patch).toContain("+target.txt");
    expect(good?.patch).not.toContain("real contents");

    // A dangling symlink has no target to read, but its link line still reviews.
    const dangling = bootstrap.changeset.files.find((file) => file.path === "dangling-link");
    expect(dangling?.patch).toContain("new file mode 120000");
    expect(dangling?.patch).toContain("+missing-file");
  });

  // Windows has no Unix execute bits, so the mode distinction only exists on POSIX.
  const unixTest = platform() === "win32" ? test.skip : test;
  unixTest("reports untracked executable files with git's 100755 mode", async () => {
    const dir = createTempRepo("hunk-git-untracked-exec-");

    writeFileSync(join(dir, "tracked.ts"), "export const tracked = 1;\n");
    git(dir, "add", "tracked.ts");
    git(dir, "commit", "-m", "initial");

    writeFileSync(join(dir, "script.sh"), "#!/bin/sh\necho hi\n");
    chmodSync(join(dir, "script.sh"), 0o755);
    writeFileSync(join(dir, "plain.txt"), "not executable\n");

    const bootstrap = await loadFromRepo(dir, {
      kind: "vcs",
      staged: false,
      options: { mode: "auto" },
    });

    const script = bootstrap.changeset.files.find((file) => file.path === "script.sh");
    expect(script?.patch).toContain("new file mode 100755");
    const plain = bootstrap.changeset.files.find((file) => file.path === "plain.txt");
    expect(plain?.patch).toContain("new file mode 100644");
  });

  test("can exclude untracked files from working tree reviews", async () => {
    const dir = createTempRepo("hunk-git-no-untracked-");

    writeFileSync(join(dir, "example.ts"), "export const value = 1;\n");
    git(dir, "add", "example.ts");
    git(dir, "commit", "-m", "initial");

    writeFileSync(join(dir, "example.ts"), "export const value = 2;\n");
    writeFileSync(join(dir, "new-file.ts"), "export const added = true;\n");

    const bootstrap = await loadFromRepo(dir, {
      kind: "vcs",
      staged: false,
      options: { mode: "auto", excludeUntracked: true },
    });

    expect(bootstrap.changeset.files.map((file) => file.path)).toEqual(["example.ts"]);
  });

  test("includes untracked files when diff compares the working tree against one ref", async () => {
    const dir = createTempRepo("hunk-git-ref-untracked-");

    writeFileSync(join(dir, "tracked.ts"), "export const tracked = 1;\n");
    git(dir, "add", "tracked.ts");
    git(dir, "commit", "-m", "initial");
    git(dir, "branch", "base-branch");

    writeFileSync(join(dir, "tracked.ts"), "export const tracked = 2;\n");
    git(dir, "add", "tracked.ts");
    git(dir, "commit", "-m", "second");

    writeFileSync(join(dir, "tracked.ts"), "export const tracked = 3;\n");
    writeFileSync(join(dir, "new-file.ts"), "export const added = true;\n");

    const bootstrap = await loadFromRepo(dir, {
      kind: "vcs",
      range: "base-branch",
      staged: false,
      options: { mode: "auto" },
    });

    expect(bootstrap.changeset.files.map((file) => file.path)).toEqual([
      "tracked.ts",
      "new-file.ts",
    ]);
  });

  test("excludes untracked files for explicit git ranges that do not include the working tree", async () => {
    const dir = createTempRepo("hunk-git-range-no-untracked-");

    writeFileSync(join(dir, "tracked.ts"), "export const tracked = 1;\n");
    git(dir, "add", "tracked.ts");
    git(dir, "commit", "-m", "initial");
    git(dir, "branch", "base-branch");

    writeFileSync(join(dir, "tracked.ts"), "export const tracked = 2;\n");
    git(dir, "add", "tracked.ts");
    git(dir, "commit", "-m", "second");

    writeFileSync(join(dir, "tracked.ts"), "export const tracked = 3;\n");
    writeFileSync(join(dir, "new-file.ts"), "export const added = true;\n");

    const bootstrap = await loadFromRepo(dir, {
      kind: "vcs",
      range: "base-branch..HEAD",
      staged: false,
      options: { mode: "auto" },
    });

    expect(bootstrap.changeset.files.map((file) => file.path)).toEqual(["tracked.ts"]);
  });

  test("excludes untracked files for revset diffs like HEAD^! that do not include the working tree", async () => {
    const dir = createTempRepo("hunk-git-revset-no-untracked-");

    writeFileSync(join(dir, "tracked.ts"), "export const tracked = 1;\n");
    git(dir, "add", "tracked.ts");
    git(dir, "commit", "-m", "initial");

    writeFileSync(join(dir, "tracked.ts"), "export const tracked = 2;\n");
    git(dir, "add", "tracked.ts");
    git(dir, "commit", "-m", "second");

    writeFileSync(join(dir, "tracked.ts"), "export const tracked = 3;\n");
    writeFileSync(join(dir, "new-file.ts"), "export const added = true;\n");

    const bootstrap = await loadFromRepo(dir, {
      kind: "vcs",
      range: "HEAD^!",
      staged: false,
      options: { mode: "auto" },
    });

    expect(bootstrap.changeset.files.map((file) => file.path)).toEqual(["tracked.ts"]);
  });

  test("loads untracked files whose names need parser-safe diff headers", async () => {
    const dir = createTempRepo("hunk-git-quoted-untracked-");

    writeFileSync(join(dir, "tracked.ts"), "export const tracked = 1;\n");
    git(dir, "add", "tracked.ts");
    git(dir, "commit", "-m", "initial");

    const portableFiles = ["space name.txt"];
    const unixOnlyFiles = ['quote"name.txt', "tab\tname.txt", "back\\slash.txt"];
    const fixtureFiles =
      platform() === "win32" ? portableFiles : [...portableFiles, ...unixOnlyFiles];
    for (const file of fixtureFiles) {
      writeFileSync(join(dir, file), `${file}\n`);
    }

    const bootstrap = await loadFromRepo(dir, {
      kind: "vcs",
      staged: false,
      options: { mode: "auto" },
    });
    const paths = bootstrap.changeset.files.map((file) => file.path);

    for (const file of fixtureFiles) {
      expect(paths).toContain(file);
    }
    expect(paths).toHaveLength(fixtureFiles.length);
  });

  test("loads exact tracked Unicode paths regardless of Git quoting", async () => {
    const dir = createTempRepo("hunk-git-unicode-tracked-");
    const relativePaths = [
      "国際化/日本語-변경-🧪.txt",
      ...(platform() === "win32" ? [] : ['国際化/tab\tquote"back\\🧪.txt']),
    ];
    mkdirSync(join(dir, "国際化"), { recursive: true });
    for (const relativePath of relativePaths) {
      writeFileSync(join(dir, ...relativePath.split("/")), "before\n");
    }
    git(dir, "add", ".");
    git(dir, "commit", "-m", "initial");
    git(dir, "config", "core.quotePath", "false");
    for (const relativePath of relativePaths) {
      writeFileSync(join(dir, ...relativePath.split("/")), "after\n");
    }

    const bootstrap = await loadFromRepo(dir, {
      kind: "vcs",
      staged: false,
      options: { mode: "auto" },
    });

    for (const relativePath of relativePaths) {
      const file = bootstrap.changeset.files.find((candidate) => candidate.path === relativePath);
      expect(file?.metadata.name).toBe(relativePath);
      expect(await file?.sourceFetcher?.getFullText("old")).toBe("before\n");
      expect(await file?.sourceFetcher?.getFullText("new")).toBe("after\n");
    }
  });

  test("loads untracked files even when diff.external is configured in the repo", async () => {
    // Regression: a user-configured `diff.external` (e.g. difftastic) silently replaces
    // git's unified-diff output, which left the untracked-file synthesizer with patch
    // text Pierre couldn't parse and threw "Expected one parsed file ..., got 0".
    const dir = createTempRepo("hunk-git-untracked-ext-diff-");

    writeFileSync(join(dir, "tracked.ts"), "export const tracked = 1;\n");
    git(dir, "add", "tracked.ts");
    git(dir, "commit", "-m", "initial");

    git(dir, "config", "diff.external", "git --version");
    writeFileSync(join(dir, "untracked.ts"), "export const added = true;\n");

    const bootstrap = await loadFromRepo(dir, {
      kind: "vcs",
      staged: false,
      options: { mode: "auto" },
    });

    expect(bootstrap.changeset.files.map((file) => file.path)).toEqual(["untracked.ts"]);
    expect(bootstrap.changeset.files[0]?.metadata.type).toBe("new");
    expect(bootstrap.changeset.files[0]?.patch).toContain("+export const added = true;");
  });

  test("still shows an untracked agent sidecar when it lives inside the repo", async () => {
    const dir = createTempRepo("hunk-git-agent-sidecar-");

    writeFileSync(join(dir, "example.ts"), "export const value = 1;\n");
    git(dir, "add", "example.ts");
    git(dir, "commit", "-m", "initial");

    writeFileSync(join(dir, "example.ts"), "export const value = 2;\n");
    const agent = join(dir, "agent.json");
    writeFileSync(agent, JSON.stringify({ version: 1, files: [] }));

    const bootstrap = await loadFromRepo(dir, {
      kind: "vcs",
      staged: false,
      options: { mode: "auto", agentContext: agent },
    });

    expect(bootstrap.changeset.files.map((file) => file.path)).toEqual([
      "example.ts",
      "agent.json",
    ]);
  });

  test("includes repo-wide untracked files even when launched from a subdirectory", async () => {
    const dir = createTempRepo("hunk-git-subdir-untracked-");

    writeFileSync(join(dir, "tracked.ts"), "export const tracked = 1;\n");
    git(dir, "add", "tracked.ts");
    git(dir, "commit", "-m", "initial");

    writeFileSync(join(dir, "new-root.ts"), "export const root = true;\n");
    const subdir = join(dir, "nested");
    mkdirSync(subdir, { recursive: true });

    const bootstrap = await loadFromCwd(subdir, {
      kind: "vcs",
      staged: false,
      options: { mode: "auto" },
    });

    expect(bootstrap.changeset.files.map((file) => file.path)).toContain("new-root.ts");
  });

  test("loads git working tree changes when diff.noprefix is enabled", async () => {
    const dir = createTempRepo("hunk-git-noprefix-");

    writeFileSync(join(dir, "example.ts"), "export const value = 1;\n");
    git(dir, "add", "example.ts");
    git(dir, "commit", "-m", "initial");

    git(dir, "config", "--local", "diff.noprefix", "true");
    writeFileSync(join(dir, "example.ts"), "export const value = 2;\nexport const extra = true;\n");
    writeFileSync(join(dir, "new-file.ts"), "export const added = true;\n");

    const bootstrap = await loadFromRepo(dir, {
      kind: "vcs",
      staged: false,
      options: { mode: "auto" },
    });

    expect(bootstrap.changeset.files.map((file) => file.path)).toEqual([
      "example.ts",
      "new-file.ts",
    ]);
  });

  test("loads git working tree changes when diff.mnemonicPrefix is enabled", async () => {
    const dir = createTempRepo("hunk-git-mnemonic-");

    writeFileSync(join(dir, "example.ts"), "export const value = 1;\n");
    git(dir, "add", "example.ts");
    git(dir, "commit", "-m", "initial");

    git(dir, "config", "--local", "diff.mnemonicPrefix", "true");
    writeFileSync(join(dir, "example.ts"), "export const value = 2;\nexport const extra = true;\n");
    writeFileSync(join(dir, "new-file.ts"), "export const added = true;\n");

    const bootstrap = await loadFromRepo(dir, {
      kind: "vcs",
      staged: false,
      options: { mode: "auto" },
    });

    expect(bootstrap.changeset.files.map((file) => file.path)).toEqual([
      "example.ts",
      "new-file.ts",
    ]);
  });

  test("shows submodule updates when diff.submodule is log", async () => {
    const submodule = createTempRepo("hunk-git-submodule-source-");
    writeFileSync(join(submodule, "inner.txt"), "one\n");
    git(submodule, "add", "inner.txt");
    git(submodule, "commit", "-m", "initial");

    const dir = createTempRepo("hunk-git-submodule-log-");
    git(dir, "-c", "protocol.file.allow=always", "submodule", "add", submodule, "vendor");
    git(dir, "commit", "-m", "add submodule");
    git(dir, "config", "--local", "diff.submodule", "log");

    const vendor = join(dir, "vendor");
    writeFileSync(join(vendor, "inner.txt"), "two\n");
    git(
      vendor,
      "-c",
      "user.name=Test User",
      "-c",
      "user.email=test@example.com",
      "commit",
      "-am",
      "bump",
    );

    const options = { mode: "auto" } as const;
    const workingTree = await loadFromRepo(dir, { kind: "vcs", staged: false, options });
    git(dir, "commit", "-am", "bump submodule");
    const commit = await loadFromRepo(dir, { kind: "show", options });

    for (const { changeset } of [workingTree, commit]) {
      expect(changeset.files.map((file) => [file.path, file.stats])).toEqual([
        ["vendor", { additions: 1, deletions: 1 }],
      ]);
    }
  });

  test("tags moved lines from git diff.colorMoved output", async () => {
    const dir = createTempRepo("hunk-git-color-moved-");

    writeFileSync(
      join(dir, "example.txt"),
      [
        "start anchor",
        "relocated block first line has many chars",
        "relocated block second line has many chars",
        "relocated block third line has many chars",
        "middle unchanged one has many chars",
        "middle unchanged two has many chars",
        "end anchor",
        "",
      ].join("\n"),
    );
    git(dir, "add", "example.txt");
    git(dir, "commit", "-m", "initial");
    git(dir, "config", "--local", "diff.colorMoved", "zebra");

    writeFileSync(
      join(dir, "example.txt"),
      [
        "start anchor",
        "middle unchanged one has many chars",
        "middle unchanged two has many chars",
        "relocated block first line has many chars",
        "relocated block second line has many chars",
        "relocated block third line has many chars",
        "end anchor",
        "",
      ].join("\n"),
    );

    const bootstrap = await loadFromRepo(dir, {
      kind: "vcs",
      staged: false,
      options: { mode: "auto" },
    });
    const file = bootstrap.changeset.files[0];

    expect(file?.path).toBe("example.txt");
    expect(file?.lineMoveKinds?.additionLines.some(Boolean)).toBe(true);
    expect(file?.lineMoveKinds?.deletionLines.some(Boolean)).toBe(true);

    const movedAdditions = file?.metadata.additionLines.filter(
      (_line, index) => file.lineMoveKinds?.additionLines[index] === "moved",
    );
    const movedDeletions = file?.metadata.deletionLines.filter(
      (_line, index) => file.lineMoveKinds?.deletionLines[index] === "moved",
    );

    expect(movedAdditions).toContain("middle unchanged one has many chars\n");
    expect(movedDeletions).toContain("middle unchanged one has many chars\n");
  });

  test("keeps moved lines on their file when earlier files have merge conflicts", async () => {
    const dir = createTempRepo("hunk-git-color-moved-conflict-");
    const block = [
      "relocated block first line has many chars",
      "relocated block second line has many chars",
      "relocated block third line has many chars",
    ];
    const rest = [
      "unchanged first line has many chars",
      "unchanged second line has many chars",
      "unchanged third line has many chars",
      "unchanged fourth line has many chars",
    ];
    const conflicted = ["conflicted-one.txt", "conflicted-two.txt"];

    for (const path of conflicted) writeFileSync(join(dir, path), "base\n");
    writeFileSync(join(dir, "moved.txt"), [...block, ...rest, ""].join("\n"));
    git(dir, "add", ".");
    git(dir, "commit", "-m", "initial");
    git(dir, "config", "--local", "diff.colorMoved", "zebra");

    git(dir, "checkout", "-b", "side");
    for (const path of conflicted) writeFileSync(join(dir, path), "side\n");
    git(dir, "commit", "-am", "side");
    git(dir, "checkout", "-");
    for (const path of conflicted) writeFileSync(join(dir, path), "ours\n");
    git(dir, "commit", "-am", "ours");
    // The merge stops at the conflict, so Git exits with an error.
    expect(() => git(dir, "merge", "side")).toThrow();

    writeFileSync(join(dir, "moved.txt"), [...rest, ...block, ""].join("\n"));

    const bootstrap = await loadFromRepo(dir, {
      kind: "vcs",
      staged: false,
      options: { mode: "auto" },
    });
    const movedLines = bootstrap.changeset.files.map((file) => ({
      path: file.path,
      additions: file.metadata.additionLines.filter(
        (_line, index) => file.lineMoveKinds?.additionLines[index] === "moved",
      ),
    }));

    expect(movedLines).toEqual([
      { path: "conflicted-one.txt", additions: [] },
      { path: "conflicted-two.txt", additions: [] },
      { path: "moved.txt", additions: block.map((line) => `${line}\n`) },
    ]);
  });

  test("keeps every file and its source from a subdirectory when diff.relative is set", async () => {
    const dir = createTempRepo("hunk-git-relative-");
    git(dir, "config", "--local", "diff.relative", "true");
    const nested = join(dir, "nested");
    const before = "one\n\nthree\n";
    const after = "one\n\nchanged\n";

    mkdirSync(nested);
    writeFileSync(join(dir, "root.ts"), before);
    writeFileSync(join(nested, "inner.ts"), before);
    git(dir, "add", ".");
    git(dir, "commit", "-m", "initial");
    writeFileSync(join(dir, "root.ts"), after);
    writeFileSync(join(nested, "inner.ts"), after);
    git(dir, "add", ".");

    const bootstrap = await loadFromRepo(nested, {
      kind: "vcs",
      staged: true,
      options: { mode: "auto" },
    });

    const files = bootstrap.changeset.files;
    expect(files.map((file) => file.path)).toEqual(["nested/inner.ts", "root.ts"]);
    for (const file of files) {
      expect(file.stats).toEqual({ additions: 1, deletions: 1 });
    }
    expect(await files[0]?.sourceFetcher?.getFullText("old")).toBe(before);
    expect(await files[0]?.sourceFetcher?.getFullText("new")).toBe(after);
  });

  test("skips a too-large file once when reviewing from a subdirectory", async () => {
    const dir = createTempRepo("hunk-git-large-subdirectory-");
    const nested = join(dir, "nested");
    mkdirSync(nested);
    writeFileSync(join(dir, "large[1].txt"), "before\n");
    writeFileSync(join(nested, "small.txt"), "before\n");
    git(dir, "add", ".");
    git(dir, "commit", "-m", "initial");
    writeFileSync(join(dir, "large[1].txt"), "line\n".repeat(60_000));
    writeFileSync(join(nested, "small.txt"), "after\n");

    const bootstrap = await loadFromRepo(nested, {
      kind: "vcs",
      staged: false,
      options: { mode: "auto" },
    });

    expect(
      bootstrap.changeset.files.map((file) => [file.path, Boolean(file.isTooLarge)]).sort(),
    ).toEqual([
      ["large[1].txt", true],
      ["nested/small.txt", false],
    ]);
  });

  test("does not read user-colored additions and deletions as moved lines", async () => {
    const dir = createTempRepo("hunk-git-line-colors-");

    writeFileSync(join(dir, "example.ts"), "export const value = 1;\n");
    git(dir, "add", "example.ts");
    git(dir, "commit", "-m", "initial");
    git(dir, "config", "--local", "diff.colorMoved", "zebra");
    git(dir, "config", "--local", "color.diff.new", "cyan");
    git(dir, "config", "--local", "color.diff.old", "magenta");
    writeFileSync(join(dir, "example.ts"), "export const changed = true;\n");

    const bootstrap = await loadFromRepo(dir, {
      kind: "vcs",
      staged: false,
      options: { mode: "auto" },
    });

    const file = bootstrap.changeset.files[0];
    expect(file?.stats).toEqual({ additions: 1, deletions: 1 });
    expect(file?.lineMoveKinds?.additionLines.some(Boolean) ?? false).toBe(false);
    expect(file?.lineMoveKinds?.deletionLines.some(Boolean) ?? false).toBe(false);
  });

  test("reports a friendly error when git review runs outside a repository", async () => {
    const dir = mkdtempSync(join(tmpdir(), "hunk-nonrepo-"));
    tempDirs.push(dir);

    await expect(
      loadFromRepo(dir, {
        kind: "vcs",
        staged: false,
        options: { mode: "auto" },
      }),
    ).rejects.toThrow("`hunk diff` must be run inside a Git repository.");
  });

  test("reports a friendly error when diff cannot resolve a range", async () => {
    const dir = createTempRepo("hunk-git-missing-range-");

    writeFileSync(join(dir, "alpha.ts"), "export const alpha = 1;\n");
    git(dir, "add", "alpha.ts");
    git(dir, "commit", "-m", "initial");

    await expect(
      loadFromRepo(dir, {
        kind: "vcs",
        range: "HEAD~999",
        staged: false,
        options: { mode: "auto" },
      }),
    ).rejects.toThrow("`hunk diff HEAD~999` could not resolve Git revision or range `HEAD~999`.");
  });

  test("uses agent sidecar file order for the review stream", async () => {
    const dir = createTempRepo("hunk-git-");

    writeFileSync(join(dir, "alpha.ts"), "export const alpha = 1;\n");
    writeFileSync(join(dir, "beta.ts"), "export const beta = 1;\n");
    git(dir, "add", "alpha.ts", "beta.ts");
    git(dir, "commit", "-m", "initial");

    writeFileSync(join(dir, "alpha.ts"), "export const alpha = 2;\n");
    writeFileSync(join(dir, "beta.ts"), "export const beta = 2;\n");

    const agentDir = mkdtempSync(join(tmpdir(), "hunk-agent-"));
    tempDirs.push(agentDir);
    const agent = join(agentDir, "agent.json");
    writeFileSync(
      agent,
      JSON.stringify({
        version: 1,
        summary: "Tell the story in beta-first order.",
        files: [
          {
            path: "beta.ts",
            summary: "Explains the behavioral change first.",
            annotations: [{ newRange: [1, 1], summary: "Updates beta." }],
          },
          {
            path: "alpha.ts",
            summary: "Covers the supporting change second.",
            annotations: [{ newRange: [1, 1], summary: "Updates alpha." }],
          },
        ],
      }),
    );

    const bootstrap = await loadFromRepo(dir, {
      kind: "vcs",
      staged: false,
      options: {
        mode: "auto",
        agentContext: agent,
      },
    });

    expect(bootstrap.changeset.files.map((file) => file.path)).toEqual(["beta.ts", "alpha.ts"]);
  });

  test("loads staged-only git diffs from the full UI command path", async () => {
    const dir = createTempRepo("hunk-git-staged-");

    writeFileSync(join(dir, "alpha.ts"), "export const alpha = 1;\n");
    writeFileSync(join(dir, "beta.ts"), "export const beta = 1;\n");
    git(dir, "add", "alpha.ts", "beta.ts");
    git(dir, "commit", "-m", "initial");

    writeFileSync(join(dir, "alpha.ts"), "export const alpha = 2;\n");
    git(dir, "add", "alpha.ts");
    writeFileSync(join(dir, "beta.ts"), "export const beta = 2;\n");

    const bootstrap = await loadFromRepo(dir, {
      kind: "vcs",
      staged: true,
      options: { mode: "auto" },
    });

    expect(bootstrap.changeset.files.map((file) => file.path)).toEqual(["alpha.ts"]);
  });

  test("loads staged new Unicode files before the first commit", async () => {
    const dir = createTempRepo("hunk-git-staged-unborn-");
    const path = "追加-🧪.ts";

    writeFileSync(join(dir, path), "export const alpha = 1;\n");
    git(dir, "add", path);

    const bootstrap = await loadFromRepo(dir, {
      kind: "vcs",
      staged: true,
      options: { mode: "auto" },
    });

    const file = bootstrap.changeset.files[0];
    expect(bootstrap.changeset.files.map((entry) => entry.path)).toEqual([path]);
    expect(file?.metadata.type).toBe("new");
    expect(file?.sourceFetcher).toBeDefined();
    expect(await file?.sourceFetcher?.getFullText("old")).toBeNull();
    expect(await file?.sourceFetcher?.getFullText("new")).toBe("export const alpha = 1;\n");
  });

  test("staged diffs against an explicit ref fetch old source from that ref", async () => {
    const dir = createTempRepo("hunk-git-staged-ref-source-");

    writeFileSync(join(dir, "alpha.ts"), "export const alpha = 1;\n");
    git(dir, "add", "alpha.ts");
    git(dir, "commit", "-m", "first");
    const firstRef = git(dir, "rev-parse", "HEAD").trim();

    writeFileSync(join(dir, "alpha.ts"), "export const alpha = 2;\n");
    git(dir, "add", "alpha.ts");
    git(dir, "commit", "-m", "second");

    writeFileSync(join(dir, "alpha.ts"), "export const alpha = 3;\n");
    git(dir, "add", "alpha.ts");

    const bootstrap = await loadFromRepo(dir, {
      kind: "vcs",
      staged: true,
      range: firstRef,
      options: { mode: "auto" },
    });

    const file = bootstrap.changeset.files[0];
    expect(file?.path).toBe("alpha.ts");
    expect(await file?.sourceFetcher?.getFullText("old")).toBe("export const alpha = 1;\n");
    expect(await file?.sourceFetcher?.getFullText("new")).toBe("export const alpha = 3;\n");
  });

  test("loads staged-only git diffs when diff.noprefix is enabled", async () => {
    const dir = createTempRepo("hunk-git-staged-noprefix-");

    writeFileSync(join(dir, "alpha.ts"), "export const alpha = 1;\n");
    writeFileSync(join(dir, "beta.ts"), "export const beta = 1;\n");
    git(dir, "add", "alpha.ts", "beta.ts");
    git(dir, "commit", "-m", "initial");

    git(dir, "config", "--local", "diff.noprefix", "true");
    writeFileSync(join(dir, "alpha.ts"), "export const alpha = 2;\n");
    git(dir, "add", "alpha.ts");
    writeFileSync(join(dir, "beta.ts"), "export const beta = 2;\n");

    const bootstrap = await loadFromRepo(dir, {
      kind: "vcs",
      staged: true,
      options: { mode: "auto" },
    });

    expect(bootstrap.changeset.files.map((file) => file.path)).toEqual(["alpha.ts"]);
  });

  test("loads pathspec-limited git diffs from the full UI command path", async () => {
    const dir = createTempRepo("hunk-git-pathspec-");

    writeFileSync(join(dir, "alpha.ts"), "export const alpha = 1;\n");
    writeFileSync(join(dir, "beta.ts"), "export const beta = 1;\n");
    git(dir, "add", "alpha.ts", "beta.ts");
    git(dir, "commit", "-m", "initial");

    writeFileSync(join(dir, "alpha.ts"), "export const alpha = 2;\n");
    writeFileSync(join(dir, "beta.ts"), "export const beta = 2;\n");

    const bootstrap = await loadFromRepo(dir, {
      kind: "vcs",
      staged: false,
      pathspecs: ["beta.ts"],
      options: { mode: "auto" },
    });

    expect(bootstrap.changeset.files.map((file) => file.path)).toEqual(["beta.ts"]);
  });

  jjTest(
    "loads an edited jj rename with its previous path and source",
    async () => {
      const home = createTempDir("hunk-jj-home-");

      await runWithHome(home, async () => {
        const dir = createTempJjRepo("hunk-jj-rename-");
        const before = Array.from({ length: 20 }, (_, index) => `line ${index}\n`).join("");
        const after = before.replace("line 10\n", "changed\n");

        writeFileSync(join(dir, "old.ts"), before);
        jj(dir, "commit", "-m", "initial");
        rmSync(join(dir, "old.ts"));
        writeFileSync(join(dir, "new.ts"), after);

        const bootstrap = await loadFromRepo(dir, {
          kind: "vcs",
          staged: false,
          options: { mode: "auto", vcs: "jj" },
        });

        const file = bootstrap.changeset.files[0];
        expect(bootstrap.changeset.files).toHaveLength(1);
        expect(file).toMatchObject({
          path: "new.ts",
          previousPath: "old.ts",
          metadata: { type: "rename-changed" },
        });
        expect(await file?.sourceFetcher?.getFullText("old")).toBe(before);
        expect(await file?.sourceFetcher?.getFullText("new")).toBe(after);
      });
    },
    JjLoaderIntegrationTestTimeoutMs,
  );

  jjTest(
    "loads jj diff output for a configured revset",
    async () => {
      const home = createTempDir("hunk-jj-home-");

      await runWithHome(home, async () => {
        const dir = createTempJjRepo("hunk-jj-revset-");

        writeFileSync(join(dir, "alpha.ts"), "export const alpha = 1;\n");
        jj(dir, "commit", "-m", "initial");

        writeFileSync(join(dir, "alpha.ts"), "export const alpha = 2;\n");
        writeFileSync(join(dir, "beta.ts"), "export const beta = true;\n");

        const bootstrap = await loadFromRepo(dir, {
          kind: "vcs",
          range: "@",
          staged: false,
          options: { mode: "auto", vcs: "jj" },
        });

        expect(bootstrap.changeset.files.map((file) => file.path)).toEqual(["alpha.ts", "beta.ts"]);
        expect(bootstrap.changeset.title).toStartWith("hunk-jj-revset-");
        expect(bootstrap.changeset.title).toEndWith(" @");
      });
    },
    JjLoaderIntegrationTestTimeoutMs,
  );

  jjTest(
    "loads jj show output for a configured revset",
    async () => {
      const home = createTempDir("hunk-jj-home-");

      await runWithHome(home, async () => {
        const dir = createTempJjRepo("hunk-jj-show-");

        writeFileSync(join(dir, "alpha.ts"), "export const alpha = 1;\n");
        jj(dir, "commit", "-m", "initial");

        writeFileSync(join(dir, "alpha.ts"), "export const alpha = 2;\n");
        jj(dir, "commit", "-m", "update alpha");

        const bootstrap = await loadFromRepo(dir, {
          kind: "show",
          ref: "@-",
          options: { mode: "auto", vcs: "jj" },
        });

        expect(bootstrap.changeset.files.map((file) => file.path)).toEqual(["alpha.ts"]);
        expect(bootstrap.changeset.title).toStartWith("hunk-jj-show-");
        expect(bootstrap.changeset.title).toEndWith(" show @-");
      });
    },
    JjLoaderIntegrationTestTimeoutMs,
  );

  test("applies pathspec filtering to untracked files in working tree reviews", async () => {
    const dir = createTempRepo("hunk-git-untracked-pathspec-");

    writeFileSync(join(dir, "tracked.ts"), "export const tracked = 1;\n");
    git(dir, "add", "tracked.ts");
    git(dir, "commit", "-m", "initial");

    writeFileSync(join(dir, "alpha.ts"), "export const alpha = true;\n");
    writeFileSync(join(dir, "beta.ts"), "export const beta = true;\n");

    const bootstrap = await loadFromRepo(dir, {
      kind: "vcs",
      staged: false,
      pathspecs: ["beta.ts"],
      options: { mode: "auto" },
    });

    expect(bootstrap.changeset.files.map((file) => file.path)).toEqual(["beta.ts"]);
  });

  test("loads show output for the latest commit and an explicit ref", async () => {
    const dir = createTempRepo("hunk-show-");

    writeFileSync(join(dir, "alpha.ts"), "export const alpha = 1;\n");
    writeFileSync(join(dir, "beta.ts"), "export const beta = 1;\n");
    git(dir, "add", "alpha.ts", "beta.ts");
    git(dir, "commit", "-m", "initial");

    writeFileSync(join(dir, "alpha.ts"), "export const alpha = 2;\n");
    git(dir, "add", "alpha.ts");
    git(dir, "commit", "-m", "update alpha");

    writeFileSync(join(dir, "beta.ts"), "export const beta = 2;\n");
    git(dir, "add", "beta.ts");
    git(dir, "commit", "-m", "update beta");

    const latest = await loadFromRepo(dir, {
      kind: "show",
      options: { mode: "auto" },
    });
    const previous = await loadFromRepo(dir, {
      kind: "show",
      ref: "HEAD~1",
      options: { mode: "auto" },
    });

    expect(latest.changeset.files.map((file) => file.path)).toEqual(["beta.ts"]);
    expect(previous.changeset.files.map((file) => file.path)).toEqual(["alpha.ts"]);
  });

  test("reports a friendly error when show cannot resolve a ref", async () => {
    const dir = createTempRepo("hunk-show-missing-ref-");

    writeFileSync(join(dir, "alpha.ts"), "export const alpha = 1;\n");
    git(dir, "add", "alpha.ts");
    git(dir, "commit", "-m", "initial");

    await expect(
      loadFromRepo(dir, {
        kind: "show",
        ref: "HEAD~999",
        options: { mode: "auto" },
      }),
    ).rejects.toThrow("`hunk show HEAD~999` could not resolve Git ref `HEAD~999`.");
  });

  test("loads show output limited by pathspec", async () => {
    const dir = createTempRepo("hunk-show-pathspec-");

    writeFileSync(join(dir, "alpha.ts"), "export const alpha = 1;\n");
    writeFileSync(join(dir, "beta.ts"), "export const beta = 1;\n");
    git(dir, "add", "alpha.ts", "beta.ts");
    git(dir, "commit", "-m", "initial");

    writeFileSync(join(dir, "alpha.ts"), "export const alpha = 2;\n");
    writeFileSync(join(dir, "beta.ts"), "export const beta = 2;\n");
    git(dir, "add", "alpha.ts", "beta.ts");
    git(dir, "commit", "-m", "update both");

    const bootstrap = await loadFromRepo(dir, {
      kind: "show",
      ref: "HEAD",
      pathspecs: ["alpha.ts"],
      options: { mode: "auto" },
    });

    expect(bootstrap.changeset.files.map((file) => file.path)).toEqual(["alpha.ts"]);
  });

  test("loads show output when diff.noprefix is enabled", async () => {
    const dir = createTempRepo("hunk-show-noprefix-");

    writeFileSync(join(dir, "alpha.ts"), "export const alpha = 1;\n");
    git(dir, "add", "alpha.ts");
    git(dir, "commit", "-m", "initial");

    git(dir, "config", "--local", "diff.noprefix", "true");
    writeFileSync(join(dir, "alpha.ts"), "export const alpha = 2;\n");
    git(dir, "add", "alpha.ts");
    git(dir, "commit", "-m", "update alpha");

    const bootstrap = await loadFromRepo(dir, {
      kind: "show",
      options: { mode: "auto" },
    });

    expect(bootstrap.changeset.files.map((file) => file.path)).toEqual(["alpha.ts"]);
  });

  test("loads stash show output as a full review changeset", async () => {
    const dir = createTempRepo("hunk-stash-");

    writeFileSync(join(dir, "alpha.ts"), "export const alpha = 1;\n");
    git(dir, "add", "alpha.ts");
    git(dir, "commit", "-m", "initial");

    writeFileSync(join(dir, "alpha.ts"), "export const alpha = 2;\n");
    git(dir, "stash", "push", "-m", "update alpha");

    const bootstrap = await loadFromRepo(dir, {
      kind: "stash-show",
      options: { mode: "auto" },
    });

    expect(bootstrap.changeset.files.map((file) => file.path)).toEqual(["alpha.ts"]);
    expect(bootstrap.changeset.title).toContain("stash");
  });

  test("loads stash show output when diff.noprefix is enabled", async () => {
    const dir = createTempRepo("hunk-stash-noprefix-");

    writeFileSync(join(dir, "alpha.ts"), "export const alpha = 1;\n");
    git(dir, "add", "alpha.ts");
    git(dir, "commit", "-m", "initial");

    git(dir, "config", "--local", "diff.noprefix", "true");
    writeFileSync(join(dir, "alpha.ts"), "export const alpha = 2;\n");
    git(dir, "stash", "push", "-m", "update alpha");

    const bootstrap = await loadFromRepo(dir, {
      kind: "stash-show",
      options: { mode: "auto" },
    });

    expect(bootstrap.changeset.files.map((file) => file.path)).toEqual(["alpha.ts"]);
  });

  test("rejects stash show when configured for jj", async () => {
    const dir = createTempDir("hunk-stash-jj-");

    await expect(
      loadFromRepo(dir, {
        kind: "stash-show",
        options: { mode: "auto", vcs: "jj" },
      }),
    ).rejects.toThrow("`hunk stash show` requires Git VCS mode.");
  });

  test("reports a friendly error when no stash entries exist", async () => {
    const dir = createTempRepo("hunk-stash-empty-");

    writeFileSync(join(dir, "alpha.ts"), "export const alpha = 1;\n");
    git(dir, "add", "alpha.ts");
    git(dir, "commit", "-m", "initial");

    await expect(
      loadFromRepo(dir, {
        kind: "stash-show",
        options: { mode: "auto" },
      }),
    ).rejects.toThrow("`hunk stash show` could not find a stash entry to show.");
  });

  test("reports a friendly error when a stash ref does not exist", async () => {
    const dir = createTempRepo("hunk-stash-missing-ref-");

    writeFileSync(join(dir, "alpha.ts"), "export const alpha = 1;\n");
    git(dir, "add", "alpha.ts");
    git(dir, "commit", "-m", "initial");

    writeFileSync(join(dir, "alpha.ts"), "export const alpha = 2;\n");
    git(dir, "stash", "push", "-m", "update alpha");

    await expect(
      loadFromRepo(dir, {
        kind: "stash-show",
        ref: "stash@{99}",
        options: { mode: "auto" },
      }),
    ).rejects.toThrow("`hunk stash show stash@{99}` could not resolve stash entry `stash@{99}`.");
  });

  test("strips parser-added line endings from rename-only paths", async () => {
    const bootstrap = await loadAppBootstrap({
      kind: "patch",
      text: [
        "diff --git a/pi/extensions/loop.ts b/agents/pi/extensions/notify.ts",
        "similarity index 100%",
        "rename from pi/extensions/loop.ts",
        "rename to agents/pi/extensions/notify.ts",
      ].join("\n"),
      options: { mode: "auto" },
    });

    expect(bootstrap.changeset.files).toHaveLength(1);
    expect(bootstrap.changeset.files[0]).toMatchObject({
      path: "agents/pi/extensions/notify.ts",
      previousPath: "pi/extensions/loop.ts",
      metadata: {
        name: "agents/pi/extensions/notify.ts",
        prevName: "pi/extensions/loop.ts",
        type: "rename-pure",
      },
    });
  });

  test("rejects malformed inline patch text instead of treating it as an empty review", async () => {
    await expect(
      loadAppBootstrap({
        kind: "patch",
        text: [
          "\u001b]0;title\u0007not really a patch",
          "--- separator only",
          "@@ section heading",
          "still plain text",
        ].join("\n"),
        options: { mode: "auto" },
      }),
    ).rejects.toThrow("No recognizable file changes in patch input");
  });

  test("loads colorized git patch files like the real pager stdin stream", async () => {
    const dir = mkdtempSync(join(tmpdir(), "hunk-patch-"));
    tempDirs.push(dir);

    const before = join(dir, "before.ts");
    const after = join(dir, "after.ts");
    const patch = join(dir, "input.patch");

    writeFileSync(before, "export const answer = 41;\n");
    writeFileSync(after, "export const answer = 42;\nexport const added = true;\n");

    const diffProc = Bun.spawnSync(
      ["git", "diff", "--no-index", "--color=always", "--", "before.ts", "after.ts"],
      {
        cwd: dir,
        stdin: "ignore",
        stdout: "pipe",
        stderr: "pipe",
      },
    );

    if (diffProc.exitCode !== 0 && diffProc.exitCode !== 1) {
      const stderr = Buffer.from(diffProc.stderr).toString("utf8");
      throw new Error(stderr.trim() || `git diff --color=always failed`);
    }

    writeFileSync(patch, Buffer.from(diffProc.stdout).toString("utf8"));

    const bootstrap = await loadAppBootstrap({
      kind: "patch",
      file: patch,
      options: { mode: "auto" },
    });

    expect(bootstrap.changeset.files).toHaveLength(1);
    expect(bootstrap.changeset.files[0]?.path.endsWith("after.ts")).toBe(true);
    expect(bootstrap.changeset.files[0]?.stats.additions).toBeGreaterThan(0);
  });

  test("loads no-index patches whose file paths include /2/ segments", async () => {
    const dir = mkdtempSync(join(tmpdir(), "hunk-patch-"));
    tempDirs.push(dir);

    const beforeDir = join(dir, "before", "feat", "2.0");
    const afterDir = join(dir, "after", "feat", "2.0");
    const before = join(beforeDir, "auth.ts");
    const after = join(afterDir, "auth.ts");
    const patch = join(dir, "input.patch");

    mkdirSync(beforeDir, { recursive: true });
    mkdirSync(afterDir, { recursive: true });
    writeFileSync(before, "export const answer = 41;\n");
    writeFileSync(after, "export const answer = 42;\nexport const added = true;\n");

    const diffProc = Bun.spawnSync(
      ["git", "diff", "--no-index", "--color=always", "--", before, after],
      {
        cwd: dir,
        stdin: "ignore",
        stdout: "pipe",
        stderr: "pipe",
      },
    );

    if (diffProc.exitCode !== 0 && diffProc.exitCode !== 1) {
      const stderr = Buffer.from(diffProc.stderr).toString("utf8");
      throw new Error(stderr.trim() || `git diff --color=always failed`);
    }

    writeFileSync(patch, Buffer.from(diffProc.stdout).toString("utf8"));

    const bootstrap = await loadAppBootstrap({
      kind: "patch",
      file: patch,
      options: { mode: "auto" },
    });

    expect(bootstrap.changeset.files).toHaveLength(1);
    expect(bootstrap.changeset.files[0]?.path).toMatch(/feat[\\/]+2\.0[\\/]+auth\.ts$/);
  });

  test("loads patch text emitted with diff.noprefix=true (e.g. from `hunk pager` stdin)", async () => {
    const bootstrap = await loadAppBootstrap({
      kind: "patch",
      text: [
        "diff --git src/example.ts src/example.ts",
        "index 0000000..1111111 100644",
        "--- src/example.ts",
        "+++ src/example.ts",
        "@@ -1,1 +1,2 @@",
        " const value = 1;",
        "+const added = 2;",
      ].join("\n"),
      options: { mode: "auto" },
    });

    expect(bootstrap.changeset.files).toHaveLength(1);
    expect(bootstrap.changeset.files[0]).toMatchObject({
      path: "src/example.ts",
      metadata: { name: "src/example.ts", type: "change" },
    });
    expect(bootstrap.changeset.files[0]?.stats.additions).toBe(1);
  });

  test("loads patch text emitted with diff.mnemonicPrefix=true (e.g. from `hunk pager` stdin)", async () => {
    const dir = createTempRepo("hunk-patch-mnemonic-prefix-");

    writeFileSync(join(dir, "example.ts"), "export const value = 1;\n");
    git(dir, "add", ".");
    git(dir, "commit", "-m", "initial");

    writeFileSync(join(dir, "example.ts"), "export const value = 2;\n");
    const patchText = git(dir, "-c", "diff.mnemonicPrefix=true", "diff", "--", "example.ts");

    expect(patchText).toContain("diff --git i/example.ts w/example.ts");

    const bootstrap = await loadAppBootstrap({
      kind: "patch",
      text: patchText,
      options: { mode: "auto" },
    });

    expect(bootstrap.changeset.files).toHaveLength(1);
    expect(bootstrap.changeset.files[0]).toMatchObject({
      path: "example.ts",
      metadata: { name: "example.ts", type: "change" },
    });
    expect(bootstrap.changeset.files[0]?.stats).toEqual({
      additions: 1,
      deletions: 1,
    });
  });

  test("loads renamed patch text emitted with diff.mnemonicPrefix=true", async () => {
    const dir = createTempRepo("hunk-patch-mnemonic-rename-");

    writeFileSync(join(dir, "old.ts"), "export const value = 1;\n");
    git(dir, "add", ".");
    git(dir, "commit", "-m", "initial");

    git(dir, "mv", "old.ts", "new.ts");
    const patchText = git(dir, "-c", "diff.mnemonicPrefix=true", "diff", "--cached");

    expect(patchText).toContain("diff --git c/old.ts i/new.ts");

    const bootstrap = await loadAppBootstrap({
      kind: "patch",
      text: patchText,
      options: { mode: "auto" },
    });

    expect(bootstrap.changeset.files).toHaveLength(1);
    expect(bootstrap.changeset.files[0]).toMatchObject({
      path: "new.ts",
      previousPath: "old.ts",
      metadata: { type: "rename-pure" },
    });
    expect(bootstrap.changeset.files[0]?.patch).toContain("diff --git a/old.ts b/new.ts");
  });

  test("does not strip real directories that look like mnemonic prefixes in noprefix renames", async () => {
    const dir = createTempRepo("hunk-patch-noprefix-mnemonic-dir-");

    mkdirSync(join(dir, "c"));
    writeFileSync(join(dir, "c/foo.ts"), "export const value = 1;\n");
    git(dir, "add", ".");
    git(dir, "commit", "-m", "initial");

    mkdirSync(join(dir, "w"));
    git(dir, "mv", "c/foo.ts", "w/bar.ts");
    const patchText = git(dir, "-c", "diff.noprefix=true", "diff", "--cached");

    expect(patchText).toContain("diff --git c/foo.ts w/bar.ts");

    const bootstrap = await loadAppBootstrap({
      kind: "patch",
      text: patchText,
      options: { mode: "auto" },
    });

    expect(bootstrap.changeset.files).toHaveLength(1);
    expect(bootstrap.changeset.files[0]).toMatchObject({
      path: "w/bar.ts",
      previousPath: "c/foo.ts",
      metadata: { type: "rename-pure" },
    });
    expect(bootstrap.changeset.files[0]?.patch).toContain("diff --git a/c/foo.ts b/w/bar.ts");
  });

  test("loads noprefix rename patches by recovering the rename pair from the headers", async () => {
    const bootstrap = await loadAppBootstrap({
      kind: "patch",
      text: [
        "diff --git old/path.ts new/path.ts",
        "similarity index 100%",
        "rename from old/path.ts",
        "rename to new/path.ts",
      ].join("\n"),
      options: { mode: "auto" },
    });

    expect(bootstrap.changeset.files).toHaveLength(1);
    expect(bootstrap.changeset.files[0]).toMatchObject({
      path: "new/path.ts",
      previousPath: "old/path.ts",
      metadata: { type: "rename-pure" },
    });
  });

  test("loads quoted noprefix patch text emitted for escaped git paths", async () => {
    const patchText = [
      'diff --git "src\\tfile.txt" "src\\tfile.txt"',
      "index 5626abf..f719efd 100644",
      '--- "src\\tfile.txt"',
      '+++ "src\\tfile.txt"',
      "@@ -1 +1 @@",
      "-one",
      "+two",
      "",
    ].join("\n");

    const bootstrap = await loadAppBootstrap({
      kind: "patch",
      text: patchText,
      options: { mode: "auto" },
    });

    expect(bootstrap.changeset.files).toHaveLength(1);
    expect(bootstrap.changeset.files[0]).toMatchObject({
      path: "src\tfile.txt",
      metadata: { name: "src\tfile.txt", type: "change" },
    });
    expect(bootstrap.changeset.files[0]?.stats).toEqual({
      additions: 1,
      deletions: 1,
    });
  });

  test("preserves literal backslashes when matching exact Git-quoted paths", async () => {
    replaceExtensionFileLanguages([
      {
        matcher: { kind: "filename", value: "Hunkfile" },
        language: "python",
      },
      {
        matcher: { kind: "filename", value: "tools\\Hunkfile" },
        language: "ruby",
      },
    ]);
    const escapedPath = String.raw`tools\\Hunkfile`;
    const bootstrap = await loadAppBootstrap({
      kind: "patch",
      text: [
        `diff --git "a/${escapedPath}" "b/${escapedPath}"`,
        `--- "a/${escapedPath}"`,
        `+++ "b/${escapedPath}"`,
        "@@ -1 +1 @@",
        "-one",
        "+two",
      ].join("\n"),
      options: { mode: "auto" },
    });

    expect(bootstrap.changeset.files[0]?.path).toBe("tools\\Hunkfile");
    expect(bootstrap.changeset.files[0]?.language).toBe("ruby");
  });

  test("preserves trailing control characters in exact Git-quoted paths", async () => {
    const escapedPath = String.raw`line\n`;
    const bootstrap = await loadAppBootstrap({
      kind: "patch",
      text: [
        `diff --git "a/${escapedPath}" "b/${escapedPath}"`,
        `--- "a/${escapedPath}"`,
        `+++ "b/${escapedPath}"`,
        "@@ -1 +1 @@",
        "-one",
        "+two",
      ].join("\n"),
      options: { mode: "auto" },
    });

    expect(bootstrap.changeset.files[0]?.path).toBe("line\n");
    expect(bootstrap.changeset.files[0]?.metadata.name).toBe("line\n");
  });

  test("decodes Git-quoted UTF-8 paths from external patch input", async () => {
    const escapedPath = String.raw`\345\233\275\351\232\233\345\214\226/\346\227\245\346\234\254\350\252\236-\353\263\200\352\262\275-\360\237\247\252.txt`;
    const path = "国際化/日本語-변경-🧪.txt";
    const bootstrap = await loadAppBootstrap({
      kind: "patch",
      text: [
        `diff --git "a/${escapedPath}" "b/${escapedPath}"`,
        "index 5626abf..f719efd 100644",
        `--- "a/${escapedPath}"`,
        `+++ "b/${escapedPath}"`,
        "@@ -1 +1 @@",
        "-one",
        "+two",
        "",
      ].join("\n"),
      options: { mode: "auto" },
    });

    expect(bootstrap.changeset.files).toHaveLength(1);
    expect(bootstrap.changeset.files[0]).toMatchObject({
      path,
      metadata: { name: path, type: "change" },
    });
    expect(bootstrap.changeset.files[0]?.patch).toContain(`diff --git a/${path} b/${path}`);
  });

  test("decodes both sides of Git-quoted UTF-8 rename metadata", async () => {
    const escapedOldPath = String.raw`\346\227\245\346\234\254\350\252\236.txt`;
    const escapedNewPath = String.raw`\355\225\234\352\265\255\354\226\264\360\237\247\252.txt`;
    const bootstrap = await loadAppBootstrap({
      kind: "patch",
      text: [
        `diff --git "a/${escapedOldPath}" "b/${escapedNewPath}"`,
        "similarity index 100%",
        `rename from "${escapedOldPath}"`,
        `rename to "${escapedNewPath}"`,
      ].join("\n"),
      options: { mode: "auto" },
    });

    expect(bootstrap.changeset.files).toHaveLength(1);
    expect(bootstrap.changeset.files[0]).toMatchObject({
      path: "한국어🧪.txt",
      previousPath: "日本語.txt",
      metadata: { name: "한국어🧪.txt", prevName: "日本語.txt", type: "rename-pure" },
    });
  });

  test("does not mangle a deleted SQL `-- comment` line in a noprefix patch", async () => {
    // The original source line `-- drop table users;` (a SQL comment) is encoded in a unified
    // diff deletion as `--- drop table users;` — three dashes (one for the deletion marker,
    // two from the comment) and a space. That looks identical to a `--- a/path` file header
    // on its own, so the noprefix prefix-restorer must stop rewriting `--- ` lines once the
    // `+++ ` line of the current block has been emitted.
    const bootstrap = await loadAppBootstrap({
      kind: "patch",
      text: [
        "diff --git db/schema.sql db/schema.sql",
        "index 0000000..1111111 100644",
        "--- db/schema.sql",
        "+++ db/schema.sql",
        "@@ -1,3 +1,2 @@",
        " CREATE TABLE users (id INT);",
        "--- drop table users;",
        " CREATE TABLE posts (id INT);",
      ].join("\n"),
      options: { mode: "auto" },
    });

    expect(bootstrap.changeset.files).toHaveLength(1);
    const file = bootstrap.changeset.files[0]!;
    expect(file.path).toBe("db/schema.sql");
    expect(file.stats.deletions).toBe(1);
    // The deleted content must round-trip as `-- drop table users;` (the original SQL line),
    // not as `-- a/drop table users;` (the corruption produced when the rewriter is still
    // active inside the hunk body).
    expect(file.metadata.deletionLines).toContain("-- drop table users;\n");
    expect(file.metadata.deletionLines.some((line) => line.includes("a/"))).toBe(false);
  });

  test("leaves correctly prefixed patches untouched even when paths sit inside an `a/` directory", async () => {
    const bootstrap = await loadAppBootstrap({
      kind: "patch",
      text: [
        "diff --git a/a/inner.ts b/a/inner.ts",
        "index 0000000..1111111 100644",
        "--- a/a/inner.ts",
        "+++ b/a/inner.ts",
        "@@ -1,1 +1,2 @@",
        " const x = 1;",
        "+const y = 2;",
      ].join("\n"),
      options: { mode: "auto" },
    });

    expect(bootstrap.changeset.files).toHaveLength(1);
    expect(bootstrap.changeset.files[0]?.path).toBe("a/inner.ts");
  });
});

describe("loadAppBootstrap source fetcher attachment", () => {
  test("file-pair diffs attach a fetcher that resolves both fs sides", async () => {
    const dir = mkdtempSync(join(tmpdir(), "hunk-source-pair-"));
    tempDirs.push(dir);

    const left = join(dir, "before.ts");
    const right = join(dir, "after.ts");
    writeFileSync(left, "old\n");
    writeFileSync(right, "new\n");

    const bootstrap = await loadAppBootstrap({
      kind: "diff",
      left,
      right,
      options: { mode: "auto" },
    });

    const file = bootstrap.changeset.files[0];
    expect(file?.sourceFetcher).toBeDefined();
    expect(await file?.sourceFetcher?.getFullText("old")).toBe("old\n");
    expect(await file?.sourceFetcher?.getFullText("new")).toBe("new\n");
  });

  test("git working-tree diffs read the new side from the working tree and the old side from the index", async () => {
    const dir = createTempRepo("hunk-source-git-wt-");
    writeFileSync(join(dir, "value.txt"), "first\n");
    git(dir, "add", "value.txt");
    git(dir, "commit", "-m", "initial");

    writeFileSync(join(dir, "value.txt"), "second\n");

    const bootstrap = await loadFromRepo(dir, {
      kind: "vcs",
      staged: false,
      options: { mode: "auto" },
    });

    const file = bootstrap.changeset.files[0];
    expect(file?.sourceFetcher).toBeDefined();
    expect(await file?.sourceFetcher?.getFullText("new")).toBe("second\n");
    expect(await file?.sourceFetcher?.getFullText("old")).toBe("first\n");
  });

  test("git source fetchers use the custom git executable from bootstrap loading", async () => {
    const dir = createTempRepo("hunk-source-custom-git-");
    writeFileSync(join(dir, "value.txt"), "first\n");
    git(dir, "add", "value.txt");
    git(dir, "commit", "-m", "initial");
    writeFileSync(join(dir, "value.txt"), "second\n");

    const gitExecutable = "hunk-custom-git";
    const syncCalls: string[][] = [];
    const asyncCalls: string[][] = [];
    const originalSpawnSync = Bun.spawnSync;
    const originalSpawn = Bun.spawn;
    const mutableBun = Bun as unknown as {
      spawnSync: typeof Bun.spawnSync;
      spawn: typeof Bun.spawn;
    };

    mutableBun.spawnSync = ((cmds: string[], options?: Parameters<typeof Bun.spawnSync>[1]) => {
      if (cmds[0] === gitExecutable) {
        syncCalls.push(cmds);
        return originalSpawnSync(["git", ...cmds.slice(1)], options);
      }

      return originalSpawnSync(cmds, options);
    }) as typeof Bun.spawnSync;
    mutableBun.spawn = ((cmds: string[], options?: Parameters<typeof Bun.spawn>[1]) => {
      if (cmds[0] === gitExecutable) {
        asyncCalls.push(cmds);
        return originalSpawn(["git", ...cmds.slice(1)], options);
      }

      return originalSpawn(cmds, options);
    }) as typeof Bun.spawn;

    try {
      const bootstrap = await loadAppBootstrap(
        {
          kind: "vcs",
          staged: false,
          options: { mode: "auto" },
        },
        {
          cwd: dir,
          vcsCatalog: createVcsCatalog(
            [toInternalVcsAdapter(createGitVcsAdapter({ gitExecutable }))],
            "git",
          ),
        },
      );

      const file = bootstrap.changeset.files[0];
      expect(await file?.sourceFetcher?.getFullText("old")).toBe("first\n");
    } finally {
      mutableBun.spawnSync = originalSpawnSync;
      mutableBun.spawn = originalSpawn;
    }

    expect(syncCalls).toEqual([]);
    expect(asyncCalls.some((call) => call.includes("rev-parse"))).toBe(true);
    expect(asyncCalls.some((call) => call.includes("diff"))).toBe(true);
    expect(asyncCalls).toContainEqual([gitExecutable, "cat-file", "blob", ":value.txt"]);
  });

  test("unstaged working-tree diffs read old source from the index when it differs from HEAD", async () => {
    const dir = createTempRepo("hunk-source-git-wt-index-");
    writeFileSync(join(dir, "value.txt"), "committed\n");
    git(dir, "add", "value.txt");
    git(dir, "commit", "-m", "initial");

    writeFileSync(join(dir, "value.txt"), "staged\n");
    git(dir, "add", "value.txt");
    writeFileSync(join(dir, "value.txt"), "working tree\n");

    const bootstrap = await loadFromRepo(dir, {
      kind: "vcs",
      staged: false,
      options: { mode: "auto" },
    });

    const file = bootstrap.changeset.files[0];
    expect(file?.sourceFetcher).toBeDefined();
    expect(await file?.sourceFetcher?.getFullText("old")).toBe("staged\n");
    expect(await file?.sourceFetcher?.getFullText("new")).toBe("working tree\n");
  });

  test("`hunk show <ref>` resolves both sides through git blobs", async () => {
    const dir = createTempRepo("hunk-source-show-");
    writeFileSync(join(dir, "value.txt"), "first\n");
    git(dir, "add", "value.txt");
    git(dir, "commit", "-m", "initial");

    writeFileSync(join(dir, "value.txt"), "second\n");
    git(dir, "add", "value.txt");
    git(dir, "commit", "-m", "second");

    const bootstrap = await loadFromRepo(dir, {
      kind: "show",
      ref: "HEAD",
      options: { mode: "auto" },
    });

    const file = bootstrap.changeset.files[0];
    expect(file?.sourceFetcher).toBeDefined();
    expect(await file?.sourceFetcher?.getFullText("new")).toBe("second\n");
    expect(await file?.sourceFetcher?.getFullText("old")).toBe("first\n");
  });

  test("`hunk show <ref>` refuses to expand source blobs above the source cap", async () => {
    const dir = createTempRepo("hunk-source-show-large-");
    const lines = Array.from({ length: 130_000 }, (_, index) => `line ${index + 1}`);
    writeFileSync(join(dir, "large.txt"), `${lines.join("\n")}\n`);
    git(dir, "add", "large.txt");
    git(dir, "commit", "-m", "initial");

    lines[65_000] = "line 65001 changed";
    writeFileSync(join(dir, "large.txt"), `${lines.join("\n")}\n`);
    git(dir, "add", "large.txt");
    git(dir, "commit", "-m", "change middle line");

    const bootstrap = await loadFromRepo(dir, {
      kind: "show",
      ref: "HEAD",
      options: { mode: "auto" },
    });

    const file = bootstrap.changeset.files[0];
    expect(file?.sourceFetcher).toBeDefined();
    expect(file?.metadata.hunks.length).toBeGreaterThan(0);
    await expect(file?.sourceFetcher?.getFullText("new")).rejects.toBeInstanceOf(
      SourceTextTooLargeError,
    );
  });

  test("`hunk show <ref>` pins expansion sources after the ref moves", async () => {
    const dir = createTempRepo("hunk-source-show-pinned-");
    writeFileSync(join(dir, "value.txt"), "first\n");
    git(dir, "add", "value.txt");
    git(dir, "commit", "-m", "initial");

    writeFileSync(join(dir, "value.txt"), "second\n");
    git(dir, "add", "value.txt");
    git(dir, "commit", "-m", "second");

    const bootstrap = await loadFromRepo(dir, {
      kind: "show",
      ref: "HEAD",
      options: { mode: "auto" },
    });

    writeFileSync(join(dir, "value.txt"), "third\n");
    git(dir, "add", "value.txt");
    git(dir, "commit", "-m", "third");

    const file = bootstrap.changeset.files[0];
    expect(await file?.sourceFetcher?.getFullText("new")).toBe("second\n");
    expect(await file?.sourceFetcher?.getFullText("old")).toBe("first\n");
  });

  test("`hunk stash show` pins expansion sources after stash@{0} moves", async () => {
    const dir = createTempRepo("hunk-source-stash-pinned-");
    writeFileSync(join(dir, "value.txt"), "base\n");
    git(dir, "add", "value.txt");
    git(dir, "commit", "-m", "initial");

    writeFileSync(join(dir, "value.txt"), "first stash\n");
    git(dir, "stash", "push", "-m", "first stash");

    const bootstrap = await loadFromRepo(dir, {
      kind: "stash-show",
      options: { mode: "auto" },
    });

    writeFileSync(join(dir, "value.txt"), "second stash\n");
    git(dir, "stash", "push", "-m", "second stash");

    const file = bootstrap.changeset.files[0];
    expect(await file?.sourceFetcher?.getFullText("new")).toBe("first stash\n");
    expect(await file?.sourceFetcher?.getFullText("old")).toBe("base\n");
  });

  test("untracked files attach a fetcher whose old side is null", async () => {
    const dir = createTempRepo("hunk-source-untracked-");
    writeFileSync(join(dir, "tracked.ts"), "tracked\n");
    git(dir, "add", "tracked.ts");
    git(dir, "commit", "-m", "initial");

    writeFileSync(join(dir, "added.txt"), "added contents\n");

    const bootstrap = await loadFromRepo(dir, {
      kind: "vcs",
      staged: false,
      options: { mode: "auto" },
    });

    const untracked = bootstrap.changeset.files.find((entry) => entry.isUntracked);
    expect(untracked?.sourceFetcher).toBeDefined();
    expect(await untracked?.sourceFetcher?.getFullText("new")).toBe("added contents\n");
    expect(await untracked?.sourceFetcher?.getFullText("old")).toBeNull();
  });

  test("deleted Unicode files attach a fetcher with new=null and old source", async () => {
    const dir = createTempRepo("hunk-source-deleted-");
    const path = "削除-🧪.txt";
    writeFileSync(join(dir, path), "going away\n");
    git(dir, "add", path);
    git(dir, "commit", "-m", "add victim");
    git(dir, "rm", path);
    git(dir, "commit", "-m", "remove victim");

    const bootstrap = await loadFromRepo(dir, {
      kind: "show",
      ref: "HEAD",
      options: { mode: "auto" },
    });

    const file = bootstrap.changeset.files[0];
    expect(file?.path).toBe(path);
    expect(file?.metadata.type).toBe("deleted");
    expect(file?.sourceFetcher).toBeDefined();
    expect(await file?.sourceFetcher?.getFullText("new")).toBeNull();
    expect(await file?.sourceFetcher?.getFullText("old")).toBe("going away\n");
  });

  test("renamed Unicode files read the old side from previousPath blob", async () => {
    const dir = createTempRepo("hunk-source-renamed-");
    writeFileSync(join(dir, "日本語.txt"), "shared\nold-only\nshared\n");
    git(dir, "add", "日本語.txt");
    git(dir, "commit", "-m", "add before");
    git(dir, "mv", "日本語.txt", "한국어🧪.txt");
    writeFileSync(join(dir, "한국어🧪.txt"), "shared\nnew-only\nshared\n");
    git(dir, "add", "한국어🧪.txt");
    git(dir, "commit", "-m", "rename and modify");

    const bootstrap = await loadFromRepo(dir, {
      kind: "show",
      ref: "HEAD",
      options: { mode: "auto" },
    });

    const file = bootstrap.changeset.files[0];
    expect(file?.path).toBe("한국어🧪.txt");
    expect(file?.previousPath).toBe("日本語.txt");
    expect(file?.sourceFetcher).toBeDefined();
    expect(await file?.sourceFetcher?.getFullText("old")).toBe("shared\nold-only\nshared\n");
    expect(await file?.sourceFetcher?.getFullText("new")).toBe("shared\nnew-only\nshared\n");
  }, 10_000);

  test("raw patch input does not attach a source fetcher", async () => {
    const dir = mkdtempSync(join(tmpdir(), "hunk-source-patch-"));
    tempDirs.push(dir);

    const patch = join(dir, "change.patch");
    writeFileSync(
      patch,
      [
        "diff --git a/a.txt b/a.txt",
        "--- a/a.txt",
        "+++ b/a.txt",
        "@@ -1 +1 @@",
        "-old",
        "+new",
        "",
      ].join("\n"),
    );

    const bootstrap = await loadAppBootstrap({
      kind: "patch",
      file: patch,
      options: { mode: "auto" },
    });

    expect(bootstrap.changeset.files[0]?.sourceFetcher).toBeUndefined();
  });
});

describe("loadAppBootstrap byte fetcher attachment", () => {
  // Not valid UTF-8, so the bytes only survive a read that never decodes them as text.
  const before = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0xff, 0x01]);
  const after = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0xfe, 0x02, 0x03]);

  test("binary file-pair diffs read both sides from disk", async () => {
    const dir = createTempDir("hunk-bytes-pair-");
    const left = join(dir, "before.png");
    const right = join(dir, "after.png");
    writeFileSync(left, before);
    writeFileSync(right, after);

    const bootstrap = await loadAppBootstrap({
      kind: "diff",
      left,
      right,
      options: { mode: "auto" },
    });

    const file = bootstrap.changeset.files[0];
    expect(file?.isBinary).toBe(true);
    expect(await file?.byteFetcher?.getBytes("old")).toEqual(new Uint8Array(before));
    expect(await file?.byteFetcher?.getBytes("new")).toEqual(new Uint8Array(after));
  });

  test("git working-tree binary diffs read the index and the working tree, without a text fetcher", async () => {
    const dir = createTempRepo("hunk-bytes-git-wt-");
    writeFileSync(join(dir, "icon.png"), before);
    git(dir, "add", "icon.png");
    git(dir, "commit", "-m", "initial");
    writeFileSync(join(dir, "icon.png"), after);

    const bootstrap = await loadFromRepo(dir, {
      kind: "vcs",
      staged: false,
      options: { mode: "auto" },
    });

    const file = bootstrap.changeset.files[0];
    expect(file?.isBinary).toBe(true);
    // Binary files stay out of text consumers such as context expansion.
    expect(file?.sourceFetcher).toBeUndefined();
    expect(await file?.byteFetcher?.getBytes("old")).toEqual(new Uint8Array(before));
    expect(await file?.byteFetcher?.getBytes("new")).toEqual(new Uint8Array(after));
  });

  test("git commit reviews read the parent and the commit, and an added image has no old side", async () => {
    const dir = createTempRepo("hunk-bytes-git-show-");
    writeFileSync(join(dir, "seed.txt"), "seed\n");
    git(dir, "add", "seed.txt");
    git(dir, "commit", "-m", "seed");
    writeFileSync(join(dir, "icon.png"), after);
    git(dir, "add", "icon.png");
    git(dir, "commit", "-m", "add icon");
    // The working copy moving on must not change what the commit review shows.
    writeFileSync(join(dir, "icon.png"), before);

    const bootstrap = await loadFromRepo(dir, {
      kind: "show",
      ref: "HEAD",
      options: { mode: "auto" },
    });

    const file = bootstrap.changeset.files.find((entry) => entry.path === "icon.png");
    expect(await file?.byteFetcher?.getBytes("old")).toBeNull();
    expect(await file?.byteFetcher?.getBytes("new")).toEqual(new Uint8Array(after));
  });

  test("untracked binary files read their only version from the working tree", async () => {
    const dir = createTempRepo("hunk-bytes-untracked-");
    writeFileSync(join(dir, "seed.txt"), "seed\n");
    git(dir, "add", "seed.txt");
    git(dir, "commit", "-m", "seed");
    writeFileSync(join(dir, "icon.png"), after);

    const bootstrap = await loadFromRepo(dir, {
      kind: "vcs",
      staged: false,
      options: { mode: "auto" },
    });

    const file = bootstrap.changeset.files.find((entry) => entry.path === "icon.png");
    expect(file?.isUntracked).toBe(true);
    expect(await file?.byteFetcher?.getBytes("old")).toBeNull();
    expect(await file?.byteFetcher?.getBytes("new")).toEqual(new Uint8Array(after));
  });
});

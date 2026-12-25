import { afterEach, describe, expect, setDefaultTimeout, spyOn, test } from "bun:test";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { platform, tmpdir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { createGitVcsAdapter, describeGitDiffTitleRange, GitVcsAdapter, statSignature } from ".";
import type {
  ExtensionVcsDiffInput,
  ExtensionVcsOperations,
  ExtensionVcsShowInput,
  ExtensionVcsStashShowInput,
} from "hunkdiff/extension";

// The adapter is written against the published contract, so the tests read it
// through that contract too — including the capabilities Git is the only
// bundled backend to use.
const gitOperations: ExtensionVcsOperations = GitVcsAdapter.operations;

// Hosted Windows runners can spend several seconds starting each real Git process.
// Keep this integration-like adapter suite bounded without using Bun's five-second default.
setDefaultTimeout(30_000);

describe("GitVcsAdapter published surface", () => {
  test("implements every review operation the contract defines", () => {
    expect(gitOperations["working-tree-diff"]).toBeDefined();
    expect(gitOperations["revision-show"]).toBeDefined();
    expect(gitOperations["stash-show"]).toBeDefined();
    // Git is the detection baseline every other backend positions against.
    expect(GitVcsAdapter.detectionPriority).toBe(0);
  });
});

const tempDirs: string[] = [];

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

/** Remove Git's optional moved-line colors before asserting patch text semantics. */
function stripAnsi(text: string) {
  return text.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, "");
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

function createTempRepo(prefix: string) {
  const dir = createTempDir(prefix);
  git(dir, "init", "--initial-branch", "master");
  git(dir, "config", "user.name", "Test User");
  git(dir, "config", "user.email", "test@example.com");
  git(dir, "config", "commit.gpgsign", "false");
  return dir;
}

/** Create an empty repository that has no working tree. */
function createTempBareRepo(prefix: string) {
  const dir = createTempDir(prefix);
  git(dir, "init", "--bare", "--initial-branch", "master");
  return dir;
}

/** Wrap Git and move master after review metadata captures an immutable revision. */
function createRefMovingGitExecutable(repo: string, movedRevision: string) {
  const gitExecutable = Bun.which("git");
  if (!gitExecutable) throw new Error("Git is required for adapter tests.");
  const wrapper = join(repo, "move-ref-git");
  writeFileSync(
    wrapper,
    [
      "#!/bin/sh",
      'if [ "$1" = "log" ]; then',
      `  ${JSON.stringify(gitExecutable)} "$@"`,
      "  status=$?",
      `  ${JSON.stringify(gitExecutable)} update-ref refs/heads/master ${JSON.stringify(movedRevision)}`,
      '  exit "$status"',
      "fi",
      `exec ${JSON.stringify(gitExecutable)} "$@"`,
      "",
    ].join("\n"),
  );
  chmodSync(wrapper, 0o755);
  return wrapper;
}

/**
 * Wrap Git so one review's stats or its first patch run a shell snippet before Git.
 *
 * `$state/patch` exists once the first patch was asked for. Later patches go straight to Git.
 * Snippets can run the real Git as `$git`.
 */
function createScriptedGitExecutable({ onStats = ":", onFirstPatch = ":" }) {
  const gitExecutable = Bun.which("git");
  if (!gitExecutable) throw new Error("Git is required for adapter tests.");
  const state = createTempDir("hunk-git-adapter-scripted-");
  const wrapper = join(state, "scripted-git");
  writeFileSync(
    wrapper,
    [
      "#!/bin/sh",
      `state=${JSON.stringify(state)}`,
      `git=${JSON.stringify(gitExecutable)}`,
      'case " $* " in',
      `  *" --numstat "*) ${onStats} ;;`,
      `  *" diff "*) if mkdir "$state/patch" 2>/dev/null; then ${onFirstPatch}; fi ;;`,
      "esac",
      'exec "$git" "$@"',
      "",
    ].join("\n"),
  );
  chmodSync(wrapper, 0o755);
  return { wrapper, state };
}

/** Shell that waits for a path to exist, and fails Git when it never does. */
function waitForPathSnippet(path: string) {
  return `tries=0; while [ ! -e "${path}" ]; do tries=$((tries + 1)); [ "$tries" -gt 100 ] && { echo "never saw ${path}" >&2; exit 3; }; sleep 0.05; done`;
}

/** Create a repository with one unstaged edit from `one` to `two`. */
function createEditedTempRepo() {
  const repo = createTempRepo("hunk-git-adapter-edited-");
  writeFileSync(join(repo, "file.txt"), "one\n");
  git(repo, "add", "file.txt");
  git(repo, "commit", "-m", "initial");
  writeFileSync(join(repo, "file.txt"), "two\n");
  return repo;
}

/** Load a working-tree review through one Git executable. */
function loadWorkingTreeReview(repo: string, gitExecutable: string) {
  return createGitVcsAdapter({ gitExecutable }).operations["working-tree-diff"]!.load(
    { kind: "vcs", staged: false, options: {} },
    { cwd: repo },
  );
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("GitVcsAdapter", () => {
  test("uses GitHub-style seven-character object IDs in comparison titles", () => {
    const sha1From = "0123456789abcdef0123456789abcdef01234567";
    const sha1To = "89abcdef0123456789abcdef0123456789abcdef";
    const sha256 = "a".repeat(64);

    expect(describeGitDiffTitleRange({ rangeEndpoints: { from: sha1From, to: sha1To } })).toBe(
      "0123456..89abcde",
    );
    expect(describeGitDiffTitleRange({ range: `${sha1From}...${sha256}` })).toBe(
      "0123456...aaaaaaa",
    );
    expect(describeGitDiffTitleRange({ range: `..${sha1To}` })).toBe("..89abcde");
    expect(describeGitDiffTitleRange({ range: `${sha1From}..` })).toBe("0123456..");
    expect(describeGitDiffTitleRange({ rangeEndpoints: { from: "main", to: "feature" } })).toBe(
      "main..feature",
    );
    expect(
      describeGitDiffTitleRange({
        rangeEndpoints: { from: `refs/heads/${"a".repeat(40)}`, to: "main" },
      }),
    ).toBe(`refs/heads/${"a".repeat(40)}..main`);
  });

  test("detects Git repositories from nested directories", () => {
    const repo = createTempRepo("hunk-git-adapter-detect-");
    const nested = join(repo, "src", "nested");
    mkdirSync(nested, { recursive: true });

    expect(GitVcsAdapter.detect(nested)).toEqual({ id: "git", repoRoot: repo });
  });

  test("rejects option-like endpoints from direct adapter callers", async () => {
    const repo = createTempRepo("hunk-git-adapter-endpoint-trust-");
    const input = {
      kind: "vcs",
      rangeEndpoints: { from: "main", to: "--output=unsafe" },
      staged: false,
      options: {},
    } satisfies ExtensionVcsDiffInput;

    await expect(
      GitVcsAdapter.operations["working-tree-diff"]!.load(input, { cwd: repo }),
    ).rejects.toThrow("looks like a Git option");
  });

  test("renders a small patch in a large tracked file and skips an oversized patch", async () => {
    const repo = createTempRepo("hunk-git-large-tracked-");
    const lines = Array.from({ length: 21_000 }, (_, i) => `${i}: ${"0".repeat(48)}\n`);
    writeFileSync(join(repo, "large.txt"), lines.join(""));
    writeFileSync(join(repo, "one-line[1].txt"), "old\n");
    writeFileSync(join(repo, "deleted.txt"), lines.join(""));
    git(repo, "add", ".");
    git(repo, "commit", "-m", "baseline");
    lines[10_000] = "changed line\n";
    writeFileSync(join(repo, "large.txt"), lines.join(""));
    writeFileSync(join(repo, "one-line[1].txt"), "x".repeat(1_100_000));
    rmSync(join(repo, "deleted.txt"));

    for (const staged of [false, true]) {
      if (staged) git(repo, "add", "-A");
      const result = await gitOperations["working-tree-diff"]!.load(
        { kind: "vcs", staged, options: {} },
        { cwd: repo },
      );
      expect(result.patchText).toContain("+changed line");
      expect(result.patchText).not.toContain("one-line[1].txt");
      expect(result.patchText).not.toContain("deleted.txt");
      expect(result.extraFiles).toMatchObject([
        { path: "deleted.txt", reason: "too-large" },
        { path: "one-line[1].txt", reason: "too-large" },
      ]);
    }
  });

  test("excludes oversized patches from a subdirectory when diff.relative is set", async () => {
    const repo = createTempRepo("hunk-git-relative-large-");
    const cwd = join(repo, "nested");
    mkdirSync(cwd);
    git(repo, "config", "diff.relative", "true");
    for (const name of ["many-lines.txt", "one-line[1].txt", "small.txt"]) {
      writeFileSync(join(cwd, name), "before\n");
    }
    writeFileSync(join(repo, "outside.txt"), "before\n");
    git(repo, "add", ".");
    git(repo, "commit", "-m", "baseline");

    writeFileSync(join(cwd, "many-lines.txt"), "line\n".repeat(21_000));
    writeFileSync(join(cwd, "one-line[1].txt"), "x".repeat(1_100_000));
    writeFileSync(join(cwd, "small.txt"), "visible change\n");
    writeFileSync(join(repo, "outside.txt"), "line\n".repeat(21_000));

    const result = await gitOperations["working-tree-diff"]!.load(
      { kind: "vcs", staged: false, options: {} },
      { cwd },
    );
    expect(result.patchText.match(/^diff --git .*$/gm)).toEqual([
      "diff --git a/nested/small.txt b/nested/small.txt",
    ]);
    expect(result.patchText).toContain("+visible change");
    expect(result.extraFiles).toMatchObject([
      { path: "nested/many-lines.txt", reason: "too-large" },
      { path: "nested/one-line[1].txt", reason: "too-large" },
      { path: "outside.txt", reason: "too-large" },
    ]);
  });

  test("loads working-tree diffs with untracked files through the neutral operation", async () => {
    const repo = createTempRepo("hunk-git-adapter-diff-");
    writeFileSync(join(repo, "tracked.txt"), "old\n");
    git(repo, "add", "tracked.txt");
    git(repo, "commit", "-m", "initial");
    writeFileSync(join(repo, "tracked.txt"), "new\n");
    writeFileSync(join(repo, "untracked.txt"), "fresh\n");

    const input = {
      kind: "vcs",
      staged: false,
      options: {},
    } satisfies ExtensionVcsDiffInput;
    const result = await GitVcsAdapter.operations["working-tree-diff"]!.load(input, { cwd: repo });

    expect(normalizeComparablePath(result.repoRoot)).toBe(normalizeComparablePath(repo));
    expect(result.title).toContain("working tree");
    expect(result.patchText).toContain("diff --git a/tracked.txt b/tracked.txt");
    expect(result.patchText).toContain("+new");
    expect(result.untrackedPaths).toContain("untracked.txt");
    expect(result.review).toBeUndefined();
    expect(result.sourceCacheKey).toContain("git-source-v1");

    const equivalentResult = await GitVcsAdapter.operations["working-tree-diff"]!.load(input, {
      cwd: repo,
    });
    expect(equivalentResult.sourceCacheKey).toBe(result.sourceCacheKey);

    const readSource = result.readFileSource;
    expect(readSource).toBeDefined();
    const trackedFile = { path: "tracked.txt", changeType: "change", isUntracked: false } as const;
    expect(await readSource?.({ ...trackedFile, side: "old" })).toBe("old\n");
    expect(await readSource?.({ ...trackedFile, side: "new" })).toBe("new\n");

    git(repo, "add", "tracked.txt");
    const changedIndexResult = await GitVcsAdapter.operations["working-tree-diff"]!.load(input, {
      cwd: repo,
    });
    expect(changedIndexResult.sourceCacheKey).not.toBe(result.sourceCacheKey);

    // Untracked files come back as paths for Hunk to synthesize in-process:
    // one `git status` covers all of them instead of one `git diff --no-index`
    // subprocess per file, which made review scale with the untracked count.
    expect(result.extraFiles ?? []).toHaveLength(0);
  });

  // Windows checkouts need Developer Mode or elevation to create symlinks, and Git there commonly
  // runs with core.symlinks=false, so the link cannot be reproduced portably.
  test.skipIf(process.platform === "win32")(
    "serves a tracked symlink's link text instead of a retargeted file outside the repo",
    async () => {
      const repo = createTempRepo("hunk-git-adapter-symlink-");
      const outside = createTempDir("hunk-git-adapter-symlink-outside-");
      const committedTarget = join(outside, "committed.md");
      const secretTarget = join(outside, "secret.md");
      writeFileSync(committedTarget, "committed target\n");
      writeFileSync(secretTarget, "outside secret\n");
      writeFileSync(join(repo, "plain.md"), "regular file\n");
      symlinkSync(committedTarget, join(repo, "link.md"));
      git(repo, "add", "-A");
      git(repo, "commit", "-m", "initial");

      // Retarget the tracked link and turn a regular file into a link (a typechange).
      rmSync(join(repo, "link.md"));
      symlinkSync(secretTarget, join(repo, "link.md"));
      rmSync(join(repo, "plain.md"));
      symlinkSync(secretTarget, join(repo, "plain.md"));

      const input = {
        kind: "vcs",
        staged: false,
        options: {},
      } satisfies ExtensionVcsDiffInput;
      const result = await GitVcsAdapter.operations["working-tree-diff"]!.load(input, {
        cwd: repo,
      });
      expect(result.patchText).toContain(`+${secretTarget}`);
      expect(result.patchText).not.toContain("outside secret");

      const link = { path: "link.md", changeType: "change", isUntracked: false } as const;
      const plain = { path: "plain.md", changeType: "change", isUntracked: false } as const;
      const encode = (text: string) => new TextEncoder().encode(text);

      // Both sides carry Git's blob content for a symlink: the link target text.
      expect(await result.readFileSource?.({ ...link, side: "old" })).toBe(committedTarget);
      expect(await result.readFileSource?.({ ...link, side: "new" })).toBe(secretTarget);
      expect(await result.readFileBytes?.({ ...link, side: "new" })).toEqual(encode(secretTarget));
      expect(await result.readFileSource?.({ ...plain, side: "old" })).toBe("regular file\n");
      expect(await result.readFileSource?.({ ...plain, side: "new" })).toBe(secretTarget);
      expect(await result.readFileBytes?.({ ...plain, side: "new" })).toEqual(encode(secretTarget));
    },
  );

  test("loads two-revision diffs with exact sources and no working-tree untracked files", async () => {
    const repo = createTempRepo("hunk-git-adapter-two-revisions-");
    writeFileSync(join(repo, "tracked.txt"), "old\ncontext\n");
    git(repo, "add", "tracked.txt");
    git(repo, "commit", "-m", "old");
    const from = git(repo, "rev-parse", "HEAD").trim();
    writeFileSync(join(repo, "tracked.txt"), "new\ncontext\n");
    git(repo, "commit", "-am", "new");
    const to = git(repo, "rev-parse", "HEAD").trim();
    writeFileSync(join(repo, "untracked.txt"), "not part of either revision\n");

    const input = {
      kind: "vcs",
      staged: false,
      rangeEndpoints: { from, to },
      options: {},
    } satisfies ExtensionVcsDiffInput;
    const result = await GitVcsAdapter.operations["working-tree-diff"]!.load(input, { cwd: repo });
    const file = { path: "tracked.txt", changeType: "change", isUntracked: false } as const;

    expect(result.title).toContain(`${from.slice(0, 7)}..${to.slice(0, 7)}`);
    expect(result.title).not.toContain(from);
    expect(result.title).not.toContain(to);
    expect(result.untrackedPaths).toEqual([]);
    expect(result.review).toMatchObject({
      kind: "comparison",
      provider: "Git",
      base: from,
      head: to,
      title: "1 commit",
      commitCount: 1,
      commits: [{ title: "new", revision: to, displayRevision: to.slice(0, 8) }],
    });
    expect(await result.readFileSource?.({ ...file, side: "old" })).toBe("old\ncontext\n");
    expect(await result.readFileSource?.({ ...file, side: "new" })).toBe("new\ncontext\n");
  });

  test("preserves per-path line-ending attributes in worktree diffs", async () => {
    const repo = createTempRepo("hunk-git-adapter-crlf-");
    git(repo, "config", "core.autocrlf", "false");
    mkdirSync(join(repo, "fixtures"));
    writeFileSync(join(repo, ".gitattributes"), "*.ts text eol=crlf\nfixtures/*.http -text\n");
    writeFileSync(
      join(repo, "fixtures", "request.http"),
      "GET / HTTP/1.1\r\nHost: example.com\r\n\r\n",
    );
    const originalLines = Array.from(
      { length: 10_001 },
      (_, index) => `export const value${index} = ${index};`,
    );
    writeFileSync(join(repo, "example.ts"), `${originalLines.join("\n")}\n`);
    git(repo, "add", ".gitattributes", "example.ts", "fixtures/request.http");
    git(repo, "commit", "-m", "initial");

    // Make Git materialize the committed attributes, then preserve CRLF while editing one line.
    writeFileSync(join(repo, "example.ts"), "dirty\n");
    git(repo, "checkout", "--", "example.ts");

    const input = {
      kind: "vcs",
      staged: false,
      options: {},
    } satisfies ExtensionVcsDiffInput;
    const operation = GitVcsAdapter.operations["working-tree-diff"]!;
    expect(await operation.watchSignature!(input, { cwd: repo })).toBe("");

    const changedLines = [...originalLines];
    changedLines[5_000] = "export const value5000 = 50_000;";
    writeFileSync(join(repo, "example.ts"), `${changedLines.join("\r\n")}\r\n`);
    writeFileSync(join(repo, "fixtures", "request.http"), "GET / HTTP/1.1\nHost: example.com\n\n");

    const result = await operation.load(input, { cwd: repo });
    const plainPatch = stripAnsi(result.patchText);
    const patchLines = plainPatch.split("\n");
    const stats = {
      additions: patchLines.filter((line) => line.startsWith("+") && !line.startsWith("+++"))
        .length,
      deletions: patchLines.filter((line) => line.startsWith("-") && !line.startsWith("---"))
        .length,
    };

    expect(stats).toEqual({ additions: 4, deletions: 4 });
    expect(result.extraFiles ?? []).toHaveLength(0);
    expect(plainPatch).toContain("-export const value5000 = 5000;");
    expect(plainPatch).toContain("+export const value5000 = 50_000;");
    expect(plainPatch).toContain("diff --git a/fixtures/request.http b/fixtures/request.http");
    expect(plainPatch).toContain("-GET / HTTP/1.1\r");
    expect(await operation.watchSignature!(input, { cwd: repo })).toBe(plainPatch);
  });

  test("loads revision and stash patches through adapter operations", async () => {
    const repo = createTempRepo("hunk-git-adapter-show-");
    writeFileSync(join(repo, "file.txt"), "one\n");
    git(repo, "add", "file.txt");
    git(repo, "commit", "-m", "initial");
    writeFileSync(join(repo, "file.txt"), "two\n");
    git(repo, "commit", "-am", "change");

    const showInput = {
      kind: "show",
      ref: "HEAD",
      options: {},
    } satisfies ExtensionVcsShowInput;
    const showResult = await GitVcsAdapter.operations["revision-show"]!.load(showInput, {
      cwd: repo,
    });

    expect(showResult.title).toContain("show HEAD");
    expect(showResult.patchText).toContain("diff --git a/file.txt b/file.txt");
    expect(showResult.patchText).toContain("+two");
    expect(showResult.sourceCacheKey).toContain("git-source-v1");
    expect(showResult.review).toMatchObject({
      kind: "commit",
      provider: "Git",
      title: "change",
      revision: git(repo, "rev-parse", "HEAD").trim(),
      displayRevision: git(repo, "rev-parse", "--short=8", "HEAD").trim(),
      author: "test",
    });

    const showFile = { path: "file.txt", changeType: "change", isUntracked: false } as const;
    expect(await showResult.readFileSource?.({ ...showFile, side: "old" })).toBe("one\n");
    expect(await showResult.readFileSource?.({ ...showFile, side: "new" })).toBe("two\n");

    writeFileSync(join(repo, "file.txt"), "three\n");
    git(repo, "stash", "push", "-m", "adapter stash");

    const stashInput = {
      kind: "stash-show",
      options: {},
    } satisfies ExtensionVcsStashShowInput;
    const stashResult = await GitVcsAdapter.operations["stash-show"]!.load(stashInput, {
      cwd: repo,
    });

    expect(stashResult.title).toContain("stash");
    expect(stashResult.patchText).toContain("diff --git a/file.txt b/file.txt");
    expect(stashResult.sourceCacheKey).toContain("git-source-v1");
    expect(stashResult.patchText).toContain("+three");
    expect("review" in stashResult).toBe(false);
  });

  test("lists files too large to render and leaves them out of the patch", async () => {
    const repo = createTempRepo("hunk-git-adapter-large-");
    writeFileSync(join(repo, "large.txt"), "old\n");
    writeFileSync(join(repo, "small.txt"), "one\n");
    git(repo, "add", ".");
    git(repo, "commit", "-m", "initial");
    writeFileSync(join(repo, "large.txt"), "line\n".repeat(20_001));
    writeFileSync(join(repo, "small.txt"), "two\n");

    const result = await gitOperations["working-tree-diff"]!.load(
      { kind: "vcs", staged: false, options: {} },
      { cwd: repo },
    );

    expect(result.patchText).toContain("+two");
    expect(result.patchText).not.toContain("large.txt");
    expect(result.extraFiles).toEqual([
      {
        kind: "skipped",
        path: "large.txt",
        reason: "too-large",
        changeType: "change",
        stats: { additions: 20_001, deletions: 1 },
      },
    ]);
  });

  // These wrap Git in a shell script.
  describe.skipIf(process.platform === "win32")("patch loaded beside the diff stats", () => {
    test("starts while Git is still collecting the stats", async () => {
      const { wrapper } = createScriptedGitExecutable({
        onStats: waitForPathSnippet("$state/patch"),
      });

      const result = await loadWorkingTreeReview(createEditedTempRepo(), wrapper);

      expect(result.patchText).toContain("+two");
    });

    test("is loaded again when Git fails, instead of showing an empty review", async () => {
      const { wrapper } = createScriptedGitExecutable({ onFirstPatch: "exit 3" });

      const result = await loadWorkingTreeReview(createEditedTempRepo(), wrapper);

      expect(result.patchText).toContain("+two");
    });

    test("is stopped and loaded again when it outgrows its bound", async () => {
      // Never ends by itself, so only the bound lets this load finish.
      const { wrapper } = createScriptedGitExecutable({
        onFirstPatch: "head -c 68000000 /dev/zero; exec sleep 60",
      });

      const result = await loadWorkingTreeReview(createEditedTempRepo(), wrapper);

      expect(result.patchText).toContain("+two");
    });

    test("leaves downloads a partial clone needs to the stats", async () => {
      const source = createEditedTempRepo();
      git(source, "commit", "-am", "edit");
      git(source, "config", "uploadpack.allowFilter", "true");
      const clone = join(createTempDir("hunk-git-adapter-partial-"), "clone");
      git(
        source,
        "clone",
        "--quiet",
        "--no-checkout",
        "--filter=blob:none",
        `file://${source}`,
        clone,
      );
      // The first patch ends before the stats start, so whatever it lacks it would have to fetch.
      const { wrapper, state } = createScriptedGitExecutable({
        onFirstPatch:
          'GIT_TRACE="$state/trace" "$git" "$@"; code=$?; : > "$state/ended"; exit $code',
        onStats: waitForPathSnippet("$state/ended"),
      });

      const result = await createGitVcsAdapter({ gitExecutable: wrapper }).operations[
        "working-tree-diff"
      ]!.load({ kind: "vcs", staged: false, range: "HEAD~1..HEAD", options: {} }, { cwd: clone });

      expect(result.patchText).toContain("+two");
      expect(readFileSync(join(state, "trace"), "utf8")).not.toContain("fetch");
    });

    test("is stopped when the stats fail", async () => {
      const { wrapper, state } = createScriptedGitExecutable({
        onFirstPatch: 'echo $$ > "$state/pid.tmp"; mv "$state/pid.tmp" "$state/pid"; exec sleep 60',
        onStats: `${waitForPathSnippet("$state/pid")}; echo "stats failed" >&2; exit 3`,
      });

      await expect(loadWorkingTreeReview(createEditedTempRepo(), wrapper)).rejects.toThrow();

      const pid = Number(readFileSync(join(state, "pid"), "utf8"));
      expect(() => process.kill(pid, 0)).toThrow();
    });
  });

  test.skipIf(process.platform === "win32")(
    "pins revision metadata, patch text, and source reads to one resolved commit",
    async () => {
      const repo = createTempRepo("hunk-git-adapter-moving-show-ref-");
      writeFileSync(join(repo, "file.txt"), "one\n");
      git(repo, "add", "file.txt");
      git(repo, "commit", "-m", "initial");
      writeFileSync(join(repo, "file.txt"), "two\n");
      git(repo, "commit", "-am", "reviewed");
      const reviewedRevision = git(repo, "rev-parse", "HEAD").trim();
      writeFileSync(join(repo, "file.txt"), "three\n");
      git(repo, "commit", "-am", "moved");
      const movedRevision = git(repo, "rev-parse", "HEAD").trim();
      git(repo, "reset", "--hard", reviewedRevision);

      const adapter = createGitVcsAdapter({
        gitExecutable: createRefMovingGitExecutable(repo, movedRevision),
      });
      const result = await adapter.operations["revision-show"]!.load(
        { kind: "show", ref: "HEAD", options: {} },
        { cwd: repo },
      );
      const file = { path: "file.txt", changeType: "change", isUntracked: false } as const;

      expect(git(repo, "rev-parse", "HEAD").trim()).toBe(movedRevision);
      expect(result.review).toMatchObject({ revision: reviewedRevision, title: "reviewed" });
      expect(result.patchText).toContain("+two");
      expect(result.patchText).not.toContain("+three");
      expect(await result.readFileSource?.({ ...file, side: "new" })).toBe("two\n");
    },
  );

  test.skipIf(process.platform === "win32")(
    "pins comparison metadata, patch text, and source reads to one endpoint pair",
    async () => {
      const repo = createTempRepo("hunk-git-adapter-moving-diff-ref-");
      writeFileSync(join(repo, "file.txt"), "one\n");
      git(repo, "add", "file.txt");
      git(repo, "commit", "-m", "initial");
      const baseRevision = git(repo, "rev-parse", "HEAD").trim();
      writeFileSync(join(repo, "file.txt"), "two\n");
      git(repo, "commit", "-am", "reviewed");
      const reviewedRevision = git(repo, "rev-parse", "HEAD").trim();
      writeFileSync(join(repo, "file.txt"), "three\n");
      git(repo, "commit", "-am", "moved");
      const movedRevision = git(repo, "rev-parse", "HEAD").trim();
      git(repo, "reset", "--hard", reviewedRevision);

      const adapter = createGitVcsAdapter({
        gitExecutable: createRefMovingGitExecutable(repo, movedRevision),
      });
      const result = await adapter.operations["working-tree-diff"]!.load(
        {
          kind: "vcs",
          staged: false,
          rangeEndpoints: { from: baseRevision, to: "master" },
          options: {},
        },
        { cwd: repo },
      );
      const file = { path: "file.txt", changeType: "change", isUntracked: false } as const;

      expect(git(repo, "rev-parse", "HEAD").trim()).toBe(movedRevision);
      expect(result.review).toMatchObject({ base: baseRevision, head: reviewedRevision });
      expect(result.patchText).toContain("+two");
      expect(result.patchText).not.toContain("+three");
      expect(await result.readFileSource?.({ ...file, side: "new" })).toBe("two\n");
    },
  );

  test("reviews commits without a working tree and explains reviews that need one", async () => {
    const repo = createTempRepo("hunk-git-adapter-bare-");
    writeFileSync(join(repo, "file.txt"), "one\n");
    git(repo, "add", "file.txt");
    git(repo, "commit", "-m", "initial");
    writeFileSync(join(repo, "file.txt"), "two\n");
    git(repo, "commit", "-am", "second");
    const bare = createTempBareRepo("hunk-git-adapter-bare-remote-");
    git(repo, "push", "--mirror", bare);
    const file = { path: "file.txt", changeType: "change", isUntracked: false } as const;

    for (const cwd of [bare, join(repo, ".git")]) {
      const show: ExtensionVcsShowInput = { kind: "show", ref: "HEAD", options: {} };
      const range: ExtensionVcsDiffInput = {
        kind: "vcs",
        staged: false,
        rangeEndpoints: { from: "HEAD~1", to: "HEAD" },
        options: {},
      };
      for (const result of [
        await gitOperations["revision-show"]!.load(show, { cwd }),
        await gitOperations["working-tree-diff"]!.load(range, { cwd }),
      ]) {
        expect(normalizeComparablePath(result.repoRoot)).toBe(normalizeComparablePath(cwd));
        expect(result.patchText).toContain("+two");
        expect(await result.readFileSource?.({ ...file, side: "old" })).toBe("one\n");
        expect(await result.readFileSource?.({ ...file, side: "new" })).toBe("two\n");
      }
      expect(gitOperations["revision-show"]!.watchPlan!(show, { cwd }).targets).toHaveLength(1);

      for (const input of [
        { kind: "vcs", staged: false, options: {} },
        { kind: "vcs", staged: true, options: {} },
        { kind: "vcs", staged: false, range: "HEAD", options: {} },
      ] satisfies ExtensionVcsDiffInput[]) {
        await expect(gitOperations["working-tree-diff"]!.load(input, { cwd })).rejects.toThrow(
          "needs a working tree",
        );
      }
      await expect(
        gitOperations["stash-show"]!.load({ kind: "stash-show", options: {} }, { cwd }),
      ).rejects.toThrow("needs a working tree");
    }
  });

  test("does not size a bare repository's own files as reviewed files", async () => {
    const repo = createTempRepo("hunk-git-adapter-bare-names-");
    writeFileSync(join(repo, "description"), "one\n");
    git(repo, "add", "description");
    git(repo, "commit", "-m", "initial");
    writeFileSync(join(repo, "description"), "two\n");
    git(repo, "commit", "-am", "second");
    const bare = createTempBareRepo("hunk-git-adapter-bare-names-remote-");
    git(repo, "push", "--mirror", bare);
    writeFileSync(join(bare, "description"), "padding\n".repeat(200_000));

    const result = await gitOperations["working-tree-diff"]!.load(
      {
        kind: "vcs",
        staged: false,
        rangeEndpoints: { from: "HEAD~1", to: "HEAD" },
        options: {},
      },
      { cwd: bare },
    );

    expect(result.patchText).toContain("+two");
  });

  test("returns null when no Git marker exists up to the filesystem root", () => {
    // A bare temp dir has no .git in any ancestor, exercising the walk-to-root null return.
    expect(GitVcsAdapter.detect(createTempDir("hunk-git-adapter-none-"))).toBeNull();
  });

  test("builds operation-sensitive watch plans for working tree and metadata reviews", () => {
    const repo = createTempRepo("hunk-git-adapter-plan-");
    writeFileSync(join(repo, "file.txt"), "one\n");
    writeFileSync(join(repo, ".gitignore"), "generated/\n");
    git(repo, "add", "file.txt", ".gitignore");
    git(repo, "commit", "-m", "initial");
    mkdirSync(join(repo, "generated", "nested"), { recursive: true });
    writeFileSync(join(repo, "generated", "nested", "output.js"), "ignored\n");

    const operation = GitVcsAdapter.operations["working-tree-diff"]!;
    const unstaged = operation.watchPlan!(
      { kind: "vcs", staged: false, options: {} },
      { cwd: repo },
    );
    expect(
      unstaged.targets.some(
        (target) => normalizeComparablePath(target.directory) === normalizeComparablePath(repo),
      ),
    ).toBe(true);
    const worktreeTarget = unstaged.targets.find(
      (target) =>
        target.kind === "directory-tree" &&
        normalizeComparablePath(target.directory) === normalizeComparablePath(repo),
    );
    expect(
      worktreeTarget?.kind === "directory-tree"
        ? worktreeTarget.ignoredRoots.map(normalizeComparablePath)
        : [],
    ).toEqual([
      normalizeComparablePath(join(repo, ".git")),
      normalizeComparablePath(join(repo, "generated")),
    ]);
    const metadataTargets = unstaged.targets.filter((target) =>
      target.sources.includes("vcs-metadata"),
    );
    expect(metadataTargets).toHaveLength(1);
    expect(normalizeComparablePath(metadataTargets[0]!.directory)).toBe(
      normalizeComparablePath(join(repo, ".git")),
    );
    expect(
      metadataTargets[0]!.kind === "directory-tree"
        ? metadataTargets[0]!.ignoredRoots.map(normalizeComparablePath)
        : [],
    ).toEqual([normalizeComparablePath(join(repo, ".git", "objects"))]);
    const refPlan = operation.watchPlan!(
      {
        kind: "vcs",
        staged: false,
        range: "HEAD",
        pathspecs: ["file.txt"],
        options: {},
      },
      { cwd: repo },
    );
    expect(
      refPlan.targets.some(
        (target) => normalizeComparablePath(target.directory) === normalizeComparablePath(repo),
      ),
    ).toBe(true);

    for (const input of [
      { kind: "vcs", staged: true, options: {} },
      { kind: "vcs", staged: false, range: "HEAD^..HEAD", options: {} },
    ] as ExtensionVcsDiffInput[]) {
      const plan = operation.watchPlan!(input, { cwd: repo });
      expect(
        plan.targets.some(
          (target) => normalizeComparablePath(target.directory) === normalizeComparablePath(repo),
        ),
      ).toBe(false);
      expect(plan.targets.some((target) => target.sources.includes("vcs-metadata"))).toBe(true);
    }
  });

  test("accepts a stash number wherever Git does", async () => {
    const repo = createTempRepo("hunk-git-adapter-stash-number-");
    writeFileSync(join(repo, "file.txt"), "one\n");
    git(repo, "add", "file.txt");
    git(repo, "commit", "-m", "initial");
    for (const content of ["older\n", "newer\n"]) {
      writeFileSync(join(repo, "file.txt"), content);
      git(repo, "stash", "push", "-m", content.trim());
    }

    const file = { path: "file.txt", changeType: "change", isUntracked: false } as const;
    for (const [ref, content] of [
      ["0", "newer\n"],
      ["1", "older\n"],
      ["stash@{1}", "older\n"],
    ] as const) {
      const result = await gitOperations["stash-show"]!.load(
        { kind: "stash-show", ref, options: {} },
        { cwd: repo },
      );
      expect(result.patchText).toContain(`+${content}`);
      expect(await result.readFileSource?.({ ...file, side: "old" })).toBe("one\n");
      expect(await result.readFileSource?.({ ...file, side: "new" })).toBe(content);
    }
    await expect(
      gitOperations["stash-show"]!.load(
        { kind: "stash-show", ref: "2", options: {} },
        { cwd: repo },
      ),
    ).rejects.toThrow("could not resolve stash entry `2`");
  });

  test("keeps stash reflogs observable for ordinal selectors", () => {
    const repo = createTempRepo("hunk-git-adapter-stash-plan-");
    const plan = GitVcsAdapter.operations["stash-show"]!.watchPlan!(
      { kind: "stash-show", ref: "stash@{1}", options: {} },
      { cwd: repo },
    );
    const metadataTarget = plan.targets.find((target) => target.sources.includes("vcs-metadata"));
    expect(normalizeComparablePath(metadataTarget!.directory)).toBe(
      normalizeComparablePath(join(repo, ".git")),
    );
    expect(
      metadataTarget?.kind === "directory-tree"
        ? metadataTarget.ignoredRoots.map(normalizeComparablePath)
        : [],
    ).toEqual([normalizeComparablePath(join(repo, ".git", "objects"))]);
  });

  test("deduplicates common metadata while covering linked-worktree state", () => {
    const repo = createTempRepo("hunk-git-adapter-linked-plan-");
    writeFileSync(join(repo, "file.txt"), "one\n");
    git(repo, "add", "file.txt");
    git(repo, "commit", "-m", "initial");
    const linked = createTempDir("hunk-git-adapter-worktree-");
    git(repo, "worktree", "add", linked, "-b", "linked-plan");

    const plan = GitVcsAdapter.operations["revision-show"]!.watchPlan!(
      { kind: "show", ref: "HEAD", options: {} },
      { cwd: linked },
    );
    const metadataTargets = plan.targets.filter(
      (target) => target.kind === "directory-tree" && target.sources.includes("vcs-metadata"),
    );
    expect(metadataTargets).toHaveLength(1);
    const commonDirOutput = git(linked, "rev-parse", "--git-common-dir").trim();
    const commonDir = isAbsolute(commonDirOutput)
      ? commonDirOutput
      : resolve(linked, commonDirOutput);
    expect(normalizeComparablePath(metadataTargets[0]!.directory)).toBe(
      normalizeComparablePath(commonDir),
    );
    const metadataTarget = metadataTargets[0]!;
    expect(metadataTarget.kind === "directory-tree" ? metadataTarget.ignoredRoots : []).toEqual([
      join(metadataTarget.directory, "objects"),
    ]);
  });

  test("watch probes spawn asynchronously without optional locks and honor cancellation", async () => {
    const repo = createTempRepo("hunk-git-async-watch-");
    writeFileSync(join(repo, "file.txt"), "one\n");
    git(repo, "add", "file.txt");
    git(repo, "commit", "-m", "initial");
    writeFileSync(join(repo, "file.txt"), "two\n");
    git(repo, "stash", "push", "-m", "watch");
    writeFileSync(join(repo, "untracked.txt"), "fresh\n");

    const syncSpawn = spyOn(Bun, "spawnSync");
    const asyncSpawn = spyOn(Bun, "spawn");
    const abort = new AbortController();
    const probes = [
      () =>
        GitVcsAdapter.operations["working-tree-diff"].watchSignature(
          { kind: "vcs", staged: false, range: "HEAD", options: {} },
          { cwd: repo, signal: abort.signal },
        ),
      () =>
        GitVcsAdapter.operations["revision-show"].watchSignature(
          { kind: "show", ref: "HEAD", options: {} },
          { cwd: repo, signal: abort.signal },
        ),
      () =>
        GitVcsAdapter.operations["stash-show"].watchSignature(
          { kind: "stash-show", options: {} },
          { cwd: repo, signal: abort.signal },
        ),
    ];
    try {
      for (const probe of probes) await probe();
      expect(syncSpawn).not.toHaveBeenCalled();
      // Diff, root, range classification, status, show, and stash show all suppress index writes.
      expect(asyncSpawn.mock.calls).toHaveLength(6);
      for (const call of asyncSpawn.mock.calls) {
        expect(call[1]?.env?.GIT_OPTIONAL_LOCKS).toBe("0");
      }
      abort.abort(new Error("watch closed"));
      for (const probe of probes) await expect(probe()).rejects.toThrow("watch closed");
      expect(asyncSpawn.mock.calls).toHaveLength(6);
    } finally {
      syncSpawn.mockRestore();
      asyncSpawn.mockRestore();
    }
  });

  test("computes watch signatures for each review operation", async () => {
    const repo = createTempRepo("hunk-git-adapter-watch-");
    writeFileSync(join(repo, "file.txt"), "one\n");
    git(repo, "add", "file.txt");
    git(repo, "commit", "-m", "initial");
    writeFileSync(join(repo, "file.txt"), "two\n");
    writeFileSync(join(repo, "untracked.txt"), "fresh\n");

    // Measure the working-tree signature while the tree is actually dirty, so the assertion is
    // meaningful: it must carry the tracked diff and an untracked-file stat signature.
    const diffSignature = await GitVcsAdapter.operations["working-tree-diff"]!.watchSignature!(
      { kind: "vcs", staged: false, options: {} },
      { cwd: repo },
    );
    expect(diffSignature).toContain("diff --git a/file.txt b/file.txt");
    expect(diffSignature).toContain("untracked:");

    const showSignature = await GitVcsAdapter.operations["revision-show"]!.watchSignature!(
      { kind: "show", ref: "HEAD", options: {} },
      { cwd: repo },
    );
    expect(showSignature).toContain("diff --git");

    // Stash the dirty state so a stash entry exists for the stash-show signature.
    git(repo, "stash", "push", "--include-untracked", "-m", "watch stash");
    const stashSignature = await GitVcsAdapter.operations["stash-show"]!.watchSignature!(
      { kind: "stash-show", options: {} },
      { cwd: repo },
    );
    expect(stashSignature).toContain("diff --git");
  });
});

describe("GitVcsAdapter --merge-base reviews", () => {
  const operation = GitVcsAdapter.operations["working-tree-diff"]!;

  /** Name the files one review shows, marking added and deleted tracked files. */
  function listTestReviewFiles(review: { patchText: string; untrackedPaths?: string[] }) {
    const tracked = review.patchText
      .split(/^(?=diff --git )/m)
      .filter((section) => section.startsWith("diff --git "))
      .map((section) => {
        const path = /^diff --git a\/(\S+)/.exec(section)![1]!;
        const change = /^(new|deleted) file mode/m.exec(section)?.[1];
        return change ? `${path} (${change})` : path;
      });
    return [...tracked, ...(review.untrackedPaths ?? [])].sort();
  }

  /** Build a clone on a feature branch with committed, unstaged, and untracked work. */
  function createBranchedTestClone() {
    const upstream = createTempRepo("hunk-git-merge-base-upstream-");
    writeFileSync(join(upstream, "base.txt"), "base\n");
    git(upstream, "add", ".");
    git(upstream, "commit", "-m", "init");

    const work = createTempDir("hunk-git-merge-base-work-");
    git(work, "clone", "-q", upstream, ".");
    git(work, "config", "user.name", "Test User");
    git(work, "config", "user.email", "test@example.com");
    git(work, "config", "commit.gpgsign", "false");
    git(work, "config", "core.autocrlf", "false");
    git(work, "switch", "-qc", "feature");
    writeFileSync(join(work, "feature.txt"), "feature\n");
    git(work, "add", ".");
    git(work, "commit", "-m", "feature");
    writeFileSync(join(work, "base.txt"), "base\nedit\n");
    writeFileSync(join(work, "untracked.txt"), "new\n");
    return { upstream, work };
  }

  /** Commit one file on the upstream default branch, as another contributor would. */
  function landTestUpstreamCommit(upstream: string, path: string, text: string) {
    writeFileSync(join(upstream, path), text);
    git(upstream, "add", ".");
    git(upstream, "commit", "-m", `land ${path}`);
  }

  /** Build the input the CLI produces for `hunk diff --merge-base <ref>`. */
  function mergeBaseTestInput(range: string, staged = false): ExtensionVcsDiffInput {
    return { kind: "vcs", range, mergeBase: true, staged, options: {} };
  }

  test("keeps showing only the branch's work while its base moves", async () => {
    const { upstream, work } = createBranchedTestClone();
    const input = mergeBaseTestInput("origin/HEAD");
    const plainRef: ExtensionVcsDiffInput = { ...input, mergeBase: undefined };
    const branchWork = ["base.txt", "feature.txt (new)", "untracked.txt"];
    const context = { cwd: work };

    const initial = await operation.load(input, context);
    const initialSignature = await operation.watchSignature!(input, context);
    expect(listTestReviewFiles(initial)).toEqual(branchWork);
    expect(initial.title).toEndWith(" merge-base origin/HEAD");
    expect(initial.review).toBeUndefined();

    // Fetching moves the ref but not the merge base, so nothing is due for a reload.
    landTestUpstreamCommit(upstream, "main.txt", "main\n");
    git(work, "fetch", "-q");
    expect(listTestReviewFiles(await operation.load(input, context))).toEqual(branchWork);
    expect(await operation.watchSignature!(input, context)).toBe(initialSignature);
    expect(listTestReviewFiles(await operation.load(plainRef, context))).toContain(
      "main.txt (deleted)",
    );

    // Merging moves the merge base. The patch text is identical, yet the signature must change.
    git(work, "merge", "-q", "--no-edit", "origin/HEAD");
    const merged = await operation.load(input, context);
    const mergedSignature = await operation.watchSignature!(input, context);
    expect(listTestReviewFiles(merged)).toEqual(branchWork);
    expect(merged.patchText).toBe(initial.patchText);
    expect(merged.sourceCacheKey).not.toBe(initial.sourceCacheKey);
    expect(mergedSignature).not.toBe(initialSignature);

    // Rebasing onto a newer base moves it again.
    landTestUpstreamCommit(upstream, "later.txt", "later\n");
    git(work, "fetch", "-q");
    git(work, "-c", "rebase.autoStash=true", "rebase", "-q", "origin/HEAD");
    expect(listTestReviewFiles(await operation.load(input, context))).toEqual(branchWork);
    expect(await operation.watchSignature!(input, context)).not.toBe(mergedSignature);
  });

  test("reads old sources from the merge base and staged new sources from the index", async () => {
    const { upstream, work } = createBranchedTestClone();
    landTestUpstreamCommit(upstream, "base.txt", "rewritten upstream\n");
    git(work, "fetch", "-q");
    git(work, "add", "base.txt");
    writeFileSync(join(work, "base.txt"), "base\nedit\nunstaged\n");
    const file = { path: "base.txt", changeType: "change", isUntracked: false } as const;

    const live = await operation.load(mergeBaseTestInput("origin/HEAD"), { cwd: work });
    expect(await live.readFileSource?.({ ...file, side: "old" })).toBe("base\n");
    expect(await live.readFileSource?.({ ...file, side: "new" })).toBe("base\nedit\nunstaged\n");

    const stagedInput = mergeBaseTestInput("origin/HEAD", true);
    const staged = await operation.load(stagedInput, { cwd: work });
    expect(staged.title).toEndWith(" staged changes from merge-base origin/HEAD");
    expect(listTestReviewFiles(staged)).toEqual(["base.txt", "feature.txt (new)"]);
    expect(staged.patchText).toContain("+edit");
    expect(staged.patchText).not.toContain("unstaged");
    expect(await staged.readFileSource?.({ ...file, side: "old" })).toBe("base\n");
    expect(await staged.readFileSource?.({ ...file, side: "new" })).toBe("base\nedit\n");
  });

  test("observes the worktree only when it is one side of the comparison", () => {
    const { work } = createBranchedTestClone();
    const observesWorktree = (input: ExtensionVcsDiffInput) =>
      operation.watchPlan!(input, { cwd: work }).targets.some((target) =>
        target.sources.includes("worktree"),
      );

    expect(observesWorktree(mergeBaseTestInput("origin/HEAD"))).toBe(true);
    expect(observesWorktree(mergeBaseTestInput("origin/HEAD", true))).toBe(false);
  });

  test("explains requests that name no single merge base", async () => {
    const { work } = createBranchedTestClone();
    git(work, "stash", "push", "-q", "--include-untracked");
    const load = (input: ExtensionVcsDiffInput) => operation.load(input, { cwd: work });

    await expect(
      load({ kind: "vcs", mergeBase: true, staged: false, options: {} }),
    ).rejects.toThrow("`hunk diff --merge-base` needs a ref");
    // `HEAD^@` and the root commit's `^!` each expand to one revision, yet are still sets.
    for (const range of [
      "origin/HEAD..HEAD",
      "origin/HEAD...HEAD",
      "HEAD^!",
      "HEAD^@",
      "origin/HEAD^!",
      "^origin/HEAD",
    ]) {
      await expect(load(mergeBaseTestInput(range))).rejects.toThrow("is a revision range");
    }
    await expect(load(mergeBaseTestInput("missing"))).rejects.toThrow(
      "`hunk diff --merge-base missing` could not resolve Git revision",
    );
    await expect(load(mergeBaseTestInput("--output=stolen"))).rejects.toThrow(
      "looks like a Git option",
    );

    // A message search names one commit, so it stays accepted.
    expect((await load(mergeBaseTestInput(":/init"))).patchText).toContain("feature.txt");

    git(work, "switch", "-q", "--orphan", "unrelated");
    git(work, "commit", "-q", "--allow-empty", "-m", "unrelated");
    await expect(load(mergeBaseTestInput("feature", true))).rejects.toThrow(
      "`hunk diff --staged --merge-base feature` found no merge base between `feature` and HEAD.",
    );
  });

  test("refuses a criss-cross history with several merge bases, as Git does", async () => {
    const { work } = createBranchedTestClone();
    git(work, "stash", "push", "-q", "--include-untracked");
    git(work, "switch", "-qc", "sibling", "origin/HEAD");
    git(work, "commit", "-q", "--allow-empty", "-m", "sibling");
    git(work, "merge", "-q", "--no-edit", "feature");
    git(work, "switch", "-q", "feature");
    git(work, "merge", "-q", "--no-edit", "sibling^1");

    await expect(operation.load(mergeBaseTestInput("sibling"), { cwd: work })).rejects.toThrow(
      "found several merge bases between `sibling` and HEAD.",
    );
  });
});

describe("bundled Git adapter helpers", () => {
  test("statSignature distinguishes present from missing paths", () => {
    const repo = createTempDir("hunk-git-statsig-");
    const present = join(repo, "present.txt");
    writeFileSync(present, "data\n");
    expect(statSignature(present)).toContain(`${present}:`);
    expect(statSignature(present)).not.toContain(":missing");
    expect(statSignature(join(repo, "absent.txt"))).toBe(`${join(repo, "absent.txt")}:missing`);
  });
});

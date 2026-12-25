import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gitEndpointSourceSpec, readGitFileBytes, readGitFileSource } from "./source";

const tempDirs: string[] = [];

function createTempDir(prefix: string) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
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
  git(dir, "init");
  git(dir, "config", "user.name", "Test User");
  git(dir, "config", "user.email", "test@example.com");
  git(dir, "config", "commit.gpgSign", "false");
  return dir;
}

/** Capture console.error calls while exercising diagnostic paths. */
async function captureConsoleErrors(fn: () => Promise<void>) {
  const originalConsoleError = console.error;
  const loggedErrors: unknown[][] = [];
  console.error = (...args: unknown[]) => loggedErrors.push(args);
  try {
    await fn();
  } finally {
    console.error = originalConsoleError;
  }
  return loggedErrors;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("gitEndpointSourceSpec", () => {
  test("maps every endpoint kind to a source spec", () => {
    expect(gitEndpointSourceSpec({ kind: "none" }, "/repo", "a.ts")).toEqual({ kind: "none" });
    expect(gitEndpointSourceSpec({ kind: "git-ref", ref: "HEAD" }, "/repo", "a.ts")).toEqual({
      kind: "git-blob",
      repoRoot: "/repo",
      ref: "HEAD",
      path: "a.ts",
    });
    expect(gitEndpointSourceSpec({ kind: "index" }, "/repo", "a.ts")).toEqual({
      kind: "git-index",
      repoRoot: "/repo",
      path: "a.ts",
    });
    expect(gitEndpointSourceSpec({ kind: "worktree" }, "/repo", "a.ts")).toEqual({
      kind: "worktree",
      repoRoot: "/repo",
      path: "a.ts",
    });
  });
});

describe("Git source reading", () => {
  test("reads git blob contents for both sides via `git show`", async () => {
    const repoRoot = createTempRepo("hunk-source-git-");
    const filePath = "note.txt";

    writeFileSync(join(repoRoot, filePath), "first revision\n");
    git(repoRoot, "add", ".");
    git(repoRoot, "commit", "-m", "first");
    writeFileSync(join(repoRoot, filePath), "second revision\n");
    git(repoRoot, "add", ".");
    git(repoRoot, "commit", "-m", "second");

    expect(
      await readGitFileSource({ kind: "git-blob", repoRoot, ref: "HEAD~1", path: filePath }),
    ).toBe("first revision\n");
    expect(
      await readGitFileSource({ kind: "git-blob", repoRoot, ref: "HEAD", path: filePath }),
    ).toBe("second revision\n");
  });

  test("reads git index contents through an explicit index spec", async () => {
    const repoRoot = createTempRepo("hunk-source-git-index-");
    const filePath = "note.txt";

    writeFileSync(join(repoRoot, filePath), "committed\n");
    git(repoRoot, "add", ".");
    git(repoRoot, "commit", "-m", "first");
    writeFileSync(join(repoRoot, filePath), "staged\n");
    git(repoRoot, "add", filePath);
    writeFileSync(join(repoRoot, filePath), "working tree\n");

    expect(await readGitFileSource({ kind: "git-index", repoRoot, path: filePath })).toBe(
      "staged\n",
    );
    expect(await readGitFileSource({ kind: "worktree", repoRoot, path: filePath })).toBe(
      "working tree\n",
    );
  });

  test("reports git blob and index source reads that exceed the configured byte cap", async () => {
    const repoRoot = createTempRepo("hunk-source-git-large-");
    const filePath = "note.txt";

    writeFileSync(join(repoRoot, filePath), "committed source\n");
    git(repoRoot, "add", filePath);
    git(repoRoot, "commit", "-m", "first");
    writeFileSync(join(repoRoot, filePath), "staged source\n");
    git(repoRoot, "add", filePath);

    await expect(
      readGitFileSource(
        { kind: "git-blob", repoRoot, ref: "HEAD", path: filePath },
        { maxSourceBytes: 5 },
      ),
    ).resolves.toEqual({ kind: "too-large", maxBytes: 5 });
    await expect(
      readGitFileSource({ kind: "git-index", repoRoot, path: filePath }, { maxSourceBytes: 5 }),
    ).resolves.toEqual({ kind: "too-large", maxBytes: 5 });
  });

  test("force-terminates Git after oversized stderr fails source collection", async () => {
    const originalSpawn = Bun.spawn;
    const mutableBun = Bun as unknown as { spawn: typeof Bun.spawn };
    let spawnedProcess: Bun.ReadableSubprocess | undefined;
    let childExited = false;

    mutableBun.spawn = (() => {
      const proc = originalSpawn(
        [
          process.execPath,
          "--eval",
          "process.on('SIGTERM', () => {}); process.stdout.write('small source\\n'); process.stderr.write('x'.repeat(70000)); setInterval(() => {}, 1000);",
        ],
        {
          stdin: "ignore",
          stdout: "pipe",
          stderr: "pipe",
        },
      );
      spawnedProcess = proc;
      void proc.exited.then(() => {
        childExited = true;
      });
      return proc;
    }) as typeof Bun.spawn;

    try {
      const loggedErrors = await captureConsoleErrors(async () => {
        await expect(
          readGitFileSource({
            kind: "git-blob",
            repoRoot: process.cwd(),
            ref: "HEAD",
            path: "note.txt",
          }),
        ).resolves.toBeNull();
      });

      expect(spawnedProcess).toBeDefined();
      expect(childExited).toBe(true);
      expect(String(loggedErrors[0]?.[0])).toContain("failed to collect Git source");
      expect(String(loggedErrors[0]?.[1])).toContain("diagnostics exceeded");
    } finally {
      mutableBun.spawn = originalSpawn;
      if (spawnedProcess) {
        spawnedProcess.kill("SIGKILL");
        await Promise.race([spawnedProcess.exited.catch(() => undefined), Bun.sleep(2_000)]);
      }
    }
  });

  test("passes custom git executable through async git source reads", async () => {
    const originalSpawn = Bun.spawn;
    const mutableBun = Bun as unknown as { spawn: typeof Bun.spawn };
    const spawnCalls: string[][] = [];

    mutableBun.spawn = ((cmds: string[]) => {
      spawnCalls.push(cmds);
      return originalSpawn(
        [
          process.execPath,
          "--eval",
          `process.stdout.write(${JSON.stringify(`read:${cmds[3]}\n`)})`,
        ],
        {
          stdin: "ignore",
          stdout: "pipe",
          stderr: "pipe",
        },
      );
    }) as typeof Bun.spawn;

    try {
      expect(
        await readGitFileSource(
          { kind: "git-blob", repoRoot: process.cwd(), ref: "HEAD", path: "note.txt" },
          { gitExecutable: "custom-git" },
        ),
      ).toBe("read:HEAD:note.txt\n");
      expect(
        await readGitFileSource(
          { kind: "git-index", repoRoot: process.cwd(), path: "note.txt" },
          { gitExecutable: "custom-git" },
        ),
      ).toBe("read::note.txt\n");
    } finally {
      mutableBun.spawn = originalSpawn;
    }

    expect(spawnCalls).toEqual([
      ["custom-git", "cat-file", "blob", "HEAD:note.txt"],
      ["custom-git", "cat-file", "blob", ":note.txt"],
    ]);
  });

  test("returns null when a git blob cannot be resolved", async () => {
    const repoRoot = createTempRepo("hunk-source-git-missing-");
    writeFileSync(join(repoRoot, "tracked.txt"), "x\n");
    git(repoRoot, "add", ".");
    git(repoRoot, "commit", "-m", "first");

    const loggedErrors = await captureConsoleErrors(async () => {
      expect(
        await readGitFileSource({
          kind: "git-blob",
          repoRoot,
          ref: "HEAD",
          path: "missing-from-history.txt",
        }),
      ).toBeNull();
    });
    expect(loggedErrors).toHaveLength(0);
  });

  test("finds no source for a submodule, whether or not its commit is in this repository", async () => {
    const repoRoot = createTempRepo("hunk-source-git-submodule-");
    writeFileSync(join(repoRoot, "tracked.txt"), "x\n");
    git(repoRoot, "add", ".");
    git(repoRoot, "commit", "-m", "first");

    const ownCommit = git(repoRoot, "rev-parse", "HEAD").trim();
    const foreignCommit = "1".repeat(ownCommit.length);
    for (const [path, commit] of [
      ["foreign [1]", foreignCommit],
      ["own", ownCommit],
    ]) {
      git(repoRoot, "update-index", "--add", "--cacheinfo", `160000,${commit},${path}`);
    }
    git(repoRoot, "commit", "-m", "add submodules");

    const loggedErrors = await captureConsoleErrors(async () => {
      for (const path of ["foreign [1]", "own"]) {
        expect(
          await readGitFileSource({ kind: "git-blob", repoRoot, ref: "HEAD", path }),
        ).toBeNull();
        expect(await readGitFileSource({ kind: "git-index", repoRoot, path })).toBeNull();
      }
    });
    expect(loggedErrors).toEqual([]);
  });

  test("finds no staged source for a conflicted path", async () => {
    const repoRoot = createTempRepo("hunk-source-git-conflict-");
    const notePath = join(repoRoot, "note.txt");
    writeFileSync(notePath, "base\n");
    git(repoRoot, "add", ".");
    git(repoRoot, "commit", "-m", "base");
    git(repoRoot, "checkout", "-b", "theirs");
    writeFileSync(notePath, "theirs\n");
    git(repoRoot, "commit", "-am", "theirs");
    git(repoRoot, "checkout", "-b", "ours", "HEAD~1");
    writeFileSync(notePath, "ours\n");
    git(repoRoot, "commit", "-am", "ours");
    expect(() => git(repoRoot, "merge", "theirs")).toThrow();

    const loggedErrors = await captureConsoleErrors(async () => {
      expect(await readGitFileSource({ kind: "git-index", repoRoot, path: "note.txt" })).toBeNull();
    });
    expect(loggedErrors).toEqual([]);
  });

  test("logs unexpected git source failures with object context", async () => {
    const repoRoot = createTempDir("hunk-source-git-not-repo-");

    const loggedErrors = await captureConsoleErrors(async () => {
      expect(
        await readGitFileSource({ kind: "git-blob", repoRoot, ref: "HEAD", path: "note.txt" }),
      ).toBeNull();
    });

    expect(loggedErrors).toHaveLength(1);
    expect(String(loggedErrors[0]?.[0])).toContain("HEAD:note.txt");
    expect(String(loggedErrors[0]?.[0])).toContain(repoRoot);
  });
});

describe("Git byte reading", () => {
  // Not valid UTF-8, so any text decoding along the way would corrupt it.
  const committed = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x00, 0xff, 0x01]);
  const staged = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x00, 0xfe, 0x02]);
  const working = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x00, 0xfd, 0x03]);

  test("reads exact bytes from a commit, the index, and the working tree", async () => {
    const repoRoot = createTempRepo("hunk-bytes-git-");
    const filePath = "icon.png";

    writeFileSync(join(repoRoot, filePath), committed);
    git(repoRoot, "add", filePath);
    git(repoRoot, "commit", "-m", "first");
    writeFileSync(join(repoRoot, filePath), staged);
    git(repoRoot, "add", filePath);
    writeFileSync(join(repoRoot, filePath), working);

    expect(
      await readGitFileBytes({ kind: "git-blob", repoRoot, ref: "HEAD", path: filePath }),
    ).toEqual(committed);
    expect(await readGitFileBytes({ kind: "git-index", repoRoot, path: filePath })).toEqual(staged);
    expect(await readGitFileBytes({ kind: "worktree", repoRoot, path: filePath })).toEqual(working);
    expect(await readGitFileBytes({ kind: "none" })).toBeNull();
  });

  test("reports oversized reads and resolves missing objects to null", async () => {
    const repoRoot = createTempRepo("hunk-bytes-git-limits-");
    writeFileSync(join(repoRoot, "icon.png"), committed);
    git(repoRoot, "add", "icon.png");
    git(repoRoot, "commit", "-m", "first");

    await expect(
      readGitFileBytes(
        { kind: "git-blob", repoRoot, ref: "HEAD", path: "icon.png" },
        { maxBytes: 3 },
      ),
    ).resolves.toEqual({ kind: "too-large", maxBytes: 3 });
    await expect(
      readGitFileBytes({ kind: "worktree", repoRoot, path: "icon.png" }, { maxBytes: 3 }),
    ).resolves.toEqual({ kind: "too-large", maxBytes: 3 });
    expect(
      await readGitFileBytes({ kind: "git-blob", repoRoot, ref: "HEAD", path: "missing.png" }),
    ).toBeNull();
  });
});

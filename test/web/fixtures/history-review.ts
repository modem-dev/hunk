/**
 * Writes a git repository with a short history, for reviews of committed work: `hunk show` of its
 * last commit, and `hunk diff main...feature` over the feature branch's commits.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** The feature branch's commits, oldest first; the last one is `HEAD`. */
export const HISTORY_REVIEW_COMMITS = [
  { author: "Ada Lovelace", title: "feat(cache): add a bounded cache for parsed files" },
  { author: "Grace Hopper", title: "fix(cache): evict the oldest entry first" },
  { author: "Ada Lovelace", title: "perf(cache): skip hashing files that did not change" },
] as const;

/** Run one git command in the fixture repository, isolated from the developer's own config. */
function testGit(repo: string, args: readonly string[], env: Record<string, string> = {}) {
  execFileSync("git", ["-C", repo, ...args], {
    env: { ...process.env, GIT_CONFIG_GLOBAL: "", GIT_CONFIG_NOSYSTEM: "1", ...env },
    stdio: ["ignore", "ignore", "inherit"],
  });
}

/** Commit the working tree as one author, some hours ago. */
function commitTestTree(repo: string, author: string, title: string, hoursAgo: number) {
  const date = new Date(Date.now() - hoursAgo * 3_600_000).toISOString();
  const email = `${author.toLowerCase().replace(/\s/g, ".")}@example.com`;
  testGit(repo, ["add", "-A"]);
  testGit(repo, ["commit", "--quiet", "--no-gpg-sign", "-m", title], {
    GIT_AUTHOR_NAME: author,
    GIT_AUTHOR_EMAIL: email,
    GIT_AUTHOR_DATE: date,
    GIT_COMMITTER_NAME: author,
    GIT_COMMITTER_EMAIL: email,
    GIT_COMMITTER_DATE: date,
  });
}

/** The cache module after `step` feature commits. */
function cacheSource(step: number) {
  return [
    "export class FileCache {",
    `  private readonly limit = ${(step + 1) * 100};`,
    ...Array.from({ length: step }, (_unused, index) => `  readonly step${index} = ${index};`),
    "}",
    "",
  ].join("\n");
}

/** Write the repository: one commit on `main`, then the feature commits on `feature`. */
export function writeHistoryReviewRepo(repo: string) {
  mkdirSync(join(repo, "src"), { recursive: true });
  testGit(repo, ["init", "--quiet", "--initial-branch=main"]);
  writeFileSync(join(repo, "src", "cache.ts"), cacheSource(0));
  commitTestTree(repo, "Ada Lovelace", "chore: start the project", 72);

  testGit(repo, ["checkout", "--quiet", "-b", "feature"]);
  HISTORY_REVIEW_COMMITS.forEach(({ author, title }, index) => {
    writeFileSync(join(repo, "src", "cache.ts"), cacheSource(index + 1));
    commitTestTree(repo, author, title, 48 - index * 20);
  });

  // Uncommitted work, for a reload to a review that describes nothing.
  writeFileSync(join(repo, "notes.md"), "Uncommitted notes.\n");
}

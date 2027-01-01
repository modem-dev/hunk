import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import type { ExtensionDiffFile, ExtensionReviewDescriptor } from "hunkdiff/extension";
import { LineHistoryController, type LineHistoryView } from "./controller";

const tempDirs: string[] = [];
const controllers: LineHistoryController[] = [];

afterEach(() => {
  for (const controller of controllers.splice(0)) controller.stop();
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** Create a tracked temporary directory. */
function createTestDir() {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), "hunk-line-history-")));
  tempDirs.push(dir);
  return dir;
}

/** Build a throwaway repository isolated from the developer's Git configuration. */
function createTestRepo(root = createTestDir()) {
  const git = (args: string[], env: Record<string, string> = {}) => {
    const result = Bun.spawnSync(["git", ...args], {
      cwd: root,
      env: {
        ...process.env,
        GIT_CONFIG_GLOBAL: join(root, ".none"),
        GIT_CONFIG_NOSYSTEM: "1",
        ...env,
      },
    });
    if (result.exitCode !== 0) throw new Error(result.stderr.toString());
    return result.stdout.toString();
  };
  const write = (path: string, lines: string[]) => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), `${lines.join("\n")}\n`);
  };
  const commit = (author: string, message: string, year: number) => {
    const date = `${year}-01-01T00:00:00Z`;
    git(["add", "-A"]);
    git(["-c", "commit.gpgsign=false", "commit", "-qm", message], {
      GIT_AUTHOR_NAME: author,
      GIT_AUTHOR_EMAIL: "test@example.com",
      GIT_AUTHOR_DATE: date,
      GIT_COMMITTER_NAME: author,
      GIT_COMMITTER_EMAIL: "test@example.com",
      GIT_COMMITTER_DATE: date,
    });
    return git(["rev-parse", "HEAD"]).trim();
  };
  return { root, git, write, commit };
}

type TestRepo = ReturnType<typeof createTestRepo>;

/** Create a repository whose middle line has three committed versions. */
function createTestHistory() {
  const repo = createTestRepo();
  repo.git(["init", "-q", "-b", "main"]);
  repo.git(["config", "core.autocrlf", "false"]);
  repo.write("a.txt", ["alpha", "limit = 10", "omega"]);
  const first = repo.commit("Ada", "Add limit\n\nThe queue overflowed.", 2020);
  repo.write("a.txt", ["alpha", "limit = 20", "omega"]);
  const second = repo.commit("Grace", "Raise limit", 2022);
  repo.write("a.txt", ["alpha", "limit = 30", "omega"]);
  const third = repo.commit("Linus", "Raise limit again", 2024);
  return { ...repo, first, second, third };
}

/** Wrap one file's patch in the view an extension receives. */
function createTestFile(
  patch: string,
  overrides: Partial<ExtensionDiffFile> = {},
): ExtensionDiffFile {
  return {
    id: "file",
    path: "a.txt",
    patch,
    stats: { additions: 1, deletions: 1 },
    metadata: {},
    agent: null,
    changeType: "change",
    ...overrides,
  };
}

/** Show one line and wait until the controller has answered it completely. */
async function showTestLine(
  repo: Pick<TestRepo, "root">,
  options: {
    subject?: string;
    sourceLabel?: string;
    file: ExtensionDiffFile;
    side?: "old" | "new";
    /** Omitted to follow the first hunk instead, as the pane does in unified layout. */
    line?: number;
    review?: ExtensionReviewDescriptor;
  },
) {
  const controller = new LineHistoryController(repo.root, () => Date.UTC(2025, 0, 1) / 1000);
  controllers.push(controller);
  controller.load(
    {
      sourceLabel: options.sourceLabel ?? repo.root,
      title: `${basename(repo.root)} ${options.subject ?? "working tree"}`,
    },
    repo.root,
  );
  controller.show(
    options.line === undefined
      ? { file: options.file, hunkIndex: 0 }
      : { file: options.file, side: options.side ?? "old", line: options.line },
    options.review ?? null,
  );
  await settleTestView(controller);
  return controller;
}

/** Wait for loading, stepping, and the optional commit body to finish. */
async function settleTestView(controller: LineHistoryController) {
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    const view = controller.getView();
    if (view.kind === "message" || view.kind === "hunk") return;
    if (view.kind === "line" && !view.stepping && (view.message || !view.version.committed)) return;
    await Bun.sleep(10);
  }
  throw new Error("Line history never settled.");
}

/** Narrow a view to the line shape, failing with what the pane showed instead. */
function expectTestLine(controller: LineHistoryController) {
  const view = controller.getView();
  if (view.kind !== "line") throw new Error(`Expected a line, got: ${JSON.stringify(view)}`);
  return view;
}

/** Read the pane's message text. */
function testMessage(view: LineHistoryView) {
  return view.kind === "message" ? view.text : JSON.stringify(view);
}

describe("line history", () => {
  test("shows who wrote the line a working-tree change rewrites, then steps back", async () => {
    const repo = createTestHistory();
    repo.write("a.txt", ["alpha", "limit = 99", "omega"]);
    const file = createTestFile(repo.git(["diff"]));
    const controller = await showTestLine(repo, { file, side: "new", line: 2 });

    expect(expectTestLine(controller)).toMatchObject({
      relation: "replaced",
      oldLine: 2,
      baseLabel: "HEAD",
      version: { commit: repo.third, author: "Linus" },
      summary: "This hunk replaces 1 line from 1 commit by 1 author, oldest 1 year ago.",
    });

    await controller.older();
    await controller.older();
    await settleTestView(controller);
    expect(expectTestLine(controller)).toMatchObject({
      depth: 2,
      hasOlder: false,
      version: { commit: repo.first, text: "limit = 10" },
      message: { body: "The queue overflowed.", truncatedHistory: false },
    });

    controller.newer();
    expect(expectTestLine(controller)).toMatchObject({ depth: 1, version: { author: "Grace" } });
  });

  test("follows the hunk when no line is reported and looks one up on request", async () => {
    const repo = createTestHistory();
    repo.write("a.txt", ["alpha", "limit = 99"]);
    const file = createTestFile(repo.git(["diff"]));
    const controller = await showTestLine(repo, { file });

    const view = controller.getView();
    if (view.kind !== "hunk") throw new Error("Expected the hunk view.");
    expect(view.summary).toContain("replaces 2 lines from 2 commits by 2 authors");
    expect(view.commits.map((share) => share.sample.commit)).toEqual([repo.third, repo.first]);

    await controller.showOrStepBack({ file, side: "old", line: 2 });
    expect(expectTestLine(controller)).toMatchObject({ depth: 0, version: { author: "Linus" } });
    await controller.showOrStepBack({ file, side: "old", line: 2 });
    expect(expectTestLine(controller)).toMatchObject({ depth: 1, version: { author: "Grace" } });

    // The pane mounts or rerenders with the same hunk and must not discard the requested line.
    controller.show({ file, hunkIndex: 0 }, null);
    expect(expectTestLine(controller).depth).toBe(1);
  });

  test("blames the parent for shown commits and the left side for ranges", async () => {
    const repo = createTestHistory();
    const show = createTestFile(repo.git(["show", "--format=", repo.second]));
    const range = createTestFile(repo.git(["diff", repo.second, repo.third]));

    const shown = await showTestLine(repo, { subject: `show ${repo.second}`, file: show, line: 2 });
    expect(expectTestLine(shown).version.commit).toBe(repo.first);

    const ranged = await showTestLine(repo, {
      subject: `${repo.second}..${repo.third}`,
      file: range,
      line: 2,
    });
    expect(expectTestLine(ranged).version.commit).toBe(repo.second);
  });

  test("uses the merge base for a three-dot range", async () => {
    const repo = createTestHistory();
    repo.git(["switch", "-qc", "topic", repo.second]);
    repo.write("a.txt", ["alpha", "limit = 21", "omega"]);
    repo.commit("Barbara", "Tune limit", 2025);
    const file = createTestFile(repo.git(["diff", "main...topic"]));

    const controller = await showTestLine(repo, { subject: "main...topic", file, line: 2 });
    expect(expectTestLine(controller).version.commit).toBe(repo.second);
  });

  test("marks staged lines as uncommitted when the change sits on top of the index", async () => {
    const repo = createTestHistory();
    repo.write("a.txt", ["alpha", "limit = 40", "omega"]);
    repo.git(["add", "a.txt"]);
    repo.write("a.txt", ["alpha!", "limit = 50", "omega"]);
    const file = createTestFile(repo.git(["diff"]));

    const staged = await showTestLine(repo, { file, line: 2 });
    expect(expectTestLine(staged)).toMatchObject({
      baseLabel: "staged content",
      hasOlder: false,
      version: { committed: false },
    });

    const committed = await showTestLine(repo, { file, line: 1 });
    expect(expectTestLine(committed).version.commit).toBe(repo.first);
  });

  test("follows a renamed file through its old path", async () => {
    const repo = createTestHistory();
    repo.git(["mv", "a.txt", "b c.txt"]);
    repo.write("b c.txt", ["alpha", "limit = 31", "omega"]);
    repo.git(["add", "-A"]);
    const patch = repo.git(["diff", "--staged", "--find-renames=30%"]);
    expect(patch).toContain("rename from a.txt");

    const file = createTestFile(patch, { path: "b c.txt", previousPath: "a.txt" });
    const controller = await showTestLine(repo, { subject: "staged changes", file, line: 2 });
    expect(expectTestLine(controller).version.commit).toBe(repo.third);
  });

  test("steps back across a committed rename", async () => {
    const repo = createTestHistory();
    const body = Array.from({ length: 12 }, (_, index) => `line ${index}`);
    repo.write("a.txt", body);
    const original = repo.commit("Barbara", "Rewrite", 2025);
    repo.git(["mv", "a.txt", "b.txt"]);
    repo.write("b.txt", ["line zero", ...body.slice(1)]);
    const renamed = repo.commit("Katherine", "Rename and tune", 2025);
    repo.write("b.txt", ["line none", ...body.slice(1)]);

    const file = createTestFile(repo.git(["diff"]), { path: "b.txt" });
    const controller = await showTestLine(repo, { file, line: 1 });
    expect(expectTestLine(controller).version.commit).toBe(renamed);

    await controller.older();
    expect(expectTestLine(controller)).toMatchObject({
      depth: 1,
      version: { commit: original, path: "a.txt", text: "line 0" },
    });
  });

  test("warns that a shallow clone hides the real origin", async () => {
    const repo = createTestHistory();
    const clone = createTestRepo(join(createTestDir(), "clone"));
    Bun.spawnSync(["git", "clone", "-q", "--depth=1", pathToFileURL(repo.root).href, clone.root]);
    clone.write("a.txt", ["alpha!", "limit = 30", "omega"]);

    const file = createTestFile(clone.git(["diff"]));
    const controller = await showTestLine(clone, { file, line: 1 });
    const view = expectTestLine(controller);
    expect(view.message?.truncatedHistory).toBe(true);
    expect(view.summary).toContain("or earlier (shallow clone)");
  });

  test("blames outside the hunks when the cursor enters expanded context", async () => {
    const repo = createTestHistory();
    const body = Array.from({ length: 30 }, (_, index) => `line ${index}`);
    repo.write("a.txt", body);
    const base = repo.commit("Barbara", "Rewrite", 2025);
    repo.write("a.txt", ["new first", ...body.slice(0, -1), "changed last"]);

    const file = createTestFile(repo.git(["diff"]));
    const controller = await showTestLine(repo, { file, side: "new", line: 15 });
    expect(expectTestLine(controller)).toMatchObject({
      relation: "unchanged",
      oldLine: 14,
      version: { commit: base, text: "line 13" },
    });
  });

  test("accepts a patch whose base matches here and refuses one that does not", async () => {
    const repo = createTestHistory();
    const older = repo.git(["diff", repo.first, repo.second]);
    repo.write("a.txt", ["alpha", "limit = 99", "omega"]);
    const current = repo.git(["diff"]);
    const source = { sourceLabel: "patch stdin", subject: "Patch" };

    const matched = await showTestLine(repo, { ...source, file: createTestFile(current), line: 2 });
    expect(expectTestLine(matched).version.commit).toBe(repo.third);

    const refused = await showTestLine(repo, { ...source, file: createTestFile(older), line: 2 });
    expect(testMessage(refused.getView())).toContain("matches no known revision");

    const plain = current.replace(/^index .*\n/mu, "");
    const unknown = await showTestLine(repo, { ...source, file: createTestFile(plain), line: 2 });
    expect(testMessage(unknown.getView())).toContain("does not record");
  });

  test("never passes an option-like revision to Git", async () => {
    const repo = createTestHistory();
    const file = createTestFile(repo.git(["diff", repo.first, repo.second]));
    const target = join(repo.root, "written");

    const controller = await showTestLine(repo, {
      subject: `--output=${target}..HEAD`,
      file,
      line: 2,
    });
    expect(testMessage(controller.getView())).toContain("matches no known revision");
    expect(await Bun.file(target).exists()).toBe(false);
  });

  test("declines outside Git and explains new files", async () => {
    const repo = createTestHistory();
    repo.write("a.txt", ["alpha", "limit = 99", "omega"]);
    const patch = repo.git(["diff"]);
    const outside = { root: createTestDir() };

    const missing = await showTestLine(outside, { file: createTestFile(patch), line: 2 });
    expect(testMessage(missing.getView())).toContain("needs a Git repository");

    const added = await showTestLine(repo, {
      file: createTestFile(patch, { changeType: "new" }),
      side: "new",
      line: 1,
    });
    expect(testMessage(added.getView())).toContain("New file");
  });

  test("reads each file once and restarts a load it cancelled", async () => {
    const repo = createTestHistory();
    repo.write("a.txt", ["alpha", "limit = 99", "omega"]);
    const file = createTestFile(repo.git(["diff"]));
    const controller = await showTestLine(repo, { file, line: 2 });

    // A cached file answers in the same turn, without a loading state.
    controller.show({ file, side: "old", line: 1 }, null);
    expect(expectTestLine(controller).version.commit).toBe(repo.first);

    const other = createTestFile(file.patch, { id: "other" });
    controller.show({ file: other, side: "old", line: 2 }, null);
    await Bun.sleep(125);
    controller.show({ file, side: "old", line: 2 }, null);
    expect(expectTestLine(controller).version.commit).toBe(repo.third);

    controller.show({ file: other, side: "old", line: 2 }, null);
    await settleTestView(controller);
    expect(expectTestLine(controller).version.commit).toBe(repo.third);
  });
});

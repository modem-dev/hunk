import { spawn } from "node:child_process";
import { isAbsolute } from "node:path";
import { baseCandidates, type BaseCandidate, type ReviewSource } from "./base";
import { parseBlamePorcelain, type BlameLine } from "./blame";
import { locateOldLine, parsePatch } from "./patch";

const TIMEOUT_MS = 20_000;
const MAX_OUTPUT_BYTES = 32 * 1024 * 1024;

/** A failure whose message is written for the pane. */
export class LineHistoryError extends Error {}

/** The verified old side of one reviewed file. */
export interface BlameBase {
  root: string;
  path: string;
  /** What the pane calls this base. */
  label: string;
  /** Commit to blame, or null when the old side is staged content on top of HEAD. */
  commit: string | null;
  blob: string;
  /** Older commits are missing from this clone. */
  shallow: boolean;
}

export interface CommitMessage {
  body: string;
  /** The commit has parents Git could not read, so blame stopped too early. */
  truncatedHistory: boolean;
}

interface GitOptions {
  cwd: string;
  signal: AbortSignal;
  stdin?: string;
}

/** Runs one bounded, shell-free Git command and returns its output, or null when it fails. */
async function runGit(args: readonly string[], { cwd, signal, stdin }: GitOptions) {
  signal.throwIfAborted();

  return new Promise<string | null>((resolve, reject) => {
    const child = spawn("git", ["-c", "core.quotePath=false", ...args], {
      cwd,
      env: {
        ...process.env,
        GIT_OPTIONAL_LOCKS: "0",
        GIT_TERMINAL_PROMPT: "0",
        // Browsing history must not download objects from a partial clone's remote.
        GIT_NO_LAZY_FETCH: "1",
      },
      stdio: ["pipe", "pipe", "ignore"],
      windowsHide: true,
    });
    const chunks: Buffer[] = [];
    let size = 0;
    let failure: Error | null = null;

    /** Ends the child once and keeps the first reason. */
    const stop = (reason: Error) => {
      failure ??= reason;
      child.kill("SIGKILL");
    };
    const onAbort = () => stop(new DOMException("Aborted", "AbortError"));
    const timer = setTimeout(
      () => stop(new LineHistoryError("Git took too long to read this file's history.")),
      TIMEOUT_MS,
    );
    signal.addEventListener("abort", onAbort, { once: true });

    child.stdout.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_OUTPUT_BYTES) {
        stop(new LineHistoryError("This file's history is too large to show."));
        return;
      }
      chunks.push(chunk);
    });
    // Git may exit before reading everything; its exit status is what matters.
    child.stdin.on("error", () => {});
    child.stdin.end(stdin);

    child.on("error", () => {
      failure ??= new LineHistoryError("Git could not be started.");
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      signal.removeEventListener("abort", onAbort);
      if (failure) reject(failure);
      else resolve(code === 0 ? Buffer.concat(chunks).toString("utf8") : null);
    });
  });
}

/** Resolves an object name that cannot be mistaken for an option. */
async function resolveObject(name: string, options: GitOptions) {
  if (name.startsWith("-") || name.includes("\0")) return null;
  const output = await runGit(["rev-parse", "--verify", "--quiet", name], options);
  return output?.trim() || null;
}

/** Resolves one candidate to a commit id. */
async function resolveCandidate(candidate: BaseCandidate, options: GitOptions) {
  if (candidate.kind === "revision") {
    return resolveObject(`${candidate.revision}^{commit}`, options);
  }
  const left = await resolveObject(`${candidate.left}^{commit}`, options);
  const right = await resolveObject(`${candidate.right}^{commit}`, options);
  if (!left || !right) return null;
  return (await runGit(["merge-base", left, right], options))?.trim() || null;
}

/** Names a candidate the way a reviewer would type it. */
function candidateLabel(candidate: BaseCandidate) {
  if (candidate.kind === "merge-base") return `${candidate.left}...${candidate.right}`;
  return candidate.revision.replace(/^([0-9a-f]{12})[0-9a-f]{28,}/u, "$1");
}

/**
 * Finds the revision that holds exactly the old content this patch was made from.
 *
 * Every candidate is checked against the blob id in the patch, so a wrong guess about the review's
 * comparison produces a refusal instead of another version's authors.
 */
export async function resolveBlameBase(
  source: ReviewSource,
  file: { path: string; oldBlob: string | null },
  cwd: string,
  signal: AbortSignal,
): Promise<BlameBase> {
  const start = isAbsolute(source.sourceLabel) ? source.sourceLabel : cwd;
  const root = (await runGit(["rev-parse", "--show-toplevel"], { cwd: start, signal }))?.replace(
    /\r?\n$/u,
    "",
  );
  if (!root) throw new LineHistoryError("Line history needs a Git repository.");
  if (!file.oldBlob) {
    throw new LineHistoryError("This patch does not record which file version it changes.");
  }

  const options = { cwd: root, signal };
  const shallow =
    (await runGit(["rev-parse", "--is-shallow-repository"], options))?.trim() === "true";
  for (const candidate of baseCandidates(source)) {
    const commit = await resolveCandidate(candidate, options);
    if (!commit) continue;
    const blob = await resolveObject(`${commit}:${file.path}`, options);
    if (blob?.startsWith(file.oldBlob)) {
      return { root, path: file.path, label: candidateLabel(candidate), commit, blob, shallow };
    }
  }

  const staged = await resolveObject(`:0:${file.path}`, options);
  if (staged?.startsWith(file.oldBlob)) {
    const tracked = await resolveObject(`HEAD:${file.path}`, options);
    if (!tracked) throw new LineHistoryError("This file is staged but has never been committed.");
    return { root, path: file.path, label: "staged content", commit: null, blob: staged, shallow };
  }

  throw new LineHistoryError(
    "The old side matches no known revision here, so its authors are not shown.",
  );
}

/** Blames a verified base, limited to the given old-side ranges when there are any. */
export async function loadBlame(
  base: BlameBase,
  ranges: readonly (readonly [number, number])[],
  signal: AbortSignal,
) {
  const options = { cwd: base.root, signal };
  const limits = ranges.flatMap(([start, end]) => ["-L", `${start},${end}`]);
  const args = ["blame", "--porcelain", "--no-textconv", ...limits];

  let output: string | null;
  if (base.commit) {
    output = await runGit([...args, base.commit, "--", base.path], options);
  } else {
    // Staged content has no commit of its own; Git marks its new lines as uncommitted.
    const contents = await runGit(["cat-file", "blob", base.blob], options);
    output =
      contents === null
        ? null
        : await runGit([...args, "--contents", "-", "--", base.path], {
            ...options,
            stdin: contents,
          });
  }

  if (output === null) throw new LineHistoryError("Git could not read this file's history.");
  return parseBlamePorcelain(output);
}

/** Finds the version of a line that existed before the commit that last changed it. */
export async function loadPreviousLine(
  root: string,
  line: BlameLine,
  signal: AbortSignal,
): Promise<{ line: BlameLine; relation: "replaced" | "near" } | null> {
  if (!line.previous || !line.committed) return null;

  const { commit, path } = line.previous;
  const options = { cwd: root, signal };
  const patch = await runGit(
    [
      "diff",
      "--no-ext-diff",
      "--no-textconv",
      "--no-color",
      "-U0",
      `${commit}:${path}`,
      `${line.commit}:${line.path}`,
      "--",
    ],
    options,
  );
  if (patch === null) throw new LineHistoryError("Git could not read the earlier version.");

  const location = locateOldLine(parsePatch(patch), "new", line.line);
  if (location.kind === "added") return null;

  const blame = await loadBlame(
    { root, path, label: commit, commit, blob: "", shallow: false },
    [[location.line, location.line]],
    signal,
  );
  const previous = blame.get(location.line);
  if (!previous) return null;
  return { line: previous, relation: location.relation === "near" ? "near" : "replaced" };
}

/** Loads a commit's message body and whether its parents are missing from this clone. */
export async function loadCommitMessage(
  root: string,
  line: BlameLine,
  signal: AbortSignal,
): Promise<CommitMessage> {
  const options = { cwd: root, signal };
  const body = await runGit(
    ["show", "-s", "--no-show-signature", "--format=%b", line.commit, "--"],
    options,
  );
  // The raw object still names parents that a shallow clone left out.
  const raw = line.boundary ? await runGit(["cat-file", "commit", line.commit], options) : null;
  return {
    body: body?.trim() ?? "",
    truncatedHistory: raw !== null && /^parent /mu.test(raw.split("\n\n", 1)[0]!),
  };
}

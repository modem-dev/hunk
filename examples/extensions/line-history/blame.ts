/** Git's placeholder commit id for lines that exist only in supplied contents. */
const UNCOMMITTED = /^0+$/u;

export interface BlameLine {
  commit: string;
  /** One-based line number in `path` at `commit`. */
  line: number;
  /** Repository path the line had at `commit`. */
  path: string;
  text: string;
  author: string;
  /** Author time in seconds since the epoch. */
  authorTime: number;
  subject: string;
  /** The parent version Git compared against, absent where the file was created. */
  previous?: { commit: string; path: string };
  /** Git stopped here because it had no parent to look at. */
  boundary: boolean;
  committed: boolean;
}

export interface HunkHistory {
  lines: number;
  commits: number;
  authors: number;
  uncommitted: number;
  oldestTime: number | null;
  /** A line reached the edge of a shallow clone, so its real origin may be older. */
  cutOff: boolean;
}

/** Decodes a path Git wrapped in C-style quotes. */
export function unquoteGitPath(path: string) {
  if (!path.startsWith('"') || !path.endsWith('"')) return path;

  const escapes: Record<string, number> = {
    a: 7,
    b: 8,
    t: 9,
    n: 10,
    v: 11,
    f: 12,
    r: 13,
    '"': 34,
    "\\": 92,
  };
  const chunks: Buffer[] = [];
  const pattern = /\\([0-7]{3}|.)|[^\\]+/gsu;
  for (const match of path.slice(1, -1).matchAll(pattern)) {
    const escape = match[1];
    if (escape === undefined) chunks.push(Buffer.from(match[0]));
    else if (escape.length === 3) chunks.push(Buffer.from([Number.parseInt(escape, 8)]));
    else chunks.push(Buffer.from([escapes[escape] ?? escape.charCodeAt(0)]));
  }
  return Buffer.concat(chunks).toString("utf8");
}

/** Removes characters that could move the cursor, recolor, or reorder terminal text. */
export function terminalSafe(text: string) {
  return (
    text
      .replace(/\t/gu, "  ")
      // eslint-disable-next-line no-control-regex
      .replace(
        /[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u200e\u200f\u202a-\u202e\u2066-\u2069]/gu,
        "",
      )
  );
}

/** Parses `git blame --porcelain` into lines keyed by their number in the blamed file. */
export function parseBlamePorcelain(output: string): Map<number, BlameLine> {
  type Commit = Omit<BlameLine, "commit" | "line" | "text" | "committed">;
  const commits = new Map<string, Commit>();
  const lines = new Map<number, BlameLine>();
  let current: { id: string; line: number; finalLine: number; commit: Commit } | null = null;

  for (const row of output.split("\n")) {
    if (current && row.startsWith("\t")) {
      lines.set(current.finalLine, {
        ...current.commit,
        commit: current.id,
        line: current.line,
        text: row.slice(1),
        committed: !UNCOMMITTED.test(current.id),
      });
      current = null;
      continue;
    }

    if (!current) {
      const header = /^([0-9a-f]{40,64}) (\d+) (\d+)/u.exec(row);
      if (!header) continue;
      const id = header[1]!;
      let commit = commits.get(id);
      if (!commit) {
        commit = { path: "", author: "Unknown", authorTime: 0, subject: "", boundary: false };
        commits.set(id, commit);
      }
      current = { id, line: Number(header[2]), finalLine: Number(header[3]), commit };
      continue;
    }

    const separator = row.indexOf(" ");
    const key = separator === -1 ? row : row.slice(0, separator);
    const value = separator === -1 ? "" : row.slice(separator + 1);
    // Git repeats `previous` and `filename` when one commit supplies lines from several paths.
    if (key === "author") current.commit.author = value;
    else if (key === "author-time") current.commit.authorTime = Number(value);
    else if (key === "summary") current.commit.subject = value;
    else if (key === "boundary") current.commit.boundary = true;
    else if (key === "filename") current.commit.path = unquoteGitPath(value);
    else if (key === "previous") {
      const [, commit, path] = /^([0-9a-f]+) (.+)$/u.exec(value) ?? [];
      if (commit && path) current.commit.previous = { commit, path: unquoteGitPath(path) };
    }
  }

  return lines;
}

/** Counts the commits and authors behind the old lines one hunk removes. */
export function summarizeLines(
  blame: ReadonlyMap<number, BlameLine>,
  oldLines: readonly number[],
  shallow = false,
): HunkHistory {
  const known = oldLines.flatMap((line) => blame.get(line) ?? []);
  const committed = known.filter((line) => line.committed);
  const times = committed.map((line) => line.authorTime);
  return {
    lines: known.length,
    commits: new Set(committed.map((line) => line.commit)).size,
    authors: new Set(committed.map((line) => line.author)).size,
    uncommitted: known.length - committed.length,
    oldestTime: times.length > 0 ? times.reduce((a, b) => Math.min(a, b)) : null,
    cutOff: shallow && committed.some((line) => line.boundary),
  };
}

/** One commit's part of the lines a hunk removes. */
export interface CommitShare {
  sample: BlameLine;
  lines: number;
}

/** Groups removed lines by commit, largest share first and newest first within a tie. */
export function commitShares(
  blame: ReadonlyMap<number, BlameLine>,
  oldLines: readonly number[],
): CommitShare[] {
  const shares = new Map<string, CommitShare>();
  for (const number of oldLines) {
    const sample = blame.get(number);
    if (!sample?.committed) continue;
    const share = shares.get(sample.commit);
    if (share) share.lines += 1;
    else shares.set(sample.commit, { sample, lines: 1 });
  }
  return [...shares.values()].sort(
    (a, b) => b.lines - a.lines || b.sample.authorTime - a.sample.authorTime,
  );
}

/** Formats a commit time as its age in the largest useful unit. */
export function formatAge(seconds: number, nowSeconds: number) {
  const elapsed = Math.max(0, nowSeconds - seconds);
  const units: [string, number][] = [
    ["year", 365 * 86_400],
    ["month", 30 * 86_400],
    ["week", 7 * 86_400],
    ["day", 86_400],
    ["hour", 3_600],
    ["minute", 60],
  ];
  for (const [unit, size] of units) {
    const count = Math.floor(elapsed / size);
    if (count > 0) return `${count} ${unit}${count === 1 ? "" : "s"} ago`;
  }
  return "just now";
}

/** Describes in one sentence where the code a hunk replaces came from. */
export function describeHunk(history: HunkHistory, nowSeconds: number) {
  const count = (value: number, noun: string) => `${value} ${noun}${value === 1 ? "" : "s"}`;
  if (history.lines === 0) return "This hunk only adds lines.";
  if (history.oldestTime === null) {
    return `This hunk replaces ${count(history.lines, "line")} that ${history.lines === 1 ? "was" : "were"} never committed.`;
  }

  const uncommitted = history.uncommitted > 0 ? ` (${history.uncommitted} not committed)` : "";
  return `This hunk replaces ${count(history.lines, "line")}${uncommitted} from ${count(history.commits, "commit")} by ${count(history.authors, "author")}, oldest ${formatAge(history.oldestTime, nowSeconds)}${history.cutOff ? " or earlier (shallow clone)" : ""}.`;
}

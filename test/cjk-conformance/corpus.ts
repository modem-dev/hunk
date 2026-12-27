import { spawnSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

export type CorpusFile = "clusters.txt" | "mixed.ts" | "long.txt";
export type CorpusSide = "before" | "after";

/** One changed line. Both sides carry `[id] ` so a checker can find them on any screen. */
export interface CorpusCase {
  id: string;
  file: CorpusFile;
  before: string;
  after: string;
}

interface CorpusPathChange {
  kind: "added" | "copied" | "deleted" | "modified" | "renamed";
  from?: string;
  to?: string;
}

/** One user-perceived character and the terminal cells it occupies. */
interface CorpusGlyph {
  text: string;
  width: number;
}

const FAMILY_GIRL = "\u{1F469}\u200D\u{1F469}\u200D\u{1F467}";
const FAMILY_BOY = "\u{1F469}\u200D\u{1F469}\u200D\u{1F466}";
const FLAG_JAPAN = "\u{1F1EF}\u{1F1F5}";
const FLAG_JAMAICA = "\u{1F1EF}\u{1F1F2}";

/**
 * Cells per glyph for everything in the corpus outside ASCII, declared by hand from UAX #11 and
 * UTS #51 rather than computed, so expectations cannot inherit a bug from Hunk's own width code.
 * East Asian Ambiguous characters are narrow. Invisible and combining scalars are escaped.
 */
const GLYPH_WIDTHS = new Map<string, number>([
  ...Array.from(
    "漢字仮名説明変数ひらがなぱカタナコメント한국어ＡＢ１２！𠮷𠀋🧪",
    (text) => [text, 2] as const,
  ),
  ...Array.from("ｱｲｳé①…°α─", (text) => [text, 1] as const),
  // Three conjoining jamo for one syllable, then two.
  ["\u1112\u1161\u11AB", 2],
  ["\u1100\u1161", 2],
  // The sound marks U+FF9E/U+FF9F extend a cluster but are halfwidth characters of their own.
  ["ｶ\uFF9E", 2],
  ["ｷ\uFF9E", 2],
  ["ﾊ\uFF9F", 2],
  ["か\u3099", 2],
  ["は\u309A", 2],
  ["e\u0301", 1],
  ["\u{1F44D}\u{1F3FB}", 2],
  ["\u{1F44D}\u{1F3FD}", 2],
  [FLAG_JAPAN, 2],
  [FLAG_JAMAICA, 2],
  ["1\uFE0F\u20E3", 2],
  ["\u2764\uFE0E", 1],
  ["\u2764\uFE0F", 2],
  [FAMILY_GIRL, 2],
  [FAMILY_BOY, 2],
  // A mark at the start of a line has no base of its own and joins whatever is drawn before it.
  ["\u0301", 0],
]);

/** Glyphs of several scalars, longest first so matching never stops inside a longer cluster. */
export const MULTI_SCALAR_GLYPHS = [...GLYPH_WIDTHS.keys()]
  .filter((text) => [...text].length > 1)
  .sort((left, right) => right.length - left.length);

/** Split corpus text into glyphs with their declared widths; undeclared text is an error. */
export function corpusGlyphs(text: string): CorpusGlyph[] {
  const glyphs: CorpusGlyph[] = [];
  for (let index = 0; index < text.length; ) {
    const cluster = MULTI_SCALAR_GLYPHS.find((candidate) => text.startsWith(candidate, index));
    const glyph = cluster ?? String.fromCodePoint(text.codePointAt(index)!);
    const width = /^[\t -~]$/.test(glyph) ? 1 : GLYPH_WIDTHS.get(glyph);
    if (width === undefined) throw new Error(`No declared width for ${JSON.stringify(glyph)}`);
    glyphs.push({ text: glyph, width });
    index += glyph.length;
  }
  return glyphs;
}

/** Declare a line whose special text is unchanged and whose ASCII ending differs per side. */
function unchangedText(id: string, file: CorpusFile, body: string): CorpusCase {
  return changedText(id, file, `${body}|a`, `${body}|b`);
}

/** Declare a line whose special text itself changes, which exercises intraline highlighting. */
function changedText(id: string, file: CorpusFile, before: string, after: string): CorpusCase {
  return { id, file, before: `[${id}] ${before}`, after: `[${id}] ${after}` };
}

/** Lines of the corpus. The first case of each file is the ASCII control for that file's layout. */
export const CORPUS_CASES: readonly CorpusCase[] = [
  unchangedText("ascii", "clusters.txt", "plain"),
  unchangedText("han", "clusters.txt", "漢字仮名"),
  unchangedText("hiragana", "clusters.txt", "ひらがな"),
  unchangedText("katakana", "clusters.txt", "カタカナ"),
  unchangedText("hangul", "clusters.txt", "한국어"),
  unchangedText("hangul-jamo", "clusters.txt", "\u1112\u1161\u11AB\u1100\u1161"),
  unchangedText("fullwidth", "clusters.txt", "ＡＢ１２！"),
  unchangedText("halfwidth-kana", "clusters.txt", "ｱｲｳ"),
  unchangedText("halfwidth-dakuten", "clusters.txt", "ｶ\uFF9Eｷ\uFF9E"),
  unchangedText("halfwidth-handakuten", "clusters.txt", "ﾊ\uFF9F"),
  unchangedText("nfc", "clusters.txt", "がぱé"),
  unchangedText("nfd", "clusters.txt", "か\u3099は\u309Ae\u0301"),
  {
    id: "leading-mark",
    file: "clusters.txt",
    before: "\u0301[leading-mark] a",
    after: "\u0301[leading-mark] b",
  },
  unchangedText("supplementary-han", "clusters.txt", "𠮷𠀋"),
  unchangedText("emoji-modifier", "clusters.txt", "\u{1F44D}\u{1F3FD}"),
  unchangedText("flag", "clusters.txt", FLAG_JAPAN),
  unchangedText("keycap", "clusters.txt", "1\uFE0F\u20E3"),
  unchangedText("text-variation", "clusters.txt", "\u2764\uFE0E"),
  unchangedText("emoji-variation", "clusters.txt", "\u2764\uFE0F"),
  unchangedText("zwj", "clusters.txt", FAMILY_GIRL),
  unchangedText("ambiguous", "clusters.txt", "①…°α─"),
  unchangedText("tab-after-wide", "clusters.txt", "漢\tx"),
  unchangedText("tab-after-zwj", "clusters.txt", `${FAMILY_GIRL}\tx`),
  unchangedText("tab-after-mark", "clusters.txt", "e\u0301\tx"),
  changedText("change-nfc-nfd", "clusters.txt", "が|", "か\u3099|"),
  changedText("change-modifier", "clusters.txt", "\u{1F44D}\u{1F3FB}|", "\u{1F44D}\u{1F3FD}|"),
  changedText("change-zwj", "clusters.txt", `${FAMILY_GIRL}|`, `${FAMILY_BOY}|`),
  changedText("change-flag", "clusters.txt", `${FLAG_JAPAN}|`, `${FLAG_JAMAICA}|`),

  unchangedText("ascii_code", "mixed.ts", '= ["x"]; // y'),
  unchangedText("mixed_code", "mixed.ts", '= ["漢字🧪"]; // 説明コメント'),
  unchangedText("mixed_template", "mixed.ts", "= [変数, `한국어${x}`]; // か\u3099"),

  unchangedText("ascii-long", "long.txt", "0123456789".repeat(12)),
  // One filler cell moves every wide glyph to the other parity, so one of the two always
  // straddles the pane edge whatever the pane width is.
  unchangedText("long-han", "long.txt", "漢".repeat(60)),
  unchangedText("long-han-odd", "long.txt", `x${"漢".repeat(60)}`),
  unchangedText("long-zwj", "long.txt", FAMILY_GIRL.repeat(60)),
  unchangedText("long-nfd", "long.txt", "か\u3099".repeat(60)),
  unchangedText("very-long", "long.txt", "漢字ab".repeat(200)),
  // Lines of 32, 33, and 34 cells, so some tested pane ends exactly on the last wide glyph.
  changedText("fit-32", "long.txt", `a${"漢".repeat(11)}`, `b${"漢".repeat(11)}`),
  changedText("fit-33", "long.txt", `a|${"漢".repeat(11)}`, `b|${"漢".repeat(11)}`),
  changedText("fit-34", "long.txt", `a|x${"漢".repeat(11)}`, `b|x${"漢".repeat(11)}`),
];

/** File-level changes whose names exercise headers. `か` + U+3099 must not be normalized to `が`. */
export const CORPUS_PATHS: readonly CorpusPathChange[] = [
  { kind: "modified", from: "国際化/日本語.txt", to: "国際化/日本語.txt" },
  { kind: "modified", from: "国際化/か\u3099.txt", to: "国際化/か\u3099.txt" },
  { kind: "renamed", from: "国際化/旧名.txt", to: "国際化/한국어-🧪.txt" },
  { kind: "copied", from: "国際化/日本語.txt", to: `国際化/複製${FAMILY_GIRL}.txt` },
  { kind: "added", to: `絵文字/${FLAG_JAPAN}.txt` },
  { kind: "deleted", from: "絵文字/ｶ\uFF9E.txt" },
];

/** Run Git without user or system configuration so the same corpus always yields the same trees. */
function git(cwd: string, ...args: string[]) {
  const date = "2000-01-01T00:00:00Z";
  const result = spawnSync("git", args, {
    cwd,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    env: {
      ...process.env,
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_AUTHOR_NAME: "Corpus",
      GIT_AUTHOR_EMAIL: "corpus@example.com",
      GIT_AUTHOR_DATE: date,
      GIT_COMMITTER_NAME: "Corpus",
      GIT_COMMITTER_EMAIL: "corpus@example.com",
      GIT_COMMITTER_DATE: date,
    },
  });
  if (result.status !== 0) {
    throw new Error(result.stderr || `git ${args.join(" ")} failed`);
  }
  return result.stdout;
}

/** Build the working-tree content of one side of every path change. */
function pathFiles(side: CorpusSide) {
  const files = new Map<string, string>();
  for (const [index, { kind, from, to }] of CORPUS_PATHS.entries()) {
    const path = side === "before" ? from : to;
    if (!path) continue;
    const body = Array.from({ length: 8 }, (_, line) => `file ${index} line ${line}\n`).join("");
    if (kind === "copied") {
      if (side === "after") files.set(path, files.get(from!)!);
    } else {
      files.set(path, kind === "modified" ? `${body}${side}\n` : body);
    }
  }
  return files;
}

/**
 * Write the corpus into `dir` as a repository with a before and an after commit, and return both
 * tree ids. A fixed author, date, and configuration make the commits identical on every run.
 * `bulkFiles` adds files that repeat every line, for timing tools on more than their startup.
 */
export function createCorpusTestRepo(dir: string, { bulkFiles = 0 } = {}) {
  git(dir, "init", "-q", "--object-format=sha1");
  git(dir, "config", "core.autocrlf", "false");
  // macOS Git would otherwise store the decomposed file name composed.
  git(dir, "config", "core.precomposeUnicode", "false");

  const trees = {} as Record<CorpusSide, string>;
  for (const side of ["before", "after"] as const) {
    for (const directory of ["国際化", "絵文字"]) {
      rmSync(join(dir, directory), { recursive: true, force: true });
    }

    const files = pathFiles(side);
    for (const corpusCase of CORPUS_CASES) {
      const text = files.get(corpusCase.file) ?? "";
      files.set(corpusCase.file, `${text}${corpusCase[side]}\n`);
    }
    const everyLine = CORPUS_CASES.map((corpusCase) => `${corpusCase[side]}\n`).join("");
    for (let index = 0; index < bulkFiles; index += 1) {
      files.set(`bulk/${index}.txt`, everyLine.repeat(20));
    }
    for (const [path, text] of files) {
      mkdirSync(dirname(join(dir, path)), { recursive: true });
      writeFileSync(join(dir, path), text);
    }

    git(dir, "add", "--all");
    git(dir, "commit", "-q", "-m", side);
    trees[side] = git(dir, "rev-parse", "HEAD^{tree}").trim();
  }
  return trees;
}

/** Produce the corpus patch, with copy detection and Git's default escaping unless asked otherwise. */
export function createCorpusTestPatch(dir: string, { quotePath = true } = {}) {
  return git(
    dir,
    "-c",
    `core.quotePath=${quotePath}`,
    "diff",
    "--no-ext-diff",
    "--no-color",
    "--find-copies-harder",
    "HEAD~1",
    "HEAD",
  );
}

/** Build the machine-readable expectations that `manifest.json` checks in for external tools. */
export function buildCorpusManifest(trees: Record<CorpusSide, string>) {
  return {
    version: 1,
    trees,
    // Printable ASCII is one cell; a tab is as wide as the tool under test makes it.
    glyphs: [...GLYPH_WIDTHS].map(([text, width]) => ({
      text,
      codePoints: Array.from(text, (scalar) => scalar.codePointAt(0)!.toString(16)).join(" "),
      width,
    })),
    cases: CORPUS_CASES,
    paths: CORPUS_PATHS,
  };
}

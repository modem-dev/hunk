/**
 * Searches the working tree for uses of changed symbols that the review does not show.
 *
 * Runs one bounded `git grep` for a whole review, then discards lines the reviewer can already see
 * and files that define the same name themselves. Paths and symbols come from the reviewed diff, so
 * they only ever reach Git as separate arguments, and files are read only inside the repository.
 */
import { spawn } from "node:child_process";
import { lstatSync, readFileSync, realpathSync } from "node:fs";
import { isAbsolute, posix, relative, resolve, sep } from "node:path";
import type { ExtensionDiffFile } from "hunkdiff/extension";
import {
  extractChangedSymbols,
  lineDefinition,
  parsePatchHunks,
  symbolLanguage,
  SYMBOL_CHANGE_ORDER,
  type ChangedSymbol,
  type PatchLineKind,
} from "./symbols";

export const SEARCH_LIMITS = {
  /** Symbols sent to one search; removed definitions are kept first. */
  symbols: 200,
  /** Bytes of `git grep` output read before the search is cut short. */
  outputBytes: 8 * 1024 * 1024,
  timeoutMs: 5_000,
  /** A name with more uses than this says nothing about one change, so its uses are not listed. */
  referencesPerSymbol: 60,
  /** Longest source text kept for one reference. */
  textLength: 300,
  fileBytes: 2 * 1024 * 1024,
} as const;

export interface SymbolReference {
  readonly path: string;
  readonly line: number;
  readonly text: string;
  /** False for comments, prose, and config, which cannot break a build and sort after code. */
  readonly isCode: boolean;
}

export interface SymbolRipple {
  readonly symbol: ChangedSymbol;
  readonly references: readonly SymbolReference[];
  /** Uses found, including those withheld because the name is too common. */
  readonly total: number;
  /** Another file defining the same name, which some of these uses may mean instead. */
  readonly alsoDefinedIn?: string;
}

export type RippleResult =
  | {
      readonly status: "ready";
      readonly root: string;
      readonly ripples: readonly SymbolRipple[];
      readonly symbolCount: number;
      /** Present when a limit cut the search short, so silence is never mistaken for safety. */
      readonly incomplete?: string;
    }
  | { readonly status: "unavailable"; readonly reason: string };

interface GitOutput {
  readonly stdout: string;
  readonly code: number | null;
  readonly cutShort?: "time" | "size";
  readonly stderr: string;
}

/** Run one Git command without a shell, bounded by time, output size, and cancellation. */
function runGit(cwd: string, args: readonly string[], signal: AbortSignal): Promise<GitOutput> {
  return new Promise((done, fail) => {
    const child = spawn("git", ["-c", "core.fsmonitor=false", ...args], {
      cwd,
      env: { ...process.env, GIT_OPTIONAL_LOCKS: "0", GIT_PAGER: "" },
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
      signal,
    });
    const chunks: Buffer[] = [];
    let bytes = 0;
    let stderr = "";
    let cutShort: GitOutput["cutShort"];

    const timer = setTimeout(() => {
      cutShort = "time";
      child.kill();
    }, SEARCH_LIMITS.timeoutMs);

    child.stdout.on("data", (chunk: Buffer) => {
      if (cutShort) return;
      chunks.push(chunk);
      bytes += chunk.length;
      if (bytes > SEARCH_LIMITS.outputBytes) {
        cutShort = "size";
        child.kill();
      }
    });
    child.stderr.on("data", (chunk: Buffer) => {
      if (stderr.length < 2_000) stderr += chunk.toString("utf8");
    });
    child.once("error", (error) => {
      clearTimeout(timer);
      fail(error);
    });
    child.once("close", (code) => {
      clearTimeout(timer);
      done({ stdout: Buffer.concat(chunks).toString("utf8"), code, cutShort, stderr });
    });
  });
}

/** Read one regular repository file, refusing links and anything that resolves outside the root. */
export function readRepositoryFile(root: string, path: string): string | null {
  try {
    const target = resolve(root, path);
    const stats = lstatSync(target);
    if (!stats.isFile() || stats.size > SEARCH_LIMITS.fileBytes) return null;
    const fromRoot = relative(realpathSync(root), realpathSync(target));
    if (fromRoot === ".." || fromRoot.startsWith(`..${sep}`) || isAbsolute(fromRoot)) return null;
    return readFileSync(target, "utf8");
  } catch {
    return null;
  }
}

/**
 * Name the first reviewed file whose new side is not what the working tree holds.
 *
 * Comparing content rather than review titles covers every input the same way: `hunk diff`,
 * `hunk show HEAD`, and a patch that is applied all pass, while an old commit does not.
 */
export function findTreeMismatch(root: string, files: readonly ExtensionDiffFile[]): string | null {
  for (const file of files) {
    if (file.isBinary || file.isTooLarge || !symbolLanguage(file.path)) continue;
    const text = readRepositoryFile(root, file.path);
    if (file.changeType === "deleted") {
      if (text !== null) return file.path;
      continue;
    }

    const lines = text?.split("\n");
    for (const hunk of parsePatchHunks(file.patch)) {
      for (const line of hunk.lines) {
        if (line.kind === "removed") continue;
        if (lines?.[line.newLine - 1]?.trimEnd() !== line.text.trimEnd()) return file.path;
      }
    }
  }
  return null;
}

/** Report whether a whole line of code is a comment. */
function isCommentLine(path: string, text: string): boolean {
  return symbolLanguage(path) === "python"
    ? /^\s*#/.test(text)
    : /^\s*(?:\/\/|\/\*|\*(?:\s|\/|$))/.test(text);
}

/** Parse NUL-delimited `git grep -n -z` records, dropping a final record cut off by a limit. */
export function parseGrepOutput(stdout: string): SymbolReference[] {
  const references: SymbolReference[] = [];
  let offset = 0;

  while (offset < stdout.length) {
    const pathEnd = stdout.indexOf("\0", offset);
    const lineEnd = pathEnd < 0 ? -1 : stdout.indexOf("\0", pathEnd + 1);
    const recordEnd = lineEnd < 0 ? -1 : stdout.indexOf("\n", lineEnd + 1);
    if (recordEnd < 0) break;

    const path = stdout.slice(offset, pathEnd);
    const text = stdout.slice(lineEnd + 1, recordEnd).replace(/\r$/, "");
    references.push({
      path,
      line: Number(stdout.slice(pathEnd + 1, lineEnd)),
      text,
      isCode: symbolLanguage(path) !== null && !isCommentLine(path, text),
    });
    offset = recordEnd + 1;
  }

  return references;
}

/**
 * Split a source line into the identifiers that could be uses.
 *
 * Drops path segments (`./ReviewControls`) and halves of hyphenated words (`prepend-prefix`), which
 * `git grep -w` counts as whole words, and quoted single words, which are data rather than uses.
 */
function wordsOf(text: string): Set<string> {
  const words = new Set<string>();
  for (const match of text.matchAll(/[\w$]+/g)) {
    const before = text.slice(Math.max(0, match.index - 2), match.index);
    const after = text.slice(match.index + match[0].length, match.index + match[0].length + 2);
    if (/[\w.]\/$/.test(before) || /\w-$/.test(before) || /^-\w/.test(after)) continue;
    if (/["']$/.test(before) && before.at(-1) === after[0]) continue;
    words.add(match[0]);
  }
  return words;
}

/** Build a pattern matching one name as a complete identifier. */
function identifierPattern(prefix: string, name: string, suffix = ""): RegExp {
  return new RegExp(`${prefix}(?<![\\w$])${name.replaceAll("$", "\\$")}(?![\\w$])${suffix}`);
}

/** Report whether a line gives a name its own meaning, at any depth. */
function bindsName(reference: SymbolReference, name: string): boolean {
  const language = symbolLanguage(reference.path);
  if (!language || !reference.isCode) return false;
  if (lineDefinition(language, reference.text)?.name === name) return true;
  if (
    identifierPattern(
      "(?:const|let|var|function|class|interface|type|enum|def|fn|func|struct|trait)\\s+(?:mut\\s+)?",
      name,
      // `import { type Name, … }` uses the name rather than declaring it.
      "(?!\\s*[,}])",
    ).test(reference.text)
  ) {
    return true;
  }
  if (language !== "js") return false;
  return (
    // `import { old as name }` and `const { path: name } = …` both introduce the name here.
    identifierPattern("\\bas\\s+", name).test(reference.text) ||
    identifierPattern(
      "^\\s*(?:const|let|var)\\s*\\{[^}]*",
      name,
      "[^}]*\\}\\s*=(?!.*\\b(?:import|require)\\()",
    ).test(reference.text) ||
    // A member at any depth, including one whose parameters wrap onto the next line.
    identifierPattern("^\\s+(?:async\\s+)?", name, "\\s*(?:<.*)?\\((?:$|[^\"'`]*\\{$)").test(
      reference.text,
    )
  );
}

/** Report whether one use lies where a definition with this reach could be named. */
function withinReach(symbol: ChangedSymbol, path: string): boolean {
  if (symbol.reach === "file") return path === symbol.path;
  if (symbol.reach === "directory") return posix.dirname(path) === posix.dirname(symbol.path);
  return true;
}

/** Index the new-side lines one patch shows, keyed by line number. */
function reviewedLines(patch: string): Map<number, PatchLineKind> {
  return new Map(
    parsePatchHunks(patch).flatMap((hunk) =>
      hunk.lines.flatMap((line) =>
        line.kind === "removed" ? [] : [[line.newLine, line.kind] as const],
      ),
    ),
  );
}

/** Report whether the review already covers one use of a changed symbol. */
function isReviewed(
  symbol: ChangedSymbol,
  reference: SymbolReference,
  lines: ReadonlyMap<number, PatchLineKind> | undefined,
): boolean {
  if (!lines) return false;
  // A touched file has its imports updated or its breakage on screen; an untouched one does not.
  if (symbol.kind === "moved") return true;
  // Even a visible line is worth listing when it still names something that no longer exists.
  return symbol.kind !== "removed" && lines.has(reference.line);
}

/** Join raw matches back to changed symbols and drop uses that cannot be about this change. */
export function attributeReferences(
  symbols: readonly ChangedSymbol[],
  matches: readonly SymbolReference[],
  files: readonly ExtensionDiffFile[],
): SymbolRipple[] {
  const linesByPath = new Map(files.map((file) => [file.path, reviewedLines(file.patch)]));
  const matchesByName = new Map<string, SymbolReference[]>(
    symbols.map((symbol) => [symbol.name, []]),
  );
  for (const match of matches) {
    for (const word of wordsOf(match.text)) matchesByName.get(word)?.push(match);
  }

  const ripples = symbols.flatMap((symbol): SymbolRipple[] => {
    const named = matchesByName.get(symbol.name)!;
    const rebound = new Set(
      named
        .filter((match) => match.path !== symbol.path && bindsName(match, symbol.name))
        .map((match) => match.path),
    );
    // A removed name that its own file still defines was replaced by an overload or a new shape.
    if (
      symbol.kind === "removed" &&
      named.some((match) => match.path === symbol.path && bindsName(match, symbol.name))
    ) {
      return [];
    }

    const uses = named.filter(
      (match) =>
        withinReach(symbol, match.path) &&
        !rebound.has(match.path) &&
        !bindsName(match, symbol.name) &&
        (match.isCode ? symbolLanguage(match.path) === symbol.language : true) &&
        // Prose only matters when it describes something that no longer exists.
        (match.isCode || (symbol.kind === "removed" && symbol.reach !== "file")) &&
        !isReviewed(symbol, match, linesByPath.get(match.path)),
    );
    if (uses.length === 0) return [];

    const references =
      uses.length > SEARCH_LIMITS.referencesPerSymbol
        ? []
        : uses
            .map((use) => ({ ...use, text: use.text.trim().slice(0, SEARCH_LIMITS.textLength) }))
            .sort((left, right) => Number(right.isCode) - Number(left.isCode));
    const alsoDefinedIn = named.find(
      (match) =>
        match.path !== symbol.path &&
        withinReach(symbol, match.path) &&
        lineDefinition(symbol.language, match.text)?.name === symbol.name,
    )?.path;
    return [
      { symbol, references, total: uses.length, ...(alsoDefinedIn ? { alsoDefinedIn } : {}) },
    ];
  });

  /** Rank by what the change did, then by how surely the uses belong to it. */
  const rank = ({ symbol, references, alsoDefinedIn }: SymbolRipple) => {
    const doubt = alsoDefinedIn ? 2 : references.some((use) => use.isCode) ? 0 : 1;
    return SYMBOL_CHANGE_ORDER.indexOf(symbol.kind) * 3 + doubt;
  };
  return ripples.sort((left, right) => rank(left) - rank(right));
}

/** Find everything outside one review that still uses what the review changed. */
export async function findRipples(
  cwd: string,
  files: readonly ExtensionDiffFile[],
  signal: AbortSignal,
): Promise<RippleResult> {
  const top = await runGit(cwd, ["rev-parse", "--show-toplevel"], signal);
  const root = top.stdout.replace(/\r?\n$/, "");
  if (top.code !== 0 || !root) {
    return {
      status: "unavailable",
      reason: "Ripple searches with git grep, and this is not a Git working tree.",
    };
  }

  const mismatch = findTreeMismatch(root, files);
  if (mismatch) {
    return {
      status: "unavailable",
      reason: `This review does not match your working tree (${mismatch} differs), so uses found there could mislead.`,
    };
  }

  // A new definition cannot strand a caller, and its name matches only unrelated code.
  const every = extractChangedSymbols(files, (path) => readRepositoryFile(root, path)).filter(
    (symbol) => symbol.kind !== "added",
  );
  const symbols = every.slice(0, SEARCH_LIMITS.symbols);
  if (symbols.length === 0) return { status: "ready", root, ripples: [], symbolCount: 0 };

  const names = [...new Set(symbols.map((symbol) => symbol.name))];
  const grep = await runGit(
    root,
    [
      "grep",
      "--untracked",
      "--no-color",
      "--no-recurse-submodules",
      "-I",
      "-n",
      "-z",
      "-w",
      "-F",
      ...names.flatMap((name) => ["-e", name]),
      "--",
      ".",
    ],
    signal,
  );
  // Git reports "no matches" as exit 1; a search Ripple stopped itself has no exit code.
  if (!grep.cutShort && grep.code !== 0 && grep.code !== 1) {
    return {
      status: "unavailable",
      reason: `git grep failed: ${grep.stderr.trim().slice(0, 200)}`,
    };
  }

  const incomplete =
    grep.cutShort === "time"
      ? `search stopped after ${SEARCH_LIMITS.timeoutMs / 1000}s`
      : grep.cutShort === "size"
        ? "too many matches to read them all"
        : every.length > symbols.length
          ? `searched ${symbols.length} of ${every.length} symbols`
          : undefined;
  return {
    status: "ready",
    root,
    ripples: attributeReferences(symbols, parseGrepOutput(grep.stdout), files),
    symbolCount: symbols.length,
    ...(incomplete ? { incomplete } : {}),
  };
}

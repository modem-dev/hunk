/**
 * Finds the symbols whose definitions a review adds, changes, moves, or removes.
 *
 * Reads only unified patch text, one line at a time, with a small set of patterns per language.
 * This is deliberately a heuristic and not a parser: a definition quoted inside a multi-line string
 * or comment is still reported, and a definition split across lines before its name is missed.
 */
import type { ExtensionDiffFile } from "hunkdiff/extension";

export type SymbolLanguage = "js" | "python" | "go" | "rust";

/** What the review did to a definition, ordered from most to least likely to strand a caller. */
export type SymbolChangeKind = "removed" | "moved" | "signature" | "body" | "added";

export const SYMBOL_CHANGE_ORDER: readonly SymbolChangeKind[] = [
  "removed",
  "moved",
  "signature",
  "body",
  "added",
];

/** How far outside its own file a definition can be named, as far as one line can tell. */
export type SymbolReach = "repository" | "directory" | "file";

export interface SymbolDefinition {
  readonly name: string;
  readonly reach: SymbolReach;
  readonly indent: number;
  /** True for a class, object, or impl member rather than a file-level definition. */
  readonly isMember: boolean;
}

export interface ChangedSymbol {
  readonly name: string;
  readonly kind: SymbolChangeKind;
  readonly reach: SymbolReach;
  readonly language: SymbolLanguage;
  /** The reviewed file and line the pane jumps back to. */
  readonly fileId: string;
  readonly path: string;
  readonly side: "old" | "new";
  readonly line: number;
  /** Every hunk that touches this definition, first the one holding `line`. */
  readonly hunkIndexes: readonly number[];
  /** The definition that took a removed symbol's place in the same file, if one is obvious. */
  readonly replacedBy?: string;
}

export type PatchLineKind = "added" | "removed" | "context";

export interface PatchLine {
  readonly kind: PatchLineKind;
  readonly text: string;
  readonly oldLine: number;
  readonly newLine: number;
}

export interface PatchHunk {
  readonly index: number;
  /** Trailing `@@` context, which Git fills with the enclosing definition when it knows one. */
  readonly heading: string;
  readonly headingLine: number;
  readonly lines: readonly PatchLine[];
}

const LANGUAGE_BY_EXTENSION: Readonly<Record<string, SymbolLanguage>> = {
  ts: "js",
  tsx: "js",
  mts: "js",
  cts: "js",
  js: "js",
  jsx: "js",
  mjs: "js",
  cjs: "js",
  py: "python",
  pyi: "python",
  go: "go",
  rs: "rust",
};

/** Capitalized names that nearly every codebase reuses; one-word lowercase names never qualify. */
const COMMON_NAMES = new Set(
  (
    "Client Close Config Context Data Default Delete Entry Error Event Handler Info Init Input Item " +
    "Kind List Load Logger Main Manager Message Mode Model Name Node Open Options Output Params " +
    "Parse Parser Props Read Request Response Result Root Schema Server Service Setup Start State " +
    "Status Stop Store String Test Type Update User Utils Value Write"
  ).split(" "),
);

/** Words that look like a method declaration to the class-method pattern. */
const JS_KEYWORDS = new Set([
  "catch",
  "constructor",
  "do",
  "else",
  "for",
  "function",
  "if",
  "return",
  "super",
  "switch",
  "while",
  "with",
]);

/** Return the symbol language for one path, or null when Ripple has no patterns for it. */
export function symbolLanguage(path: string): SymbolLanguage | null {
  const extension = /\.([A-Za-z]+)$/.exec(path)?.[1]?.toLowerCase();
  return (extension && LANGUAGE_BY_EXTENSION[extension]) || null;
}

/** Report whether a path holds tests, whose helper members are never called from elsewhere. */
function isTestPath(path: string): boolean {
  return /(?:^|\/)(?:tests?|__tests__)\/|[._](?:test|spec)\.[a-z]+$/i.test(path);
}

/**
 * Report whether a name is distinctive enough to search for.
 *
 * One-word lowercase names (`once`, `feed`, `background`) collide with platform APIs, parameters,
 * and prose, so they are only worth following inside their own file, and as members not even there.
 */
export function isSearchableName(
  name: string,
  { reach, isMember }: Pick<SymbolDefinition, "reach" | "isMember">,
): boolean {
  if (name.length < 4 || COMMON_NAMES.has(name)) return false;
  return (reach === "file" && !isMember) || !/^[a-z]+\d*$/.test(name);
}

/** Count leading whitespace, treating a tab as one indentation level of four. */
function indentOf(text: string): number {
  const leading = /^[ \t]*/.exec(text)![0];
  return leading.replaceAll("\t", "    ").length;
}

/** Match one JavaScript or TypeScript definition. */
function jsDefinition(text: string, indent: number): SymbolDefinition | null {
  const exported = /^\s*export\s/.test(text);
  if (indent === 0) {
    const declaration =
      /^(?:export\s+)?(?:default\s+)?(?:declare\s+)?(?:async\s+)?(?:abstract\s+)?(?:function\s*\*?|class|interface|type|enum|const\s+enum|const|let|var)\s+([A-Za-z_$][\w$]*)/.exec(
        text,
      );
    if (!declaration) return null;
    return {
      name: declaration[1]!,
      reach: exported ? "repository" : "file",
      indent,
      isMember: false,
    };
  }

  // Only first-level members: deeper calls such as `if (x) {` would swamp the results.
  if (indent > 4) return null;
  const method =
    /^\s+(?:(?:public|protected|private|static|override|async|get|set)\s+)*\*?([A-Za-z_$][\w$]*)\s*(?:<[^>]*>)?\([^"'`]*\)\s*(?::\s*[^=]+)?\{\s*$/.exec(
      text,
    ) ??
    // Parameters that start on the next line look like a call unless a modifier says otherwise.
    /^\s+(?:(?:public|protected|private|static|override|async)\s+)+\*?([A-Za-z_$][\w$]*)\s*(?:<[^>]*>)?\(\s*$/.exec(
      text,
    );
  if (!method || JS_KEYWORDS.has(method[1]!)) return null;
  return {
    name: method[1]!,
    reach: /^\s+(?:static\s+)?private\s/.test(text) ? "file" : "repository",
    indent,
    isMember: true,
  };
}

/** Match one Python definition. */
function pythonDefinition(text: string, indent: number): SymbolDefinition | null {
  const definition = /^\s*(?:async\s+)?(?:def|class)\s+([A-Za-z_]\w*)/.exec(text);
  const constant = indent === 0 ? /^([A-Z][A-Z0-9_]+)\s*(?::[^=]+)?=[^=]/.exec(text) : null;
  const name = definition?.[1] ?? constant?.[1];
  if (!name || indent > 4 || /^__\w+__$/.test(name)) return null;
  return { name, reach: "repository", indent, isMember: indent > 0 };
}

/** Match one Go definition; lowercase names are visible only inside their package directory. */
function goDefinition(text: string, indent: number): SymbolDefinition | null {
  if (indent > 0) return null;
  const match = /^(?:func\s+(\([^)]*\)\s*)?|type\s+|var\s+|const\s+)([A-Za-z_]\w*)/.exec(text);
  if (!match) return null;
  const name = match[2]!;
  return {
    name,
    reach: /^[A-Z]/.test(name) ? "repository" : "directory",
    indent,
    isMember: match[1] !== undefined,
  };
}

/** Match one Rust definition; trait methods carry no `pub`, so visibility is not inferred. */
function rustDefinition(text: string, indent: number): SymbolDefinition | null {
  if (indent > 4) return null;
  const name =
    /^\s*(?:pub(?:\([^)]*\))?\s+)?(?:default\s+)?(?:const\s+)?(?:async\s+)?(?:unsafe\s+)?(?:extern\s+"[^"]*"\s+)?(?:fn|struct|enum|trait|type|const|static|union|macro_rules!)\s+([A-Za-z_]\w*)/.exec(
      text,
    )?.[1];
  return name ? { name, reach: "repository", indent, isMember: indent > 0 } : null;
}

/** Return the definition one source line introduces, or null. */
export function lineDefinition(language: SymbolLanguage, text: string): SymbolDefinition | null {
  // Bounds pattern work on minified or generated lines.
  if (text.length > 2_000) return null;
  const indent = indentOf(text);
  switch (language) {
    case "js":
      return jsDefinition(text, indent);
    case "python":
      return pythonDefinition(text, indent);
    case "go":
      return goDefinition(text, indent);
    case "rust":
      return rustDefinition(text, indent);
  }
}

/** Split one file's unified patch into numbered lines, following each header's line counts. */
export function parsePatchHunks(patch: string): PatchHunk[] {
  const hunks: PatchHunk[] = [];
  let lines: PatchLine[] = [];
  let oldLine = 0;
  let newLine = 0;
  let oldLeft = 0;
  let newLeft = 0;

  for (const raw of patch.split("\n")) {
    if (oldLeft === 0 && newLeft === 0) {
      const header = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@ ?(.*)$/.exec(
        raw.replace(/\r$/, ""),
      );
      if (!header) continue;
      oldLine = Number(header[1]);
      oldLeft = Number(header[2] ?? 1);
      newLine = Number(header[3]);
      newLeft = Number(header[4] ?? 1);
      lines = [];
      hunks.push({ index: hunks.length, heading: header[5]!, headingLine: newLine, lines });
      continue;
    }

    const text = raw.slice(1).replace(/\r$/, "");
    if (raw.startsWith("\\")) continue;
    if (raw.startsWith("+")) {
      lines.push({ kind: "added", text, oldLine, newLine });
      newLine += 1;
      newLeft -= 1;
    } else if (raw.startsWith("-")) {
      lines.push({ kind: "removed", text, oldLine, newLine });
      oldLine += 1;
      oldLeft -= 1;
    } else {
      lines.push({ kind: "context", text, oldLine, newLine });
      oldLine += 1;
      newLine += 1;
      oldLeft -= 1;
      newLeft -= 1;
    }
  }

  return hunks;
}

/** Report whether a file publishes a name through an export list its definition does not show. */
function isListedExport(text: string, name: string): boolean {
  const word = name.replaceAll("$", "\\$");
  return (
    new RegExp(`export\\s*(?:type\\s*)?\\{[^}]*(?<![\\w$])${word}(?![\\w$])`).test(text) ||
    new RegExp(`(?:exports\\b|export\\s+default\\b)[^;\\n]*(?<![\\w$])${word}(?![\\w$])`).test(text)
  );
}

interface FoundDefinition extends SymbolDefinition {
  readonly text: string;
  readonly side: "old" | "new";
  readonly line: number;
  readonly hunkIndex: number;
}

interface FileSymbols {
  readonly file: ExtensionDiffFile;
  readonly language: SymbolLanguage;
  readonly removed: Map<string, FoundDefinition>;
  readonly added: Map<string, FoundDefinition>;
  readonly touched: Map<string, FoundDefinition>;
  /** Hunks that change the inside of each definition. */
  readonly touchedHunks: Map<string, Set<number>>;
}

/** Collect the definitions one file's patch removes, adds, and changes the inside of. */
function collectFileSymbols(file: ExtensionDiffFile, language: SymbolLanguage): FileSymbols {
  const removed = new Map<string, FoundDefinition>();
  const added = new Map<string, FoundDefinition>();
  const touched = new Map<string, FoundDefinition>();
  const touchedHunks = new Map<string, Set<number>>();

  for (const hunk of parsePatchHunks(file.patch)) {
    const heading = lineDefinition(language, hunk.heading);
    let enclosing: FoundDefinition[] = heading
      ? [
          {
            ...heading,
            text: hunk.heading,
            side: "new",
            line: hunk.headingLine,
            hunkIndex: hunk.index,
          },
        ]
      : [];

    for (const line of hunk.lines) {
      const blank = line.text.trim() === "";
      const indent = indentOf(line.text);
      const definition = lineDefinition(language, line.text);

      // Leaving a definition's indentation leaves its body; a closing bracket still belongs to it.
      if (!blank && !/^\s*[)\]}]/.test(line.text)) {
        enclosing = enclosing.filter((candidate) => candidate.indent < indent);
      }

      if (line.kind !== "context" && !blank && !definition) {
        const owner = enclosing.at(-1);
        if (owner) {
          const hunkIndexes = touchedHunks.get(owner.name) ?? new Set();
          touchedHunks.set(owner.name, hunkIndexes.add(hunk.index));
        }
        if (owner && !touched.has(owner.name)) {
          touched.set(owner.name, {
            ...owner,
            side: line.kind === "added" ? "new" : "old",
            line: line.kind === "added" ? line.newLine : line.oldLine,
          });
        }
      }

      if (!definition) continue;
      const found: FoundDefinition = {
        ...definition,
        text: line.text.trim(),
        side: line.kind === "removed" ? "old" : "new",
        line: line.kind === "removed" ? line.oldLine : line.newLine,
        hunkIndex: hunk.index,
      };
      if (line.kind === "removed" && !removed.has(found.name)) removed.set(found.name, found);
      if (line.kind === "added" && !added.has(found.name)) added.set(found.name, found);
      enclosing.push(found);
    }
  }

  return { file, language, removed, added, touched, touchedHunks };
}

/** Name the definition that took a removed one's place, when the file leaves only one candidate. */
function replacementFor(definition: FoundDefinition, symbols: FileSymbols): string | undefined {
  /** Keep definitions as visible as the removed one that exist on just one side. */
  const oneSided = (from: Map<string, FoundDefinition>, other: Map<string, FoundDefinition>) =>
    [...from.values()].filter(
      (candidate) =>
        candidate.reach === definition.reach &&
        candidate.isMember === definition.isMember &&
        !other.has(candidate.name),
    );
  const candidates = oneSided(symbols.added, symbols.removed);
  const rivals = oneSided(symbols.removed, symbols.added);
  return candidates.length === 1 && rivals.length === 1 ? candidates[0]!.name : undefined;
}

/**
 * Derive every searchable changed symbol in a review, most consequential first.
 *
 * `readText` supplies the current file so an `export { name }` list outside the patch still widens
 * a definition's reach; returning null falls back to what the patch shows.
 */
export function extractChangedSymbols(
  files: readonly ExtensionDiffFile[],
  readText: (path: string) => string | null = () => null,
): ChangedSymbol[] {
  const perFile = files.flatMap((file) => {
    const language = symbolLanguage(file.path);
    return language && !file.isBinary ? [collectFileSymbols(file, language)] : [];
  });
  const addedAnywhere = new Set(perFile.flatMap((symbols) => [...symbols.added.keys()]));
  const removedAnywhere = new Set(perFile.flatMap((symbols) => [...symbols.removed.keys()]));
  const result: ChangedSymbol[] = [];

  for (const symbols of perFile) {
    const { file, language, removed, added, touched, touchedHunks } = symbols;
    let exportText: string | null = null;

    /** Record one symbol once its reach is known. */
    const push = (found: FoundDefinition, kind: SymbolChangeKind, replacedBy?: string) => {
      let reach = found.isMember && isTestPath(file.path) ? "file" : found.reach;
      if (language === "js" && reach === "file" && found.indent === 0) {
        exportText ??= `${readText(file.path) ?? ""}\n${file.patch.replace(/^[-+ ]/gm, "")}`;
        if (isListedExport(exportText, found.name)) reach = "repository";
      }
      if (!isSearchableName(found.name, { reach, isMember: found.isMember })) return;
      result.push({
        name: found.name,
        kind,
        reach,
        language,
        fileId: file.id,
        path: file.path,
        side: found.side,
        line: found.line,
        hunkIndexes: [...new Set([found.hunkIndex, ...(touchedHunks.get(found.name) ?? [])])],
        ...(replacedBy ? { replacedBy } : {}),
      });
    };

    for (const [name, found] of removed) {
      const current = added.get(name);
      if (current) push(current, current.text === found.text ? "body" : "signature");
      else if (addedAnywhere.has(name)) {
        // A file that still re-exports a name it no longer defines keeps every import working.
        const oldFile = readText(file.path) ?? "";
        if (!/export\s*\*/.test(oldFile) && !isListedExport(oldFile, name)) push(found, "moved");
      } else push(found, "removed", replacementFor(found, symbols));
    }
    for (const [name, found] of added) {
      if (!removed.has(name) && !removedAnywhere.has(name)) push(found, "added");
    }
    for (const [name, found] of touched) {
      if (!removed.has(name) && !added.has(name)) push(found, "body");
    }
  }

  return result.sort(
    (left, right) =>
      SYMBOL_CHANGE_ORDER.indexOf(left.kind) - SYMBOL_CHANGE_ORDER.indexOf(right.kind),
  );
}

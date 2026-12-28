/**
 * Helpers for sanitizing Git-format patch syntax.
 *
 * These helpers are not tied to Git repositories: Jujutsu and other VCS backends can emit
 * the same `diff --git` patch format, so the app loader and public OpenTUI API share them.
 */
import type { FileDiffMetadata } from "@pierre/diffs";

/**
 * Canonicalize Git-format patch headers into the `a/` and `b/` side prefixes Pierre expects.
 *
 * This covers patch text produced outside Hunk's controlled VCS commands, where user config or
 * another tool may emit noprefix, mnemonic-prefix, or quoted `diff --git` paths. Rewrites are
 * intentionally limited to each file header block and stop after the `+++ ` file header so hunk
 * body lines that merely look like file headers are preserved verbatim.
 */
type GitHeaderRewriteMode = "add" | "prepend-prefix" | "strip" | "swap";

export interface SanitizedGitPatchFilePaths {
  path: string;
  previousPath?: string;
  /** The rename kind of a block Pierre cannot classify because it has no similarity index. */
  renameType?: "rename-pure" | "rename-changed";
}

export interface SanitizedGitPatch {
  text: string;
  filePaths: Array<SanitizedGitPatchFilePaths | undefined>;
}

/** Return the pathname token from a unified diff file header. */
function unifiedFilePath(line: string, marker: "--- " | "+++ ") {
  const value = line.slice(marker.length).trimEnd();
  if (value.startsWith('"')) {
    const quoted = value.match(/^"(?:\\.|[^"\\])*"/)?.[0];
    if (quoted) {
      return quoted;
    }
  }

  return value.split("\t", 1)[0] ?? "";
}

/** Move a unified-diff pathname onto the requested Git side prefix. */
function gitSidePath(path: string, side: "a" | "b") {
  if (path === "/dev/null") {
    return path;
  }

  const quoted = path.match(/^"((?:\\.|[^"\\])*)"(.*)$/);
  const pathText = quoted?.[1] ?? path;
  const suffix = quoted?.[2] ?? "";
  const unprefixed = pathText.replace(/^[ab]\//, "");
  const prefixed = `${side}/${unprefixed}`;
  return quoted ? `"${prefixed}"${suffix}` : prefixed;
}

/** Rewrite one combined-diff file header into a conventional two-sided Git header. */
function rewriteCombinedFileHeader(
  fallbackPath: string,
  oldPath: string | undefined,
  newPath: string | undefined,
) {
  // Combined file headers have no side prefix, even when the real path starts with a/ or b/.
  // Preserve unified-header pairs verbatim so the existing sanitizer can distinguish canonical,
  // noprefix, and mnemonic prefixes and rewrite the unified headers along with the Git header.
  const quoted = fallbackPath.match(/^"((?:\\.|[^"\\])*)"$/);
  const fallback = quoted?.[1] ?? fallbackPath;
  const leftFallback = quoted ? `"a/${fallback}"` : `a/${fallback}`;
  const rightFallback = quoted ? `"b/${fallback}"` : `b/${fallback}`;
  const left = oldPath ?? leftFallback;
  const right = newPath ?? rightFallback;
  const leftPath = left === "/dev/null" ? gitSidePath(right, "a") : left;
  const rightPath = right === "/dev/null" ? gitSidePath(left, "b") : right;

  return `diff --git ${leftPath} ${rightPath}`;
}

/** Convert a combined hunk header to the first-parent unified hunk it contains. */
function rewriteCombinedHunkHeader(line: string) {
  const match = line.match(/^(@@@+)\s+(.+?)\s+(@@@+)(.*)$/);
  if (!match || match[1] !== match[3]) {
    return null;
  }

  const openingMarker = match[1]!;
  const parentCount = openingMarker.length - 1;
  const ranges = match[2]!.trim().split(/\s+/);
  if (
    parentCount < 2 ||
    ranges.length !== parentCount + 1 ||
    ranges.slice(0, parentCount).some((range) => !range.startsWith("-")) ||
    !ranges[parentCount]?.startsWith("+")
  ) {
    return null;
  }

  return {
    line: `@@ ${ranges[0]} ${ranges[parentCount]} @@${match[4]}`,
    parentCount,
  };
}

/** Convert Git combined conflict patches into first-parent unified patches Pierre can render. */
export function normalizeCombinedGitPatch(patchText: string) {
  if (!/^diff --(?:cc|combined) /m.test(patchText)) {
    return patchText;
  }

  const lines = patchText.split("\n");
  const normalizedLines: string[] = [];
  let combinedHeaderIndex: number | undefined;
  let combinedFallbackPath = "";
  let combinedOldPath: string | undefined;
  let combinedNewPath: string | undefined;
  let combinedParentCount: number | undefined;

  const resetCombinedState = () => {
    combinedHeaderIndex = undefined;
    combinedFallbackPath = "";
    combinedOldPath = undefined;
    combinedNewPath = undefined;
    combinedParentCount = undefined;
  };

  for (const line of lines) {
    const combinedHeader = line.match(/^diff --(cc|combined) (.*)$/);
    if (combinedHeader) {
      resetCombinedState();
      combinedHeaderIndex = normalizedLines.length;
      combinedFallbackPath = combinedHeader[2] ?? "";
      // Rewrite immediately so binary combined entries, which have no unified file headers,
      // still reach the normal Git patch parser.
      normalizedLines.push(rewriteCombinedFileHeader(combinedFallbackPath, undefined, undefined));
      continue;
    }

    if (line.startsWith("diff --git ")) {
      resetCombinedState();
      normalizedLines.push(line);
      continue;
    }

    if (combinedHeaderIndex === undefined) {
      normalizedLines.push(line);
      continue;
    }

    if (combinedParentCount === undefined && line.startsWith("--- ")) {
      // `--combined-all-paths` emits one old-file header per parent. The first parent is the
      // projection used below; discard the remaining parent headers before parsing.
      if (combinedOldPath === undefined) {
        combinedOldPath = unifiedFilePath(line, "--- ");
        normalizedLines.push(line);
      }
      continue;
    }

    if (combinedParentCount === undefined && line.startsWith("+++ ")) {
      combinedNewPath = unifiedFilePath(line, "+++ ");
      normalizedLines[combinedHeaderIndex] = rewriteCombinedFileHeader(
        combinedFallbackPath,
        combinedOldPath,
        combinedNewPath,
      );
      normalizedLines.push(line);
      continue;
    }

    const combinedHunk = rewriteCombinedHunkHeader(line);
    if (combinedHunk) {
      combinedParentCount = combinedHunk.parentCount;
      normalizedLines.push(combinedHunk.line);
      continue;
    }

    if (combinedParentCount !== undefined && line.length >= combinedParentCount) {
      const prefix = line.slice(0, combinedParentCount);
      const firstParentMarker = prefix[0];
      if (firstParentMarker && /^[ +-]+$/.test(prefix)) {
        // A parent-only deletion has no representation in the first-parent/result diff. In a
        // combined row, that shape is a context marker for the first parent plus `-` elsewhere.
        if (firstParentMarker === " " && prefix.slice(1).includes("-")) {
          continue;
        }
        normalizedLines.push(`${firstParentMarker}${line.slice(combinedParentCount)}`);
        continue;
      }
    }

    normalizedLines.push(line);
  }

  return normalizedLines.join("\n");
}

const gitQuotedUtf8Decoder = new TextDecoder("utf-8", { fatal: true });
const gitQuotedUtf8Encoder = new TextEncoder();
const gitUnsafeDecodedHeaderCharacter = /[\x00-\x1f\x7f-\x9f]/;
const gitSimpleEscapeBytes: Readonly<Record<string, number>> = {
  a: 0x07,
  b: 0x08,
  t: 0x09,
  n: 0x0a,
  v: 0x0b,
  f: 0x0c,
  r: 0x0d,
  "\\": 0x5c,
  '"': 0x22,
};

/** Decode Git's octal-escaped UTF-8 pathname bytes without exposing escaped controls to parsing. */
function decodeGitQuotedUtf8Path(path: string) {
  let decodedPath = "";
  let index = 0;

  while (index < path.length) {
    const escape = path.slice(index).match(/^\\([0-7]{3})/);
    if (!escape) {
      // Advance over a complete non-octal escape so a protected literal backslash cannot make the
      // following digits look like an octal byte escape on the next iteration.
      if (path[index] === "\\" && index + 1 < path.length) {
        decodedPath += path.slice(index, index + 2);
        index += 2;
      } else {
        decodedPath += path[index];
        index += 1;
      }
      continue;
    }

    const escapedBytes: number[] = [];
    const escapedText: string[] = [];
    while (index < path.length) {
      const byteEscape = path.slice(index).match(/^\\([0-7]{3})/);
      if (!byteEscape) {
        break;
      }
      escapedText.push(byteEscape[0]);
      escapedBytes.push(Number.parseInt(byteEscape[1]!, 8));
      index += byteEscape[0].length;
    }

    // Git uses these runs for UTF-8 bytes when core.quotePath is enabled. Leave ASCII control
    // escapes and invalid byte sequences untouched so normalizing a patch can never add physical
    // tabs/newlines or replacement characters to a pathname header.
    if (escapedBytes.every((byte) => byte >= 0x80 && byte <= 0xff)) {
      try {
        const decodedBytes = gitQuotedUtf8Decoder.decode(Uint8Array.from(escapedBytes));
        if (!gitUnsafeDecodedHeaderCharacter.test(decodedBytes)) {
          decodedPath += decodedBytes;
          continue;
        }
      } catch {
        // Preserve the original spelling when a repository path is not valid UTF-8.
      }
    }

    decodedPath += escapedText.join("");
  }

  return decodedPath;
}

/** Decode one syntactically quoted Git pathname, returning null for malformed or invalid UTF-8. */
function decodeGitQuotedPath(path: string) {
  const bytes: number[] = [];
  let index = 0;

  while (index < path.length) {
    if (path[index] !== "\\") {
      const codePoint = path.codePointAt(index);
      if (codePoint === undefined) {
        break;
      }
      const scalar = String.fromCodePoint(codePoint);
      bytes.push(...gitQuotedUtf8Encoder.encode(scalar));
      index += scalar.length;
      continue;
    }

    const octalEscape = path.slice(index).match(/^\\([0-7]{1,3})/);
    if (octalEscape) {
      const byte = Number.parseInt(octalEscape[1]!, 8);
      if (byte > 0xff) {
        return null;
      }
      bytes.push(byte);
      index += octalEscape[0].length;
      continue;
    }

    const escaped = path[index + 1];
    const byte = escaped ? gitSimpleEscapeBytes[escaped] : undefined;
    if (byte === undefined) {
      return null;
    }
    bytes.push(byte);
    index += 2;
  }

  try {
    return gitQuotedUtf8Decoder.decode(Uint8Array.from(bytes));
  } catch {
    return null;
  }
}

const GIT_BLOCK_MARKER = "diff --git ";

/** Return where every `diff --git` block of a patch starts, in patch order. */
export function gitPatchBlockStarts(patchText: string) {
  const starts = patchText.startsWith(GIT_BLOCK_MARKER) ? [0] : [];
  let newline = patchText.indexOf(`\n${GIT_BLOCK_MARKER}`);

  while (newline >= 0) {
    starts.push(newline + 1);
    newline = patchText.indexOf(`\n${GIT_BLOCK_MARKER}`, newline + 1);
  }

  return starts;
}

/** Match a header that already names one unquoted, space-free path per side as `a/X b/Y`. */
const canonicalGitHeader = /^diff --git a\/[^\s]* b\/[^\s]*$/;

/**
 * Return whether rewriting a block could change any of its lines.
 *
 * Only a non-canonical header leads to rewritten file headers, and only rename or copy lines name
 * paths outside them, so a block with neither comes out as it went in.
 */
function gitPatchBlockNeedsRewrite(block: string) {
  const headerEnd = block.indexOf("\n");
  const header = headerEnd < 0 ? block : block.slice(0, headerEnd);
  return (
    !canonicalGitHeader.test(header) || block.includes("\nrename ") || block.includes("\ncopy ")
  );
}

/**
 * Normalize Git patch syntax and retain exact decoded paths separately from parser-safe text.
 *
 * Git's own output is already canonical apart from renamed and quoted paths, and a large review
 * holds hundreds of thousands of lines, so only blocks that need it are split into lines. The rest
 * are carried over as slices, and a patch with nothing to rewrite comes back as the same string.
 */
export function sanitizeGitPatch(patchText: string): SanitizedGitPatch {
  const normalizedPatch = normalizeCombinedGitPatch(patchText);
  const starts = gitPatchBlockStarts(normalizedPatch);
  const filePaths: Array<SanitizedGitPatchFilePaths | undefined> = [];
  const rewrittenParts: string[] = [];
  let copiedTo = 0;

  for (const [index, start] of starts.entries()) {
    // The newline before the next header separates the two blocks and belongs to neither.
    const nextStart = starts[index + 1];
    const end = nextStart === undefined ? normalizedPatch.length : nextStart - 1;
    const block = normalizedPatch.slice(start, end);

    if (!gitPatchBlockNeedsRewrite(block)) {
      filePaths.push(undefined);
      continue;
    }

    const rewritten = rewriteGitPatchBlock(block.split("\n"));
    rewrittenParts.push(normalizedPatch.slice(copiedTo, start), rewritten.lines.join("\n"));
    filePaths.push(rewritten.filePaths);
    copiedTo = end;
  }

  if (rewrittenParts.length === 0) {
    return { text: normalizedPatch, filePaths };
  }

  rewrittenParts.push(normalizedPatch.slice(copiedTo));
  return { text: rewrittenParts.join(""), filePaths };
}

/** Preserve the existing text-only sanitizer for callers that do not parse file metadata. */
export function sanitizeGitPatchText(patchText: string) {
  return sanitizeGitPatch(patchText).text;
}

/**
 * Rewrite one `diff --git` block, keeping file-header rewrites out of hunk bodies.
 *
 * Blocks only get here when `gitPatchBlockNeedsRewrite` asks for it, so a new rule that changes
 * other lines has to be added to that check too.
 */
function rewriteGitPatchBlock(blockLines: string[]) {
  const firstLine = blockLines[0];
  if (!firstLine?.startsWith("diff --git ")) {
    return { lines: blockLines, filePaths: undefined };
  }

  const result = rewriteGitDiffHeader(firstLine, blockLines);
  let blockRewriteMode = result.rewriteMode;

  const rewrittenLines = [result.line];

  for (const line of blockLines.slice(1)) {
    if (blockRewriteMode && line.startsWith("--- ")) {
      rewrittenLines.push(rewriteUnifiedFileLine(line, "--- ", "a/", blockRewriteMode));
      continue;
    }

    if (blockRewriteMode && line.startsWith("+++ ")) {
      const rewriteMode = blockRewriteMode;
      blockRewriteMode = null;
      rewrittenLines.push(rewriteUnifiedFileLine(line, "+++ ", "b/", rewriteMode));
      continue;
    }

    rewrittenLines.push(rewriteGitMetadataPathLine(line));
  }

  return {
    lines: rewrittenLines,
    filePaths:
      resolveUnscoredRename(blockLines) ??
      resolveDecodedGitFilePaths(result.decodedPair, blockLines),
  };
}

/**
 * Split a `diff --git` path pair when at least one side is quoted.
 *
 * Git quotes each side on its own, so a rename between an ASCII and a non-ASCII name has one
 * quoted and one bare path. A bare path never contains `"`, which keeps the split unambiguous
 * even when it has spaces.
 */
function splitQuotedGitHeaderPaths(rest: string) {
  const match = rest.match(/^(?:"((?:\\.|[^"\\])*)"|([^"]+)) (?:"((?:\\.|[^"\\])*)"|([^"]+))$/);
  if (!match || (match[1] === undefined && match[3] === undefined)) {
    return null;
  }

  const side = (quoted: string | undefined, bare: string | undefined) =>
    quoted === undefined
      ? { text: bare ?? "", decoded: bare ?? "" }
      : { text: decodeGitQuotedUtf8Path(quoted), decoded: decodeGitQuotedPath(quoted) };

  return [side(match[1], match[2]), side(match[3], match[4])] as const;
}

/** Detect prefixed/noprefix `diff --git` lines and rewrite them into Pierre's `a/X b/Y` form. */
function rewriteGitDiffHeader(
  line: string,
  blockLines: string[],
): {
  line: string;
  rewriteMode: GitHeaderRewriteMode | null;
  decodedPair?: { oldPath: string; newPath: string };
} {
  const rawRest = line.slice("diff --git ".length);
  const rest = rawRest.trimEnd();

  const quotedPair = splitQuotedGitHeaderPaths(rest);
  if (quotedPair) {
    const [oldSide, newSide] = quotedPair;
    const pair = canonicalizeGitPathPair(oldSide.text, newSide.text, blockLines);
    const decodedPair =
      oldSide.decoded !== null && newSide.decoded !== null
        ? canonicalizeGitPathPair(oldSide.decoded, newSide.decoded, blockLines)
        : undefined;
    // Pierre's git header parser does not currently handle the quoted `"a/..." "b/..."`
    // form, so decode quoted UTF-8 paths and canonicalize them even when prefixes exist.
    return {
      line: `diff --git ${pair.oldPath} ${pair.newPath}`,
      rewriteMode: pair.rewriteMode,
      decodedPair,
    };
  }

  const tokens = rest.split(" ");

  // A path can contain ` w/` and make a wrong equal split look like a mnemonic pair.
  // Use the raw header for the exact match so trailing filename spaces are preserved.
  if (tokens.length > 2 || rawRest !== rest) {
    const metadataPair = rewriteHeaderFromRenameMetadata(rawRest, blockLines);
    if (metadataPair) {
      return metadataPair;
    }
  }

  if (tokens.length >= 2 && tokens.length % 2 === 0) {
    const half = tokens.length / 2;
    const firstHalf = tokens.slice(0, half).join(" ");
    const secondHalf = tokens.slice(half).join(" ");
    const knownPair = canonicalizeKnownGitPathPair(firstHalf, secondHalf, blockLines);

    if (knownPair?.changed) {
      return {
        line: `diff --git ${knownPair.oldPath} ${knownPair.newPath}`,
        rewriteMode: knownPair.rewriteMode,
      };
    }

    // Already prefixed: `a/X b/Y` (covers single-token and equally split multi-token paths).
    if (knownPair?.isCanonical) {
      return { line, rewriteMode: null };
    }

    // Non-rename noprefix: identical halves regardless of whether the path contains spaces.
    if (firstHalf === secondHalf && firstHalf.length > 0) {
      return {
        line: `diff --git a/${firstHalf} b/${secondHalf}`,
        rewriteMode: "prepend-prefix",
      };
    }
  }

  // Two-token rename without prefix and without spaces in either path.
  if (tokens.length === 2 && tokens[0] && tokens[1]) {
    return {
      line: `diff --git a/${tokens[0]} b/${tokens[1]}`,
      rewriteMode: "prepend-prefix",
    };
  }

  // Genuinely ambiguous (rename with spaces and no quoting). Leave untouched and let the
  // parser surface the existing failure rather than guess at the path split.
  return { line, rewriteMode: null };
}

const GIT_METADATA_LINE_PATTERN =
  /^(?:diff --git |old mode |new mode |new file mode |deleted file mode |similarity index |dissimilarity index |rename (?:from|to) |copy (?:from|to) |index |Binary files )/;

/**
 * Return one block's leading Git metadata lines, so searches skip everything after them.
 *
 * A file without hunks is followed directly by whatever separates it from the next file, such as
 * the next commit's message in `git format-patch` output, and that text is not about this file.
 */
function gitMetadataLines(blockLines: string[]) {
  const metadataEnd = blockLines.findIndex((line) => !GIT_METADATA_LINE_PATTERN.test(line));
  return metadataEnd < 0 ? blockLines : blockLines.slice(0, metadataEnd);
}

/**
 * Read a rename or copy that carries no `similarity index` line.
 *
 * Git always writes that line and Pierre recognizes renames only by it. Jujutsu and Sapling write
 * just the `rename from`/`rename to` pair, so those files would otherwise parse as plain
 * modifications without a previous path. Like Git, a rename that changes no content is pure.
 */
function resolveUnscoredRename(blockLines: string[]): SanitizedGitPatchFilePaths | undefined {
  const metadataLines = gitMetadataLines(blockLines);
  const metadata = findRenameOrCopyMetadata(metadataLines);
  if (!metadata || metadataLines.some((line) => line.startsWith("similarity index "))) {
    return undefined;
  }

  const changesContent =
    /^(?:--- |@@ |GIT binary patch)/.test(blockLines[metadataLines.length] ?? "") ||
    metadataLines.some((line) => line.startsWith("index ") || line.startsWith("Binary files "));

  return {
    path: metadata.newPath,
    previousPath: metadata.oldPath,
    renameType: changesContent ? "rename-changed" : "rename-pure",
  };
}

/** Restore what one sanitized block knows exactly onto the metadata Pierre parsed from it. */
export function applySanitizedGitFilePaths(
  metadata: FileDiffMetadata,
  filePaths: SanitizedGitPatchFilePaths | undefined,
): FileDiffMetadata {
  return filePaths
    ? {
        ...metadata,
        name: filePaths.path,
        prevName: filePaths.previousPath,
        type: filePaths.renameType ?? metadata.type,
      }
    : metadata;
}

/** Paths Git would have quoted; emitting them unquoted into a `diff --git` line would be wrong. */
const gitQuotedPathSyntax = /[\x00-\x1f\x7f"\\]/;

/**
 * Split an unquoted rename/copy header whose paths contain spaces using the exact paths from
 * the block's `rename`/`copy` metadata, for noprefix and mnemonic-prefix spellings alike.
 */
function rewriteHeaderFromRenameMetadata(rest: string, blockLines: string[]) {
  const metadata = findRenameOrCopyMetadata(gitMetadataLines(blockLines));
  if (
    !metadata ||
    gitQuotedPathSyntax.test(metadata.oldPath) ||
    gitQuotedPathSyntax.test(metadata.newPath)
  ) {
    return null;
  }

  const { oldPath, newPath } = metadata;
  // Pierre trims path whitespace, so carry exact metadata alongside the parser-safe header.
  const decodedPair = { oldPath: `a/${oldPath}`, newPath: `b/${newPath}` };
  const line = `diff --git ${decodedPair.oldPath} ${decodedPair.newPath}`;
  if (rest === `${oldPath} ${newPath}`) {
    return { line, rewriteMode: "prepend-prefix" as const, decodedPair };
  }

  for (const oldPrefix of GIT_MNEMONIC_PREFIXES) {
    for (const newPrefix of GIT_MNEMONIC_PREFIXES) {
      if (oldPrefix !== newPrefix && rest === `${oldPrefix}/${oldPath} ${newPrefix}/${newPath}`) {
        return { line, rewriteMode: "strip" as const, decodedPair };
      }
    }
  }

  if (rest === `b/${oldPath} a/${newPath}`) {
    return { line, rewriteMode: "swap" as const, decodedPair };
  }

  return null;
}

const GIT_MNEMONIC_PREFIXES = new Set(["c", "i", "o", "w", "1", "2"]);

/** Return one Git mnemonic side prefix from a path, if present. */
function splitGitMnemonicPrefix(path: string) {
  const [prefix, ...rest] = path.split("/");
  if (!prefix || rest.length === 0 || !GIT_MNEMONIC_PREFIXES.has(prefix)) {
    return null;
  }

  return { prefix, path: rest.join("/") };
}

/** Remove Git's outer quotes and decode valid C-style pathname bytes for comparisons. */
function stripGitPathQuotes(path: string) {
  const quotedPath = path.match(/^"((?:\\.|[^"\\])*)"$/)?.[1];
  return quotedPath === undefined
    ? path
    : (decodeGitQuotedPath(quotedPath) ?? decodeGitQuotedUtf8Path(quotedPath));
}

const gitMetadataPathMarkers = ["rename from ", "rename to ", "copy from ", "copy to "] as const;

/** Decode quoted UTF-8 bytes in Git rename/copy metadata while preserving unrelated syntax. */
function rewriteGitMetadataPathLine(line: string) {
  const marker = gitMetadataPathMarkers.find((candidate) => line.startsWith(candidate));
  if (!marker) {
    return line;
  }

  const value = line.slice(marker.length);
  const quotedPath = value.match(/^"((?:\\.|[^"\\])*)"$/)?.[1];
  if (quotedPath === undefined) {
    return line;
  }

  const decodedPath = decodeGitQuotedUtf8Path(quotedPath);
  return decodedPath === quotedPath ? line : `${marker}${decodedPath}`;
}

/** Return rename or copy metadata, which Git writes without mnemonic side prefixes. */
function findRenameOrCopyMetadata(blockLines: string[]) {
  for (const kind of ["rename", "copy"] as const) {
    const oldMarker = `${kind} from `;
    const newMarker = `${kind} to `;
    const oldPath = blockLines.find((line) => line.startsWith(oldMarker));
    const newPath = blockLines.find((line) => line.startsWith(newMarker));

    if (oldPath && newPath) {
      return {
        oldPath: stripGitPathQuotes(oldPath.slice(oldMarker.length)),
        newPath: stripGitPathQuotes(newPath.slice(newMarker.length)),
      };
    }
  }

  return null;
}

/** Prefer exact rename/copy metadata, then fall back to the canonical decoded header pair. */
function resolveDecodedGitFilePaths(
  decodedPair: { oldPath: string; newPath: string } | undefined,
  blockLines: string[],
): SanitizedGitPatchFilePaths | undefined {
  if (!decodedPair) {
    return undefined;
  }

  const metadata = findRenameOrCopyMetadata(blockLines);
  const previousPath = metadata?.oldPath ?? decodedPair.oldPath.replace(/^a\//, "");
  const path = metadata?.newPath ?? decodedPair.newPath.replace(/^b\//, "");

  return previousPath === path ? { path } : { path, previousPath };
}

/** Return a path with the expected Git side prefix while avoiding double-prefixing. */
function withGitPrefix(path: string, prefix: "a/" | "b/") {
  return path.startsWith(prefix) ? path : `${prefix}${path}`;
}

/** Decide whether a mnemonic-looking path pair is real mnemonic output or a noprefix rename. */
function shouldStripMnemonicPair(oldPath: string, newPath: string, blockLines: string[]) {
  const oldMnemonic = splitGitMnemonicPrefix(oldPath);
  const newMnemonic = splitGitMnemonicPrefix(newPath);

  if (!oldMnemonic || !newMnemonic || oldMnemonic.prefix === newMnemonic.prefix) {
    return null;
  }

  const metadata = findRenameOrCopyMetadata(blockLines);
  if (!metadata) {
    return true;
  }

  if (metadata.oldPath === oldPath && metadata.newPath === newPath) {
    return false;
  }

  if (metadata.oldPath === oldMnemonic.path && metadata.newPath === newMnemonic.path) {
    return true;
  }

  return true;
}

/**
 * Recognize the `b/X a/Y` pair `git diff -R` writes and return its unprefixed paths.
 *
 * With --no-prefix, a rename from a real `b/` directory into `a/` looks the same, so the paths must
 * agree with the rename/copy metadata, or with each other when the block has none.
 */
function splitReversedGitPathPair(oldPath: string, newPath: string, blockLines: string[]) {
  if (!oldPath.startsWith("b/") || !newPath.startsWith("a/")) {
    return null;
  }

  const paths = { oldPath: oldPath.slice(2), newPath: newPath.slice(2) };
  const metadata = findRenameOrCopyMetadata(blockLines);
  const isReversed = metadata
    ? metadata.oldPath === paths.oldPath && metadata.newPath === paths.newPath
    : paths.oldPath === paths.newPath;
  return isReversed ? paths : null;
}

/** Convert already-prefixed, reversed, or mnemonic-prefixed path pairs into Pierre's canonical shape. */
function canonicalizeKnownGitPathPair(oldPath: string, newPath: string, blockLines: string[]) {
  const oldMnemonic = splitGitMnemonicPrefix(oldPath);
  const newMnemonic = splitGitMnemonicPrefix(newPath);
  const isCanonical = oldPath.startsWith("a/") && newPath.startsWith("b/");

  if (isCanonical) {
    const metadata = findRenameOrCopyMetadata(blockLines);
    // With --no-prefix, real top-level a/ and b/ directories can imitate canonical side prefixes.
    // Rename/copy metadata names the actual paths and disambiguates that otherwise impossible pair.
    if (metadata?.oldPath === oldPath && metadata.newPath === newPath) {
      return null;
    }
    return { oldPath, newPath, rewriteMode: "add" as const, changed: false, isCanonical: true };
  }

  const reversed = splitReversedGitPathPair(oldPath, newPath, blockLines);
  if (reversed) {
    return {
      oldPath: `a/${reversed.oldPath}`,
      newPath: `b/${reversed.newPath}`,
      rewriteMode: "swap" as const,
      changed: true,
      isCanonical: false,
    };
  }

  if (oldMnemonic && newMnemonic && shouldStripMnemonicPair(oldPath, newPath, blockLines)) {
    return {
      oldPath: `a/${oldMnemonic.path}`,
      newPath: `b/${newMnemonic.path}`,
      rewriteMode: "strip" as const,
      changed: true,
      isCanonical: false,
    };
  }

  return null;
}

/** Convert one quoted `diff --git` path pair into Pierre's canonical side-prefix shape. */
function canonicalizeGitPathPair(oldPath: string, newPath: string, blockLines: string[]) {
  return (
    canonicalizeKnownGitPathPair(oldPath, newPath, blockLines) ?? {
      oldPath: `a/${oldPath}`,
      newPath: `b/${newPath}`,
      rewriteMode: "prepend-prefix" as const,
      changed: true,
      isCanonical: false,
    }
  );
}

/** Insert the canonical `a/` or `b/` prefix on a unified-diff header that is missing it. */
function rewriteUnifiedFileLine(
  line: string,
  marker: "--- " | "+++ ",
  prefix: "a/" | "b/",
  mode: GitHeaderRewriteMode,
) {
  const path = line.slice(marker.length);
  const quotedPath = path.match(/^"((?:\\.|[^"\\])*)"(.*)$/);
  const pathName = quotedPath?.[1] ?? path;
  const suffix = quotedPath?.[2] ?? "";

  if (pathName === "/dev/null" || pathName.startsWith("/dev/null\t")) {
    return line;
  }

  const decodedPathName = quotedPath ? decodeGitQuotedUtf8Path(pathName) : pathName;
  const normalizedPath =
    mode === "strip"
      ? (splitGitMnemonicPrefix(decodedPathName)?.path ?? decodedPathName)
      : mode === "swap"
        ? decodedPathName.replace(/^[ab]\//, "")
        : decodedPathName;

  const prefixedPath =
    mode === "add" ? withGitPrefix(normalizedPath, prefix) : `${prefix}${normalizedPath}`;
  return `${marker}${prefixedPath}${suffix}`;
}

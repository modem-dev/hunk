import { realpath } from "node:fs/promises";
import {
  DEFAULT_SOURCE_BYTES_MAX_BYTES,
  DEFAULT_SOURCE_TEXT_MAX_BYTES,
  readFileBytesWithLimit,
  readFileTextWithLimit,
  readWorktreeEntryBytesWithLimit,
  readWorktreeEntryTextWithLimit,
} from "@hunk/vcs/source";

export { DEFAULT_SOURCE_BYTES_MAX_BYTES, DEFAULT_SOURCE_TEXT_MAX_BYTES } from "@hunk/vcs/source";

/**
 * Generic full-file source fetcher primitives used by input loaders and VCS adapters.
 *
 * Each `DiffFile` may carry a `FileSourceFetcher` that knows how to read the
 * file's "old" and "new" sides without re-running the original diff. Provider-
 * specific object reads live beside their VCS adapters; this module only owns
 * provider-neutral fetcher contracts and filesystem reads.
 */

/**
 * Where one side's full source lives.
 *
 * `fs` reads a path the user named directly and follows symlinks, as the file-pair diff did.
 * `worktree` reads an entry inside a VCS checkout with blob semantics: a symlink yields its link
 * target text and is never dereferenced, so a link cannot expose a file outside the checkout.
 */
export type FileSourceSpec =
  | { kind: "none" }
  | { kind: "fs"; absolutePath: string }
  | {
      kind: "worktree";
      repoRoot: string;
      path: string;
      /**
       * `repoRoot` is already resolved and must stay so: the read yields nothing once a link
       * replaced any part of it. A checkout's root leaves this out, since it may sit under one.
       */
      fixedRoot?: boolean;
    };

export type FileSourceSide = "old" | "new";

export interface FileSourceFetcher {
  /** Stable identity for source state not already represented by the file's patch. */
  readonly cacheKey?: string;
  /**
   * Returns the file's full source text on the requested side, or `null` when
   * the side is not reachable (deleted side, missing path, provider error).
   * Built-in fetchers resolve `null` instead of rejecting, but UI callers still
   * handle custom fetcher rejection defensively.
   */
  getFullText(side: FileSourceSide): Promise<string | null>;
}

/**
 * Reads a file's exact bytes on either side, for presentations of content that is not text.
 *
 * Separate from `FileSourceFetcher` because it also serves binary files, which deliberately have
 * no text fetcher: attaching one would make every text-source consumer (context expansion,
 * highlighting) treat images as readable documents.
 */
export interface FileByteFetcher {
  /** The sides that have bytes at all; absent leaves that to the file's change kind. */
  readonly sides?: readonly FileSourceSide[];
  /**
   * Returns the side's exact bytes, or `null` when the side is unreachable or over the byte
   * ceiling. Built-in fetchers resolve `null` instead of rejecting.
   */
  getBytes(side: FileSourceSide): Promise<Uint8Array | null>;
}

/** Raised when expanded-context source would require reading an unsafe amount of text. */
export class SourceTextTooLargeError extends Error {
  constructor(readonly maxBytes: number) {
    super(`Source text exceeds ${maxBytes} bytes.`);
    this.name = "SourceTextTooLargeError";
  }
}

export interface FileSourceFetcherOptions {
  maxSourceBytes?: number;
}

interface ResolvedSpecs {
  old: FileSourceSpec;
  new: FileSourceSpec;
}

/** Return whether a spec's fixed root still leads where it did; true for a spec without one. */
async function rootStayed(spec: FileSourceSpec) {
  if (spec.kind !== "worktree" || !spec.fixedRoot) return true;
  return (await realpath(spec.repoRoot).catch(() => undefined)) === spec.repoRoot;
}

/** Read one spec between two checks of its root, or resolve null when the root moved. */
async function readUnderFixedRoot<T>(spec: FileSourceSpec, read: () => Promise<T>) {
  if (!(await rootStayed(spec))) return null;
  const result = await read();
  return (await rootStayed(spec)) ? result : null;
}

/** Read one present side as text, raising when it exceeds the expanded-context ceiling. */
async function readFsSpec(
  spec: Exclude<FileSourceSpec, { kind: "none" }>,
  maxSourceBytes: number,
): Promise<string | null> {
  const result =
    spec.kind === "worktree"
      ? await readWorktreeEntryTextWithLimit(spec.repoRoot, spec.path, maxSourceBytes)
      : await readFileTextWithLimit(spec.absolutePath, maxSourceBytes);
  if (typeof result === "object" && result !== null) {
    throw new SourceTextTooLargeError(result.maxBytes);
  }
  return result;
}

/** Read the text one filesystem-backed source spec names, or null when there is none. */
export async function readFileSourceSpec(
  spec: FileSourceSpec,
  { maxSourceBytes = DEFAULT_SOURCE_TEXT_MAX_BYTES }: FileSourceFetcherOptions = {},
): Promise<string | null> {
  if (spec.kind === "none") {
    return null;
  }

  return readUnderFixedRoot(spec, () => readFsSpec(spec, maxSourceBytes));
}

/** Build a per-file source fetcher that caches each side's resolved text. */
export function createFileSourceFetcher(
  specs: ResolvedSpecs,
  { maxSourceBytes = DEFAULT_SOURCE_TEXT_MAX_BYTES }: Readonly<FileSourceFetcherOptions> = {},
): FileSourceFetcher {
  const cache = new Map<FileSourceSide, string | null>();

  return {
    async getFullText(side) {
      if (cache.has(side)) {
        return cache.get(side) ?? null;
      }

      const text = await readFileSourceSpec(specs[side], { maxSourceBytes });
      cache.set(side, text);
      return text;
    },
  };
}

/** Read the bytes one filesystem-backed source spec names, or null when there is none or too many. */
async function readFileSourceSpecBytes(spec: FileSourceSpec, maxBytes: number) {
  if (spec.kind === "none") {
    return null;
  }

  const result = await readUnderFixedRoot(spec, () =>
    spec.kind === "worktree"
      ? readWorktreeEntryBytesWithLimit(spec.repoRoot, spec.path, maxBytes)
      : readFileBytesWithLimit(spec.absolutePath, maxBytes),
  );
  return result instanceof Uint8Array ? result : null;
}

/** Build a per-file byte fetcher over filesystem specs that caches each side's bytes. */
export function createFileByteFetcher(
  specs: ResolvedSpecs,
  { maxBytes = DEFAULT_SOURCE_BYTES_MAX_BYTES }: Readonly<{ maxBytes?: number }> = {},
): FileByteFetcher {
  const cache = new Map<FileSourceSide, Promise<Uint8Array | null>>();

  return {
    sides: (["old", "new"] as const).filter((side) => specs[side].kind !== "none"),
    getBytes(side) {
      let read = cache.get(side);
      if (!read) {
        read = readFileSourceSpecBytes(specs[side], maxBytes);
        cache.set(side, read);
      }
      return read;
    },
  };
}

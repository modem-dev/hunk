import type { FileDiffMetadata } from "@pierre/diffs";

/** Return the final segment of a user-supplied path, in either separator style, for labels. */
export function displayBasename(path: string) {
  return path.split(/[\\/]/).filter(Boolean).pop() ?? path;
}

/** Remove parser-added CR/LF suffixes from diff paths without touching meaningful spaces. */
export function normalizeDiffPath(path: string | undefined) {
  return path?.replace(/[\r\n]+$/u, "");
}

/** Sanitize parsed diff metadata path fields before the UI or loaders consume them. */
export function normalizeDiffMetadataPaths(metadata: FileDiffMetadata): FileDiffMetadata {
  const name = normalizeDiffPath(metadata.name) ?? metadata.name;
  const prevName = normalizeDiffPath(metadata.prevName);

  if (name === metadata.name && prevName === metadata.prevName) {
    return metadata;
  }

  return {
    ...metadata,
    name,
    prevName,
  };
}

/**
 * Find a file by its current path, falling back to the path it was renamed or copied from.
 *
 * The passes are separate because a copy and its source can both be in one diff: the copy's
 * previous path is then the source's current path, and the source must win.
 */
export function findFileByPath<File extends { path: string; previousPath?: string }>(
  files: readonly File[],
  filePath: string,
): File | undefined {
  return (
    files.find((file) => file.path === filePath) ??
    files.find((file) => file.previousPath === filePath)
  );
}

import type { FileDiffMetadata } from "@pierre/diffs";

/**
 * Read one `--- ` / `+++ ` path without the timestamp or revision that follows a tab.
 *
 * GNU diff puts a path with a space in quotes, which do not belong to the path.
 */
function headerPath(line: string | undefined, marker: "--- " | "+++ ") {
  if (!line?.startsWith(marker)) return undefined;
  const path = line.slice(marker.length).split("\t", 1)[0]!;
  return /^"([^"\\]*)"$/.exec(path)?.[1] ?? path;
}

/**
 * Name a file from a patch without `diff --git` lines by its path inside the project.
 *
 * `hg diff`, `diff -u a/x b/x` and hand-written patches mark the two sides with Git's `a/` and `b/`
 * too, but the parser only removes them below a `diff --git` line. It would report every file as
 * renamed from `a/x` to `b/x`. Two paths that differ in more than that prefix keep their spelling,
 * because then `a` and `b` may be real directories.
 */
export function applyPlainHeaderPaths(metadata: FileDiffMetadata, chunk: string): FileDiffMetadata {
  const [oldLine, newLine] = chunk.split("\n", 2);
  const oldPath = headerPath(oldLine, "--- ");
  const newPath = headerPath(newLine, "+++ ");
  if (oldPath === undefined || newPath === undefined) return metadata;

  if (oldPath === "/dev/null") {
    return newPath.startsWith("b/")
      ? { ...metadata, name: newPath.slice(2), prevName: undefined, type: "new" }
      : metadata;
  }

  if (newPath === "/dev/null") {
    return oldPath.startsWith("a/")
      ? { ...metadata, name: oldPath.slice(2), prevName: undefined, type: "deleted" }
      : metadata;
  }

  return oldPath.startsWith("a/") && newPath === `b/${oldPath.slice(2)}`
    ? { ...metadata, name: oldPath.slice(2), prevName: undefined, type: "change" }
    : metadata;
}

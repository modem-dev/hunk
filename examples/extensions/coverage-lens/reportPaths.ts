/**
 * Maps the many ways a report spells a source path onto one repository-relative path.
 *
 * Everything here is string work: nothing touches the filesystem, so Windows spellings resolve the
 * same way on every platform and in tests.
 */

const DRIVE_PREFIX = /^[A-Za-z]:\//;

/** Use forward slashes throughout, as Hunk's reviewed paths do. */
export function toForwardSlashes(path: string) {
  return path.replaceAll("\\", "/");
}

/** Report whether a slash-normalized path names a location from a filesystem root. */
export function isAbsolutePath(path: string) {
  return path.startsWith("/") || DRIVE_PREFIX.test(path);
}

/** Resolve `.` and `..` segments, returning `null` when the path climbs above its start. */
export function normalizeRelativePath(path: string): string | null {
  const segments: string[] = [];
  for (const segment of toForwardSlashes(path).split("/")) {
    if (segment === "" || segment === ".") continue;
    if (segment === "..") {
      if (segments.pop() === undefined) return null;
      continue;
    }
    segments.push(segment);
  }

  return segments.length > 0 ? segments.join("/") : null;
}

/** Strip one absolute root from an absolute path, ignoring case only for Windows drive paths. */
function relativeToRoot(path: string, root: string): string | null {
  const base = `${toForwardSlashes(root).replace(/\/+$/, "")}/`;
  const candidate = path.slice(0, base.length);
  const matches = DRIVE_PREFIX.test(base)
    ? candidate.toLowerCase() === base.toLowerCase()
    : candidate === base;
  return matches ? normalizeRelativePath(path.slice(base.length)) : null;
}

/** Where a report's paths can be anchored. */
export interface ReportPathRoots {
  /** Absolute spellings of the repository root, such as its given and symlink-resolved forms. */
  readonly repository: readonly string[];
  /** Repository-relative directory that relative report paths start from; empty for the root. */
  readonly relativeBase?: string;
}

/**
 * Return the repository-relative path a report entry names, or `null` when it lies elsewhere.
 *
 * An absolute path from another machine is never matched by its suffix: in a monorepo
 * `/ci/packages/a/src/index.ts` could then land on an unrelated `src/index.ts`.
 */
export function resolveReportPath(reported: string, roots: ReportPathRoots): string | null {
  const path = toForwardSlashes(reported.trim());
  if (path === "") return null;

  if (isAbsolutePath(path)) {
    for (const root of roots.repository) {
      const relative = relativeToRoot(path, root);
      if (relative !== null) return relative;
    }
    return null;
  }

  return normalizeRelativePath(roots.relativeBase ? `${roots.relativeBase}/${path}` : path);
}

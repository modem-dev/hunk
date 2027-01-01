import { readFile, realpath, stat } from "node:fs/promises";
import { existsSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { parseLcov, type LcovReport } from "./lcov";
import {
  isAbsolutePath,
  normalizeRelativePath,
  resolveReportPath,
  toForwardSlashes,
} from "./reportPaths";
import { parseSarif, type SarifReport } from "./sarif";

const MAX_LCOV_BYTES = 32 * 1024 * 1024;
const MAX_SARIF_BYTES = 16 * 1024 * 1024;
const MAX_REPORTS_PER_KIND = 8;
const BASE_SAMPLE_SIZE = 20;
const REPOSITORY_MARKERS = [".git", ".jj", ".sl", ".hg"];

const DEFAULT_LCOV = ["coverage/lcov.info", "lcov.info"];
const DEFAULT_SARIF = ["results.sarif", "reports/results.sarif"];

export interface ReportSettings {
  readonly lcov: readonly string[];
  readonly sarif: readonly string[];
  /** Report kinds the user named themselves, whose absence is worth a warning. */
  readonly explicit: ReadonlySet<"lcov" | "sarif">;
  readonly problems: readonly string[];
}

/** One parsed report and when it was written. */
export interface LoadedReport<Report> {
  readonly path: string;
  readonly writtenAtMs: number;
  readonly report: Report;
}

export interface LoadedReports {
  readonly root: string;
  readonly lcov: readonly LoadedReport<LcovReport>[];
  readonly sarif: readonly LoadedReport<SarifReport>[];
  readonly problems: readonly string[];
}

/** Validate the extension's untrusted config table. */
export function readSettings(config: Record<string, unknown>): ReportSettings {
  const explicit = new Set<"lcov" | "sarif">();
  const problems: string[] = [];

  /** Read one path-or-list setting, falling back to the defaults. */
  function paths(key: "lcov" | "sarif", defaults: readonly string[]) {
    const value = config[key];
    if (value === undefined) return defaults;

    const list = typeof value === "string" ? [value] : value;
    if (!Array.isArray(list) || !list.every((entry) => typeof entry === "string" && entry !== "")) {
      problems.push(`"${key}" must be a path or a list of paths; using the defaults`);
      return defaults;
    }

    explicit.add(key);
    if (list.length > MAX_REPORTS_PER_KIND) {
      problems.push(`"${key}" lists more than ${MAX_REPORTS_PER_KIND} files; the rest are ignored`);
    }
    return list.slice(0, MAX_REPORTS_PER_KIND) as string[];
  }

  return {
    lcov: paths("lcov", DEFAULT_LCOV),
    sarif: paths("sarif", DEFAULT_SARIF),
    explicit,
    problems,
  };
}

/** Find the checkout that contains a directory, or return the directory itself. */
export function findRepositoryRoot(cwd: string) {
  for (let directory = resolve(cwd); ; directory = dirname(directory)) {
    if (REPOSITORY_MARKERS.some((marker) => existsSync(join(directory, marker)))) return directory;
    if (dirname(directory) === directory) return resolve(cwd);
  }
}

/**
 * Resolve a path inside the repository through every symlink, or return `null`.
 *
 * A repository can set this extension's config, so neither `..` nor a symlink may lead a read out of
 * the checkout.
 */
export async function resolveInsideRepository(root: string, path: string): Promise<string | null> {
  const [realRoot, target] = await Promise.all([realpath(root), realpath(resolve(root, path))]);
  const fromRoot = relative(realRoot, target);
  if (fromRoot === ".." || fromRoot.startsWith(`..${sep}`) || isAbsolute(fromRoot)) return null;
  return target;
}

/** Report whether an error means the file does not exist. */
function isMissing(error: unknown) {
  const code = (error as { code?: unknown } | null)?.code;
  return code === "ENOENT" || code === "ENOTDIR";
}

/** List a report's directory and its ancestors inside the repository, root first. */
function ancestorDirectories(reportPath: string) {
  const parts = reportPath.split("/").slice(0, -1);
  return Array.from({ length: parts.length + 1 }, (_, length) => parts.slice(0, length).join("/"));
}

/**
 * Pick the directory an LCOV report's relative paths start from.
 *
 * Test runners write them relative to where they ran, which in a monorepo is a package rather than
 * the repository. The directory where most sampled sources really exist wins, preferring the root.
 */
function findRelativeBase(root: string, reportPath: string, text: string) {
  const sample: string[] = [];
  for (const match of text.matchAll(/^SF:(.+)$/gm)) {
    const path = toForwardSlashes(match[1]!.trim());
    if (!isAbsolutePath(path)) sample.push(path);
    if (sample.length === BASE_SAMPLE_SIZE) break;
  }

  let best = "";
  let bestCount = 0;
  for (const base of ancestorDirectories(reportPath)) {
    const count = sample.filter((path) => {
      const candidate = normalizeRelativePath(`${base}/${path}`);
      return candidate !== null && existsSync(join(root, candidate));
    }).length;
    if (count > bestCount) {
      best = base;
      bestCount = count;
    }
  }
  return best;
}

/** Fingerprint the configured reports, so a rewritten, added, or deleted one is noticed. */
export async function reportsFingerprint(root: string, settings: ReportSettings) {
  const stamps = await Promise.all(
    [...settings.lcov, ...settings.sarif].map((path) =>
      stat(resolve(root, path)).then(
        ({ mtimeMs, size }) => `${mtimeMs}:${size}`,
        () => "missing",
      ),
    ),
  );
  return stamps.join("|");
}

/** Read and parse every configured report that exists, collecting one sentence per failure. */
export async function loadReports(root: string, settings: ReportSettings): Promise<LoadedReports> {
  const problems = [...settings.problems];
  const repository = [...new Set([root, await realpath(root)])];

  /** Load one kind of report through its size limit and parser. */
  async function load<Report>(
    kind: "lcov" | "sarif",
    maxBytes: number,
    parse: (text: string, path: string) => Report,
  ) {
    const loaded: LoadedReport<Report>[] = [];
    for (const path of settings[kind]) {
      try {
        const target = await resolveInsideRepository(root, path);
        if (target === null) {
          problems.push(`${path} is outside the repository, so it was not read`);
          continue;
        }

        const info = await stat(target);
        if (!info.isFile()) throw new Error("it is not a regular file");
        if (info.size > maxBytes) {
          throw new Error(`it is larger than ${maxBytes / 1024 / 1024} MiB`);
        }

        const text = (await readFile(target, "utf8")).replace(/^\uFEFF/, "");
        const location = toForwardSlashes(relative(await realpath(root), target));
        loaded.push({ path, writtenAtMs: info.mtimeMs, report: parse(text, location) });
      } catch (error) {
        if (isMissing(error)) {
          if (settings.explicit.has(kind)) problems.push(`${path} does not exist`);
          continue;
        }
        problems.push(
          `Could not read ${path}: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }
    return loaded;
  }

  const lcov = await load("lcov", MAX_LCOV_BYTES, (text, path) => {
    const relativeBase = findRelativeBase(root, path, text);
    return parseLcov(text, (reported) => resolveReportPath(reported, { repository, relativeBase }));
  });
  const sarif = await load("sarif", MAX_SARIF_BYTES, (text) =>
    parseSarif(text, (reported) => resolveReportPath(reported, { repository })),
  );

  for (const { path, report } of lcov) {
    if (report.files.size === 0 && report.unmatchedPaths > 0) {
      problems.push(`${path} only names files outside this repository`);
    }
  }
  return { root, lcov, sarif, problems };
}

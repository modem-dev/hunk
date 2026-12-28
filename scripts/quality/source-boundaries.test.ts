import { describe, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

const REPO_ROOT = resolve(import.meta.dir, "../..");
const SRC_ROOT = join(REPO_ROOT, "packages", "hunk", "src");
const CORE_ROOT = join(SRC_ROOT, "core");
const EXTENSIONS_ROOT = join(SRC_ROOT, "extensions");
const BUNDLED_VCS_COMPOSITION_ROOT = join(EXTENSIONS_ROOT, "default", "vcs");
const GIT_PACKAGE_ROOT = join(REPO_ROOT, "packages", "hunk-git", "src");
const JJ_PACKAGE_ROOT = join(REPO_ROOT, "packages", "hunk-jj", "src");
const SAPLING_PACKAGE_ROOT = join(REPO_ROOT, "packages", "hunk-sapling", "src");
const VCS_PACKAGE_ROOT = join(REPO_ROOT, "packages", "hunk-vcs", "src");
const PROVIDER_IMPORTS = new Set([
  "hunkdiff/extension",
  "@hunk/vcs/async-process",
  "@hunk/vcs/diff-target",
  "@hunk/vcs/large-file",
  "@hunk/vcs/review-info",
  "@hunk/vcs/path",
  "@hunk/vcs/source",
]);
const PROVIDER_ROOTS = [GIT_PACKAGE_ROOT, JJ_PACKAGE_ROOT, SAPLING_PACKAGE_ROOT] as const;
const PROVIDER_HOST_IMPORTS = new Map([
  [
    repoPath(join(BUNDLED_VCS_COMPOSITION_ROOT, "index.ts")),
    ["@hunk/git", "@hunk/jj", "@hunk/sapling"],
  ],
]);
const REVIEW_MODEL_ROOT = join(CORE_ROOT, "review");
// The published extension contract, which the review model may name for the annotation shapes
// that are simultaneously internal model types and part of `hunkdiff/extension`. It cannot widen
// the seam: `extension-api-is-import-free` (.dependency-cruiser.cjs) prevents it from carrying a
// renderer or platform runtime in. Only this one file is allowed, not the tree —
// `extension-api/index.ts` is the runtime boundary.
const EXTENSION_API_TYPES_PATH = join(SRC_ROOT, "extension-api", "types.ts");
const REVIEW_PROTOCOL_PATH = join(SRC_ROOT, "session", "reviewProtocol.ts");
const REVIEW_DESCRIPTOR_PATH = join(CORE_ROOT, "reviewDescriptor.ts");
const WEB_CLIENT_ROOT = join(SRC_ROOT, "web");

// Session modules a browser bundle imports verbatim: the wire schema, the HTTP surface's
// addressing and authorization grammar, the SSE event contract, and the user-facing error
// catalog. Each may reach the shared review model and the browser-safe broker-core parsers
// and nothing else, and each is checked for a platform-free import closure — the C4 defect
// was precisely a contract declared on the server that a client then re-declared, so these
// files only pay for themselves if the client can really import them.
const BROWSER_SAFE_SESSION_MODULES: readonly string[] = [
  REVIEW_PROTOCOL_PATH,
  join(SRC_ROOT, "session", "reviewHttpProtocol.ts"),
  join(SRC_ROOT, "session", "reviewEventProtocol.ts"),
  join(SRC_ROOT, "session", "reviewErrorCatalog.ts"),
  join(SRC_ROOT, "session", "reviewSharedState.ts"),
];

// Presentation facts the browser shares with the terminal rather than restating: the
// layout vocabulary and the `auto` split threshold, the Pierre highlight options both
// renderers pass, and the text a copied hunk carries. Each is a leaf with no runtime imports (asserted below), which is the only
// reason the browser may reach outside the review model for them.
const WEB_SHARED_PRESENTATION_MODULES: readonly string[] = [
  join(SRC_ROOT, "core", "run", "commandInputs.ts"),
  join(SRC_ROOT, "core", "documents", "highlightRenderOptions.ts"),
  join(SRC_ROOT, "core", "patch", "hunk.ts"),
];

// The command vocabulary the browser shares with the terminal (audit F1-F3): the catalog of
// command identities and their semantic lowering, the published chord grammar, and the chord
// labels. Unlike the presentation leaves above these have runtime imports, so each is held to
// a closed set instead (asserted below): the review model, the extension contract's chord and
// type modules, and one another.
const WEB_SHARED_COMMAND_MODULES: readonly string[] = [
  join(SRC_ROOT, "core", "run", "commandCatalog.ts"),
  // The page's own `hunk.web.*` commands, declared where the host can resolve their bindings.
  join(SRC_ROOT, "core", "run", "webLocalCommandCatalog.ts"),
  join(SRC_ROOT, "core", "run", "keyChordLabels.ts"),
  // The help overlay's sections and wording, shared with the terminal's help dialog.
  join(SRC_ROOT, "core", "run", "helpSections.ts"),
  join(SRC_ROOT, "extension-api", "keys.ts"),
];

// The STML parser the browser renders markup notes with (audit A9), and the text sanitizer it
// runs every parsed text through. Held to a closed import set like the command modules: the
// review model and one another.
const WEB_SHARED_NOTE_MODULES: readonly string[] = [
  join(SRC_ROOT, "core", "stml", "parse.ts"),
  join(SRC_ROOT, "lib", "terminalText.ts"),
];

/** Return one repo-relative path with forward slashes for stable assertions on every platform. */
function repoPath(path: string) {
  return relative(REPO_ROOT, path).split(sep).join("/");
}

/** Return every production TypeScript source file below one directory, tolerating absent trees. */
function sourceFiles(directory: string): string[] {
  if (!existsSync(directory)) {
    return [];
  }
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) {
      return sourceFiles(path);
    }
    return /\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name) ? [path] : [];
  });
}

/**
 * Reads every module specifier one source file names: static imports and re-exports
 * (both carry `from`), dynamic `import(...)`, and side-effect-only `import "..."` — the
 * last matters most here, since a side-effect import is exactly how a renderer or
 * platform dependency could slip past a containment check unnamed.
 */
function importSpecifiers(path: string) {
  const source = readFileSync(path, "utf8");
  return [...source.matchAll(/(?:from\s*|import\s*\(?\s*)["']([^"']+)["']/g)].map(
    (match) => match[1]!,
  );
}

/**
 * Reads the specifiers one file imports *for value*.
 *
 * `import type` and `export type` statements are erased before anything is bundled, so
 * they cannot drag a platform module into a browser build and must not constrain one —
 * the shared review model addresses `DiffFile` by type without depending on the tree it
 * lives in. Everything else counts, side-effect and dynamic imports included.
 */
function valueImportSpecifiers(path: string) {
  const source = readFileSync(path, "utf8");
  const specifiers: string[] = [];
  for (const match of source.matchAll(
    /import\s*\(\s*["']([^"']+)["']|(?:^|\n)\s*import\s+["']([^"']+)["']/g,
  )) {
    specifiers.push((match[1] ?? match[2])!);
  }
  for (const match of source.matchAll(
    /(?:^|\n)\s*(import|export)\s+(type\s+)?[^;]*?\bfrom\s*["']([^"']+)["']/g,
  )) {
    if (!match[2]) {
      specifiers.push(match[3]!);
    }
  }
  return specifiers;
}

/** Resolve one relative source import sufficiently for architectural containment checks. */
function resolveImport(path: string, specifier: string) {
  if (!specifier.startsWith(".")) {
    return undefined;
  }
  const base = resolve(dirname(path), specifier);
  for (const candidate of [base, `${base}.ts`, `${base}.tsx`, join(base, "index.ts")]) {
    if (existsSync(candidate)) {
      return candidate;
    }
  }
  return base;
}

/** Return true when one resolved path sits at or below one containment root (or equals one file). */
function isWithin(root: string, target: string) {
  const offset = relative(root, target);
  return (
    offset === "" || (offset !== ".." && !offset.startsWith(`..${sep}`) && !isAbsolute(offset))
  );
}

/** Find imports from one tree that resolve beneath a forbidden tree. */
function forbiddenImports(sourceRoot: string, forbiddenRoot: string) {
  return sourceFiles(sourceRoot).flatMap((path) =>
    importSpecifiers(path).flatMap((specifier) => {
      const target = resolveImport(path, specifier);
      if (!target) {
        return [];
      }
      return isWithin(forbiddenRoot, target) ? [`${repoPath(path)} -> ${specifier}`] : [];
    }),
  );
}

/** Find relative imports from one tree that resolve outside every allowed containment target. */
function escapingImports(sourceRoot: string, allowedTargets: readonly string[]) {
  return sourceFiles(sourceRoot).flatMap((path) =>
    importSpecifiers(path).flatMap((specifier) => {
      const target = resolveImport(path, specifier);
      if (!target) {
        return [];
      }
      const allowed = allowedTargets.some((allowedTarget) => isWithin(allowedTarget, target));
      return allowed ? [] : [`${repoPath(path)} -> ${specifier}`];
    }),
  );
}

/** Find bare package or builtin imports outside one allowlist, honoring per-file exceptions. */
function unexpectedExternalImports(
  sourceRoot: string,
  allowed: ReadonlySet<string>,
  fileExceptions: ReadonlyMap<string, readonly string[]> = new Map(),
) {
  return sourceFiles(sourceRoot).flatMap((path) => {
    const exceptions = fileExceptions.get(repoPath(path)) ?? [];
    return importSpecifiers(path).flatMap((specifier) => {
      if (specifier.startsWith(".") || allowed.has(specifier) || exceptions.includes(specifier)) {
        return [];
      }
      return [`${repoPath(path)} -> ${specifier}`];
    });
  });
}

/** Find provider imports outside local modules, platform runtimes, and approved public leaves. */
function unexpectedProviderImports() {
  return [...PROVIDER_ROOTS, BUNDLED_VCS_COMPOSITION_ROOT].flatMap((providerRoot) =>
    sourceFiles(providerRoot).flatMap((path) => {
      const exceptions = PROVIDER_HOST_IMPORTS.get(repoPath(path)) ?? [];
      return (
        importSpecifiers(path)
          // The lightweight scanner can match prose ending in `from "…"`; module specifiers
          // never contain whitespace.
          .filter((specifier) => !/\s/.test(specifier))
          .filter(
            (specifier) =>
              !specifier.startsWith(".") &&
              !specifier.startsWith("node:") &&
              !specifier.startsWith("bun:") &&
              !PROVIDER_IMPORTS.has(specifier) &&
              !exceptions.includes(specifier),
          )
          .map((specifier) => `${repoPath(path)} -> ${specifier}`)
      );
    }),
  );
}

// Modules deleted because a shared review primitive replaced them (docs/browser-review-seam-
// audit.md findings). Append-only: each seam-extraction PR adds the copies it deleted, tagged
// with the finding id, and this gate keeps them deleted — a reappearing path means the
// duplication came back. Entries are repo-relative with forward slashes.
const EXTRACTED_DUPLICATE_TOMBSTONES: readonly string[] = [
  "packages/hunk/src/ui/lib/hunks.ts", // B1: replaced by core/review selection/move planning
];

// Function-level deletions the file tombstones cannot see: each entry bans one named
// symbol from the file that used to declare it, tagged with the audit finding whose
// primitive replaced it. Append-only, same contract as the file list — a matching
// declaration reappearing means the duplication came back.
const EXTRACTED_DUPLICATE_SYMBOLS: ReadonlyArray<{
  file: string;
  symbol: string;
  finding: string;
}> = [
  {
    file: "packages/hunk/src/ui/diff/diffRows.ts",
    symbol: "leadingCollapsedRanges",
    finding: "A1",
  },
  {
    file: "packages/hunk/src/ui/diff/diffRows.ts",
    symbol: "trailingCollapsedRanges",
    finding: "A1",
  },
  {
    file: "packages/hunk/src/ui/diff/diffRows.ts",
    symbol: "trailingCollapsedLines",
    finding: "A2",
  },
  { file: "packages/hunk/src/ui/diff/expandCollapsedRows.ts", symbol: "sliceLines", finding: "A4" },
  { file: "packages/hunk/src/ui/diff/expandCollapsedRows.ts", symbol: "gapKey", finding: "A1" },
  { file: "packages/hunk/src/core/liveComments.ts", symbol: "hunkLineRange", finding: "A3" },
  {
    file: "packages/hunk/src/core/liveComments.ts",
    symbol: "firstCommentTargetForHunk",
    finding: "A10",
  },
  { file: "packages/hunk/src/core/review/state.ts", symbol: "reviewLineAnchor", finding: "A3" },
  { file: "packages/hunk/src/ui/lib/files.ts", symbol: "filterReviewFiles", finding: "B5" },
  {
    file: "packages/hunk/src/ui/lib/reviewState.ts",
    symbol: "findNextAnnotatedFile",
    finding: "B2",
  },
  { file: "packages/hunk/src/ui/lib/reviewState.ts", symbol: "resolveSelectedFile", finding: "B4" },
  {
    file: "packages/hunk/src/ui/lib/agentAnnotations.ts",
    symbol: "alwaysShowReviewNote",
    finding: "B9",
  },
  {
    file: "packages/hunk/src/ui/diff/expandCollapsedRows.ts",
    symbol: "selectGapForKeyboardToggle",
    finding: "F2",
  },
  {
    file: "packages/hunk/src/ui/lib/agentAnnotations.ts",
    symbol: "annotationOverlapsHunk",
    finding: "B1",
  },
  {
    file: "packages/hunk/src/ui/lib/agentAnnotations.ts",
    symbol: "getAnnotatedHunkIndices",
    finding: "B1",
  },
  {
    file: "packages/hunk/src/ui/lib/reviewState.ts",
    symbol: "buildReviewAnnotationIndex",
    finding: "B1",
  },
  {
    file: "packages/hunk/src/extensions/cliCommandRuntime.ts",
    symbol: "validateReviewDescriptor",
    finding: "delegated-review-descriptor",
  },
  {
    file: "packages/hunk/src/extensions/cliCommandRuntime.ts",
    symbol: "validateDescriptorString",
    finding: "delegated-review-descriptor",
  },
  { file: "packages/hunk/src/ui/lib/files.ts", symbol: "formatSidebarStat", finding: "E1" },
  { file: "packages/hunk/src/ui/lib/files.ts", symbol: "sidebarFileName", finding: "E1" },
  { file: "packages/hunk/src/ui/lib/files.ts", symbol: "sidebarDirectorySegments", finding: "E1" },
  { file: "packages/hunk/src/ui/lib/files.ts", symbol: "sharedDirectoryDepth", finding: "E1" },
  { file: "packages/hunk/src/ui/lib/keymap.ts", symbol: "formatKeyChord", finding: "F3" },
  { file: "packages/hunk/src/ui/lib/keymap.ts", symbol: "formatChordBase", finding: "F3" },
  { file: "packages/hunk/src/ui/lib/keymap.ts", symbol: "NAMED_CHORD_LABELS", finding: "F3" },
  {
    file: "packages/hunk/src/ui/lib/viewportSelection.ts",
    symbol: "findNearestHunkIndexAtBodyOffset",
    finding: "B11",
  },
  { file: "packages/hunk/src/ui/lib/stml/colors.ts", symbol: "NAMED_COLORS", finding: "A9" },
  {
    file: "packages/hunk/src/ui/lib/stml/colors.ts",
    symbol: "THEME_COLOR_KEY_BY_TOKEN",
    finding: "A9",
  },
  {
    file: "packages/hunk/src/ui/lib/agentAnnotations.ts",
    symbol: "formatGithubStyleRange",
    finding: "note-labels",
  },
  {
    file: "packages/hunk/src/ui/components/panes/AgentInlineNote.tsx",
    symbol: "shortReviewNoteAge",
    finding: "note-labels",
  },
];

describe("source architecture boundaries", () => {
  test("keeps UI rendering out of core", () => {
    expect(forbiddenImports(CORE_ROOT, join(SRC_ROOT, "ui"))).toEqual([]);
  });

  test("keeps extracted duplicate modules deleted", () => {
    const resurrected = EXTRACTED_DUPLICATE_TOMBSTONES.filter((tombstone) =>
      existsSync(join(REPO_ROOT, ...tombstone.split("/"))),
    );
    expect(resurrected).toEqual([]);
  });

  test("keeps extracted duplicate symbols deleted", () => {
    const resurrected = EXTRACTED_DUPLICATE_SYMBOLS.filter(({ file, symbol }) => {
      const path = join(REPO_ROOT, ...file.split("/"));
      if (!existsSync(path)) {
        return false;
      }
      return new RegExp(`\\b(?:function|const|let)\\s+${symbol}\\b`).test(
        readFileSync(path, "utf8"),
      );
    }).map(({ file, symbol, finding }) => `${file} -> ${symbol} (${finding})`);
    expect(resurrected).toEqual([]);
  });

  test("keeps extension composition out of core", () => {
    expect(forbiddenImports(CORE_ROOT, EXTENSIONS_ROOT)).toEqual([]);
  });

  test("keeps bundled provider implementations out of core", () => {
    for (const file of ["git.ts", "gitSource.ts", "jujutsu.ts", "sapling.ts"]) {
      expect(existsSync(join(CORE_ROOT, "vcs", file))).toBe(false);
    }
  });

  test("keeps bundled providers on the public contract and explicit VCS helper leaves", () => {
    expect(forbiddenImports(BUNDLED_VCS_COMPOSITION_ROOT, CORE_ROOT)).toEqual([]);
    for (const providerRoot of PROVIDER_ROOTS) {
      expect(escapingImports(providerRoot, [providerRoot])).toEqual([]);
    }
    expect(unexpectedProviderImports()).toEqual([]);
  });

  test("keeps @hunk/vcs dependency-bottom and contained", () => {
    expect(escapingImports(VCS_PACKAGE_ROOT, [VCS_PACKAGE_ROOT])).toEqual([]);
    expect(
      sourceFiles(VCS_PACKAGE_ROOT).flatMap((path) =>
        importSpecifiers(path)
          .filter((specifier) => !specifier.startsWith(".") && !specifier.startsWith("node:"))
          .map((specifier) => `${repoPath(path)} -> ${specifier}`),
      ),
    ).toEqual([]);
  });
});

// Feedback reaches Modem only after the person confirms one submission. These checks keep the
// endpoint and token in the one module that is loaded after confirmation, so no other code path
// can learn them, let alone make an earlier request.
const FEEDBACK_SEND_PATH = join(CORE_ROOT, "feedback", "send.ts");

/** Return production files under the Hunk source tree whose text matches one pattern. */
function sourceFilesMatching(pattern: RegExp) {
  return sourceFiles(SRC_ROOT).filter((path) => pattern.test(readFileSync(path, "utf8")));
}

describe("feedback consent boundary", () => {
  test("keeps the feedback endpoint URL and token in the send module", () => {
    expect(sourceFilesMatching(/https:\/\/ingest\.modem\.dev/).map(repoPath)).toEqual([
      repoPath(FEEDBACK_SEND_PATH),
    ]);
    expect(
      sourceFilesMatching(/["'`]feedback_[0-9a-f]/)
        .filter((path) => path !== FEEDBACK_SEND_PATH)
        .map(repoPath),
    ).toEqual([]);
  });

  test("names the Modem ingest host only in the send module", () => {
    expect(sourceFilesMatching(/ingest\.modem\.dev/).map(repoPath)).toEqual([
      repoPath(FEEDBACK_SEND_PATH),
    ]);
  });

  test("loads the send module only through a dynamic import", () => {
    const staticImports = sourceFiles(SRC_ROOT).flatMap((path) => {
      const source = readFileSync(path, "utf8");
      return [
        ...source.matchAll(
          /(?:^|\n)\s*(import|export)\s+(type\s+)?[^;]*?\bfrom\s*["']([^"']+)["']/g,
        ),
      ]
        .filter((match) => !match[2] && resolveImport(path, match[3]!) === FEEDBACK_SEND_PATH)
        .map(() => repoPath(path));
    });
    expect(staticImports).toEqual([]);
  });
});

// The seam contract for sharing the review experience with a browser surface: the semantic
// review model and its wire protocol are the primitives every consumer (terminal UI, session
// runtime, browser client) builds on, so they must stay renderer-free and platform-neutral.
// Every check tolerates the gated tree not existing yet, so this suite lands ahead of the code
// it constrains and gates each rebuild phase as it arrives.
describe("shared review primitives seam", () => {
  // The review model may depend on Pierre's diff types and picomatch's POSIX build, which the
  // shared file filter compiles path globs with (pure JavaScript, no platform detection).
  // Nothing else external.
  const REVIEW_MODEL_EXTERNALS = new Set(["@pierre/diffs", "picomatch/posix.js"]);
  // Node-only primitives the prototype's model files still carry. A rebuild phase may land one
  // of these files with its listed builtin while migrating it to a platform-neutral
  // implementation (e.g. injected hashing), but a browser bundle must never import it until the
  // entry is repaid. This map may only shrink — never extend it for new code.
  // Repaid in Phase 1 PR 2: `document.ts` and `identity.ts` landed platform-neutral (identity
  // hashing is plain arithmetic), and source identity is part of `identity.ts` with no path
  // handling at all, so those three entries are gone for good.
  // Repaid in Phase 2: the last entry, `jsonStream.ts`, is gone. Serializing and hashing a
  // review resource needs a platform encoder, so that work lives in the producer tier
  // (`packages/hunk/src/app/review/`) instead, and core takes hashing as an injected `ReviewDigestFn`
  // (`core/review/validation.ts`) — it names the algorithm, validates the digest shape, and
  // compares two values without ever computing one. The map is now empty and stays that way.
  const REVIEW_MODEL_NODE_DEBT = new Map<string, readonly string[]>();
  // The browser client renders with React and Pierre only; everything else must come from the
  // shared review model, the wire protocol, or the browser-safe broker-core parsers.
  const WEB_CLIENT_EXTERNALS = new Set([
    "react",
    "react-dom/client",
    "@pierre/diffs",
    "@pierre/diffs/react",
    "@pierre/trees",
    "@pierre/trees/react",
    "@hunk/session-broker-core",
    // The shared reconnect scheduler and supersede queue (audit C5, C3). Its own entry point
    // because the package barrel also re-exports Node-only modules; the module imports
    // nothing, which the test below asserts.
    "@hunk/session-broker-core/lifecycle",
  ]);

  /** Collect every module transitively reachable from the given files via value imports. */
  function reachableSourceFiles(rootFiles: readonly string[]) {
    const visited = new Set<string>();
    const queue = [...rootFiles];
    while (queue.length > 0) {
      const path = queue.pop()!;
      if (visited.has(path) || !/\.tsx?$/.test(path) || !existsSync(path)) {
        continue;
      }
      visited.add(path);
      for (const specifier of valueImportSpecifiers(path)) {
        const target = resolveImport(path, specifier);
        if (target) {
          queue.push(target);
        }
      }
    }
    return visited;
  }

  test("keeps the review model contained in core", () => {
    expect(escapingImports(REVIEW_MODEL_ROOT, [CORE_ROOT, EXTENSION_API_TYPES_PATH])).toEqual([]);
  });

  test("keeps rendering and platform runtimes out of the review model", () => {
    expect(
      unexpectedExternalImports(REVIEW_MODEL_ROOT, REVIEW_MODEL_EXTERNALS, REVIEW_MODEL_NODE_DEBT),
    ).toEqual([]);
  });

  test("keeps delegated review descriptor validation browser-safe", () => {
    const escapedImports = importSpecifiers(REVIEW_DESCRIPTOR_PATH).flatMap((specifier) => {
      const target = resolveImport(REVIEW_DESCRIPTOR_PATH, specifier);
      return target && !isWithin(EXTENSION_API_TYPES_PATH, target)
        ? [`${repoPath(REVIEW_DESCRIPTOR_PATH)} -> ${specifier}`]
        : [];
    });
    expect(escapedImports).toEqual([]);
    const violations = [...reachableSourceFiles([REVIEW_DESCRIPTOR_PATH])].flatMap((path) =>
      valueImportSpecifiers(path)
        .filter((specifier) => specifier.startsWith("node:") || specifier.startsWith("bun:"))
        .map((specifier) => `${repoPath(path)} -> ${specifier}`),
    );
    expect(violations).toEqual([]);
  });

  test("keeps the browser-safe session modules browser-safe", () => {
    const violations = BROWSER_SAFE_SESSION_MODULES.filter(existsSync).flatMap((path) =>
      importSpecifiers(path).flatMap((specifier) => {
        if (specifier.startsWith(".")) {
          const target = resolveImport(path, specifier);
          const allowed =
            target &&
            (isWithin(REVIEW_MODEL_ROOT, target) ||
              // The review descriptor the shared state carries; checked browser-safe above.
              isWithin(REVIEW_DESCRIPTOR_PATH, target) ||
              isWithin(EXTENSION_API_TYPES_PATH, target) ||
              BROWSER_SAFE_SESSION_MODULES.some((module) => isWithin(module, target)));
          return allowed ? [] : [`${repoPath(path)} -> ${specifier}`];
        }
        // The broker-core package supplies shared limits and identifier parsing; it must stay
        // importable without Node-only side effects for the browser bundle.
        return specifier === "@hunk/session-broker-core"
          ? []
          : [`${repoPath(path)} -> ${specifier}`];
      }),
    );
    expect(violations).toEqual([]);
  });

  test("keeps the browser client on shared review primitives", () => {
    expect(unexpectedExternalImports(WEB_CLIENT_ROOT, WEB_CLIENT_EXTERNALS)).toEqual([]);
    expect(
      escapingImports(WEB_CLIENT_ROOT, [
        WEB_CLIENT_ROOT,
        REVIEW_MODEL_ROOT,
        ...BROWSER_SAFE_SESSION_MODULES,
        ...WEB_SHARED_PRESENTATION_MODULES,
        ...WEB_SHARED_COMMAND_MODULES,
        join(SRC_ROOT, "core", "stml", "parse.ts"),
        // The import-free extension contract, for the structural key event chords match.
        EXTENSION_API_TYPES_PATH,
      ]),
    ).toEqual([]);
  });

  test("keeps the browser's STML parser on a closed import set", () => {
    const violations = WEB_SHARED_NOTE_MODULES.flatMap((path) =>
      importSpecifiers(path).flatMap((specifier) => {
        const target = resolveImport(path, specifier);
        const allowed =
          target &&
          (isWithin(REVIEW_MODEL_ROOT, target) ||
            WEB_SHARED_NOTE_MODULES.some((module) => isWithin(module, target)));
        return allowed ? [] : [`${repoPath(path)} -> ${specifier}`];
      }),
    );
    expect(violations).toEqual([]);
  });

  test("keeps the browser's shared command modules on a closed import set", () => {
    const violations = WEB_SHARED_COMMAND_MODULES.flatMap((path) =>
      importSpecifiers(path).flatMap((specifier) => {
        // The published contract spells its own imports with `.js` for declaration emission.
        const target = resolveImport(path, specifier.replace(/\.js$/, ""));
        const allowed =
          target &&
          (isWithin(REVIEW_MODEL_ROOT, target) ||
            isWithin(EXTENSION_API_TYPES_PATH, target) ||
            WEB_SHARED_COMMAND_MODULES.some((module) => isWithin(module, target)));
        return allowed ? [] : [`${repoPath(path)} -> ${specifier}`];
      }),
    );
    expect(violations).toEqual([]);
  });

  // The shared presentation leaves the browser imports beside the review model stay leaves:
  // type-only imports at most, so they can never carry a renderer or platform in.
  test("keeps the browser's shared presentation modules import-free at runtime", () => {
    const valueImports = WEB_SHARED_PRESENTATION_MODULES.flatMap((path) =>
      valueImportSpecifiers(path).map((specifier) => `${repoPath(path)} -> ${specifier}`),
    );
    expect(valueImports).toEqual([]);
  });

  // Direct-import checks alone would let the browser reach a Node-only module through an
  // intermediate re-export; walk the whole relative-import closure instead. This is what makes
  // the node-debt map's "a browser bundle must never import these until repaid" clause
  // mechanical rather than aspirational.
  test("keeps the browser's broker-core lifecycle entry import-free", () => {
    const lifecycle = join(REPO_ROOT, "packages", "session-broker-core", "src", "lifecycle.ts");
    expect(importSpecifiers(lifecycle)).toEqual([]);
  });

  test("keeps the browser-reachable module closure free of platform runtimes", () => {
    const roots = [...sourceFiles(WEB_CLIENT_ROOT), ...BROWSER_SAFE_SESSION_MODULES];
    const violations = [...reachableSourceFiles(roots)].flatMap((path) =>
      valueImportSpecifiers(path)
        .filter((specifier) => specifier.startsWith("node:") || specifier.startsWith("bun:"))
        .map((specifier) => `${repoPath(path)} -> ${specifier}`),
    );
    expect(violations).toEqual([]);
  });
});

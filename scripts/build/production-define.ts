/**
 * Selects the production builds of React, its reconciler, and the scheduler in shipped bundles.
 *
 * Bun's bundler inlines `process.env.NODE_ENV` as "development" unless a build defines it, and the
 * runtime environment cannot change that afterwards. The development reconciler records a
 * `performance.measure` entry with a props diff for every re-rendered component and never clears
 * them, so a long-running `--watch` review would hold more memory after every reload.
 *
 * Production React exports `jsxDEV` as undefined; `packages/hunk/src/lib/reactJsxDevRuntime.ts`
 * keeps development-compiled callers working under these defines.
 */
export const PRODUCTION_DEFINES = {
  "process.env.NODE_ENV": JSON.stringify("production"),
} as const;

/** Returns `PRODUCTION_DEFINES` as `bun build` command-line flags. */
export function productionDefineArgs() {
  return Object.entries(PRODUCTION_DEFINES).flatMap(([name, value]) => [
    "--define",
    `${name}=${value}`,
  ]);
}

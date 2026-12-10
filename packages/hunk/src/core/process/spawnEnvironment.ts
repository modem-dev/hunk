/**
 * Makes `Bun.spawn` and `Bun.spawnSync` start children with the current `process.env`.
 *
 * Bun starts a child that names no `env` with the environment the process itself was launched
 * with. Removing a variable from `process.env` does not reach such a child, and neither does a
 * libc `unsetenv`, because Bun keeps its own copy of the launch environment. `node:child_process`
 * and Bun's shell read `process.env` and need nothing.
 *
 * Hunk removes the terminal's Program Resume token from `process.env` at startup and must keep it
 * from every process it starts: Git, `$EDITOR`, package managers, and whatever an extension
 * running in this process spawns. Call sites cannot be trusted to pass `env` one by one, so the
 * default is replaced once, at the runtime's own entry points. A caller that passes `env` keeps
 * exactly what it passed.
 *
 * This works around oven-sh/bun#40846 (proposed fix: oven-sh/bun#34972). Once every Bun that Hunk
 * builds with or runs under starts children from the live `process.env`, delete this module and
 * its test, then the call, import, or sentence at each other mention of the issue
 * (`grep -rn "oven-sh/bun#40846"`). Nothing else changes. The check is that the launched-process
 * test in `programResume.test.ts` and the editor test in
 * `test/pty/program-resume-integration.test.ts` still pass without it.
 */

type SpawnFunction = (...args: unknown[]) => unknown;

/** The part of the `Bun` global this module replaces, so tests can pass a stand-in. */
export interface SpawnRuntime {
  spawn: unknown;
  spawnSync: unknown;
}

/** Return spawn options that name the current environment unless the caller named one. */
function withProcessEnv(options: unknown, env: NodeJS.ProcessEnv) {
  const named = typeof options === "object" && options !== null ? options : {};

  return { ...named, env: (named as { env?: unknown }).env ?? env };
}

/** Wrap one spawn entry point; both accept `(cmd, options?)` and `({ cmd, ...options })`. */
function spawnWithProcessEnv(
  runtime: SpawnRuntime,
  original: SpawnFunction,
  env: NodeJS.ProcessEnv,
): SpawnFunction {
  return (first, second) =>
    Array.isArray(first)
      ? original.call(runtime, first, withProcessEnv(second, env))
      : original.call(runtime, withProcessEnv(first, env));
}

/**
 * Replace the default child environment of `Bun.spawn` and `Bun.spawnSync` with `env`, read when
 * each child starts. Returns a function that restores the runtime's own entry points.
 */
export function startBunChildrenFromProcessEnv(
  runtime: SpawnRuntime = Bun,
  env: NodeJS.ProcessEnv = process.env,
): () => void {
  const originalSpawn = runtime.spawn as SpawnFunction;
  const originalSpawnSync = runtime.spawnSync as SpawnFunction;

  runtime.spawn = spawnWithProcessEnv(runtime, originalSpawn, env);
  runtime.spawnSync = spawnWithProcessEnv(runtime, originalSpawnSync, env);

  return () => {
    runtime.spawn = originalSpawn;
    runtime.spawnSync = originalSpawnSync;
  };
}

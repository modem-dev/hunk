/**
 * Selects embedded JavaScriptCore bytecode for compiled executables so a launch skips parsing.
 *
 * The compiled bundle carries every Shiki grammar and theme, and parsing it took most of the time
 * before `main()` ran on every command, including `--version` and the pager. `--bytecode` alone
 * switches the bundle to CommonJS, which rejects the entrypoint's top-level `await`, so the format
 * stays ESM; Bun supports ESM bytecode only together with `--compile`.
 *
 * Depth 0 caches each module's top-level code and leaves nested functions to parse on first call.
 * That costs about 1% of binary size where caching every function costs about 12%. Headless
 * commands keep most of the gain because they run little beyond module top level; a review launch
 * keeps less of it.
 *
 * The cache is keyed to the JavaScriptCore build of the embedded runtime. A runtime from another
 * Bun version ignores it and parses the embedded source instead, which starts slower but behaves
 * the same.
 */
const COMPILE_BYTECODE_ARGS = ["--bytecode", "--format=esm", "--bytecode-depth=0"] as const;

/** Returns the `bun build --compile` flags that embed bytecode for an ESM bundle. */
export function compileBytecodeArgs() {
  return [...COMPILE_BYTECODE_ARGS];
}

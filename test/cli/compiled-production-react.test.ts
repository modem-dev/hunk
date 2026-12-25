import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { compileBytecodeArgs } from "../../scripts/build/compile-bytecode";
import { productionDefineArgs } from "../../scripts/build/production-define";
import { removeTestDirectory } from "../helpers/filesystem";

const root = mkdtempSync(join(tmpdir(), "hunk-compiled-production-react-"));
const executable = join(root, process.platform === "win32" ? "fixture.exe" : "fixture");

/** Run the compiled fixture in one mode and return the report it printed. */
function runCompiledFixture(mode: "rerender" | "throw") {
  const proc = Bun.spawnSync([executable, mode], { stdout: "pipe", stderr: "pipe" });
  expect(proc.exitCode).toBe(0);
  return JSON.parse(proc.stdout.toString()) as { painted: boolean; performanceMeasures: number };
}

// Linux and macOS cover terminal rendering; the Windows suite leaves OpenTUI rendering to them.
const renderingTest = process.platform === "win32" ? test.skip : test;

beforeAll(() => {
  if (process.platform === "win32") return;
  const build = Bun.spawnSync(
    [
      process.execPath,
      "build",
      "--compile",
      "--no-compile-autoload-bunfig",
      ...compileBytecodeArgs(),
      ...productionDefineArgs(),
      join(import.meta.dir, "fixtures", "compiled-production-react.tsx"),
      "--outfile",
      executable,
    ],
    { stdout: "pipe", stderr: "pipe" },
  );
  if (build.exitCode !== 0) throw new Error(build.stderr.toString());
}, 30_000);

// Windows can hold the compiled executable open briefly after its last run exits.
afterAll(() => removeTestDirectory(root));

renderingTest(
  "a release bundle re-renders without leaving React performance entries behind",
  () => {
    // Development React records one `performance.measure` per re-rendered component and never
    // clears them, which grew a watched review on every reload.
    expect(runCompiledFixture("rerender")).toEqual({ painted: true, performanceMeasures: 0 });
  },
);

renderingTest("a release bundle still paints an uncaught render error", () => {
  // OpenTUI's root error boundary calls `jsxDEV`, which production React leaves undefined.
  expect(runCompiledFixture("throw").painted).toBe(true);
});

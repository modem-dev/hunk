import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const script = resolve(import.meta.dir, "../../benchmarks/cjk-competitors.ts");
const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** Run the comparison with only Git and the given stand-in scripts on PATH. */
function compareTestTools(tools: string[], standIns: Record<string, string> = {}) {
  const dir = mkdtempSync(join(tmpdir(), "hunk-cjk-tools-"));
  dirs.push(dir);
  for (const [name, body] of Object.entries({
    git: `exec '${Bun.which("git")}' "$@"`,
    ...standIns,
  })) {
    writeFileSync(join(dir, name), `#!/bin/sh\n${body}\n`);
    chmodSync(join(dir, name), 0o755);
  }

  const result = Bun.spawnSync(
    [
      process.execPath,
      script,
      "--samples",
      "1",
      "--out",
      dir,
      ...tools.flatMap((t) => ["--tool", t]),
    ],
    { env: { ...process.env, PATH: dir }, stdout: "pipe", stderr: "pipe" },
  );
  return {
    dir,
    exitCode: result.exitCode,
    stdout: result.stdout.toString(),
    report: JSON.parse(readFileSync(join(dir, "report.json"), "utf8")),
  };
}

describe.skipIf(process.platform === "win32")("CJK competitor runner", () => {
  test("a missing tool is skipped by name while Git still runs", () => {
    const { dir, exitCode, stdout, report } = compareTestTools(["git", "delta"]);

    expect(exitCode).toBe(0);
    expect(stdout).toContain("delta (filter): skipped delta is not on PATH");
    expect(report.tools).toMatchObject([
      { name: "git", status: "ran", failures: [], version: expect.stringContaining("git version") },
      { name: "delta", status: "skipped", metrics: {} },
    ]);
    expect(report.tools[0].metrics.process_to_eof_ms.samples).toHaveLength(1);
    expect(existsSync(join(dir, "git.ansi"))).toBe(true);
    expect(existsSync(join(dir, "delta.ansi"))).toBe(false);
  });

  test("a tool that colors inside a cluster is reported with its saved output", () => {
    const { dir, exitCode, report } = compareTestTools(["delta"], {
      delta: `[ "$1" = --version ] && echo "delta 0.0.0-test" && exit
/usr/bin/env -i /bin/sed "s/\u{1F44D}\u{1F3FD}/\u{1F44D}$(printf '\\033[1m')\u{1F3FD}/"`,
    });

    expect(exitCode).toBe(0);
    expect(report.tools[0]).toMatchObject({ status: "ran", version: "delta 0.0.0-test" });
    expect(report.tools[0].failures).toMatchObject([{ kind: "cluster", severity: "failure" }]);
    expect(readFileSync(join(dir, "delta.ansi"), "utf8")).toContain("\u{1F44D}\x1b[1m");
  });
});

import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { join } from "node:path";
import {
  PROGRAM_RESUME_TOKEN_ENV,
  ProgramResumeReporter,
  formatProgramResume,
  formatProgramResumeClear,
  takeProgramResumeToken,
} from "./programResume";

// The token and expected hashes below are the published test vectors of the protocol spec
// (https://www.superlogical.com/rex/docs/build/program-resume#valid-reports).
const SPEC_SENDER = { token: "dummy-token-replace-me", pid: 74877, time: 1795543200 };

/** Split one report into the body before the hash, the hash, and the decoded keys. */
function parseTestReport(sequence: string) {
  const match = /^\x1b\]7577;(.*):mac=([0-9a-f]{64})\x1b\\$/.exec(sequence);
  if (!match) {
    throw new Error(`Not an OSC 7577 report: ${JSON.stringify(sequence)}`);
  }

  const [, body, mac] = match as unknown as [string, string, string];
  const pairs = Object.fromEntries(
    body.split(":").map((pair) => {
      const separator = pair.indexOf("=");
      return [pair.slice(0, separator), pair.slice(separator + 1)];
    }),
  );
  const decode = (value: string) => Buffer.from(value, "base64").toString("utf8");

  return {
    body,
    mac,
    pairs,
    argv: pairs.argv?.split(",").map(decode),
    cwd: pairs.cwd === undefined ? undefined : decode(pairs.cwd),
  };
}

describe("program resume report format", () => {
  test("matches the spec's report for a command", () => {
    expect(
      formatProgramResume(
        { argv: ["nvim", "-S", "/home/user/.local/state/nvim/sessions/8f2c1d.vim"] },
        SPEC_SENDER,
      ),
    ).toBe(
      "\x1b]7577;pid=74877:time=1795543200:argv=bnZpbQ==,LVM=,L2hvbWUvdXNlci8ubG9jYWwvc3RhdGUvbnZpbS9zZXNzaW9ucy84ZjJjMWQudmlt:mac=9dbb99bfb856749a87563839d7ce9062818d78cf25909db93f309e0cd3b1909b\x1b\\",
    );
  });

  test("matches the spec's report for a command with a working directory", () => {
    expect(
      formatProgramResume({ argv: ["lazygit"], cwd: "/home/user/src/project" }, SPEC_SENDER),
    ).toBe(
      "\x1b]7577;pid=74877:time=1795543200:argv=bGF6eWdpdA==:cwd=L2hvbWUvdXNlci9zcmMvcHJvamVjdA==:mac=35cb909805c380336efd3689a125acc774a9dec8422a1d21492ebec06ca758e1\x1b\\",
    );
  });

  test("matches the spec's clear report", () => {
    expect(formatProgramResumeClear(SPEC_SENDER)).toBe(
      "\x1b]7577;pid=74877:time=1795543200:clear=1:mac=c30603369f98fef581a4098be889175b0c74f0641e49f8b25f4326cb38f97c93\x1b\\",
    );
  });

  test("hashes the body, one colon, and the token, and never sends the token", () => {
    const sender = { token: "A_token-with_22_chars0", pid: 4242, time: 1800000000 };
    const sequence = formatProgramResume(
      { argv: ["hunk", "resume", "0b6f1c1e-52e4-4c7b-9d0a-6a4f5d3c2b1a"], cwd: "/repo" },
      sender,
    );
    const report = parseTestReport(sequence ?? "");

    expect(report.mac).toBe(
      createHash("sha256").update(`${report.body}:${sender.token}`).digest("hex"),
    );
    expect(sequence).not.toContain(sender.token);
    expect(report.pairs.pid).toBe("4242");
    expect(report.pairs.time).toBe("1800000000");
    expect(report.argv).toEqual(["hunk", "resume", "0b6f1c1e-52e4-4c7b-9d0a-6a4f5d3c2b1a"]);
    expect(report.cwd).toBe("/repo");
  });

  test("keeps every argument one element, whatever shell syntax or Unicode it holds", () => {
    const argv = ["hunk", "", "$(reboot)", "a; b", "naïve — ✓", "a,b:c;d"];
    const report = parseTestReport(formatProgramResume({ argv }, SPEC_SENDER) ?? "");

    expect(report.argv).toEqual(argv);
    // The value alphabet excludes the separators, so nothing in an argument needs escaping.
    expect(report.pairs.argv).toMatch(/^[A-Za-z0-9+/=,]*$/);
  });

  test("refuses a command the protocol cannot carry", () => {
    const unreportable = [
      { argv: [] },
      { argv: [""] },
      { argv: ["./hunk"] },
      { argv: ["bin/hunk"] },
      { argv: ["-hunk"] },
      { argv: ["hunk", "line\nbreak"] },
      { argv: ["hunk", "escape\x1b[0m"] },
      { argv: ["hunk", "c1\u0085control"] },
      { argv: ["hunk", "lone\ud800surrogate"] },
      { argv: ["hunk"], cwd: "relative/dir" },
      { argv: ["hunk"], cwd: "/with\ttab" },
      { argv: ["hunk", ...Array.from({ length: 64 }, () => "x")] },
      { argv: ["hunk", "x".repeat(2048)] },
    ];

    for (const command of unreportable) {
      expect(formatProgramResume(command, SPEC_SENDER)).toBeUndefined();
    }
  });

  test("accepts an absolute program path and a report at the size limit", () => {
    expect(formatProgramResume({ argv: ["/usr/local/bin/hunk"] }, SPEC_SENDER)).toBeDefined();

    const sequence = formatProgramResume(
      { argv: ["hunk", ...Array.from({ length: 63 }, () => "x")] },
      SPEC_SENDER,
    );
    expect(sequence).toBeDefined();
    expect(Buffer.byteLength(sequence ?? "", "utf8")).toBeLessThanOrEqual(2048);
  });
});

describe("program resume token", () => {
  test("removes the token from the environment and returns it", () => {
    const env: NodeJS.ProcessEnv = { [PROGRAM_RESUME_TOKEN_ENV]: "token-value", KEEP: "1" };

    expect(takeProgramResumeToken(env)).toBe("token-value");
    expect(PROGRAM_RESUME_TOKEN_ENV in env).toBe(false);
    expect(env.KEEP).toBe("1");
  });

  test("treats a missing or empty token as no support, and still removes an empty one", () => {
    expect(takeProgramResumeToken({})).toBeUndefined();

    const env: NodeJS.ProcessEnv = { [PROGRAM_RESUME_TOKEN_ENV]: "" };
    expect(takeProgramResumeToken(env)).toBeUndefined();
    expect(PROGRAM_RESUME_TOKEN_ENV in env).toBe(false);
  });
});

describe("program resume token and child processes", () => {
  test("no child of a process launched with the token inherits it", () => {
    // The token has to be in the environment the process is launched with, because that is what
    // a runtime may hand its children. So this runs the entrypoint's startup steps in a process
    // started with the token, and asks a child from each way Hunk starts one.
    const probe = [
      process.execPath,
      "-e",
      `process.stdout.write(process.env.${PROGRAM_RESUME_TOKEN_ENV} ?? "absent")`,
    ];
    const script = `
      import { spawnSync } from "node:child_process";
      import { takeProgramResumeToken } from ${JSON.stringify(join(import.meta.dir, "programResume.ts"))};
      import { startBunChildrenFromProcessEnv } from ${JSON.stringify(join(import.meta.dir, "spawnEnvironment.ts"))}; // oven-sh/bun#40846

      const token = takeProgramResumeToken();
      if (token) startBunChildrenFromProcessEnv(); // oven-sh/bun#40846

      const probe = ${JSON.stringify(probe)};
      const asyncChild = Bun.spawn(probe, { stdout: "pipe", stderr: "ignore" });
      process.stdout.write(JSON.stringify({
        token,
        ownEnv: process.env.${PROGRAM_RESUME_TOKEN_ENV} ?? "absent",
        bunSpawnSync: Bun.spawnSync(probe, { stderr: "ignore" }).stdout.toString(),
        bunSpawnSyncNoEnv: Bun.spawnSync(probe, { env: undefined, stderr: "ignore" }).stdout.toString(),
        bunSpawnSyncDerivedEnv: Bun.spawnSync(probe, {
          env: { ...process.env, GIT_OPTIONAL_LOCKS: "0" },
          stderr: "ignore",
        }).stdout.toString(),
        bunSpawn: await new Response(asyncChild.stdout).text(),
        nodeSpawnSync: spawnSync(probe[0], probe.slice(1)).stdout.toString(),
      }));
    `;

    const launched = Bun.spawnSync([process.execPath, "-e", script], {
      env: { ...process.env, [PROGRAM_RESUME_TOKEN_ENV]: "token-that-must-not-leak" },
      stderr: "pipe",
    });

    expect(launched.stderr.toString()).toBe("");
    expect(JSON.parse(launched.stdout.toString())).toEqual({
      token: "token-that-must-not-leak",
      ownEnv: "absent",
      bunSpawnSync: "absent",
      bunSpawnSyncNoEnv: "absent",
      bunSpawnSyncDerivedEnv: "absent",
      bunSpawn: "absent",
      nodeSpawnSync: "absent",
    });
  });
});

describe("ProgramResumeReporter", () => {
  /** Create a reporter with a fixed pid and a clock the test advances. */
  function createTestReporter() {
    const written: string[] = [];
    let nowMs = 1_800_000_000_000;
    const reporter = new ProgramResumeReporter(
      "reporter-token-0123456789",
      (s) => written.push(s),
      {
        pid: 777,
        now: () => nowMs,
      },
    );

    return {
      reporter,
      written,
      advance: (ms: number) => {
        nowMs += ms;
      },
    };
  }

  const command = {
    argv: ["hunk", "resume", "0b6f1c1e-52e4-4c7b-9d0a-6a4f5d3c2b1a"],
    cwd: "/repo",
  };

  test("reports a command once and stays quiet while it is unchanged", () => {
    const { reporter, written } = createTestReporter();

    reporter.report(command);
    reporter.report({ ...command, argv: [...command.argv] });

    expect(written).toHaveLength(1);
    const report = parseTestReport(written[0] ?? "");
    expect(report.pairs.pid).toBe("777");
    expect(report.pairs.time).toBe("1800000000");
    expect(report.argv).toEqual(command.argv);
    expect(report.cwd).toBe("/repo");
  });

  test("reports again when the command changes", () => {
    const { reporter, written } = createTestReporter();

    reporter.report(command);
    reporter.report({ ...command, cwd: "/elsewhere" });

    expect(written).toHaveLength(2);
    expect(parseTestReport(written[1] ?? "").cwd).toBe("/elsewhere");
  });

  test("repeats the unchanged command with a fresh time after the terminal is regained", () => {
    const { reporter, written, advance } = createTestReporter();

    reporter.report(command);
    advance(90_000);
    reporter.reportAgain();

    expect(written).toHaveLength(2);
    const again = parseTestReport(written[1] ?? "");
    expect(again.argv).toEqual(command.argv);
    // A terminal ignores a replayed report, so the repeat is built anew with the current time.
    expect(again.pairs.time).toBe("1800000090");
    expect(again.mac).not.toBe(parseTestReport(written[0] ?? "").mac);
  });

  test("has nothing to repeat before a command was reported", () => {
    const { reporter, written } = createTestReporter();

    reporter.reportAgain();

    expect(written).toEqual([]);
  });

  test("clears the record once when the user quits", () => {
    const { reporter, written } = createTestReporter();

    reporter.report(command);
    reporter.clear();
    reporter.clear();
    reporter.reportAgain();

    expect(written).toHaveLength(2);
    expect(parseTestReport(written[1] ?? "").pairs.clear).toBe("1");
    expect(parseTestReport(written[1] ?? "").argv).toBeUndefined();
  });

  test("does not clear a record the terminal never held", () => {
    const { reporter, written } = createTestReporter();

    reporter.clear();

    expect(written).toEqual([]);
  });

  test("clears instead of leaving an older command when the new one cannot be carried", () => {
    const { reporter, written } = createTestReporter();

    reporter.report(command);
    reporter.report({ argv: ["hunk", "resume", "bad\nid"] });

    expect(written).toHaveLength(2);
    expect(parseTestReport(written[1] ?? "").pairs.clear).toBe("1");
  });

  test("sends later reports through a replaced writer", () => {
    const { reporter, written } = createTestReporter();
    const rendererWrites: string[] = [];

    reporter.report(command);
    reporter.setWriter((sequence) => rendererWrites.push(sequence));
    reporter.reportAgain();

    expect(written).toHaveLength(1);
    expect(rendererWrites).toHaveLength(1);
  });
});

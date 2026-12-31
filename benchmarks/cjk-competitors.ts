// Run diff tools over the CJK corpus in test/cjk-conformance and keep what they printed: raw
// output, tool version, exact command, findings, and timings. Tools that are not on PATH are
// reported as skipped; nothing is downloaded. Filters and full-screen TUIs are separate classes,
// because time to EOF and time to a stable frame are not comparable.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import { join, resolve } from "node:path";
import { performance } from "node:perf_hooks";
import { createCorpusTestPatch, createCorpusTestRepo } from "../test/cjk-conformance/corpus";
import {
  checkPrintedCorpus,
  drawOutput,
  interruptedClusters,
  type CorpusFinding,
} from "../test/cjk-conformance/grid";
import { createPtyHarness } from "../test/pty/harness";
import { percentile } from "./lib/benchmark-result";

const repoRoot = resolve(import.meta.dir, "..");
// Wide enough that no tool has a reason to wrap or truncate a corpus line.
const FILTER_COLUMNS = 2000;
const BULK_FILES = 40;
const TUI_KEYS = 10;
const STABLE_MS = 300;
const TUI_TIMEOUT_MS = 20_000;

interface Fixture {
  dir: string;
  patch: string;
}

interface Tool {
  name: string;
  kind: "filter" | "tui";
  /** Names to look up on PATH, or an absolute path. */
  binaries: string[];
  versionArgs: string[];
  /** Arguments after the binary; tools with `readsPatch` also get the fixture patch on stdin. */
  args: string[];
  readsPatch?: boolean;
  env?: (binary: string) => Record<string, string>;
}

interface ToolReport {
  name: string;
  kind: Tool["kind"];
  status: "ran" | "skipped" | "failed";
  reason?: string;
  version?: string;
  command?: string[];
  env?: Record<string, string>;
  /**
   * What the findings cover. A TUI lays out panes this script does not understand, so only its raw
   * output is checked; compare its saved screen by eye.
   */
  checked: CorpusFinding["kind"][];
  failures: CorpusFinding[];
  differences: CorpusFinding[];
  metrics: Record<string, { samples: number[]; median: number; p95: number }>;
}

interface RunContext {
  corpus: Fixture;
  bulk: Fixture;
  samples: number;
  outDir: string;
}

const hunkExecutable = process.env.HUNK_BENCHMARK_EXECUTABLE;
const hunkLauncher = hunkExecutable
  ? []
  : ["run", join(repoRoot, "packages/hunk/src/main.tsx"), "--"];
// The options match the fixture patch, so tools that call Git show the same changes as those that
// read the patch.
const GIT_DIFF = ["-c", "core.quotePath=false", "diff", "--color=always", "--find-copies-harder"];

/** Tools under test. Git is the baseline: a failure there is a bug in the corpus or the checks. */
const TOOLS: Tool[] = [
  {
    name: "git",
    kind: "filter",
    binaries: ["git"],
    versionArgs: ["--version"],
    args: [...GIT_DIFF, "--no-ext-diff", "HEAD~1", "HEAD"],
  },
  {
    name: "delta",
    kind: "filter",
    binaries: ["delta"],
    versionArgs: ["--version"],
    args: ["--no-gitconfig", "--paging=never", `--width=${FILTER_COLUMNS}`, "--max-line-length=0"],
    readsPatch: true,
  },
  {
    // Git calls difftastic once per file, so its timings include Git and one start per file.
    name: "difftastic",
    kind: "filter",
    binaries: ["difft", "difftastic"],
    versionArgs: ["--version"],
    args: [...GIT_DIFF, "--ext-diff", "HEAD~1", "HEAD"],
    env: (binary) => ({
      GIT_EXTERNAL_DIFF: binary,
      DFT_COLOR: "always",
      DFT_DISPLAY: "inline",
      DFT_WIDTH: String(FILTER_COLUMNS),
    }),
  },
  {
    name: "hunk",
    kind: "tui",
    binaries: [hunkExecutable ? resolve(hunkExecutable) : process.execPath],
    versionArgs: [...hunkLauncher, "--version"],
    args: [...hunkLauncher, "diff", "HEAD~1", "HEAD"],
  },
  {
    name: "lumen",
    kind: "tui",
    binaries: ["lumen"],
    versionArgs: ["--version"],
    args: ["diff", "HEAD~1..HEAD"],
  },
  {
    name: "diffnav",
    kind: "tui",
    binaries: ["diffnav"],
    versionArgs: ["--version"],
    args: [],
    readsPatch: true,
  },
];

const summarize = (samples: number[]) => ({
  samples,
  median: percentile(samples, 50),
  p95: percentile(samples, 95),
});

/** Quote one argument for the shell that redirects a patch into a TUI. */
function shellQuote(value: string) {
  return `'${value.replaceAll("'", `'\\''`)}'`;
}

/** Create a corpus repository and the patch that stdin-driven tools read. */
function createFixture(bulkFiles: number): Fixture {
  const dir = mkdtempSync(join(os.tmpdir(), "hunk-cjk-competitors-"));
  createCorpusTestRepo(dir, { bulkFiles });
  const patch = join(dir, "corpus.patch");
  writeFileSync(patch, createCorpusTestPatch(dir, { quotePath: false }));
  return { dir, patch };
}

/** Run a filter to EOF and return its output with elapsed time and peak memory. */
function runFilter(command: string[], tool: Tool, env: Record<string, string>, fixture: Fixture) {
  const start = performance.now();
  const result = Bun.spawnSync(command, {
    cwd: fixture.dir,
    env: { ...process.env, TERM: "xterm-256color", COLORTERM: "truecolor", ...env },
    stdin: tool.readsPatch ? Bun.file(fixture.patch) : "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });
  const elapsedMs = performance.now() - start;
  if (result.exitCode !== 0) {
    throw new Error(result.stderr.toString().trim() || `exit code ${result.exitCode}`);
  }
  return {
    output: result.stdout.toString(),
    elapsedMs,
    maxRssBytes: result.resourceUsage.maxRSS,
  };
}

/** Launch a TUI, wait until its first screen holds still, then time answers to the Down key. */
async function runTui(command: string[], tool: Tool, fixture: Fixture) {
  const harness = createPtyHarness();
  const redirect = tool.readsPatch ? ` < ${shellQuote(fixture.patch)}` : "";
  const start = performance.now();
  let lastOutputAt = 0;
  const session = await harness.launchShellCommand({
    command: `exec ${command.map(shellQuote).join(" ")}${redirect}`,
    cwd: fixture.dir,
    cols: 140,
    rows: 40,
    // Answer the startup queries every real terminal answers, so no tool waits for a timeout.
    testTerminalResponder: (data, terminal) => {
      lastOutputAt = performance.now();
      if (data.includes("\x1b]11;?")) terminal.writeRaw("\x1b]11;rgb:1e1e/1e1e/1e1e\x1b\\");
      if (data.includes("\x1b[6n")) terminal.writeRaw("\x1b[1;1R");
    },
  });

  /** Wait for output after `since` that is followed by silence, and return when it ended. */
  const settle = async (since: number, silenceMs: number, timeoutMs: number) => {
    while (performance.now() - since < timeoutMs) {
      if (lastOutputAt > since && performance.now() - lastOutputAt >= silenceMs) {
        return lastOutputAt - since;
      }
      if (session.isDead) throw new Error("exited before drawing a stable screen");
      await Bun.sleep(5);
    }
    return undefined;
  };

  try {
    const firstStableFrameMs = await settle(start, STABLE_MS, TUI_TIMEOUT_MS);
    const screen = await session.text({ immediate: true });
    if (firstStableFrameMs === undefined || !screen.includes("[ascii]")) {
      throw new Error(`no stable corpus screen; last screen:\n${screen.trimEnd()}`);
    }

    const keyMs: number[] = [];
    for (let index = 0; index < TUI_KEYS; index += 1) {
      const sentAt = performance.now();
      session.sendKey("down");
      const answerMs = await settle(sentAt, 50, 1_000);
      if (answerMs !== undefined) keyMs.push(answerMs);
    }
    return { output: session.getRawOutput(), screen, firstStableFrameMs, keyMs };
  } finally {
    session.close();
    harness.cleanup();
  }
}

/** Run one tool, write its raw output to `outDir`, and report findings and timings. */
async function reportTool(
  tool: Tool,
  { corpus, bulk, samples, outDir }: RunContext,
): Promise<ToolReport> {
  const report: ToolReport = {
    name: tool.name,
    kind: tool.kind,
    status: "skipped",
    checked: tool.kind === "filter" ? ["text", "column", "cluster"] : ["cluster"],
    failures: [],
    differences: [],
    metrics: {},
  };
  const binary = tool.binaries.map((name) => Bun.which(name)).find((path) => path !== null);
  if (!binary) {
    return { ...report, reason: `${tool.binaries.join(" or ")} is not on PATH` };
  }

  const env = tool.env?.(binary) ?? {};
  // Difftastic runs behind Git; every other tool is its own command.
  const command = [env.GIT_EXTERNAL_DIFF ? "git" : binary, ...tool.args];
  const version = Bun.spawnSync([binary, ...tool.versionArgs], { stderr: "pipe" });
  Object.assign(report, {
    version: (version.stdout.toString() || version.stderr.toString()).trim(),
    command,
    env,
  });

  try {
    let output: string;
    const findings: CorpusFinding[] = [];
    if (tool.kind === "filter") {
      ({ output } = runFilter(command, tool, env, corpus));
      writeFileSync(join(outDir, `${tool.name}.ansi`), output);
      findings.push(...checkPrintedCorpus(drawOutput(output, FILTER_COLUMNS)));

      const inputBytes = Bun.file(bulk.patch).size;
      const runs = Array.from({ length: samples }, () => runFilter(command, tool, env, bulk));
      report.metrics = {
        process_to_eof_ms: summarize(runs.map(({ elapsedMs }) => elapsedMs)),
        patch_mib_per_s: summarize(
          runs.map(({ elapsedMs }) => inputBytes / 1024 / 1024 / (elapsedMs / 1000)),
        ),
        max_rss_mib: summarize(runs.map(({ maxRssBytes }) => maxRssBytes / 1024 / 1024)),
      };
    } else {
      const runs: Awaited<ReturnType<typeof runTui>>[] = [];
      for (let index = 0; index < samples; index += 1) {
        runs.push(await runTui(command, tool, corpus));
      }
      output = runs[0]!.output;
      writeFileSync(join(outDir, `${tool.name}.ansi`), output);
      writeFileSync(join(outDir, `${tool.name}.screen.txt`), runs[0]!.screen);
      report.metrics = {
        first_stable_frame_ms: summarize(runs.map((run) => run.firstStableFrameMs)),
        down_key_ms: summarize(runs.flatMap((run) => run.keyMs)),
      };
    }

    findings.push(...interruptedClusters(output));
    report.failures = findings.filter(({ severity }) => severity === "failure");
    report.differences = findings.filter(({ severity }) => severity === "difference");
    report.status = "ran";
  } catch (error) {
    report.status = "failed";
    report.reason = error instanceof Error ? error.message : String(error);
  }
  return report;
}

/** Read `--samples <n>`, `--out <directory>`, and repeated `--tool <name>` options. */
function parseArgs(args: string[]) {
  const options = {
    samples: 3,
    outDir: join(repoRoot, "benchmarks/results/cjk"),
    tools: [] as string[],
  };
  for (let index = 0; index < args.length; index += 2) {
    const value = args[index + 1];
    if (!value) throw new Error(`Missing value for ${args[index]}`);
    if (args[index] === "--samples") options.samples = Number(value);
    else if (args[index] === "--out") options.outDir = resolve(value);
    else if (args[index] === "--tool") options.tools.push(value);
    else throw new Error(`Unknown argument: ${args[index]}`);
  }

  if (!Number.isInteger(options.samples) || options.samples < 1) {
    throw new Error("--samples must be a positive integer");
  }
  const unknown = options.tools.find((name) => !TOOLS.some((tool) => tool.name === name));
  if (unknown) throw new Error(`Unknown tool: ${unknown}`);
  return options;
}

/** Print one tool's result with correctness, rendering, and performance on separate lines. */
function printReport(report: ToolReport) {
  console.log(`${report.name} (${report.kind}): ${report.status} ${report.reason ?? ""}`.trimEnd());
  if (report.status !== "ran") return;
  console.log(`  version      ${report.version?.split("\n")[0]}`);
  console.log(`  checked      ${report.checked.join(", ")}`);
  for (const [label, findings] of [
    ["failures", report.failures],
    ["differences", report.differences],
  ] as const) {
    const cases = [...new Set(findings.map(({ caseId, kind }) => `${caseId} ${kind}`))];
    console.log(`  ${label.padEnd(12)} ${cases.join(", ") || "none"}`);
  }
  for (const [name, { median, p95 }] of Object.entries(report.metrics)) {
    console.log(`  ${name} median=${median.toFixed(1)} p95=${p95.toFixed(1)}`);
  }
}

const options = parseArgs(process.argv.slice(2));
mkdirSync(options.outDir, { recursive: true });
// The new report covers only this run, so captures from an earlier one must not sit beside it.
for (const { name } of TOOLS) {
  for (const suffix of ["ansi", "screen.txt"]) {
    rmSync(join(options.outDir, `${name}.${suffix}`), { force: true });
  }
}
const corpus = createFixture(0);
const bulk = createFixture(BULK_FILES);
const reports: ToolReport[] = [];
try {
  for (const tool of TOOLS) {
    if (options.tools.length > 0 && !options.tools.includes(tool.name)) continue;
    const report = await reportTool(tool, { corpus, bulk, ...options });
    printReport(report);
    reports.push(report);
  }
} finally {
  rmSync(corpus.dir, { recursive: true, force: true });
  rmSync(bulk.dir, { recursive: true, force: true });
}

const reportPath = join(options.outDir, "report.json");
const host = { platform: process.platform, arch: process.arch, cpu: os.cpus()[0]?.model };
writeFileSync(
  reportPath,
  `${JSON.stringify({ version: 1, generatedAt: new Date().toISOString(), host, tools: reports }, null, 2)}\n`,
);
console.log(`Report and raw output: ${options.outDir}`);

const baseline = reports.find(({ name }) => name === "git");
if (baseline && (baseline.status !== "ran" || baseline.failures.length > 0)) {
  console.error("The Git baseline failed, so the corpus or the checks are wrong.");
  process.exitCode = 1;
}

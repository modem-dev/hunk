import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";

interface WorkflowStep {
  name?: string;
  run?: string;
  shell?: string;
  uses?: string;
  with?: Record<string, string | number>;
}

interface WorkflowJob {
  needs?: string[];
  steps: WorkflowStep[];
}

/** Read one real workflow so the coverage gate cannot silently drop out of CI. */
function readTestWorkflow(filename: string) {
  const source = readFileSync(
    path.resolve(import.meta.dir, "../../.github/workflows", filename),
    "utf8",
  );
  return Bun.YAML.parse(source) as { jobs: Record<string, WorkflowJob> };
}

/** Return the artifact name each upload or download step of `job` names. */
function artifactNames(job: WorkflowJob, action: "upload-artifact" | "download-artifact") {
  return job.steps
    .filter((step) => step.uses?.startsWith(`actions/${action}@`))
    .map((step) => step.with?.name);
}

const WORKFLOWS = [
  { filename: "ci.yml", testJob: "validate" },
  { filename: "pr-ci.yml", testJob: "linux-validate" },
] as const;

describe("line coverage workflows", () => {
  for (const { filename, testJob } of WORKFLOWS) {
    test(`${filename} measures both suites and gates the merged total`, () => {
      const { jobs } = readTestWorkflow(filename);
      const runs = (job: string) => jobs[job]!.steps.map((step) => step.run);

      // The validation jobs keep the uninstrumented suites and own their results.
      expect(runs(testJob)).toContain("bun run test");
      expect(runs(testJob)).not.toContain("bun run test:coverage");
      expect(runs("web-browser")).toContain(
        "bunx --no-install playwright test --config test/web/playwright.config.ts",
      );

      // The measurement jobs report an instrumented failure without failing on it.
      const coverageRun = (job: string, command: string) =>
        runs(job).find((run) => run?.includes(`if ! ${command}; then`));
      expect(coverageRun("coverage-bun", "bun run test:coverage")).toContain("::warning");
      expect(runs("coverage-bun").some((run) => run?.includes("sl version"))).toBe(true);
      expect(artifactNames(jobs["coverage-bun"]!, "upload-artifact")).toEqual(["coverage-bun"]);
      expect(coverageRun("coverage-web", "bun run test:web:coverage")).toContain("::warning");
      expect(artifactNames(jobs["coverage-web"]!, "upload-artifact")).toEqual(["coverage-web"]);

      const coverage = jobs.coverage!;
      expect(coverage.needs).toEqual(["changes", "coverage-bun", "coverage-web"]);
      expect(artifactNames(coverage, "download-artifact")).toEqual([
        "coverage-bun",
        "coverage-web",
      ]);
      // The default shell has no pipefail, so without `bash` here tee's success would hide a miss.
      const gate = coverage.steps.find((step) =>
        step.run?.startsWith("bun run coverage:report --min 90"),
      );
      expect(gate?.shell).toBe("bash");
    });
  }

  test("the pull request summary check requires the coverage job", () => {
    const summary = readTestWorkflow("pr-ci.yml").jobs["pr-validate"]!;
    expect(summary.needs).toContain("coverage");
    expect(summary.steps[0]?.run).toContain('"$COVERAGE_RESULT" != "success"');
  });
});

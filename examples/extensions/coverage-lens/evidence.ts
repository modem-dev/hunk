import { readFile, stat } from "node:fs/promises";
import type { ExtensionDiffFile, ExtensionLineHighlight } from "hunkdiff/extension";
import { newSideLines, type PatchLine } from "./addedLines";
import { pathExtension } from "./lcov";
import { resolveInsideRepository, type LoadedReport, type LoadedReports } from "./reports";
import type { Finding, FindingLevel } from "./sarif";

const MAX_SOURCE_BYTES = 8 * 1024 * 1024;
/** Hunk rejects a file's marks as a whole above this count. */
const MAX_MARKS_PER_FILE = 2_000;
/** Below Hunk's own per-line limit, leaving room for the coverage mark. */
const MAX_FINDINGS_PER_LINE = 50;

/** Paths that conventionally hold tests, which coverage tools leave out of their reports. */
const TEST_PATH =
  /(?:^|\/)(?:tests?|specs?|__tests__)\/|[._-](?:test|spec)\.[^/]+$|(?:^|\/)test_[^/]+$/i;

/** One place in the review worth stopping at. */
export interface EvidenceItem {
  readonly fileId: string;
  readonly path: string;
  readonly line: number;
  readonly endLine: number;
  readonly kind: "untested" | FindingLevel;
  readonly text: string;
}

/** Everything the reports prove about one reviewed file's added lines. */
export interface FileEvidence {
  readonly covered: number;
  readonly coverable: number;
  /** The report measures this kind of source file but never saw this one. */
  readonly unmeasured: boolean;
  /** Why a report that names this file was not used. */
  readonly withheld: readonly string[];
  readonly items: readonly EvidenceItem[];
  readonly marks: readonly ExtensionLineHighlight[];
}

const NO_EVIDENCE: FileEvidence = {
  covered: 0,
  coverable: 0,
  unmeasured: false,
  withheld: [],
  items: [],
  marks: [],
};

/** Convert a one-based report column to a zero-based UTF-16 offset. */
function columnOffset(text: string, column: number, unit: Finding["columnUnit"]) {
  if (unit === "utf16") return Math.min(column - 1, text.length);
  return Array.from(text)
    .slice(0, column - 1)
    .join("").length;
}

/** Return the range of a line without its indentation, or `null` when it is blank. */
function visibleRange(text: string): [number, number] | null {
  const end = text.trimEnd().length;
  return end === 0 ? null : [text.length - text.trimStart().length, end];
}

/** Return the characters one finding covers on one of its lines. */
export function findingRange(finding: Finding, { line, text }: PatchLine): [number, number] | null {
  const whole = visibleRange(text);
  if (!whole) return null;

  const start =
    line === finding.startLine && finding.startColumn !== undefined
      ? columnOffset(text, finding.startColumn, finding.columnUnit)
      : whole[0];
  const end =
    line === finding.endLine && finding.endColumn !== undefined
      ? columnOffset(text, finding.endColumn, finding.columnUnit)
      : whole[1];
  // A zero-width or out-of-line region still deserves a mark a person can see.
  return end > start ? [start, end] : whole;
}

/** Read the working-tree copy a report describes, or `null` when it cannot be compared. */
async function readWorkingCopy(root: string, path: string) {
  try {
    const target = await resolveInsideRepository(root, path);
    if (target === null) return null;
    const info = await stat(target);
    if (!info.isFile() || info.size > MAX_SOURCE_BYTES) return null;
    return { changedAtMs: info.mtimeMs, lines: (await readFile(target, "utf8")).split("\n") };
  } catch {
    return null;
  }
}

/** Drop the carriage return a CRLF file leaves at the end of a line. */
function withoutCarriageReturn(text: string | undefined) {
  return text?.replace(/\r$/, "");
}

/**
 * Match the loaded reports against one reviewed file's added lines.
 *
 * Reports address lines by number in the working tree, so they only apply when the review shows that
 * same text and the file has not changed since the report was written. Anything else is withheld
 * with a reason instead of being painted on the wrong lines.
 */
export async function analyzeFile(
  reports: LoadedReports,
  file: Pick<ExtensionDiffFile, "id" | "path" | "patch" | "changeType" | "isBinary">,
): Promise<FileEvidence> {
  if (file.changeType === "deleted" || file.isBinary) return NO_EVIDENCE;

  const coverage = reports.lcov.filter(({ report }) => report.files.has(file.path));
  const findings = reports.sarif.filter(({ report }) => report.files.has(file.path));
  const shown = newSideLines(file.patch);
  const added = shown.filter((line) => line.added);
  const unmeasured =
    coverage.length === 0 &&
    added.length > 0 &&
    !TEST_PATH.test(file.path) &&
    reports.lcov.some(({ report }) => report.measuredExtensions.has(pathExtension(file.path)));
  if (coverage.length === 0 && findings.length === 0) return { ...NO_EVIDENCE, unmeasured };

  const copy = await readWorkingCopy(reports.root, file.path);
  const sameText =
    copy !== null &&
    shown.every(
      ({ line, text }) =>
        withoutCarriageReturn(copy.lines[line - 1]) === withoutCarriageReturn(text),
    );
  if (!sameText) {
    return {
      ...NO_EVIDENCE,
      withheld: ["the review shows different text than the working tree, so no report applies"],
    };
  }

  /** Keep the reports written after the file last changed. */
  function current<Report>(candidates: readonly LoadedReport<Report>[]) {
    return candidates.filter(({ writtenAtMs }) => writtenAtMs >= copy!.changedAtMs);
  }

  const freshCoverage = current(coverage);
  const freshFindings = current(findings);
  const withheld = [...coverage, ...findings]
    .filter(({ writtenAtMs }) => writtenAtMs < copy.changedAtMs)
    .map(({ path }) => `${path} is older than this file, so it was skipped`);

  const items: EvidenceItem[] = [];
  const marks: ExtensionLineHighlight[] = [];
  let covered = 0;
  let coverable = 0;
  let run = null as { start: number; end: number } | null;

  /** Record the current run of untested lines as one stop. */
  function finishRun() {
    if (!run) return;
    const count = run.end - run.start + 1;
    items.push({
      fileId: file.id,
      path: file.path,
      line: run.start,
      endLine: run.end,
      kind: "untested",
      text: count === 1 ? "No test runs this line" : `No test runs these ${count} lines`,
    });
    run = null;
  }

  for (const { line, text } of added) {
    const hits = freshCoverage
      .map(({ report }) => report.files.get(file.path)!.get(line))
      .filter((count) => count !== undefined);
    if (hits.length === 0) continue;

    coverable += 1;
    if (hits.some((count) => count > 0)) {
      covered += 1;
      continue;
    }

    if (run && run.end !== line - 1) finishRun();
    run = { start: run?.start ?? line, end: line };
    const range = visibleRange(text);
    if (range) marks.push({ side: "new", line, range, tone: "info" });
  }
  finishRun();

  // Findings paint after coverage because a later mark wins where two overlap.
  const findingMarks: ExtensionLineHighlight[] = [];
  const marksOnLine = new Map<number, number>();
  for (const { report } of freshFindings) {
    for (const finding of report.files.get(file.path)!) {
      const lines = added.filter(
        ({ line }) => line >= finding.startLine && line <= finding.endLine,
      );
      const first = lines[0];
      if (!first) continue;

      items.push({
        fileId: file.id,
        path: file.path,
        line: first.line,
        endLine: lines.at(-1)!.line,
        kind: finding.level,
        text: `${finding.message} (${[finding.tool, finding.ruleId].filter(Boolean).join(" ")})`,
      });
      for (const line of lines) {
        const range = findingRange(finding, line);
        const count = marksOnLine.get(line.line) ?? 0;
        if (!range || count === MAX_FINDINGS_PER_LINE) continue;

        marksOnLine.set(line.line, count + 1);
        const tone = finding.level === "error" ? "error" : "warning";
        findingMarks.push({ side: "new", line: line.line, range, tone });
      }
    }
  }

  const keptFindings = findingMarks.slice(0, MAX_MARKS_PER_FILE);
  return {
    covered,
    coverable,
    unmeasured,
    withheld: [...new Set(withheld)],
    items: items.sort((a, b) => a.line - b.line),
    marks: [...marks.slice(0, MAX_MARKS_PER_FILE - keptFindings.length), ...keptFindings],
  };
}

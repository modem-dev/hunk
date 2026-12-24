import type { ExtensionReviewSelection, ExtensionStatusItem } from "hunkdiff/extension";
import type { EvidenceItem, FileEvidence } from "./evidence";

/** Totals for the whole review, and everything a reviewer should not have to guess. */
export interface EvidenceSummary {
  readonly covered: number;
  readonly coverable: number;
  readonly findings: number;
  readonly items: readonly EvidenceItem[];
  /** Files whose evidence was withheld, with the reason. */
  readonly withheld: readonly { readonly path: string; readonly reason: string }[];
  readonly unmeasured: readonly string[];
}

export const EMPTY_SUMMARY: EvidenceSummary = {
  covered: 0,
  coverable: 0,
  findings: 0,
  items: [],
  withheld: [],
  unmeasured: [],
};

/** Total per-file evidence in review order. */
export function summarize(
  files: readonly { readonly path: string; readonly evidence: FileEvidence }[],
): EvidenceSummary {
  const items = files.flatMap(({ evidence }) => evidence.items);
  return {
    covered: files.reduce((sum, { evidence }) => sum + evidence.covered, 0),
    coverable: files.reduce((sum, { evidence }) => sum + evidence.coverable, 0),
    findings: items.filter(({ kind }) => kind !== "untested").length,
    items,
    withheld: files.flatMap(({ path, evidence }) =>
      evidence.withheld.map((reason) => ({ path, reason })),
    ),
    unmeasured: files.filter(({ evidence }) => evidence.unmeasured).map(({ path }) => path),
  };
}

/** Format a count with its noun. */
function plural(count: number, noun: string) {
  return `${count} ${noun}${count === 1 ? "" : "s"}`;
}

/** Describe the evidence in one line, ending with anything the numbers leave out. */
export function describeSummary(summary: EvidenceSummary, hasLcov: boolean, hasSarif: boolean) {
  const facts: string[] = [];
  // A zero that only reflects withheld evidence would read as a clean result.
  if (hasLcov && summary.coverable > 0)
    facts.push(`${summary.covered}/${summary.coverable} changed lines tested`);
  if (hasSarif && (summary.findings > 0 || summary.withheld.length === 0))
    facts.push(plural(summary.findings, "finding"));

  const gaps: string[] = [];
  const withheldFiles = new Set(summary.withheld.map(({ path }) => path)).size;
  if (withheldFiles > 0) gaps.push(`report skipped for ${plural(withheldFiles, "file")}`);
  if (summary.unmeasured.length > 0) {
    gaps.push(`${plural(summary.unmeasured.length, "file")} missing from coverage`);
  }
  return { facts: facts.join(" · "), gaps: gaps.join(" · ") };
}

/** Build the status-line item, with the gaps emphasized so partial totals never look complete. */
export function statusItem(facts: string, gaps: string): ExtensionStatusItem {
  return {
    id: "summary",
    alignment: "right",
    spans: [
      ...(facts ? [{ text: facts, tone: "muted" as const }] : []),
      ...(gaps ? [{ text: `${facts ? " · " : ""}${gaps}`, tone: "removed" as const }] : []),
    ],
  };
}

/**
 * Find the next stop from the reviewer's current line, wrapping at either end.
 *
 * `last` is the stop visited most recently. While the cursor still sits on it, stepping continues
 * from it, so several stops on one line are all reachable.
 */
export function stepItem(
  items: readonly EvidenceItem[],
  selection: Pick<ExtensionReviewSelection, "file" | "files" | "hunkIndex" | "currentLine">,
  direction: 1 | -1,
  last: EvidenceItem | null,
): EvidenceItem | null {
  const order = new Map(selection.files.map((file, index) => [file.id, index]));
  const visible = items
    .filter(({ fileId }) => order.has(fileId))
    .sort((a, b) => order.get(a.fileId)! - order.get(b.fileId)! || a.line - b.line);
  if (visible.length === 0) return null;

  const { file, currentLine } = selection;
  const hunkStart = file?.hunks?.[selection.hunkIndex ?? 0]?.newRange?.[0] ?? 1;
  const line = currentLine?.side === "new" ? currentLine.line : hunkStart - 0.5;

  const lastIndex = last ? visible.indexOf(last) : -1;
  if (lastIndex !== -1 && last!.fileId === file?.id && last!.line === line) {
    return visible[(lastIndex + direction + visible.length) % visible.length]!;
  }

  const fileOrder = file ? (order.get(file.id) ?? 0) : 0;
  /** Compare a stop with the cursor in review order. */
  function distance(item: EvidenceItem) {
    return order.get(item.fileId)! - fileOrder || item.line - line;
  }

  return direction === 1
    ? (visible.find((item) => distance(item) > 0) ?? visible[0]!)
    : (visible.findLast((item) => distance(item) < 0) ?? visible.at(-1)!);
}

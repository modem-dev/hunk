import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Session } from "tuistory";
import { createPtyHarness } from "../pty/harness";
import {
  CORPUS_CASES,
  CORPUS_PATHS,
  corpusGlyphs,
  createCorpusTestPatch,
  createCorpusTestRepo,
  type CorpusCase,
} from "./corpus";
import {
  columnDifferences,
  findTags,
  gridCells,
  interruptedClusters,
  visibleText,
  type CorpusFinding,
  type GridCell,
} from "./grid";

setDefaultTimeout(60_000);

const RAIL = "▌";
const CONTROLS = { "clusters.txt": "ascii", "mixed.ts": "ascii_code", "long.txt": "ascii-long" };
const harness = createPtyHarness();
let repo: string;

beforeAll(() => {
  repo = mkdtempSync(join(tmpdir(), "hunk-cjk-"));
  createCorpusTestRepo(repo);
});

afterAll(() => {
  harness.cleanup();
  rmSync(repo, { recursive: true, force: true });
  // Keep a green run from reading as a clean bill of health.
  console.log(`Known defects:\n${KNOWN_DEFECTS.map(({ summary }) => `- ${summary}`).join("\n")}`);
});

type Scenario =
  | "split-80"
  | "split-81"
  | "unified-80"
  | "split-80-wrapped"
  | "split-82-wrapped"
  | "unified-80-wrapped"
  | "split-80-scrolled"
  | "paths";

interface KnownDefect {
  summary: string;
  /** Findings per scenario, written as `<case id> <finding kind>`. */
  found: Partial<Record<Scenario, string[]>>;
}

const SOUND_MARK_SPLIT = [
  "halfwidth-dakuten column",
  "halfwidth-dakuten separator",
  "halfwidth-handakuten column",
  "halfwidth-handakuten separator",
];
const SOUND_MARK_UNIFIED = ["halfwidth-dakuten column", "halfwidth-handakuten column"];
const TEXT_VARIATION_SPLIT = ["text-variation text", "text-variation separator"];
const SPLIT_CLUSTER = ["change-modifier separator", "change-zwj separator"];

/** Hunk's current defects. Remove an entry with its fix; the suite fails while the two disagree. */
const KNOWN_DEFECTS: KnownDefect[] = [
  {
    summary:
      "Hunk pads halfwidth kana with a sound mark as two cells, but OpenTUI and the terminal draw one.",
    found: {
      "split-80": SOUND_MARK_SPLIT,
      "split-81": SOUND_MARK_SPLIT,
      "unified-80": SOUND_MARK_UNIFIED,
      "split-80-wrapped": SOUND_MARK_SPLIT,
      "split-82-wrapped": SOUND_MARK_SPLIT,
      "unified-80-wrapped": SOUND_MARK_UNIFIED,
    },
  },
  {
    summary:
      "OpenTUI advances two cells for a U+FE0E text-style symbol that the terminal draws in one, so a repaint shifts the row and leaves a stale character.",
    found: {
      "split-80": TEXT_VARIATION_SPLIT,
      "split-81": TEXT_VARIATION_SPLIT,
      "unified-80": ["text-variation text"],
      "split-80-wrapped": TEXT_VARIATION_SPLIT,
      "split-82-wrapped": TEXT_VARIATION_SPLIT,
      "unified-80-wrapped": ["text-variation text"],
    },
  },
  {
    summary:
      "Without wrapping, a word highlight that starts inside an emoji cluster is measured as its own two cells.",
    found: { "split-80": SPLIT_CLUSTER, "split-81": SPLIT_CLUSTER },
  },
  {
    summary:
      "When a wide glyph does not fit at the pane edge, the clipped row skips to the next highlighted span and draws its text in the spare cell.",
    found: {
      "split-80": ["mixed_code text", "long-han text", "long-zwj text", "long-nfd text"],
      "split-81": [
        "mixed_code text",
        "long-han text",
        "long-han-odd text",
        "long-zwj text",
        "long-nfd text",
        "very-long text",
      ],
      "unified-80": ["long-han text", "long-zwj text", "long-nfd text"],
      "split-80-scrolled": ["long-han text", "long-han-odd text", "long-zwj text", "long-nfd text"],
    },
  },
];

/** Find the diff rails, the separators that must stay vertical whatever the code contains. */
function railColumns(cells: GridCell[] = []) {
  return cells.filter(({ text }) => text === RAIL).map(({ column }) => column);
}

/** Return the cells of one pane row between two columns. */
function between(cells: GridCell[] = [], start: number, end: number) {
  return cells.filter(({ column }) => column >= start && column < end);
}

/** Measure where drawn text ends, ignoring padding. */
function drawnEnd(cells: GridCell[]) {
  const last = cells.findLast(({ text }) => text.trim() !== "");
  return last ? last.column + last.width : 0;
}

interface PaneLayout {
  /** Column of the first code cell. */
  start: number;
  /** Column after the last cell code may use, taken from an ASCII line that overflows the pane. */
  end: number;
  /** Rails of an ASCII row in this layout. */
  rails: number[];
}

/** Learn the layout from ASCII rows, so the checks compare Unicode rows to plain ones. */
function controlLayout(rows: GridCell[][], file: CorpusCase["file"]): PaneLayout[] {
  const controls = findTags(rows, CONTROLS[file]);
  const overflow = findTags(rows, CONTROLS["long.txt"]);
  expect(controls).toHaveLength(2);
  expect(overflow).toHaveLength(2);

  return controls.map(({ row, column }, pane) => {
    const rails = railColumns(rows[row]);
    const nextRail = rails.find((rail) => rail > column) ?? Infinity;
    return {
      start: column,
      end: drawnEnd(between(rows[overflow[pane]!.row], column, nextRail)),
      rails,
    };
  });
}

/** Collect a wrapped line: its first row plus following rows that carry a rail but no gutter. */
function lineRows(rows: GridCell[][], first: number, codeStart: number) {
  const collected = [rows[first]!];
  for (const cells of rows.slice(first + 1)) {
    const gutter = between(cells, 0, codeStart).filter(({ text }) => text !== RAIL);
    if (railColumns(cells).length === 0 || visibleText(gutter) !== "") break;
    collected.push(cells);
  }
  return collected;
}

/** Compare every corpus line on a Hunk screen with its ASCII control and its declared text. */
function checkReview(rows: GridCell[][], { wrapped = false } = {}): CorpusFinding[] {
  return CORPUS_CASES.flatMap((corpusCase) => {
    const layout = controlLayout(rows, corpusCase.file);
    const tags = findTags(rows, corpusCase.id);
    const findings: CorpusFinding[] = [];
    const fail = (kind: CorpusFinding["kind"], detail: string) =>
      findings.push({ caseId: corpusCase.id, severity: "failure", kind, detail });

    for (const [pane, side] of (["before", "after"] as const).entries()) {
      const { end, rails } = layout[pane]!;
      const tag = tags[pane];
      if (!tag) {
        fail("text", `${side}: not on screen`);
        continue;
      }

      const lines = wrapped ? lineRows(rows, tag.row, layout[0]!.start) : [rows[tag.row]!];
      for (const cells of lines) {
        const actual = railColumns(cells);
        if (actual.join() !== rails.join()) {
          fail("separator", `${side}: rails at ${actual}, on ASCII rows at ${rails}`);
        }
      }

      const text = corpusCase[side];
      const mark = text.slice(0, text.indexOf("["));
      const expected = text.slice(mark.length).replace(/\s/g, "");
      const nextRail = railColumns(rows[tag.row]).find((rail) => rail > tag.column) ?? Infinity;
      const code = lines.flatMap((cells) => between(cells, tag.column, nextRail));
      const visible = visibleText(code);
      // A clipped line may leave the last cell empty when a wide glyph does not fit in it.
      const clipped = !wrapped && expected.startsWith(visible) && drawnEnd(code) >= end - 1;
      const gutter = rows[tag.row]![tag.index - 1]?.text ?? "";
      if ((visible !== expected && !clipped) || !gutter.endsWith(mark)) {
        fail("text", `${side}: ${JSON.stringify(visible)}`);
      } else if (visible === expected && lines.length === 1) {
        findings.push(...columnDifferences(corpusCase, side, code));
      }
    }
    return findings;
  });
}

/** List the glyphs a pane must show, by column, once `offset` cells have scrolled out of it. */
function scrolledGlyphs(text: string, offset: number, { start, end }: PaneLayout) {
  let column = start - offset;
  return corpusGlyphs(text).flatMap((glyph) => {
    const position = column;
    column += glyph.width;
    // A wide glyph cut by either edge is not drawn.
    const shown = position >= start && column <= end && glyph.text.trim() !== "";
    return shown ? [`${position}:${glyph.text}`] : [];
  });
}

/** Compare long lines with their exact declared slice, when their tags have left the screen. */
function checkScrolled(
  rows: GridCell[][],
  layout: PaneLayout[],
  tagRows: Map<CorpusCase, number>,
  offset: number,
): CorpusFinding[] {
  return [...tagRows].flatMap(([corpusCase, row]) =>
    (["before", "after"] as const).flatMap((side, pane) => {
      const { start, end, rails } = layout[pane]!;
      const actual = railColumns(rows[row]);
      const code = between(rows[row], start, end).filter(({ text }) => text.trim() !== "");
      const drawn = code.map(({ column, text }) => `${column}:${text}`);
      const expected = scrolledGlyphs(corpusCase[side], offset, layout[pane]!);
      const findings: CorpusFinding[] = [];
      if (actual.join() !== rails.join()) {
        findings.push({
          caseId: corpusCase.id,
          severity: "failure",
          kind: "separator",
          detail: `${side}: rails at ${actual}, on ASCII rows at ${rails}`,
        });
      }
      if (expected.length === 0 || drawn.join() !== expected.join()) {
        findings.push({
          caseId: corpusCase.id,
          severity: "failure",
          kind: "text",
          detail: `${side}: drew ${JSON.stringify(visibleText(code))} at offset ${offset}, not the declared slice`,
        });
      }
      return findings;
    }),
  );
}

/** Detect the repaint that emphasizes changed words, by a changed `a` styled on its own. */
function corpusHighlighted(session: Session) {
  const { lines } = session.getTerminalData();
  return ["[ascii]", "[fit-33]", "[ascii_code]"].every((tag) =>
    lines.some(
      ({ spans }) =>
        spans.some(({ text }) => text.trim() === "a") &&
        spans
          .map(({ text }) => text)
          .join("")
          .includes(tag),
    ),
  );
}

/** Wait until `ready` holds and output has stopped, then read the final screen. */
async function settledGrid(session: Session, ready: (text: string) => boolean) {
  await harness.waitForSnapshot(session, ready, 20_000);
  let output = "";
  while (output !== session.getRawOutput()) {
    output = session.getRawOutput();
    await Bun.sleep(400);
  }
  return gridCells(session.getTerminalData());
}

/** Launch Hunk on a screen tall enough to hold the whole corpus at once. */
function launchCorpus(args: string[], cols: number) {
  return harness.launchHunk({ args: [...args, "--no-sidebar"], cwd: repo, cols, rows: 260 });
}

/** Expect exactly the documented findings, so new defects and repaired ones both stop the suite. */
function expectKnownFindings(scenario: Scenario, findings: CorpusFinding[]) {
  const known = new Set(KNOWN_DEFECTS.flatMap(({ found }) => found[scenario] ?? []));
  const key = ({ caseId, kind }: CorpusFinding) => `${caseId} ${kind}`;
  const actual = new Set(findings.map(key));

  expect({
    newFailures: findings.filter((it) => it.severity === "failure" && !known.has(key(it))),
    newDifferences: findings.filter((it) => it.severity === "difference" && !known.has(key(it))),
    noLongerFound: [...known].filter((entry) => !actual.has(entry)),
  }).toEqual({ newFailures: [], newDifferences: [], noLongerFound: [] });
}

describe.skipIf(process.platform !== "linux")("Hunk CJK conformance on a PTY grid", () => {
  test.each([
    ["split-80", "split", 80, false],
    ["split-81", "split", 81, false],
    ["unified-80", "unified", 80, false],
    ["split-80-wrapped", "split", 80, true],
    ["split-82-wrapped", "split", 82, true],
    ["unified-80-wrapped", "unified", 80, true],
  ] as const)("%s", async (scenario, mode, cols, wrapped) => {
    const args = ["diff", "HEAD~1", "HEAD", "--mode", mode, ...(wrapped ? ["--wrap"] : [])];
    const session = await launchCorpus(args, cols);
    try {
      const rows = await settledGrid(session, () => corpusHighlighted(session));
      expectKnownFindings(scenario, [
        ...checkReview(rows, { wrapped }),
        ...interruptedClusters(session.getRawOutput()),
      ]);
    } finally {
      session.close();
    }
  });

  test("split-80-scrolled", async () => {
    const session = await launchCorpus(["diff", "HEAD~1", "HEAD", "--mode", "split"], 80);
    try {
      const rows = await settledGrid(session, () => corpusHighlighted(session));
      const layout = controlLayout(rows, "long.txt");
      const tagRows = new Map(
        CORPUS_CASES.filter(({ id }) => id.includes("long")).map((corpusCase) => [
          corpusCase,
          findTags(rows, corpusCase.id)[0]!.row,
        ]),
      );

      // Consecutive offsets cut a two-cell glyph at the left edge in one of the two frames.
      const findings: CorpusFinding[] = [];
      let screen = await session.text({ immediate: true });
      for (let offset = 1; offset <= 21; offset += 1) {
        const previous = screen;
        screen = await harness.pressAndWaitForSnapshot(
          session,
          "right",
          (text) => text !== previous,
        );
        if (offset >= 20) {
          const scrolled = await settledGrid(session, () => true);
          findings.push(...checkScrolled(scrolled, layout, tagRows, offset));
        }
      }
      expectKnownFindings("split-80-scrolled", findings);
    } finally {
      session.close();
    }
  });

  test("paths", async () => {
    const patch = join(repo, "corpus.patch");
    writeFileSync(patch, createCorpusTestPatch(repo));
    const session = await launchCorpus(["patch", patch], 120);
    try {
      const rows = await settledGrid(session, (text) => text.includes("絵文字"));
      const headers = rows.map(visibleText);
      const findings = CORPUS_PATHS.flatMap(({ from, to }): CorpusFinding[] => {
        // A rename header repeats only the part of the new path that differs.
        const names = from && to && from !== to ? [from, to.split("/").at(-1)!] : [from ?? to!];
        if (headers.some((header) => names.every((name) => header.includes(name)))) return [];
        const detail = `no header shows ${names.join(" and ")}`;
        return [{ caseId: names.at(-1)!, severity: "failure", kind: "path", detail }];
      });
      expectKnownFindings("paths", findings);
    } finally {
      session.close();
    }
  });
});

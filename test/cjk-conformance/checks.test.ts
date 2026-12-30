import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  buildCorpusManifest,
  CORPUS_CASES,
  corpusGlyphs,
  createCorpusTestPatch,
  createCorpusTestRepo,
} from "./corpus";
import { checkPrintedCorpus, drawOutput, interruptedClusters } from "./grid";
import manifest from "./manifest.json";

let repo: string;
let trees: ReturnType<typeof createCorpusTestRepo>;
let patch: string;

beforeAll(() => {
  repo = mkdtempSync(join(tmpdir(), "hunk-cjk-checks-"));
  trees = createCorpusTestRepo(repo);
  patch = createCorpusTestPatch(repo);
});

afterAll(() => {
  rmSync(repo, { recursive: true, force: true });
});

/** Check a tool that prints `output`, keeping only what decides pass or fail. */
function failuresIn(output: string) {
  return [...checkPrintedCorpus(drawOutput(output, 2000)), ...interruptedClusters(output)]
    .filter(({ severity }) => severity === "failure")
    .map(({ caseId, kind }) => `${caseId} ${kind}`);
}

describe("CJK corpus", () => {
  test("manifest.json matches the corpus and the trees Git builds from it", () => {
    expect(JSON.parse(JSON.stringify(buildCorpusManifest(trees)))).toEqual(manifest);
  });

  test("every glyph has a declared width and every id is unique", () => {
    for (const { before, after } of CORPUS_CASES) {
      expect(
        corpusGlyphs(before)
          .map(({ text }) => text)
          .join(""),
      ).toBe(before);
      expect(
        corpusGlyphs(after)
          .map(({ text }) => text)
          .join(""),
      ).toBe(after);
    }
    expect(new Set(CORPUS_CASES.map(({ id }) => id)).size).toBe(CORPUS_CASES.length);
  });

  test("the patch covers every kind of path change", () => {
    for (const header of ["rename to", "copy to", "new file", "deleted file"]) {
      expect(patch).toContain(header);
    }
  });
});

describe("CJK output checks", () => {
  test("plain Git output has no failures and differs only where the terminal narrows sound marks", () => {
    const findings = checkPrintedCorpus(drawOutput(patch, 2000));

    expect(failuresIn(patch)).toEqual([]);
    expect([...new Set(findings.map(({ caseId, kind }) => `${caseId} ${kind}`))]).toEqual([
      "halfwidth-dakuten column",
      "halfwidth-handakuten column",
    ]);
  });

  test("lost, altered, and duplicated text are failures", () => {
    expect(failuresIn(patch.replace("+[han] 漢字", "+[han] 漢"))).toEqual(["han text"]);
    expect(failuresIn(patch.replace("+[nfd] か\u3099", "+[nfd] が"))).toEqual(["nfd text"]);
    expect(failuresIn(patch.replace("[flag] \u{1F1EF}\u{1F1F5}|b", "$&b"))).toEqual(["flag text"]);
    expect(failuresIn(patch.replace("+\u0301[leading-mark]", "+[leading-mark]"))).toEqual([
      "leading-mark text",
    ]);
  });

  test("a color change inside a cluster is a failure and one beside it is not", () => {
    const thumb = "\u{1F44D}";
    const tone = "\u{1F3FD}";
    const line = `+[change-modifier] ${thumb}${tone}|`;

    expect(
      failuresIn(patch.replace(line, `+[change-modifier] ${thumb}\x1b[1m${tone}\x1b[0m|`)),
    ).toEqual(["change-modifier cluster"]);
    expect(
      failuresIn(patch.replace(line, `+[change-modifier] \x1b[1m${thumb}${tone}\x1b[0m|`)),
    ).toEqual([]);
  });

  test("moved but intact text is a difference", () => {
    const shifted = patch.replace("+[han] 漢字", "+[han]  漢字");
    const findings = checkPrintedCorpus(drawOutput(shifted, 2000));

    expect(failuresIn(shifted)).toEqual([]);
    expect(findings.filter(({ caseId }) => caseId === "han")).toMatchObject([
      { severity: "difference", kind: "column" },
    ]);
  });
});

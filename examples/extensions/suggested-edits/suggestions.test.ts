import { describe, expect, test } from "bun:test";
import {
  documentLines,
  parseSuggestions,
  patchNewLines,
  replaceLines,
  suggestionLabel,
} from "./suggestions";

describe("parseSuggestions", () => {
  test("reads GitHub and GitLab style blocks, including deletions", () => {
    const text = [
      "Prefer const.",
      "```suggestion",
      "const a = 1;",
      "",
      "```",
      "```suggestion:-1+2",
      "```",
    ].join("\r\n");

    expect(parseSuggestions(text)).toEqual([
      { replacement: ["const a = 1;", ""], offsets: null },
      { replacement: [], offsets: { above: 1, below: 2 } },
    ]);
  });

  test("ignores unclosed blocks and suggestions quoted inside a longer fence", () => {
    expect(parseSuggestions("```suggestion\nhalf an edit")).toEqual([]);
    expect(parseSuggestions("````md\n```suggestion\nx\n```\n````")).toEqual([]);
    expect(parseSuggestions("````suggestion\n```js\nx\n```\n````")).toEqual([
      { replacement: ["```js", "x", "```"], offsets: null },
    ]);
  });

  test("labels a note by its first line of prose", () => {
    expect(suggestionLabel("```suggestion\nx\n```\n\nSimpler this way\nmore")).toBe(
      "Simpler this way",
    );
    expect(suggestionLabel("```suggestion\nx\n```")).toBe("Suggested edit");
  });
});

test("patchNewLines numbers context and added lines, not headers or removed lines", () => {
  const patch = [
    "--- a/a.ts",
    "+++ b/a.ts",
    "@@ -4,2 +5,3 @@ fn",
    " keep\r",
    "-old",
    "+new",
    "+++counter;",
    "\\ No newline at end of file",
  ].join("\n");

  expect([...patchNewLines(patch)]).toEqual([
    [5, "keep"],
    [6, "new"],
    [7, "++counter;"],
  ]);
});

describe("replaceLines", () => {
  test("keeps CRLF endings, including on lines a longer replacement adds", () => {
    expect(replaceLines("a\r\nb\r\nc\r\n", [2, 2], ["x", "y"])).toBe("a\r\nx\r\ny\r\nc\r\n");
  });

  test("keeps a missing final newline when the last lines change or go away", () => {
    expect(replaceLines("a\nb", [2, 2], ["x", "y"])).toBe("a\nx\ny");
    expect(replaceLines("a\nb\nc", [2, 3], [])).toBe("a");
    expect(replaceLines("a\nb\n", [2, 2], [])).toBe("a\n");
    expect(replaceLines("a", [1, 1], [])).toBe("");
  });

  test("refuses ranges the document does not contain", () => {
    expect(documentLines("a\nb\n", [2, 3])).toBeNull();
    expect(documentLines("a\nb\n", [0, 1])).toBeNull();
    expect(documentLines("a\r\nb\r\n", [1, 2])).toEqual(["a", "b"]);
  });
});

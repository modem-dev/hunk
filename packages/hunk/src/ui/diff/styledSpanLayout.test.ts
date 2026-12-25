import { describe, expect, test } from "bun:test";
import { measureTextWidth } from "../lib/text";
import { preserveCrossSpanGraphemes, sliceSpansWindow } from "./styledSpanLayout";

const spans = [
  { text: "ab", fg: "#111111" },
  { text: "漢字", fg: "#222222" },
  { text: "|", fg: "#333333" },
  { text: "é", fg: "#444444" },
  { text: "z", fg: "#555555" },
];

describe("styled span layout", () => {
  test("every window ends at the first span it cuts", () => {
    // One entry per terminal cell; a wide glyph fills its second cell with "".
    const cells = ["a", "b", "漢", "", "字", "", "|", "é", "z"];

    for (let offset = 0; offset <= cells.length; offset += 1) {
      for (let width = 1; width <= cells.length + 1; width += 1) {
        const expected = cells.slice(offset, offset + width);
        if (expected[0] === "") expected[0] = " ";
        if (cells[offset + width] === "") expected.pop();

        const window = sliceSpansWindow(spans, offset, width);
        const text = window.spans.map((span) => span.text).join("");
        // A one-cell window on the second half of a glyph shows only the blank half.
        const wanted = cells[offset] === "" && width === 1 ? " " : expected.join("");
        expect({ offset, width, text }).toEqual({ offset, width, text: wanted });
        expect(window.usedWidth).toBe(measureTextWidth(text));
      }
    }
  });

  test("merges only clusters that a span boundary divides", () => {
    const independent = [
      { text: "a", fg: "#111111" },
      { text: "漢", fg: "#222222" },
      { text: "👍", fg: "#333333" },
      { text: "b", fg: "#444444" },
      { text: "\t", fg: "#555555" },
      { text: "c", fg: "#666666" },
    ];
    expect(preserveCrossSpanGraphemes(independent)).toBe(independent);

    for (const [left, right] of [
      ["x👍", "🏽"],
      ["x👩‍", "💻"],
      ["xe", "\u0301"],
      ["x🇯", "🇵"],
    ] as const) {
      expect(
        preserveCrossSpanGraphemes([
          { text: left, fg: "#111111" },
          { text: "", fg: "#333333" },
          { text: `${right}y`, fg: "#222222" },
        ]),
      ).toEqual([
        { text: left + right, fg: "#111111" },
        { text: "y", fg: "#222222" },
      ]);
    }
  });
});

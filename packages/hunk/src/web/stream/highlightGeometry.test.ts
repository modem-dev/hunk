import { describe, expect, test } from "bun:test";
import { joinRowRects } from "./highlightGeometry";

/** One client rectangle by its left, right, and top; every row is 15 pixels high. */
function rect(left: number, right: number, top = 0) {
  return { left, right, top, bottom: top + 15 };
}

describe("joinRowRects", () => {
  // Intent: a match across syntax tokens is one box, not a box per token with some doubled.
  test("joins one row's tokens, repeats included, into one box", () => {
    expect(
      joinRowRects([rect(10, 80), rect(80, 95), rect(80, 95), rect(95, 95), rect(95, 120)]),
    ).toEqual([rect(10, 120)]);
  });

  test("keeps one box per row of a wrapped line", () => {
    expect(joinRowRects([rect(200, 300), rect(0, 40, 20), rect(40, 60, 20)])).toEqual([
      rect(200, 300),
      rect(0, 60, 20),
    ]);
  });

  test("joins a taller fallback-font token with its row", () => {
    expect(joinRowRects([rect(0, 10, 2), { left: 10, right: 20, top: 0, bottom: 19 }])).toEqual([
      { left: 0, right: 20, top: 0, bottom: 19 },
    ]);
  });
});

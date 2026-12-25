import { describe, expect, test } from "bun:test";
import { sidewaysScrollFor } from "./findGeometry";

const column = { left: 100, right: 400 };

describe("sidewaysScrollFor", () => {
  test("leaves a match that already shows", () => {
    expect(sidewaysScrollFor({ left: 100, right: 400 }, column)).toBe(0);
  });

  test("keeps room beside a match past either edge", () => {
    expect(sidewaysScrollFor({ left: 500, right: 540 }, column)).toBe(188);
    expect(sidewaysScrollFor({ left: 20, right: 60 }, column)).toBe(-128);
  });

  test("shows all of a match that fits only without the full room", () => {
    // 280 px in a 300 px column leaves 10 px on each side.
    expect(sidewaysScrollFor({ left: 500, right: 780 }, column)).toBe(390);
    expect(sidewaysScrollFor({ left: 0, right: 280 }, column)).toBe(-110);
  });

  test("shows the start of a match wider than the column", () => {
    expect(sidewaysScrollFor({ left: 500, right: 900 }, column)).toBe(400);
  });
});

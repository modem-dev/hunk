import { describe, expect, test } from "bun:test";
import { applyPatch, createTwoFilesPatch } from "diff";
import { createFilePairPatch, searchAnchored } from "./filePairPatch";

/** Build the reference patch whose bytes the optimized search must reproduce. */
function createTestReferencePatch(oldText: string, newText: string, context = 3) {
  return createTwoFilesPatch("file.ts", "file.ts", oldText, newText, "", "", { context });
}

/** Create a repeatable random source so a failing case can be replayed from its seed. */
function createTestRandom(seed: number) {
  let state = seed;
  return (limit: number) => {
    state = (Math.imul(state, 1_103_515_245) + 12_345) & 0x7fffffff;
    return (state >>> 8) % limit;
  };
}

describe("createFilePairPatch", () => {
  test.each([
    ["identical files", "a\nb\n", "a\nb\n"],
    ["two empty files", "", ""],
    ["an added file", "", "a\nb\n"],
    ["a deleted file", "a\nb\n", ""],
    ["a new final newline", "a\nb", "a\nb\n"],
    ["a removed final newline", "a\nb\n", "a\nb"],
    ["no final newline on either side", "a\nb", "a\nc"],
    ["CRLF line endings", "a\r\nb\r\n", "a\r\nc\r\n"],
    ["changed line endings", "a\r\nb\r\n", "a\nb\n"],
    ["a lone carriage return", "a\rb\nc\n", "a\rb\nd\n"],
    ["blank lines", "\n\n\n", "\n\n"],
    ["non-ASCII text", "héllo\n世界\n🎉\n", "héllo\n世間\n🎉\n"],
    ["no shared lines", "a\nb\nc\n", "x\ny\n"],
  ])("matches jsdiff for %s", (_name, oldText, newText) => {
    expect(createFilePairPatch("file.ts", oldText, newText, { context: 3 })).toBe(
      createTestReferencePatch(oldText, newText),
    );
  });

  test("matches jsdiff's tie-breaks and hunk grouping on random edits", () => {
    for (let seed = 1; seed <= 3_000; seed += 1) {
      const random = createTestRandom(seed);
      const alphabet = 1 + random(12);
      const line = () => `line ${random(alphabet)}\n`;
      const oldLines = Array.from({ length: random(50) }, line);
      const newLines =
        seed % 3 === 0
          ? Array.from({ length: random(50) }, line)
          : oldLines.flatMap((text) => {
              const roll = random(12);
              return roll === 0 ? [] : roll === 1 ? [line()] : roll === 2 ? [text, line()] : [text];
            });
      const trim = (text: string) => (random(4) === 0 ? text.slice(0, -1) : text);
      const oldText = trim(oldLines.join(""));
      const newText = trim(newLines.join(""));
      const context = random(5);

      const patch = createFilePairPatch("file.ts", oldText, newText, { context });
      if (patch !== createTestReferencePatch(oldText, newText, context)) {
        throw new Error(`Seed ${seed} differs from jsdiff:\n${patch}`);
      }
    }
  });

  test("shows only the edits when a file of repeated lines exceeds the exact search", () => {
    const random = createTestRandom(7);
    const oldLines = Array.from({ length: 40_000 }, () => `${random(256)},\n`);
    const newLines = [...oldLines];
    for (let edit = 0; edit < 3_000; edit += 1) {
      newLines[random(newLines.length)] = `${random(256)},\n`;
    }
    const changed = newLines.filter((line, index) => line !== oldLines[index]).length;
    const oldText = oldLines.join("");
    const newText = newLines.join("");

    const patch = createFilePairPatch("file.ts", oldText, newText, { context: 3 });
    const added = patch.split("\n").filter((line) => /^\+(?!\+\+ )/.test(line)).length;

    expect(applyPatch(oldText, patch)).toBe(newText);
    expect(added).toBeLessThanOrEqual(changed);
  });

  test("keeps the unchanged lines between two rewritten blocks of a repetitive file", () => {
    const random = createTestRandom(7);
    const oldLines = Array.from({ length: 40_000 }, () => `${random(256)}\n`);
    const newLines = [...oldLines];
    for (const start of [5_000, 30_000]) {
      for (let index = start; index < start + 3_000; index += 1) {
        newLines[index] = `new ${random(256)}\n`;
      }
    }
    const oldText = oldLines.join("");
    const newText = newLines.join("");

    const patch = createFilePairPatch("file.ts", oldText, newText, { context: 3 });
    const added = patch.split("\n").filter((line) => /^\+(?!\+\+ )/.test(line)).length;

    expect(applyPatch(oldText, patch)).toBe(newText);
    expect(added).toBeLessThan(6_500);
  });

  test("keeps shared lines when most of a file is rewritten", () => {
    const build = (side: string) =>
      Array.from({ length: 12_000 }, (_, index) =>
        index % 100 === 0 ? `section ${index}\n` : index % 7 === 0 ? "}\n" : `${side} ${index}\n`,
      ).join("");
    const oldText = build("old");
    const newText = build("new");

    const patch = createFilePairPatch("file.ts", oldText, newText, { context: 3 });

    expect(applyPatch(oldText, patch)).toBe(newText);
    expect(patch).toContain("\n section 6000\n");
    expect(patch).not.toContain("\n-section ");
  });
});

describe("searchAnchored", () => {
  test("rebuilds the new side from random input at every cut depth", () => {
    for (let seed = 1; seed <= 6_000; seed += 1) {
      const random = createTestRandom(seed);
      const alphabet = 1 + random(20);
      const side = () => Int32Array.from({ length: random(60) }, () => random(alphabet));
      const oldIds = side();
      const newIds = side();
      const rebuilt: number[] = [];
      let oldAt = 0;
      let newAt = 0;

      for (const { op, count } of searchAnchored(oldIds, newIds, [1, 2, 5, 1_024][seed % 4])) {
        if (op === "equal") {
          rebuilt.push(...oldIds.subarray(oldAt, oldAt + count));
        } else if (op === "insert") {
          rebuilt.push(...newIds.subarray(newAt, newAt + count));
        }
        oldAt += op === "insert" ? 0 : count;
        newAt += op === "delete" ? 0 : count;
      }

      if (oldAt !== oldIds.length || rebuilt.join() !== newIds.join()) {
        throw new Error(`Seed ${seed} does not rebuild the new side`);
      }
    }
  });
});

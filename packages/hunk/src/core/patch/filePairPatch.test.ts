import { describe, expect, test } from "bun:test";
import { applyPatch, createTwoFilesPatch } from "diff";
import { createFilePairPatch } from "./filePairPatch";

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

  test("keeps shared lines and round-trips when a rewrite exceeds the exact search", () => {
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

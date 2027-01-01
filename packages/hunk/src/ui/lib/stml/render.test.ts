import { describe, expect, test } from "bun:test";
import { resolveTheme } from "../../themes";
import { renderStmlToAnsi, renderStmlToText } from "./render";

const theme = resolveTheme("github-dark-default", null);

describe("renderStmlToText", () => {
  test("renders markup to plain rows without trailing whitespace", async () => {
    const { lines, errors } = await renderStmlToText("<box border>hi</box>", 12, theme);
    expect(errors).toEqual([]);
    expect(lines).toEqual([`┌${"─".repeat(10)}┐`, "│hi        │", `└${"─".repeat(10)}┘`]);
  });

  test("surfaces render notes for degraded markup", async () => {
    const { errors } = await renderStmlToText("<wat>x</wat>", 40, theme);
    expect(errors.some((error) => error.includes("unknown tag"))).toBe(true);
  });
});

describe("code languages", () => {
  const markup = '<code title="t" lang="ts">const x: number = 1;</code>';

  /** Drop SGR sequences so colored rows can be compared with plain ones. */
  const stripTestSgr = (line: string) => line.replace(/\x1b\[[0-9;]*m/g, "");

  test("colors code tokens in the chosen theme without changing the rows", async () => {
    const plain = await renderStmlToText(markup, 40, theme);
    const dark = await renderStmlToAnsi(markup, 40, theme);
    const light = await renderStmlToAnsi(markup, 40, resolveTheme("github-light-default", null));

    expect(dark.lines[1]).toContain("\x1b[38;2;255;123;114mconst\x1b[0m");
    expect(light.lines[1]).toContain("mconst\x1b[0m");
    expect(light.lines[1]).not.toBe(dark.lines[1]);
    expect(dark.lines.map(stripTestSgr)).toEqual(plain.lines);
    expect(dark.errors).toEqual([]);
  });

  test("clips highlighted code to the width it was laid out at", async () => {
    const { lines } = await renderStmlToAnsi(markup, 14, theme);
    expect(stripTestSgr(lines[1]!)).toBe("│ const x: n │");
  });

  test("keeps an unknown language plain and names it once, with or without color", async () => {
    const unknown = '<code lang="wat">const x</code><code lang="WAT">const y</code>';
    const none = "<code>const x</code><code>const y</code>";
    const colored = await renderStmlToAnsi(unknown, 40, theme);
    expect(colored.lines).toEqual((await renderStmlToAnsi(none, 40, theme)).lines);
    expect(colored.errors).toEqual(['unknown <code> lang "wat"; shown without highlighting']);
    expect((await renderStmlToText(unknown, 40, theme)).errors).toEqual(colored.errors);
  });

  test("colors diff lines in every theme mode from the theme's change colors", async () => {
    // Horizon's own `diff` grammar colors leave added and removed lines alike.
    const horizon = resolveTheme("horizon", null);
    const { lines } = await renderStmlToAnsi('<code lang="diff">-a\n+b</code>', 20, horizon);
    expect(lines[1]).toContain("\x1b[38;2;244;62;92m-a\x1b[0m");
    expect(lines[2]).toContain("\x1b[38;2;9;247;160m+b\x1b[0m");
  });
});

describe("renderStmlToAnsi", () => {
  test("emits truecolor SGR sequences for styled spans", async () => {
    const { lines } = await renderStmlToAnsi('<c fg="success">ok</c>', 20, theme);
    expect(lines[0]).toMatch(/\x1b\[38;2;\d+;\d+;\d+mok\x1b\[0m/);
  });

  test("emits attribute codes for bold text", async () => {
    const { lines } = await renderStmlToAnsi("<b>bold</b>", 20, theme);
    expect(lines[0]).toContain("\x1b[1m");
  });

  test("leaves plain spans free of escape codes", async () => {
    const { lines } = await renderStmlToAnsi("plain", 20, theme);
    expect(lines[0]).toBe("plain");
  });
});

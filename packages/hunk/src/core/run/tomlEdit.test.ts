import { describe, expect, test } from "bun:test";
import { setTopLevelTomlValue } from "./tomlEdit";

/** Set `theme` and return the edited text. */
function setThemeTest(source: string) {
  return setTopLevelTomlValue(source, "theme", '"dracula"');
}

describe("setTopLevelTomlValue", () => {
  test.each([
    ["a bare key", 'theme = "nord"\n', 'theme = "dracula"\n'],
    ["a double-quoted key", '"theme" = "nord"\n', '"theme" = "dracula"\n'],
    ["a single-quoted key", "'theme' = 'nord'\n", "'theme' = \"dracula\"\n"],
    ["a trailing comment", 'theme = "nord" # mine\n', 'theme = "dracula" # mine\n'],
    ["a hash inside the value", 'theme = "a#b"\n', 'theme = "dracula"\n'],
    ["a multi-line value", 'theme = """\nnord"""\nx = 1\n', 'theme = "dracula"\nx = 1\n'],
    ["Windows line endings", 'theme = "nord"\r\nx = 1\r\n', 'theme = "dracula"\r\nx = 1\r\n'],
  ])("replaces only the value of %s", (_name, source, expected) => {
    expect(setThemeTest(source)).toBe(expected);
  });

  test.each([
    ["an empty file", "", 'theme = "dracula"\n'],
    ["a file without a final newline", "x = 1", 'x = 1\ntheme = "dracula"\n'],
    ["a table", "[a]\ntheme = 1\n", 'theme = "dracula"\n\n[a]\ntheme = 1\n'],
    ["a byte order mark", "\uFEFF[a]\n", '\uFEFFtheme = "dracula"\n\n[a]\n'],
    ["Windows line endings", "x = 1\r\n\r\n[a]\r\n", 'x = 1\r\ntheme = "dracula"\r\n\r\n[a]\r\n'],
    [
      "a nested array",
      'x = [\n  "]",\n  [1],\n]\n',
      'x = [\n  "]",\n  [1],\n]\ntheme = "dracula"\n',
    ],
    [
      "comments inside an array",
      "x = [ # ] '\n[1], # \"\n]\n[a]\n",
      'x = [ # ] \'\n[1], # "\n]\ntheme = "dracula"\n\n[a]\n',
    ],
    [
      "text that looks like TOML",
      'x = """\n[a]\ntheme = 1\n"""\n',
      'x = """\n[a]\ntheme = 1\n"""\ntheme = "dracula"\n',
    ],
    [
      "a string that ends in its own quotes",
      'x = """a"""""\n[a]\n',
      'x = """a"""""\ntheme = "dracula"\n\n[a]\n',
    ],
    ["a dotted key", "a.theme = 1\n", 'a.theme = 1\ntheme = "dracula"\n'],
  ])("adds a missing key beside %s", (_name, source, expected) => {
    expect(setThemeTest(source)).toBe(expected);
  });

  test.each([
    ["a table with the same name", "[theme]\na = 1\n"],
    ["a dotted key under the same name", "theme.a = 1\n"],
    ["a file that does not parse", "x = \n"],
  ])("refuses %s", (_name, source) => {
    expect(() => setThemeTest(source)).toThrow();
  });
});

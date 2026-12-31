import { describe, expect, test } from "bun:test";
import {
  getHighlighterOptions,
  getSharedHighlighter,
  parseDiffFromFile,
  renderDiffWithHighlighter,
  setLanguageOverride,
  type DiffsHighlighter,
} from "@pierre/diffs";
import { bundledThemes, createHighlighter, createOnigurumaEngine } from "shiki";
import { pierreHighlightRenderOptions } from "../../../core/documents/highlightRenderOptions";
import { encodeCompactHighlightedDiff, type HighlightedHastLines } from "./highlightCompact";
import { collectHastHighlightRuns, type HastNode } from "./highlightHast";
import { ScopedHighlighter } from "./scopedHighlighter";

/** TypeScript with context, word edits, embedded templates, blank lines, and an overlong line. */
const TEST_BEFORE = [
  "/** Adds two numbers. */",
  "export function add(left: number, right: number) {",
  "  const text = `sum ${left + right} of   ${left}`;",
  "",
  "  // plain comment",
  "  return left + right;",
  "}",
  "",
  `const long = "${"x".repeat(1_200)}";`,
  "const after = /[a-z]+/gu.test(text);",
  "",
].join("\n");
const TEST_AFTER = TEST_BEFORE.replace("sum ${left + right}", "total ${right  - left}")
  .replace("  // plain comment", "  /* opened here")
  .replace("  return left + right;", "  closed here */ return   left - right;");

/** Attach one language and theme to Pierre's shared highlighter. */
function testHighlighter(language: string, theme: string) {
  return getSharedHighlighter({
    ...getHighlighterOptions(language, { theme: theme as never }),
    preferredHighlighter: "shiki-wasm",
  });
}

/** Render one test diff into the compact payload the worker returns. */
function renderTestDiff(
  highlighter: DiffsHighlighter,
  theme: string,
  { language = "typescript", before = TEST_BEFORE, after = TEST_AFTER } = {},
) {
  const metadata = parseDiffFromFile(
    { name: "example", contents: before, cacheKey: "before" },
    { name: "example", contents: after, cacheKey: "after" },
    { context: 100 },
    true,
  );
  const { code } = renderDiffWithHighlighter(
    setLanguageOverride(metadata, language as never),
    highlighter,
    pierreHighlightRenderOptions(theme),
  );
  return encodeCompactHighlightedDiff(
    code as { deletionLines: HighlightedHastLines; additionLines: HighlightedHastLines },
    "dark",
  );
}

/** Record every line a highlighter's grammars actually tokenize, observing each before it runs. */
function recordTestGrammarLines(highlighter: DiffsHighlighter, beforeLine: () => void = () => {}) {
  const lines: string[] = [];
  const grammars = new Map<unknown, ReturnType<DiffsHighlighter["getLanguage"]>>();
  const recorded: DiffsHighlighter = {
    ...highlighter,
    getLanguage: (name) => {
      const grammar = highlighter.getLanguage(name);
      const known = grammars.get(grammar);
      if (known) return known;
      const recording = {
        ...grammar,
        tokenizeLine: (...args: Parameters<typeof grammar.tokenizeLine>) => {
          beforeLine();
          lines.push(args[0]);
          return grammar.tokenizeLine(...args);
        },
      } as typeof grammar;
      grammars.set(grammar, recording);
      return recording;
    },
  };
  return { highlighter: recorded, lines };
}

/** Flatten one HAST result into the text runs the terminal draws. */
function testRuns(result: ReturnType<DiffsHighlighter["codeToHast"]>) {
  const code = result.children[0] as { tagName?: string; children: HastNode[] };
  const lines = code.tagName === "pre" ? (code.children[0] as typeof code).children : code.children;
  return lines
    .filter((line) => line.type === "element")
    .map((line) => collectHastHighlightRuns(line, "dark"));
}

describe("scoped highlighter", () => {
  test("matches Shiki's colors and word diffs in every bundled theme", async () => {
    const scoped = new ScopedHighlighter();

    for (const theme of Object.keys(bundledThemes)) {
      const shiki = await testHighlighter("typescript", theme);
      expect(renderTestDiff(scoped.attach(shiki), theme), theme).toEqual(
        renderTestDiff(shiki, theme),
      );
    }
  });

  test.each([
    ["tsx", "const a = <b class='x'>{ value /* c */ }</b>;\n"],
    ["markdown", "# Title\n\n- item `code`\n  - nested **bold**\n\n```ts\nconst a = 1;\n```\n"],
    ["html", "<style>a { color: red }</style>\n<script>let a = '1';</script>\n"],
    ["python", '"""doc\n\nstring"""\ndef run(x):\n    return f"{x!r}"\n'],
    ["text", "  plain words\n\nstay plain\n"],
  ])("matches Shiki for embedded and multiline %s", async (language, before) => {
    const after = before.replace(/a|item|x|plain/, "changed ").replace(/\n/, "\n\n");
    const shiki = await testHighlighter(language, "github-dark");

    expect(
      renderTestDiff(new ScopedHighlighter().attach(shiki), "github-dark", {
        language,
        before,
        after,
      }),
    ).toEqual(renderTestDiff(shiki, "github-dark", { language, before, after }));
  });

  test("runs the grammar once for a line both sides share, in any theme", async () => {
    const scoped = new ScopedHighlighter();
    const { highlighter, lines } = recordTestGrammarLines(
      await testHighlighter("typescript", "nord"),
    );

    renderTestDiff(scoped.attach(highlighter), "nord");
    expect(lines.filter((line) => line.startsWith("export function add"))).toHaveLength(1);
    expect(lines.filter((line) => line.startsWith("const after"))).toHaveLength(1);

    const tokenized = lines.length;
    await testHighlighter("typescript", "dracula");
    renderTestDiff(scoped.attach(highlighter), "dracula");
    expect(lines).toHaveLength(tokenized);
  });

  test("keeps states apart when only one consumed the end of its line", async () => {
    // `\G` matches at column zero only when the begin rule reached the previous line's end, a
    // difference TextMate's own state equality does not report.
    const shiki = (await createHighlighter({
      themes: ["nord"],
      langs: [
        {
          name: "anchored",
          scopeName: "source.anchored",
          patterns: [
            { begin: "start\\n?", end: "stop", patterns: [{ match: "\\Gword", name: "keyword" }] },
          ],
          repository: {},
        } as never,
      ],
      engine: createOnigurumaEngine(import("shiki/wasm") as never),
    })) as unknown as DiffsHighlighter;
    const scoped = new ScopedHighlighter().attach(shiki);
    const options = { lang: "anchored" as never, theme: "nord" as never };

    for (const code of ["start\nword stop", "start x\nword stop"]) {
      expect(testRuns(scoped.codeToHast(code, options))).toEqual(
        testRuns(shiki.codeToHast(code, options)),
      );
    }
    shiki.dispose();
  });

  test("keeps states apart when only their closing delimiter differs", async () => {
    // Both strings are on the same rule at the same depth; `]=]` ends one and `]==]` the other.
    const code = "a = [=[\nx ]==] y = 1\n]=]\nb = [==[\nx ]==] y = 1\n";
    const shiki = await testHighlighter("lua", "nord");
    const options = { lang: "lua" as never, theme: "nord" as never };

    expect(testRuns(new ScopedHighlighter().attach(shiki).codeToHast(code, options))).toEqual(
      testRuns(shiki.codeToHast(code, options)),
    );
  });

  test("keeps states apart when only the scopes of their contents differ", async () => {
    // One rule names its contents after what it captured, so both states are on the same rule.
    const shiki = (await createHighlighter({
      themes: ["nord"],
      langs: [
        {
          name: "captured",
          scopeName: "source.captured",
          patterns: [{ begin: "open (string|comment)", end: "stop", contentName: "$1" }],
          repository: {},
        } as never,
      ],
      engine: createOnigurumaEngine(import("shiki/wasm") as never),
    })) as unknown as DiffsHighlighter;
    const scoped = new ScopedHighlighter().attach(shiki);
    const options = { lang: "captured" as never, theme: "nord" as never };

    const [asString, asComment] = ["open string\nword stop", "open comment\nword stop"].map(
      (code) => {
        const runs = testRuns(scoped.codeToHast(code, options));
        expect(runs).toEqual(testRuns(shiki.codeToHast(code, options)));
        return runs[1];
      },
    );
    expect(asString).not.toEqual(asComment);
    shiki.dispose();
  });

  test("compares every field TextMate keeps on a rule stack", async () => {
    // The comparison reads private fields, and a renamed one would make different states look equal.
    // When this fails after a dependency upgrade, update `RuleStackFields` and `ruleStacksMatch`.
    const grammar = (await testHighlighter("lua", "nord")).getLanguage("lua");
    const { ruleStack } = grammar.tokenizeLine("a = [=[", null as never);

    expect(Object.keys(ruleStack).sort()).toEqual([
      "_anchorPos",
      "_enterPos",
      "_stackElementBrand",
      "beginRuleCapturedEOL",
      "contentNameScopesList",
      "depth",
      "endRule",
      "nameScopesList",
      "parent",
      "ruleId",
    ]);
  });

  test("stays within its bound while one document is highlighted", async () => {
    const bound = 60_000;
    const scoped = new ScopedHighlighter(bound);
    let peak = 0;
    const { highlighter } = recordTestGrammarLines(await testHighlighter("json", "nord"), () => {
      peak = Math.max(peak, scoped.getRetainedBytes());
    });
    const code = Array.from({ length: 400 }, (_, line) => `[${line}, "text ${line}"],`).join("\n");
    const options = { lang: "json" as never, theme: "nord" as never };

    const runs = testRuns(scoped.attach(highlighter).codeToHast(code, options));

    expect(peak).toBeGreaterThan(bound / 2);
    expect(peak).toBeLessThanOrEqual(bound);
    expect(runs).toEqual(testRuns(highlighter.codeToHast(code, options)));
  });

  test("leaves deeply nested documents to Shiki", async () => {
    // TextMate lists every enclosing scope on each token, so memoizing these costs their square.
    const { highlighter, lines } = recordTestGrammarLines(await testHighlighter("json", "nord"));
    const code = Array.from({ length: 6 }, () => "[".repeat(150)).join("\n");
    const options = { lang: "json" as never, theme: "nord" as never };

    const runs = testRuns(new ScopedHighlighter().attach(highlighter).codeToHast(code, options));

    expect(lines).toHaveLength(2);
    expect(runs).toEqual(testRuns(highlighter.codeToHast(code, options)));
  });

  test.each([
    ["one it memoized whole", ""],
    ["one it handed to Shiki partway through", `\n${"[".repeat(250)}\n1`],
  ])("charges the text its memoized lines keep alive: %s", async (_, ending) => {
    // Few tokens and much text, so the lines' own charges cannot cover it.
    const code = Array.from({ length: 300 }, (_, line) => `"${line}${"x".repeat(900)}"`).join("\n");
    const scoped = new ScopedHighlighter();
    const shiki = await testHighlighter("json", "nord");

    scoped
      .attach(shiki)
      .codeToHast(code + ending, { lang: "json" as never, theme: "nord" as never });

    expect(scoped.getRetainedBytes()).toBeGreaterThan(code.length * 2);
  });

  test("forgets old look-alike states so a hostile file cannot slow every lookup", async () => {
    // Each string has its own closing delimiter, so every state shares one rule and one depth.
    const string = (level: number) => `a = [${"=".repeat(level)}[\nbody\n]${"=".repeat(level)}]`;
    const code = [...Array.from({ length: 40 }, (_, level) => string(level + 1)), string(1)];
    const { highlighter, lines } = recordTestGrammarLines(await testHighlighter("lua", "nord"));
    const options = { lang: "lua" as never, theme: "nord" as never };

    const runs = testRuns(
      new ScopedHighlighter().attach(highlighter).codeToHast(code.join("\n"), options),
    );

    // The first string's state was dropped by the time it returns, so its body runs again.
    expect(lines.filter((line) => line === "body")).toHaveLength(41);
    expect(runs).toEqual(testRuns(highlighter.codeToHast(code.join("\n"), options)));
  });

  test("starts over once the retained lines exceed the bound", async () => {
    const scoped = new ScopedHighlighter(4_000);
    const { highlighter, lines } = recordTestGrammarLines(
      await testHighlighter("typescript", "nord"),
    );
    const expected = renderTestDiff(highlighter, "nord");

    renderTestDiff(scoped.attach(highlighter), "nord");
    expect(scoped.getRetainedBytes()).toBeLessThanOrEqual(4_000);

    const tokenized = lines.length;
    expect(renderTestDiff(scoped.attach(highlighter), "nord")).toEqual(expected);
    expect(lines.length).toBeGreaterThan(tokenized);
  });
});

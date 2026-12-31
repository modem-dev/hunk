# CJK and Unicode conformance

Checks that Hunk draws CJK, combining, and emoji text without losing it or moving the diff layout,
and runs other diff tools over the same text.

```bash
bun run test:cjk                # Hunk conformance; Linux, no network, about 20 seconds
bun run bench:cjk-competitors   # Git, Hunk, and any other supported tool on PATH
bun run generate:cjk-manifest   # after editing corpus.ts
```

Neither command runs in CI.

## Corpus

`corpus.ts` holds the lines, the file changes, and a hand-declared cell width for every non-ASCII
glyph. It writes them to a Git repository with a fixed author and date. `manifest.json` is the same
data for tools that cannot import TypeScript, plus the Git tree ids that a correct copy of the
fixture must have. Every line starts with `[id] ` so a checker can find it on any screen.

## What counts as wrong

- A **failure** is wrong for any reader: text lost, altered, or duplicated, a cluster cut by a
  control sequence, a path that does not show its real name, or a diff rail that is not where the
  ASCII rows have it.
- A **difference** is intact text in other columns than declared. Tools and terminals may choose
  that.
- **Performance** is reported only by the competitor run and never decides correctness.

`hunk.test.ts` reads the final cell grid of a real PTY session. Its `KNOWN_DEFECTS` list records
Hunk's current failures. The suite fails on a finding that is not listed, and also when a listed one
disappears, so remove the entry together with the fix.

## Competitor runs

Results go to `benchmarks/results/cjk/` (ignored by Git): `report.json` with versions, commands,
findings, raw samples, medians, and p95, and `<tool>.ansi` with the raw output. TUIs also get
`<tool>.screen.txt`.

Filters (Git, delta, difftastic) are timed to EOF on a larger copy of the corpus, with peak memory.
TUIs (Hunk, lumen, diffnav) are timed to a stable first screen and per Down key. Do not compare the
two groups. The text checks cover filters; for a TUI the script checks only control sequences inside
clusters, so read its saved screen before saying anything about its layout.

The delta, difftastic, lumen, and diffnav invocations were written from their documentation and have
not yet been run against real binaries. Read the raw output before trusting a finding, and record
exact versions, because the script reports whichever version is installed rather than pinning one.

## Before a public claim

These results describe one emulator, the Ghostty core behind the PTY harness, with grapheme
clustering (mode 2027) on and ambiguous characters narrow. A public "best in class" claim also needs
the corpus checked in:

| Terminal         | Ambiguous narrow | Ambiguous wide |
| ---------------- | ---------------- | -------------- |
| Ghostty core PTY | this suite       | not covered    |
| kitty            | manual           | manual         |
| WezTerm          | manual           | manual         |
| iTerm2           | manual           | manual         |
| Windows Terminal | manual           | manual         |

For each, record the terminal version, font, ambiguous-width setting, and whether mode 2027 is on.
Check that the rails stay vertical and that every line of the corpus is intact. Screenshots support a
result but do not replace the cell-grid check.

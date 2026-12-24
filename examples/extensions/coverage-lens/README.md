# Coverage lens extension

Shows, on the diff itself, which added lines no test ran and which carry linter or scanner findings. It reads reports your tools already wrote and never runs a test or a linter.

```bash
bun test --coverage --coverage-reporter=lcov
bun run packages/hunk/src/main.tsx -- diff --extension ./examples/extensions/coverage-lens
```

- Untested added lines and findings are marked in place.
- The status line totals the changed lines, such as `41/52 changed lines tested · 3 findings`.
- `F8` and `F7` visit the next and previous marked line, and the status line says what is there.
- `F9` lists every stop. Click one to go to it.
- **Extensions → Toggle coverage and finding marks** hides the marks. **Reload coverage and SARIF reports** reads the files again, as does Hunk's own refresh.

## Configuration

```toml
[extension.coverage-lens]
lcov = ["coverage/lcov.info", "packages/api/coverage/lcov.info"]
sarif = "reports/eslint.sarif"
```

Each setting takes a path or a list of up to eight. Without them the extension looks for `coverage/lcov.info`, `lcov.info`, `results.sarif`, and `reports/results.sarif`. A default that does not exist is ignored; a path you set yourself is reported when it is missing.

A repository can set these values, so a report outside the repository is refused, including one reached through `..` or a symlink. LCOV files are limited to 32 MiB and SARIF files to 16 MiB.

## When marks are withheld

Reports name lines by number. The extension skips a report for a file, and says so in the status line and the list, when:

- the file changed after the report was written; or
- the review shows different text than the working tree, as when `hunk show` opens an older commit.

`hunk show`, range, and patch reviews therefore work whenever they show the same text as the checkout.

This check relies on modification times. A report downloaded from CI is newer than your files even if it describes another commit, and a fresh checkout makes every file newer than an older report. Editing a test does not mark coverage as outdated, because the source lines have not moved.

## Reading the numbers

- Only added lines that the report measures are counted. Blank lines, types, and comments usually are not.
- Many tools leave a file out of the report when no test loads it. Such a file is listed as missing from coverage rather than counted as tested.
- Suppressed, passed, and already fixed SARIF results are ignored, as are findings on lines the change did not add.
- Absolute paths recorded on another machine do not match this checkout.

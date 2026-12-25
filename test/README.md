# Test layout

Most unit tests are colocated with the source they cover. The top-level `test/` tree holds tests
that cross module, process, repository, runtime, or terminal boundaries.

## Structure

```text
test/
  helpers/                 shared test-only builders, fixtures, and colocated helper tests
  fixtures/                runtime-neutral cross-process fixtures
  cli/                     black-box CLI contracts
  session/                 daemon, broker, and session CLI flows
  review-conformance/      shared semantic fixtures and consumer projections
  session-broker-node/     real Node adapter conformance
  session-broker-runtime/  shared Bun/Node connection fixtures
  pty/                     live PTY-driven UI integration
  cjk-conformance/         opt-in CJK/Unicode corpus, cell-grid checks, and known defects
  smoke/                   opt-in terminal transcript checks
  web/                     Playwright checks of the daemon-served browser review page
```

## Placement

- Keep a test beside one module or helper when it can exercise that owner directly.
- Put shared unit-test builders in `test/helpers/` and name them explicitly as test-only helpers.
- Use `test/cli/` for spawned entrypoint behavior such as help, version, pager fallback, and errors.
- Use `test/session/` for cross-process daemon, broker, and session CLI flows.
- Use `test/review-conformance/` for hand-authored review semantics and every registered consumer's
  real projection.
- Use `test/session-broker-node/`, `test/session-broker-runtime/`, and `test/fixtures/` for portable
  broker adapter behavior and shared cross-runtime fixtures.
- Use `test/pty/` for resize, navigation, mouse, layout, scrolling, and note visibility in a live UI.
- Use `test/cjk-conformance/` for text whose terminal width or cluster boundaries matter; add the
  line to its corpus so Hunk and other tools are checked against the same declared widths.
- Use `test/smoke/` for transcript-level rendering checks on a real TTY.
- Use `test/web/` for the browser review page in real Chromium against a real daemon and session.

## Commands and coverage

| Command                                 | Coverage                                                                                                                                |
| --------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| `bun run test`                          | `packages/`, `scripts/`, `examples/`, `test/cli/`, `test/helpers/`, and `test/session/`, as defined by `scripts/test/run-test-suite.ts` |
| `bun run test:windows`                  | Windows platform, process, VCS, CLI, and packaging coverage; Linux owns the terminal UI semantic suite                                  |
| `bun test ./test/review-conformance`    | Shared review fixtures and registered consumer projections                                                                              |
| `bun run test:session-broker-node`      | Real Node listener/adapter conformance using the checked-in cross-runtime fixtures                                                      |
| `bun run test:integration`              | PTY-backed tests under `test/pty/`                                                                                                      |
| `bun run test:cjk`                      | Opt-in, Linux-only CJK/Unicode conformance under `test/cjk-conformance/`; about 20 seconds, not run in CI                               |
| `bun run test:tty-smoke`                | Opt-in real-TTY smoke tests under `test/smoke/`                                                                                         |
| `bun run build:web && bun run test:web` | Playwright tests under `test/web/` (`*.e2e.ts`) against a daemon and session from source; builds the page first                         |
| `bun run test:coverage`                 | The default suite with per-shard lcov output under `coverage/bun`                                                                       |
| `bun run test:web:coverage`             | The Playwright suite with browser line coverage under `coverage/web`; builds the page with source maps first                            |
| `bun run coverage:report`               | Merges recorded coverage, prints per-area line totals, and writes `coverage/lcov.info`                                                  |
| `bun run test:install-vm`               | Opt-in Firecracker install compatibility scenarios under `test/cli/install-vm/`                                                         |
| `bun run vm:shell [-- --with-hunk]`     | Disposable Ubuntu Firecracker shell, optionally with a fresh local Hunk build                                                           |

## Line coverage

CI requires at least 90% line coverage of the runtime source under `packages/*/src`. The total
counts every runtime module, including ones no test imports, and combines two measurements:

```sh
bun run test:coverage       # the default suite; one lcov file per shard in coverage/bun
bun run test:web:coverage   # the Playwright suite; browser V8 coverage in coverage/web
bun run coverage:report     # merge both, print per-area totals, write coverage/lcov.info
```

`coverage:report` accepts `--min <percent>` (CI passes `--min 90`) and `--top <n>` for the
number of least-covered files it lists. Each suite's coverage is optional locally: the report
merges whatever `*.info` files exist under `coverage/`, so a run without the browser suite reports
the browser client as uncovered. jj and Sapling tests skip when those tools are missing, which
lowers their packages' totals; CI installs both. Code that runs only in spawned processes (CLI,
session, PTY, and smoke tests) is not measured. The browser build maps no position for some lines it
runs, such as imports it inlines, so browser-only modules read slightly low.

CI runs both instrumented suites in their own jobs, beside the regular jobs that run the same
suites uninstrumented. The regular jobs decide whether tests pass; an instrumented failure, which
the slower execution can provoke, is reported as a warning and only lowers the measured total.
The `test:coverage` script raises Bun's per-test timeout to 20 seconds for the same reason.

Browser suites import `test` and `expect` from `test/web/webTest.ts`, which records coverage for
every page when `HUNK_WEB_COVERAGE_DIR` is set; `test/web/webTest.test.ts` enforces that import.

npm extension installation tests require npm/Node.js and use a disposable loopback registry
with real tarballs, not public npm. To exercise both the source CLI and a compiled binary:

```sh
bun run build:bin
HUNK_TEST_BINARY="$PWD/dist/hunk" bun test test/cli/npm-extension-install.test.ts
```

`HUNK_TEST_BINARY` is optional; the source CLI case runs in the default suite. On Windows,
set that environment variable to the absolute path of `dist/hunk.exe` before running Bun.

The dedicated trees are not selected directly by `bun run test`, though package tests import some
shared runtime fixtures. Run the commands that match the changed behavior; omission from the default
suite does not mean another command covers it.

## Shell completion compatibility

`test/pty/shell-completion-integration.test.ts` presses Tab in real Bash Readline and Zsh ZLE
sessions. It covers standalone Bash, Bash with an installed `bash-completion` helper, and sourced
and autoloaded Zsh scripts. The fixture's `hunk` shell function only records the resulting
arguments; it never launches the application. These tests are Unix-only and skip missing shells.

Run them directly with:

```bash
bun test test/pty/shell-completion-integration.test.ts
```

Set `HUNK_TEST_BASH_COMPLETION` to test a helper installed outside the detected system/Homebrew
locations. To verify standalone compatibility with a particular Bash executable, including
macOS's Bash 3.2, use:

```bash
HUNK_TEST_BASH_EXECUTABLE=/bin/bash bun test \
  packages/hunk/src/app/shellCompletion.test.ts \
  test/pty/shell-completion-integration.test.ts \
  --test-name-pattern 'shell completion scripts|bash standalone'
```

Replace `/bin/bash` with the desired executable. Run the helper-backed case with the Bash version
supported by that installed helper; modern `bash-completion` versions may themselves require
Bash 4 or newer.

The Windows suite omits the platform-neutral terminal UI semantic tree, which the Linux suite covers,
then runs the focused UI tests for worker startup, editor commands, and workspace path safety. Add new
UI tests to the `windows-ui` group when their behavior depends on Windows platform boundaries.

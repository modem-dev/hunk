# Changelog

## 0.27.0

### Minor Changes

- [#1422](https://github.com/modem-dev/hunk/pull/1422) [`bd20fa4`](https://github.com/modem-dev/hunk/commit/bd20fa45ab13b192e568f93b19febd580c07048b) - Add `hunk open <file> --web` to view a complete file in the browser and write notes on any of its lines.

- [#1419](https://github.com/modem-dev/hunk/pull/1419) [`77591ee`](https://github.com/modem-dev/hunk/commit/77591ee5b5783e653c4d97c3bd4138c12e9e63b5) - Local tools can embed the browser review: set `HUNK_REVIEW_FRAME_ORIGINS` to the loopback origins allowed to show the page in a frame.

- [#1487](https://github.com/modem-dev/hunk/pull/1487) [`6c695f2`](https://github.com/modem-dev/hunk/commit/6c695f22405cedf8f5ad8affdf2ce7216097fa25) - The browser review marks changed lines with `+` and `-`, as the terminal does, and keeps its switches, selections, and connection state visible in forced-colors (high contrast) modes.

- [#1484](https://github.com/modem-dev/hunk/pull/1484) [`1fa531f`](https://github.com/modem-dev/hunk/commit/1fa531f044a95d082da221cf685a67330c5acf7e) - Copy the selected hunk's raw diff text from the browser review with `Y`, as in the terminal.

- [#1505](https://github.com/modem-dev/hunk/pull/1505) [`4be775e`](https://github.com/modem-dev/hunk/commit/4be775ef3a4d8fc336766915bd71c43a307188c3) - In the browser review, a row of collapsed unchanged lines now names the function or section the next hunk is in, as the terminal's hunk headers do.

- [#1466](https://github.com/modem-dev/hunk/pull/1466) [`15808a2`](https://github.com/modem-dev/hunk/commit/15808a267f93f3ca10d0ddc0424f5a334c0b341b) - Show the pull request, commit, or comparison under review at the top of the browser review page, as the terminal does.

### Patch Changes

- [#1450](https://github.com/modem-dev/hunk/pull/1450) [`88529ab`](https://github.com/modem-dev/hunk/commit/88529abb7f6cf8e9800c1c03e6c5ef7980db8c58) - Keep an extension pane that uses `available` active when you move to another file it accepts.

- [#1494](https://github.com/modem-dev/hunk/pull/1494) [`6d5786b`](https://github.com/modem-dev/hunk/commit/6d5786b0ed8b1f1a8f2e75f231c600a604d46da4) - Review commits with `hunk show`, `hunk diff <from> <to>` and `hunk log` in a bare repository.

- [#1474](https://github.com/modem-dev/hunk/pull/1474) [`02f1e26`](https://github.com/modem-dev/hunk/commit/02f1e26a01ef4b21e389d7b90a627394045ad24d) - Show files whose diff has blank unchanged lines when Git's `diff.suppressBlankEmpty` is on or a tool trimmed the patch's trailing spaces.

- [#1536](https://github.com/modem-dev/hunk/pull/1536) [`ace376e`](https://github.com/modem-dev/hunk/commit/ace376e24b238a0b35cd32421cd3b260191a25aa) - Keep unwrapped rows aligned when a changed character is part of an emoji, and stop drawing hidden text in the last cell when a wide character does not fit.

- [#1489](https://github.com/modem-dev/hunk/pull/1489) [`8c52c8a`](https://github.com/modem-dev/hunk/commit/8c52c8a7706f2c1e0c538ec91dd6966c6c4b9b23) - List a renamed file's comments when `hunk session comment list --file` names its previous path.

- [#1533](https://github.com/modem-dev/hunk/pull/1533) [`7610b65`](https://github.com/modem-dev/hunk/commit/7610b65d0cc5c5cb43ee81ff472220a472508ad1) - Reject review event frames whose event ID names a different generation or revision than the frame's own fields.

- [#1523](https://github.com/modem-dev/hunk/pull/1523) [`90ebedc`](https://github.com/modem-dev/hunk/commit/90ebedccba61eda113b437833f828aa21590faff) - Keep config files valid when Hunk saves view preferences next to quoted keys, multi-line arrays, or multi-line strings.

- [#1472](https://github.com/modem-dev/hunk/pull/1472) [`35a46c9`](https://github.com/modem-dev/hunk/commit/35a46c9cab4b2c1b4e23f8bc9e156120a1dce885) - Copy the text that long lines hide past the edges of the unwrapped view when you copy a keyboard selection, a triple-clicked line, or the lines inside a multi-line drag.

- [#1500](https://github.com/modem-dev/hunk/pull/1500) [`68b5904`](https://github.com/modem-dev/hunk/commit/68b5904279e250716cf2dc484b354e32687f3b13) - Make `ctrl+j` key bindings work in terminals without the Kitty keyboard protocol and `cmd` bindings work in terminals that report the Command key, and stop Command shortcuts such as Cmd+C from running single-letter commands.

- [#1429](https://github.com/modem-dev/hunk/pull/1429) [`9397241`](https://github.com/modem-dev/hunk/commit/9397241ccd1462783236a180184c59db3ba6cc13) - Keep session comments, navigation and agent notes on the requested file when the diff also contains a copy of it.

- [#1420](https://github.com/modem-dev/hunk/pull/1420) [`25aa843`](https://github.com/modem-dev/hunk/commit/25aa84324123172bb9aea1eb71ef2ecc510a6789) - Keep an open note draft editable, with its cursor in place, when the terminal is resized.

- [#1501](https://github.com/modem-dev/hunk/pull/1501) [`e526d2c`](https://github.com/modem-dev/hunk/commit/e526d2cbdcd3e0ec57d2dfaea13fa0a3d95d6c8c) - Treat `return` and `enter` as the same key in `[keybindings]`, so a command you bind to `return` takes the key from the command that held `enter`.

- [#1502](https://github.com/modem-dev/hunk/pull/1502) [`e426930`](https://github.com/modem-dev/hunk/commit/e426930f2fa5c7b54a91220e5263989b03011ad1) - Deliver arrays, maps, dates, and class instances sent with `events.emit` to other extensions intact instead of as plain objects.

- [#1470](https://github.com/modem-dev/hunk/pull/1470) [`6735e87`](https://github.com/modem-dev/hunk/commit/6735e8750e03eebe19b2045ad45163cb47013da8) - Keep `hunk extension install` and `hunk extension update` from changing your own repository's branch or index when they run from a Git hook or alias.

- [#1503](https://github.com/modem-dev/hunk/pull/1503) [`5821073`](https://github.com/modem-dev/hunk/commit/5821073643728cbe8bcf37e6144526f63208310c) - Keep updating the remaining extensions when `hunk extension update` cannot reach one install's source, then report the failure and exit with status 1.

- [#1437](https://github.com/modem-dev/hunk/pull/1437) [`e9501b1`](https://github.com/modem-dev/hunk/commit/e9501b17e9b3540272e93582451bb4181c3c1c87) - Start every command in the prebuilt binary faster: `hunk pager`, `hunk session` commands, and `--help` return in a fraction of the time, and reviews paint their first frame sooner.

- [#1436](https://github.com/modem-dev/hunk/pull/1436) [`0dc2f73`](https://github.com/modem-dev/hunk/commit/0dc2f734daec76d78ec5369a478e796d9a49590c) - Open direct file comparisons with many changed lines much faster, and load large patches faster.

- [#1455](https://github.com/modem-dev/hunk/pull/1455) [`45a0fb5`](https://github.com/modem-dev/hunk/commit/45a0fb529ff59977126343ad51b109e45341c366) - Add comments to a review that already holds many without a growing delay.

- [#1459](https://github.com/modem-dev/hunk/pull/1459) [`00f72db`](https://github.com/modem-dev/hunk/commit/00f72db6a340610180bd0d9fabf8a0154df700bc) - Step between search matches and toggle notes faster in reviews with many files.

- [#1478](https://github.com/modem-dev/hunk/pull/1478) [`dcf934b`](https://github.com/modem-dev/hunk/commit/dcf934b3dd0506f8132dbf7bb7be0f43b5299d56) - Show changes between two files that are not UTF-8, such as Latin-1 text, and changes that only add or remove a byte order mark, instead of an empty diff.

- [#1488](https://github.com/modem-dev/hunk/pull/1488) [`7785044`](https://github.com/modem-dev/hunk/commit/7785044c4f1f9b9de39823a6b817d5f1189fda66) - Scroll to the new note, not just the top of its hunk, when an agent runs `hunk session comment add --focus` or `comment apply --focus`.

- [#1476](https://github.com/modem-dev/hunk/pull/1476) [`2ce351f`](https://github.com/modem-dev/hunk/commit/2ce351faf5001db270596621f9974737809559f2) - Keep every file in Git reviews opened from a subdirectory when `diff.relative` is set, stop showing large files twice there, and stop marking every changed line as moved when your Git diff colors are cyan or magenta.

- [#1443](https://github.com/modem-dev/hunk/pull/1443) [`e0bf667`](https://github.com/modem-dev/hunk/commit/e0bf6671e2ca026c720a319ccb54cb484511e865) - Keep an extension pane from rendering for a file its `available` turned down, so it returns when you go back to one it accepts.

- [#1537](https://github.com/modem-dev/hunk/pull/1537) [`6bbd07a`](https://github.com/modem-dev/hunk/commit/6bbd07abb1c07494b06aaa8d2e261116d90db451) - Keep the split view aligned on lines that contain halfwidth kana with sound marks, such as `ｶﾞ`.

- [#1446](https://github.com/modem-dev/hunk/pull/1446) [`f46eefd`](https://github.com/modem-dev/hunk/commit/f46eefd46e922de5b29b8221beb3e69583104922) - Color the files on screen before ones already scrolled past, and have colors ready sooner after jumping to either end or previewing the next theme.

- [#1493](https://github.com/modem-dev/hunk/pull/1493) [`a57dfa7`](https://github.com/modem-dev/hunk/commit/a57dfa722279381c76413210325adc2078b25512) - Show commit messages and authors correctly in `hunk log` and commit reviews when Git's `i18n.logOutputEncoding` is not UTF-8.

- [#1498](https://github.com/modem-dev/hunk/pull/1498) [`1bc21b0`](https://github.com/modem-dev/hunk/commit/1bc21b0a162ae54215df636e4d3525bd4594da38) - Keep the blank lines at the end of a file's last hunk when copying it, so the copied hunk still applies.

- [#1499](https://github.com/modem-dev/hunk/pull/1499) [`86587b2`](https://github.com/modem-dev/hunk/commit/86587b2ae2a0951639fecf7a28d9a1fa1eddfb0a) - Show the function name in a hunk header once instead of twice.

- [#1562](https://github.com/modem-dev/hunk/pull/1562) [`33fa3ae`](https://github.com/modem-dev/hunk/commit/33fa3ae1ec0bf9edf2f755e2f607aa41d3480271) - Stop loading `.env` and `bunfig.toml` files from the directory Hunk is started in.

- [#1442](https://github.com/modem-dev/hunk/pull/1442) [`d24401f`](https://github.com/modem-dev/hunk/commit/d24401ff5e6c140535c22113b061c146824384b8) - Open the theme selector, agent skill, and feedback dialogs immediately instead of a third of a second after the key.

- [#1441](https://github.com/modem-dev/hunk/pull/1441) [`e913f99`](https://github.com/modem-dev/hunk/commit/e913f99c05b5124cdc592ae0e94aaa150115c969) - Switch layouts, wrap lines, toggle line numbers, preview themes, and resize large reviews much faster, using a fraction of the memory.

- [#1477](https://github.com/modem-dev/hunk/pull/1477) [`1b0d992`](https://github.com/modem-dev/hunk/commit/1b0d992f2f37c07d65d6c0f0bb6aac9063edbd5e) - Show renamed files in Jujutsu reviews as renames, with their previous path and expandable original source.

- [#1377](https://github.com/modem-dev/hunk/pull/1377) [`85bfd7f`](https://github.com/modem-dev/hunk/commit/85bfd7fc95f92f1a5cf5c6d3dd0ec79de4bbc152) - Keep the note editor responsive when the working tree changes and refresh the diff after the draft is saved or canceled.

- [#1449](https://github.com/modem-dev/hunk/pull/1449) [`127a01f`](https://github.com/modem-dev/hunk/commit/127a01f4653ca723e6ac95a66315af7d51aa1269) - Keep an open note draft on screen when a live reply lands above it.

- [#1492](https://github.com/modem-dev/hunk/pull/1492) [`8af04a1`](https://github.com/modem-dev/hunk/commit/8af04a1472750949da2ac156f966f84f00906974) - Resolve `hunk log -- <path>` against the current directory, so running it from a subdirectory shows that path's history instead of a same-named path at the repository root.

- [#1486](https://github.com/modem-dev/hunk/pull/1486) [`ac870e2`](https://github.com/modem-dev/hunk/commit/ac870e224c5499aefc9e0686eb3e482feb0d8c43) - Accept `hunk session` comments longer than 4,096 characters, up to the size any other review note may have.

  The terminal shows the first 500 rows of a very long note and says how many more there are.

- [#1532](https://github.com/modem-dev/hunk/pull/1532) [`c613c24`](https://github.com/modem-dev/hunk/commit/c613c249af2b2b65a449d03c2075ba16695c191f) - Accept the full safe-integer revision range when resuming browser review event streams.

- [#1560](https://github.com/modem-dev/hunk/pull/1560) [`31158ce`](https://github.com/modem-dev/hunk/commit/31158ce1114ebf5af6ad5e6168bce6085891cb73) - Reduce work on the first terminal frame by waiting for the measured viewport before mounting offscreen rows and skipping empty highlight updates.

- [#1434](https://github.com/modem-dev/hunk/pull/1434) [`3038150`](https://github.com/modem-dev/hunk/commit/3038150e90779d7ff30e4d95bfdd6a986b9ac98d) - Keep moved-line colors on the right file when the diff also contains several files with merge conflicts.

- [#1508](https://github.com/modem-dev/hunk/pull/1508) [`07faeee`](https://github.com/modem-dev/hunk/commit/07faeee81948c3abb178ac6369e4af29f070b185) - Name the temporary directory and the fix when Hunk cannot load its terminal UI because that directory is missing, not writable, full, or mounted `noexec`.

- [#1456](https://github.com/modem-dev/hunk/pull/1456) [`9610688`](https://github.com/modem-dev/hunk/commit/9610688a5a9bd475b68578695e2a5947883d5fb0) - Keep review notes beside their code after a reload when edits elsewhere only shift the lines they are on.

- [#1440](https://github.com/modem-dev/hunk/pull/1440) [`0a9abcf`](https://github.com/modem-dev/hunk/commit/0a9abcf73b4092c2bbc3ae8ecf52c591b583fe5e) - Stop Hunk itself, not only its launcher, when another program ends an npm-installed `hunk`.

- [#1438](https://github.com/modem-dev/hunk/pull/1438) [`1714242`](https://github.com/modem-dev/hunk/commit/1714242ec58b5b96be534c631041e810885023a7) - Show the right file name and changes when a rename adds or removes accented or other non-ASCII characters.

- [#1546](https://github.com/modem-dev/hunk/pull/1546) [`ffebdbe`](https://github.com/modem-dev/hunk/commit/ffebdbef229e0a81922c17733cf5c39777acf001) - Step between lines and hunks faster in large reviews.

- [#1447](https://github.com/modem-dev/hunk/pull/1447) [`7db74b2`](https://github.com/modem-dev/hunk/commit/7db74b207472c50618de5cd6f4835a6f94faa998) - Open reviews sooner by loading the interface while Git is still producing the diff.

- [#1447](https://github.com/modem-dev/hunk/pull/1447) [`7db74b2`](https://github.com/modem-dev/hunk/commit/7db74b207472c50618de5cd6f4835a6f94faa998) - Open Git reviews sooner by collecting the patch and the diff stats at the same time.

- [#1560](https://github.com/modem-dev/hunk/pull/1560) [`31158ce`](https://github.com/modem-dev/hunk/commit/31158ce1114ebf5af6ad5e6168bce6085891cb73) - Open small working-tree reviews faster by loading only the patch parser and language helpers while Git runs.

- [#1448](https://github.com/modem-dev/hunk/pull/1448) [`e03c4fc`](https://github.com/modem-dev/hunk/commit/e03c4fc2f5876ace958bb8c1f5cb69c3d9992e0a) - Open large patches faster by no longer splitting unchanged patch text into lines and joining it again.

- [#1549](https://github.com/modem-dev/hunk/pull/1549) [`4abb06a`](https://github.com/modem-dev/hunk/commit/4abb06a164988295b9ca522044615daafd3fd22e) - Use the host's `COLUMNS` value to size static diffs when a pipe gives Hunk no terminal width, so split rows fit the LazyGit panel.

- [`6df59b5`](https://github.com/modem-dev/hunk/commit/6df59b504515a4dc6ce57b801a4924c0d8eecaf9) - Preserve review selection when deleting a note: deleting a reply selects its parent note and deleting a top-level note selects the line directly above it.

- [#1471](https://github.com/modem-dev/hunk/pull/1471) [`44153d0`](https://github.com/modem-dev/hunk/commit/44153d0fc54efd1dd208d21d7b2bb351e1061c47) - Keep the search and filter prompts accepting keys after help closes over them or empty space in a pane is clicked.

- [#1413](https://github.com/modem-dev/hunk/pull/1413) [`cd47c07`](https://github.com/modem-dev/hunk/commit/cd47c0766e71abed5a4dafce99f27cdc970d33b4) - Name the browser tab after the review in `--web`, so several open previews can be told apart.

- [#867](https://github.com/modem-dev/hunk/pull/867) [`b5b25da`](https://github.com/modem-dev/hunk/commit/b5b25dad270a567eb37ecd98687af66fb0deae8d) - Keep moved-line classification aligned when a diff hunk adds or removes a line whose content begins with `++` or `--`.

- [#1528](https://github.com/modem-dev/hunk/pull/1528) [`35a369d`](https://github.com/modem-dev/hunk/commit/35a369d260cf5c42f0420a56b328837a6ce752ce) - Render requested patch bodies in human-readable `hunk session review --include-patch` output and omit the empty `Notes:` section when a review has no notes.

- [#1543](https://github.com/modem-dev/hunk/pull/1543) [`7ba9011`](https://github.com/modem-dev/hunk/commit/7ba9011bf3d5c1e7b6008b62ff697ec035bec348) - Preview themes faster in large reviews by recoloring the visible rows first.

- [#1381](https://github.com/modem-dev/hunk/pull/1381) [`2122557`](https://github.com/modem-dev/hunk/commit/2122557a0def2ceb0ef9dab8ae4559d91bd4162a) - Keep inline notes and keyboard navigation aligned when a note moves to a different line or hunk without changing its text.

- [#1524](https://github.com/modem-dev/hunk/pull/1524) [`1568eb4`](https://github.com/modem-dev/hunk/commit/1568eb4acbe4b6f0c9b864b9fad7610f331002ff) - Reject malformed configured and extension key chords instead of silently rebinding them after empty `+` segments.

- [#1483](https://github.com/modem-dev/hunk/pull/1483) [`6589705`](https://github.com/modem-dev/hunk/commit/6589705f761685a48c1c4e3632c1d1d05d9db426) - Keep comments and the selected hunk visible to `hunk session` commands while a review reloads, and report the kept selection from `hunk session reload`.

- [#1543](https://github.com/modem-dev/hunk/pull/1543) [`7ba9011`](https://github.com/modem-dev/hunk/commit/7ba9011bf3d5c1e7b6008b62ff697ec035bec348) - Resize the terminal and toggle line numbers or hunk headers faster by redrawing the visible rows first.

- [#1497](https://github.com/modem-dev/hunk/pull/1497) [`8cba453`](https://github.com/modem-dev/hunk/commit/8cba4531d288c5c1e7731e41ba2cefee5a48a8b8) - Show the right file names in patches made with `git diff -R`.

- [#1469](https://github.com/modem-dev/hunk/pull/1469) [`a1d6ffe`](https://github.com/modem-dev/hunk/commit/a1d6ffe4243e340549ef66f3b780fcee394e279f) - Remove terminal control sequences from error messages and from `hunk session` comment and note listings. Long text full of unfinished sequences no longer freezes Hunk.

- [#1480](https://github.com/modem-dev/hunk/pull/1480) [`98c8319`](https://github.com/modem-dev/hunk/commit/98c83190b20f313a9f01e1b0bc1af8ef18edac55) - Save only the view preferences listed in the quit prompt, so one-off flags and personal settings no longer end up in your config or a repository's `.hunk/config.toml`.

- [#1485](https://github.com/modem-dev/hunk/pull/1485) [`48286da`](https://github.com/modem-dev/hunk/commit/48286da1a5872321aebc84be73ba2fae53094cd0) - Wait for slow `hunk session` commands, such as reloading a large review, instead of reporting a timeout after five seconds while they still succeed.

- [#1491](https://github.com/modem-dev/hunk/pull/1491) [`3f7c355`](https://github.com/modem-dev/hunk/commit/3f7c3554e2ba68aa22bd671c0f7ca2a8ec2a872c) - Find the live session when `hunk session reload --session-path` goes through a symlink.

- [#1551](https://github.com/modem-dev/hunk/pull/1551) [`31b921a`](https://github.com/modem-dev/hunk/commit/31b921a8c88a3a175e2206afb56a93fa7f5285b1) - Keep the review open when `hunk session reload` would discard a draft comment so you can save or cancel it first.

- [#1444](https://github.com/modem-dev/hunk/pull/1444) [`5555999`](https://github.com/modem-dev/hunk/commit/55559991e0c35779176f8e83cd9a0d221633ebcf) - Draw the first frame of large reviews sooner by preparing the review once instead of twice.

- [#1446](https://github.com/modem-dev/hunk/pull/1446) [`f46eefd`](https://github.com/modem-dev/hunk/commit/f46eefd46e922de5b29b8221beb3e69583104922) - Color syntax sooner after jumping, reloading, or previewing a theme by reusing each line's parsed tokens across both sides of a diff and across themes.

- [#1384](https://github.com/modem-dev/hunk/pull/1384) [`f2332f0`](https://github.com/modem-dev/hunk/commit/f2332f0ae3f72b88fefdc3966321044ca63a0641) - Keep filenames readable in the Files sidebar when the folder tree is nested deeper than the sidebar is wide, instead of showing only `…`.

- [#1392](https://github.com/modem-dev/hunk/pull/1392) [`045b7e9`](https://github.com/modem-dev/hunk/commit/045b7e9e4df09bee70afdeed4f06559a107a7ee2) - Keep the sidebar's selected file following the review stream when scrolling moves a selected note out of view.

- [#1441](https://github.com/modem-dev/hunk/pull/1441) [`e913f99`](https://github.com/modem-dev/hunk/commit/e913f99c05b5124cdc592ae0e94aaa150115c969) - Keep the current line highlighted when showing or hiding the sidebar near the end of a wrapped review.

- [#1531](https://github.com/modem-dev/hunk/pull/1531) [`5e6cec8`](https://github.com/modem-dev/hunk/commit/5e6cec842aa0e6ae391850e9ed7159c12d07defc) - Show small Git diffs in large tracked files while keeping oversized patches collapsed.

- [#1496](https://github.com/modem-dev/hunk/pull/1496) [`fc01a43`](https://github.com/modem-dev/hunk/commit/fc01a43dec398d312d4c600a62fa1da4b55c72f0) - Accept a stash number in `hunk stash show`, such as `hunk stash show 1`.

- [#1529](https://github.com/modem-dev/hunk/pull/1529) [`63eac97`](https://github.com/modem-dev/hunk/commit/63eac97ce04aa1325d750603a53b06b69f9e4af5) - `hunk status` no longer fails after `git rm --cached` when the file is still on disk. The file is listed once, as deleted (staged) and untracked (unstaged).

- [#1393](https://github.com/modem-dev/hunk/pull/1393) [`d047c77`](https://github.com/modem-dev/hunk/commit/d047c77eabc8af6da1498b7ff0817c3dc6877a71) - A line step (`↓`/`j` or `↑`/`k`) pressed right after hunk or file navigation now moves from where that navigation landed, instead of snapping the current line and viewport back to the previous hunk.

- [#1546](https://github.com/modem-dev/hunk/pull/1546) [`ffebdbe`](https://github.com/modem-dev/hunk/commit/ffebdbef229e0a81922c17733cf5c39777acf001) - Step through a review without redrawing side panes whose content did not change. An extension pane that shows state of its own has to subscribe to it, as the extension guide describes.

- [#1475](https://github.com/modem-dev/hunk/pull/1475) [`d9ff380`](https://github.com/modem-dev/hunk/commit/d9ff380bdab8d1d2e963e243ed0971f2487c6383) - Show submodule updates in Git reviews when `diff.submodule` is set to `log` instead of leaving them out.

- [#1495](https://github.com/modem-dev/hunk/pull/1495) [`cf42bb5`](https://github.com/modem-dev/hunk/commit/cf42bb5c52499315e3c7b8a83edf0643c612a30a) - Stop printing "failed to read Git source" errors when a diff includes a submodule or a conflicted file.

- [#1504](https://github.com/modem-dev/hunk/pull/1504) [`4ce7678`](https://github.com/modem-dev/hunk/commit/4ce76786aacbe94591c4eac9ca33692aa47cb976) - Load extension folders that are symlinked into an extensions directory instead of silently ignoring them.

- [#1530](https://github.com/modem-dev/hunk/pull/1530) [`ca112d4`](https://github.com/modem-dev/hunk/commit/ca112d4b167cedf8a67e6f048dae6dbc4df3aa1b) - Reject ambiguous `hunk session navigate` requests instead of silently ignoring the extra target.

- [#787](https://github.com/modem-dev/hunk/pull/787) [`21a529e`](https://github.com/modem-dev/hunk/commit/21a529e8721322d271ea589447663228eb19d925) - Keep overcommitted STML rows within their requested width without dropping inline content.

- [#1479](https://github.com/modem-dev/hunk/pull/1479) [`be99782`](https://github.com/modem-dev/hunk/commit/be9978291c1d17131e81afb76e2d0996dcd8ae4a) - Keep the full review when an extension's changeset transform fails after editing the changeset in place, instead of dropping files or crashing.

- [#1396](https://github.com/modem-dev/hunk/pull/1396) [`4cc8ba6`](https://github.com/modem-dev/hunk/commit/4cc8ba6c7e67c340cc24c69955eff248d7b7a42b) - Point the chevron on unchanged-lines rows by state: `▸` while the lines are hidden, `▾` once they are shown, loading, or failed to load.

- [#1411](https://github.com/modem-dev/hunk/pull/1411) [`8e39926`](https://github.com/modem-dev/hunk/commit/8e39926a488d081f0152a5077c8521a876bfb08f) - Show renamed and copied files correctly when a patch uses `--no-prefix` or mnemonic prefixes and a path contains spaces.

- [#1473](https://github.com/modem-dev/hunk/pull/1473) [`52ff440`](https://github.com/modem-dev/hunk/commit/52ff440fab6d236eef1c868564cbd34fc4bb0700) - Open a working-tree review when an untracked file cannot be read, listing that file as one that could not be read instead of exiting with an error.

- [#1543](https://github.com/modem-dev/hunk/pull/1543) [`7ba9011`](https://github.com/modem-dev/hunk/commit/7ba9011bf3d5c1e7b6008b62ff697ec035bec348) - Page, jump, and change views faster in large reviews by drawing the visible rows first.

- [#1401](https://github.com/modem-dev/hunk/pull/1401) [`e442760`](https://github.com/modem-dev/hunk/commit/e4427606a35f33869b3e4299aa7bc029bdc8aafc) - Pressing Ctrl+C while a selection is held now runs the same copy as `y` and clears the selection instead of quitting, so VTE terminals such as GNOME Terminal and Ptyxis, which send Ctrl+Shift+C as Ctrl+C, no longer end the review when text is selected.

- [#1453](https://github.com/modem-dev/hunk/pull/1453) [`d7a4688`](https://github.com/modem-dev/hunk/commit/d7a4688bbc79ca932fbcac062753061122831feb) - Stop re-scanning the whole repository after every reload in watch mode.

- [#1482](https://github.com/modem-dev/hunk/pull/1482) [`6a87801`](https://github.com/modem-dev/hunk/commit/6a87801b67b16f5d3ab43de9306bda4e9568d6ce) - In the browser review, pressing `c` in a hunk taller than the window now writes the note on a line you can see, instead of opening the note off screen at the top of the hunk.

- [#1522](https://github.com/modem-dev/hunk/pull/1522) [`9dd35fa`](https://github.com/modem-dev/hunk/commit/9dd35fa0f2a5a20236602f6584de42c2764580d7) - Keep hidden Unicode characters when copying code from the browser review.

- [#1433](https://github.com/modem-dev/hunk/pull/1433) [`a236375`](https://github.com/modem-dev/hunk/commit/a236375bae3333376c6e0b27d30debc11df72251) - Resizing an embedded browser review no longer takes keyboard focus from the page around it, and refreshing from the narrow View menu keeps the keyboard in the menu.

- [#1455](https://github.com/modem-dev/hunk/pull/1455) [`45a0fb5`](https://github.com/modem-dev/hunk/commit/45a0fb529ff59977126343ad51b109e45341c366) - Keep files drawn in the browser review after a fast scroll. A busy page could leave the files on screen blank until you scrolled away and back.

- [#1421](https://github.com/modem-dev/hunk/pull/1421) [`a0bd5ff`](https://github.com/modem-dev/hunk/commit/a0bd5ffa5ced6c6386bdd2b9140ee833999d9427) - The browser review keeps its title readable in windows 680 to 900 pixels wide, and names the next unviewed file in narrow ones.

- [#1452](https://github.com/modem-dev/hunk/pull/1452) [`5ee9943`](https://github.com/modem-dev/hunk/commit/5ee9943a26f2759de9345249f426b2b237000c5e) - Keep the browser review on the file you or an agent jumped to while a slow page finishes drawing the files around it.

- [#1553](https://github.com/modem-dev/hunk/pull/1553) [`e1a3682`](https://github.com/modem-dev/hunk/commit/e1a368241930201e21b3e3917f1ee98dc4528b0d) - Keep browser note shortcuts on the focused note after saving an edit.

- [#1338](https://github.com/modem-dev/hunk/pull/1338) [`ea96762`](https://github.com/modem-dev/hunk/commit/ea967629986859e98ef78b9b04cf8da25dd88756) - Honor browser page-command keybinding remaps and unbinds in keyboard actions, hints, palette, and help, including slash remaps that take the browser filter's default without changing terminal bindings.

- [#1490](https://github.com/modem-dev/hunk/pull/1490) [`fa62bdd`](https://github.com/modem-dev/hunk/commit/fa62bdd37bdcd2099d1d29370045a5d4757efba0) - The browser review now works better from the keyboard and with screen readers: a skip link, headings and landmarks, a keyboard-resizable files sidebar, spoken navigation and note results, and focus that stays in place after saving a note or closing a pane.

- [#1368](https://github.com/modem-dev/hunk/pull/1368) [`186e55e`](https://github.com/modem-dev/hunk/commit/186e55e0e0870ab19fd562f314b4fbde85d04239) - Keep the web review toolbar and review bar controls within reach on phone-width screens.

- [#1521](https://github.com/modem-dev/hunk/pull/1521) [`a5268c6`](https://github.com/modem-dev/hunk/commit/a5268c6ac8b0b7b6b859aa2e9849b1bd3d314f26) - Keep the browser review connected while a slow refresh runs, instead of reporting that it failed after about ten seconds.

- [#1460](https://github.com/modem-dev/hunk/pull/1460) [`d41b082`](https://github.com/modem-dev/hunk/commit/d41b08272a6e22c52406f148802648fefca59ed8) - Keep folders you collapse in the browser review's file tree closed while files load and after a reload of the same files.

- [#1423](https://github.com/modem-dev/hunk/pull/1423) [`928af60`](https://github.com/modem-dev/hunk/commit/928af6031f4d55a949b695efbf1a88d8251a2437) - In narrow windows, the browser review's View menu keeps keyboard focus when the window is resized, shows shortcuts for the actions moved into it, and spins while a refresh runs.

- [#1441](https://github.com/modem-dev/hunk/pull/1441) [`e913f99`](https://github.com/modem-dev/hunk/commit/e913f99c05b5124cdc592ae0e94aaa150115c969) - Reach the last line with `G` in wrapped reviews, and stop the view shifting when line wrapping is toggled, when a review contains files renamed without changes.

## 0.27.0-beta.1

### Minor Changes

- [#1487](https://github.com/modem-dev/hunk/pull/1487) [`6c695f2`](https://github.com/modem-dev/hunk/commit/6c695f22405cedf8f5ad8affdf2ce7216097fa25) - The browser review marks changed lines with `+` and `-`, as the terminal does, and keeps its switches, selections, and connection state visible in forced-colors (high contrast) modes.

- [#1484](https://github.com/modem-dev/hunk/pull/1484) [`1fa531f`](https://github.com/modem-dev/hunk/commit/1fa531f044a95d082da221cf685a67330c5acf7e) - Copy the selected hunk's raw diff text from the browser review with `Y`, as in the terminal.

- [#1505](https://github.com/modem-dev/hunk/pull/1505) [`4be775e`](https://github.com/modem-dev/hunk/commit/4be775ef3a4d8fc336766915bd71c43a307188c3) - In the browser review, a row of collapsed unchanged lines now names the function or section the next hunk is in, as the terminal's hunk headers do.

- [#1466](https://github.com/modem-dev/hunk/pull/1466) [`15808a2`](https://github.com/modem-dev/hunk/commit/15808a267f93f3ca10d0ddc0424f5a334c0b341b) - Show the pull request, commit, or comparison under review at the top of the browser review page, as the terminal does.

### Patch Changes

- [#1450](https://github.com/modem-dev/hunk/pull/1450) [`88529ab`](https://github.com/modem-dev/hunk/commit/88529abb7f6cf8e9800c1c03e6c5ef7980db8c58) - Keep an extension pane that uses `available` active when you move to another file it accepts.

- [#1494](https://github.com/modem-dev/hunk/pull/1494) [`6d5786b`](https://github.com/modem-dev/hunk/commit/6d5786b0ed8b1f1a8f2e75f231c600a604d46da4) - Review commits with `hunk show`, `hunk diff <from> <to>` and `hunk log` in a bare repository.

- [#1474](https://github.com/modem-dev/hunk/pull/1474) [`02f1e26`](https://github.com/modem-dev/hunk/commit/02f1e26a01ef4b21e389d7b90a627394045ad24d) - Show files whose diff has blank unchanged lines when Git's `diff.suppressBlankEmpty` is on or a tool trimmed the patch's trailing spaces.

- [#1536](https://github.com/modem-dev/hunk/pull/1536) [`ace376e`](https://github.com/modem-dev/hunk/commit/ace376e24b238a0b35cd32421cd3b260191a25aa) - Keep unwrapped rows aligned when a changed character is part of an emoji, and stop drawing hidden text in the last cell when a wide character does not fit.

- [#1489](https://github.com/modem-dev/hunk/pull/1489) [`8c52c8a`](https://github.com/modem-dev/hunk/commit/8c52c8a7706f2c1e0c538ec91dd6966c6c4b9b23) - List a renamed file's comments when `hunk session comment list --file` names its previous path.

- [#1533](https://github.com/modem-dev/hunk/pull/1533) [`7610b65`](https://github.com/modem-dev/hunk/commit/7610b65d0cc5c5cb43ee81ff472220a472508ad1) - Reject review event frames whose event ID names a different generation or revision than the frame's own fields.

- [#1523](https://github.com/modem-dev/hunk/pull/1523) [`90ebedc`](https://github.com/modem-dev/hunk/commit/90ebedccba61eda113b437833f828aa21590faff) - Keep config files valid when Hunk saves view preferences next to quoted keys, multi-line arrays, or multi-line strings.

- [#1472](https://github.com/modem-dev/hunk/pull/1472) [`35a46c9`](https://github.com/modem-dev/hunk/commit/35a46c9cab4b2c1b4e23f8bc9e156120a1dce885) - Copy the text that long lines hide past the edges of the unwrapped view when you copy a keyboard selection, a triple-clicked line, or the lines inside a multi-line drag.

- [#1500](https://github.com/modem-dev/hunk/pull/1500) [`68b5904`](https://github.com/modem-dev/hunk/commit/68b5904279e250716cf2dc484b354e32687f3b13) - Make `ctrl+j` key bindings work in terminals without the Kitty keyboard protocol and `cmd` bindings work in terminals that report the Command key, and stop Command shortcuts such as Cmd+C from running single-letter commands.

- [#1501](https://github.com/modem-dev/hunk/pull/1501) [`e526d2c`](https://github.com/modem-dev/hunk/commit/e526d2cbdcd3e0ec57d2dfaea13fa0a3d95d6c8c) - Treat `return` and `enter` as the same key in `[keybindings]`, so a command you bind to `return` takes the key from the command that held `enter`.

- [#1502](https://github.com/modem-dev/hunk/pull/1502) [`e426930`](https://github.com/modem-dev/hunk/commit/e426930f2fa5c7b54a91220e5263989b03011ad1) - Deliver arrays, maps, dates, and class instances sent with `events.emit` to other extensions intact instead of as plain objects.

- [#1470](https://github.com/modem-dev/hunk/pull/1470) [`6735e87`](https://github.com/modem-dev/hunk/commit/6735e8750e03eebe19b2045ad45163cb47013da8) - Keep `hunk extension install` and `hunk extension update` from changing your own repository's branch or index when they run from a Git hook or alias.

- [#1503](https://github.com/modem-dev/hunk/pull/1503) [`5821073`](https://github.com/modem-dev/hunk/commit/5821073643728cbe8bcf37e6144526f63208310c) - Keep updating the remaining extensions when `hunk extension update` cannot reach one install's source, then report the failure and exit with status 1.

- [#1437](https://github.com/modem-dev/hunk/pull/1437) [`e9501b1`](https://github.com/modem-dev/hunk/commit/e9501b17e9b3540272e93582451bb4181c3c1c87) - Start every command in the prebuilt binary faster: `hunk pager`, `hunk session` commands, and `--help` return in a fraction of the time, and reviews paint their first frame sooner.

- [#1436](https://github.com/modem-dev/hunk/pull/1436) [`0dc2f73`](https://github.com/modem-dev/hunk/commit/0dc2f734daec76d78ec5369a478e796d9a49590c) - Open direct file comparisons with many changed lines much faster, and load large patches faster.

- [#1455](https://github.com/modem-dev/hunk/pull/1455) [`45a0fb5`](https://github.com/modem-dev/hunk/commit/45a0fb529ff59977126343ad51b109e45341c366) - Add comments to a review that already holds many without a growing delay.

- [#1459](https://github.com/modem-dev/hunk/pull/1459) [`00f72db`](https://github.com/modem-dev/hunk/commit/00f72db6a340610180bd0d9fabf8a0154df700bc) - Step between search matches and toggle notes faster in reviews with many files.

- [#1478](https://github.com/modem-dev/hunk/pull/1478) [`dcf934b`](https://github.com/modem-dev/hunk/commit/dcf934b3dd0506f8132dbf7bb7be0f43b5299d56) - Show changes between two files that are not UTF-8, such as Latin-1 text, and changes that only add or remove a byte order mark, instead of an empty diff.

- [#1488](https://github.com/modem-dev/hunk/pull/1488) [`7785044`](https://github.com/modem-dev/hunk/commit/7785044c4f1f9b9de39823a6b817d5f1189fda66) - Scroll to the new note, not just the top of its hunk, when an agent runs `hunk session comment add --focus` or `comment apply --focus`.

- [#1476](https://github.com/modem-dev/hunk/pull/1476) [`2ce351f`](https://github.com/modem-dev/hunk/commit/2ce351faf5001db270596621f9974737809559f2) - Keep every file in Git reviews opened from a subdirectory when `diff.relative` is set, stop showing large files twice there, and stop marking every changed line as moved when your Git diff colors are cyan or magenta.

- [#1443](https://github.com/modem-dev/hunk/pull/1443) [`e0bf667`](https://github.com/modem-dev/hunk/commit/e0bf6671e2ca026c720a319ccb54cb484511e865) - Keep an extension pane from rendering for a file its `available` turned down, so it returns when you go back to one it accepts.

- [#1537](https://github.com/modem-dev/hunk/pull/1537) [`6bbd07a`](https://github.com/modem-dev/hunk/commit/6bbd07abb1c07494b06aaa8d2e261116d90db451) - Keep the split view aligned on lines that contain halfwidth kana with sound marks, such as `ｶﾞ`.

- [#1446](https://github.com/modem-dev/hunk/pull/1446) [`f46eefd`](https://github.com/modem-dev/hunk/commit/f46eefd46e922de5b29b8221beb3e69583104922) - Color the files on screen before ones already scrolled past, and have colors ready sooner after jumping to either end or previewing the next theme.

- [#1493](https://github.com/modem-dev/hunk/pull/1493) [`a57dfa7`](https://github.com/modem-dev/hunk/commit/a57dfa722279381c76413210325adc2078b25512) - Show commit messages and authors correctly in `hunk log` and commit reviews when Git's `i18n.logOutputEncoding` is not UTF-8.

- [#1498](https://github.com/modem-dev/hunk/pull/1498) [`1bc21b0`](https://github.com/modem-dev/hunk/commit/1bc21b0a162ae54215df636e4d3525bd4594da38) - Keep the blank lines at the end of a file's last hunk when copying it, so the copied hunk still applies.

- [#1499](https://github.com/modem-dev/hunk/pull/1499) [`86587b2`](https://github.com/modem-dev/hunk/commit/86587b2ae2a0951639fecf7a28d9a1fa1eddfb0a) - Show the function name in a hunk header once instead of twice.

- [#1562](https://github.com/modem-dev/hunk/pull/1562) [`33fa3ae`](https://github.com/modem-dev/hunk/commit/33fa3ae1ec0bf9edf2f755e2f607aa41d3480271) - Stop loading `.env` and `bunfig.toml` files from the directory Hunk is started in.

- [#1442](https://github.com/modem-dev/hunk/pull/1442) [`d24401f`](https://github.com/modem-dev/hunk/commit/d24401ff5e6c140535c22113b061c146824384b8) - Open the theme selector, agent skill, and feedback dialogs immediately instead of a third of a second after the key.

- [#1441](https://github.com/modem-dev/hunk/pull/1441) [`e913f99`](https://github.com/modem-dev/hunk/commit/e913f99c05b5124cdc592ae0e94aaa150115c969) - Switch layouts, wrap lines, toggle line numbers, preview themes, and resize large reviews much faster, using a fraction of the memory.

- [#1477](https://github.com/modem-dev/hunk/pull/1477) [`1b0d992`](https://github.com/modem-dev/hunk/commit/1b0d992f2f37c07d65d6c0f0bb6aac9063edbd5e) - Show renamed files in Jujutsu reviews as renames, with their previous path and expandable original source.

- [#1449](https://github.com/modem-dev/hunk/pull/1449) [`127a01f`](https://github.com/modem-dev/hunk/commit/127a01f4653ca723e6ac95a66315af7d51aa1269) - Keep an open note draft on screen when a live reply lands above it.

- [#1492](https://github.com/modem-dev/hunk/pull/1492) [`8af04a1`](https://github.com/modem-dev/hunk/commit/8af04a1472750949da2ac156f966f84f00906974) - Resolve `hunk log -- <path>` against the current directory, so running it from a subdirectory shows that path's history instead of a same-named path at the repository root.

- [#1486](https://github.com/modem-dev/hunk/pull/1486) [`ac870e2`](https://github.com/modem-dev/hunk/commit/ac870e224c5499aefc9e0686eb3e482feb0d8c43) - Accept `hunk session` comments longer than 4,096 characters, up to the size any other review note may have.

  The terminal shows the first 500 rows of a very long note and says how many more there are.

- [#1532](https://github.com/modem-dev/hunk/pull/1532) [`c613c24`](https://github.com/modem-dev/hunk/commit/c613c249af2b2b65a449d03c2075ba16695c191f) - Accept the full safe-integer revision range when resuming browser review event streams.

- [#1560](https://github.com/modem-dev/hunk/pull/1560) [`31158ce`](https://github.com/modem-dev/hunk/commit/31158ce1114ebf5af6ad5e6168bce6085891cb73) - Reduce work on the first terminal frame by waiting for the measured viewport before mounting offscreen rows and skipping empty highlight updates.

- [#1434](https://github.com/modem-dev/hunk/pull/1434) [`3038150`](https://github.com/modem-dev/hunk/commit/3038150e90779d7ff30e4d95bfdd6a986b9ac98d) - Keep moved-line colors on the right file when the diff also contains several files with merge conflicts.

- [#1508](https://github.com/modem-dev/hunk/pull/1508) [`07faeee`](https://github.com/modem-dev/hunk/commit/07faeee81948c3abb178ac6369e4af29f070b185) - Name the temporary directory and the fix when Hunk cannot load its terminal UI because that directory is missing, not writable, full, or mounted `noexec`.

- [#1456](https://github.com/modem-dev/hunk/pull/1456) [`9610688`](https://github.com/modem-dev/hunk/commit/9610688a5a9bd475b68578695e2a5947883d5fb0) - Keep review notes beside their code after a reload when edits elsewhere only shift the lines they are on.

- [#1440](https://github.com/modem-dev/hunk/pull/1440) [`0a9abcf`](https://github.com/modem-dev/hunk/commit/0a9abcf73b4092c2bbc3ae8ecf52c591b583fe5e) - Stop Hunk itself, not only its launcher, when another program ends an npm-installed `hunk`.

- [#1438](https://github.com/modem-dev/hunk/pull/1438) [`1714242`](https://github.com/modem-dev/hunk/commit/1714242ec58b5b96be534c631041e810885023a7) - Show the right file name and changes when a rename adds or removes accented or other non-ASCII characters.

- [#1546](https://github.com/modem-dev/hunk/pull/1546) [`ffebdbe`](https://github.com/modem-dev/hunk/commit/ffebdbef229e0a81922c17733cf5c39777acf001) - Step between lines and hunks faster in large reviews.

- [#1447](https://github.com/modem-dev/hunk/pull/1447) [`7db74b2`](https://github.com/modem-dev/hunk/commit/7db74b207472c50618de5cd6f4835a6f94faa998) - Open reviews sooner by loading the interface while Git is still producing the diff.

- [#1447](https://github.com/modem-dev/hunk/pull/1447) [`7db74b2`](https://github.com/modem-dev/hunk/commit/7db74b207472c50618de5cd6f4835a6f94faa998) - Open Git reviews sooner by collecting the patch and the diff stats at the same time.

- [#1560](https://github.com/modem-dev/hunk/pull/1560) [`31158ce`](https://github.com/modem-dev/hunk/commit/31158ce1114ebf5af6ad5e6168bce6085891cb73) - Open small working-tree reviews faster by loading only the patch parser and language helpers while Git runs.

- [#1448](https://github.com/modem-dev/hunk/pull/1448) [`e03c4fc`](https://github.com/modem-dev/hunk/commit/e03c4fc2f5876ace958bb8c1f5cb69c3d9992e0a) - Open large patches faster by no longer splitting unchanged patch text into lines and joining it again.

- [#1549](https://github.com/modem-dev/hunk/pull/1549) [`4abb06a`](https://github.com/modem-dev/hunk/commit/4abb06a164988295b9ca522044615daafd3fd22e) - Use the host's `COLUMNS` value to size static diffs when a pipe gives Hunk no terminal width, so split rows fit the LazyGit panel.

- [#1471](https://github.com/modem-dev/hunk/pull/1471) [`44153d0`](https://github.com/modem-dev/hunk/commit/44153d0fc54efd1dd208d21d7b2bb351e1061c47) - Keep the search and filter prompts accepting keys after help closes over them or empty space in a pane is clicked.

- [#867](https://github.com/modem-dev/hunk/pull/867) [`b5b25da`](https://github.com/modem-dev/hunk/commit/b5b25dad270a567eb37ecd98687af66fb0deae8d) - Keep moved-line classification aligned when a diff hunk adds or removes a line whose content begins with `++` or `--`.

- [#1528](https://github.com/modem-dev/hunk/pull/1528) [`35a369d`](https://github.com/modem-dev/hunk/commit/35a369d260cf5c42f0420a56b328837a6ce752ce) - Render requested patch bodies in human-readable `hunk session review --include-patch` output and omit the empty `Notes:` section when a review has no notes.

- [#1543](https://github.com/modem-dev/hunk/pull/1543) [`7ba9011`](https://github.com/modem-dev/hunk/commit/7ba9011bf3d5c1e7b6008b62ff697ec035bec348) - Preview themes faster in large reviews by recoloring the visible rows first.

- [#1524](https://github.com/modem-dev/hunk/pull/1524) [`1568eb4`](https://github.com/modem-dev/hunk/commit/1568eb4acbe4b6f0c9b864b9fad7610f331002ff) - Reject malformed configured and extension key chords instead of silently rebinding them after empty `+` segments.

- [#1483](https://github.com/modem-dev/hunk/pull/1483) [`6589705`](https://github.com/modem-dev/hunk/commit/6589705f761685a48c1c4e3632c1d1d05d9db426) - Keep comments and the selected hunk visible to `hunk session` commands while a review reloads, and report the kept selection from `hunk session reload`.

- [#1543](https://github.com/modem-dev/hunk/pull/1543) [`7ba9011`](https://github.com/modem-dev/hunk/commit/7ba9011bf3d5c1e7b6008b62ff697ec035bec348) - Resize the terminal and toggle line numbers or hunk headers faster by redrawing the visible rows first.

- [#1497](https://github.com/modem-dev/hunk/pull/1497) [`8cba453`](https://github.com/modem-dev/hunk/commit/8cba4531d288c5c1e7731e41ba2cefee5a48a8b8) - Show the right file names in patches made with `git diff -R`.

- [#1469](https://github.com/modem-dev/hunk/pull/1469) [`a1d6ffe`](https://github.com/modem-dev/hunk/commit/a1d6ffe4243e340549ef66f3b780fcee394e279f) - Remove terminal control sequences from error messages and from `hunk session` comment and note listings. Long text full of unfinished sequences no longer freezes Hunk.

- [#1480](https://github.com/modem-dev/hunk/pull/1480) [`98c8319`](https://github.com/modem-dev/hunk/commit/98c83190b20f313a9f01e1b0bc1af8ef18edac55) - Save only the view preferences listed in the quit prompt, so one-off flags and personal settings no longer end up in your config or a repository's `.hunk/config.toml`.

- [#1485](https://github.com/modem-dev/hunk/pull/1485) [`48286da`](https://github.com/modem-dev/hunk/commit/48286da1a5872321aebc84be73ba2fae53094cd0) - Wait for slow `hunk session` commands, such as reloading a large review, instead of reporting a timeout after five seconds while they still succeed.

- [#1491](https://github.com/modem-dev/hunk/pull/1491) [`3f7c355`](https://github.com/modem-dev/hunk/commit/3f7c3554e2ba68aa22bd671c0f7ca2a8ec2a872c) - Find the live session when `hunk session reload --session-path` goes through a symlink.

- [#1551](https://github.com/modem-dev/hunk/pull/1551) [`31b921a`](https://github.com/modem-dev/hunk/commit/31b921a8c88a3a175e2206afb56a93fa7f5285b1) - Keep the review open when `hunk session reload` would discard a draft comment so you can save or cancel it first.

- [#1444](https://github.com/modem-dev/hunk/pull/1444) [`5555999`](https://github.com/modem-dev/hunk/commit/55559991e0c35779176f8e83cd9a0d221633ebcf) - Draw the first frame of large reviews sooner by preparing the review once instead of twice.

- [#1446](https://github.com/modem-dev/hunk/pull/1446) [`f46eefd`](https://github.com/modem-dev/hunk/commit/f46eefd46e922de5b29b8221beb3e69583104922) - Color syntax sooner after jumping, reloading, or previewing a theme by reusing each line's parsed tokens across both sides of a diff and across themes.

- [#1441](https://github.com/modem-dev/hunk/pull/1441) [`e913f99`](https://github.com/modem-dev/hunk/commit/e913f99c05b5124cdc592ae0e94aaa150115c969) - Keep the current line highlighted when showing or hiding the sidebar near the end of a wrapped review.

- [#1531](https://github.com/modem-dev/hunk/pull/1531) [`5e6cec8`](https://github.com/modem-dev/hunk/commit/5e6cec842aa0e6ae391850e9ed7159c12d07defc) - Show small Git diffs in large tracked files while keeping oversized patches collapsed.

- [#1496](https://github.com/modem-dev/hunk/pull/1496) [`fc01a43`](https://github.com/modem-dev/hunk/commit/fc01a43dec398d312d4c600a62fa1da4b55c72f0) - Accept a stash number in `hunk stash show`, such as `hunk stash show 1`.

- [#1529](https://github.com/modem-dev/hunk/pull/1529) [`63eac97`](https://github.com/modem-dev/hunk/commit/63eac97ce04aa1325d750603a53b06b69f9e4af5) - `hunk status` no longer fails after `git rm --cached` when the file is still on disk. The file is listed once, as deleted (staged) and untracked (unstaged).

- [#1546](https://github.com/modem-dev/hunk/pull/1546) [`ffebdbe`](https://github.com/modem-dev/hunk/commit/ffebdbef229e0a81922c17733cf5c39777acf001) - Step through a review without redrawing side panes whose content did not change. An extension pane that shows state of its own has to subscribe to it, as the extension guide describes.

- [#1475](https://github.com/modem-dev/hunk/pull/1475) [`d9ff380`](https://github.com/modem-dev/hunk/commit/d9ff380bdab8d1d2e963e243ed0971f2487c6383) - Show submodule updates in Git reviews when `diff.submodule` is set to `log` instead of leaving them out.

- [#1495](https://github.com/modem-dev/hunk/pull/1495) [`cf42bb5`](https://github.com/modem-dev/hunk/commit/cf42bb5c52499315e3c7b8a83edf0643c612a30a) - Stop printing "failed to read Git source" errors when a diff includes a submodule or a conflicted file.

- [#1504](https://github.com/modem-dev/hunk/pull/1504) [`4ce7678`](https://github.com/modem-dev/hunk/commit/4ce76786aacbe94591c4eac9ca33692aa47cb976) - Load extension folders that are symlinked into an extensions directory instead of silently ignoring them.

- [#1530](https://github.com/modem-dev/hunk/pull/1530) [`ca112d4`](https://github.com/modem-dev/hunk/commit/ca112d4b167cedf8a67e6f048dae6dbc4df3aa1b) - Reject ambiguous `hunk session navigate` requests instead of silently ignoring the extra target.

- [#787](https://github.com/modem-dev/hunk/pull/787) [`21a529e`](https://github.com/modem-dev/hunk/commit/21a529e8721322d271ea589447663228eb19d925) - Keep overcommitted STML rows within their requested width without dropping inline content.

- [#1479](https://github.com/modem-dev/hunk/pull/1479) [`be99782`](https://github.com/modem-dev/hunk/commit/be9978291c1d17131e81afb76e2d0996dcd8ae4a) - Keep the full review when an extension's changeset transform fails after editing the changeset in place, instead of dropping files or crashing.

- [#1473](https://github.com/modem-dev/hunk/pull/1473) [`52ff440`](https://github.com/modem-dev/hunk/commit/52ff440fab6d236eef1c868564cbd34fc4bb0700) - Open a working-tree review when an untracked file cannot be read, listing that file as one that could not be read instead of exiting with an error.

- [#1543](https://github.com/modem-dev/hunk/pull/1543) [`7ba9011`](https://github.com/modem-dev/hunk/commit/7ba9011bf3d5c1e7b6008b62ff697ec035bec348) - Page, jump, and change views faster in large reviews by drawing the visible rows first.

- [#1401](https://github.com/modem-dev/hunk/pull/1401) [`e442760`](https://github.com/modem-dev/hunk/commit/e4427606a35f33869b3e4299aa7bc029bdc8aafc) - Pressing Ctrl+C while a selection is held now runs the same copy as `y` and clears the selection instead of quitting, so VTE terminals such as GNOME Terminal and Ptyxis, which send Ctrl+Shift+C as Ctrl+C, no longer end the review when text is selected.

- [#1453](https://github.com/modem-dev/hunk/pull/1453) [`d7a4688`](https://github.com/modem-dev/hunk/commit/d7a4688bbc79ca932fbcac062753061122831feb) - Stop re-scanning the whole repository after every reload in watch mode.

- [#1482](https://github.com/modem-dev/hunk/pull/1482) [`6a87801`](https://github.com/modem-dev/hunk/commit/6a87801b67b16f5d3ab43de9306bda4e9568d6ce) - In the browser review, pressing `c` in a hunk taller than the window now writes the note on a line you can see, instead of opening the note off screen at the top of the hunk.

- [#1522](https://github.com/modem-dev/hunk/pull/1522) [`9dd35fa`](https://github.com/modem-dev/hunk/commit/9dd35fa0f2a5a20236602f6584de42c2764580d7) - Keep hidden Unicode characters when copying code from the browser review.

- [#1455](https://github.com/modem-dev/hunk/pull/1455) [`45a0fb5`](https://github.com/modem-dev/hunk/commit/45a0fb529ff59977126343ad51b109e45341c366) - Keep files drawn in the browser review after a fast scroll. A busy page could leave the files on screen blank until you scrolled away and back.

- [#1452](https://github.com/modem-dev/hunk/pull/1452) [`5ee9943`](https://github.com/modem-dev/hunk/commit/5ee9943a26f2759de9345249f426b2b237000c5e) - Keep the browser review on the file you or an agent jumped to while a slow page finishes drawing the files around it.

- [#1553](https://github.com/modem-dev/hunk/pull/1553) [`e1a3682`](https://github.com/modem-dev/hunk/commit/e1a368241930201e21b3e3917f1ee98dc4528b0d) - Keep browser note shortcuts on the focused note after saving an edit.

- [#1338](https://github.com/modem-dev/hunk/pull/1338) [`ea96762`](https://github.com/modem-dev/hunk/commit/ea967629986859e98ef78b9b04cf8da25dd88756) - Honor browser page-command keybinding remaps and unbinds in keyboard actions, hints, palette, and help, including slash remaps that take the browser filter's default without changing terminal bindings.

- [#1490](https://github.com/modem-dev/hunk/pull/1490) [`fa62bdd`](https://github.com/modem-dev/hunk/commit/fa62bdd37bdcd2099d1d29370045a5d4757efba0) - The browser review now works better from the keyboard and with screen readers: a skip link, headings and landmarks, a keyboard-resizable files sidebar, spoken navigation and note results, and focus that stays in place after saving a note or closing a pane.

- [#1521](https://github.com/modem-dev/hunk/pull/1521) [`a5268c6`](https://github.com/modem-dev/hunk/commit/a5268c6ac8b0b7b6b859aa2e9849b1bd3d314f26) - Keep the browser review connected while a slow refresh runs, instead of reporting that it failed after about ten seconds.

- [#1460](https://github.com/modem-dev/hunk/pull/1460) [`d41b082`](https://github.com/modem-dev/hunk/commit/d41b08272a6e22c52406f148802648fefca59ed8) - Keep folders you collapse in the browser review's file tree closed while files load and after a reload of the same files.

- [#1441](https://github.com/modem-dev/hunk/pull/1441) [`e913f99`](https://github.com/modem-dev/hunk/commit/e913f99c05b5124cdc592ae0e94aaa150115c969) - Reach the last line with `G` in wrapped reviews, and stop the view shifting when line wrapping is toggled, when a review contains files renamed without changes.

## 0.27.0-beta.0

### Minor Changes

- [#1422](https://github.com/modem-dev/hunk/pull/1422) [`bd20fa4`](https://github.com/modem-dev/hunk/commit/bd20fa45ab13b192e568f93b19febd580c07048b) - Add `hunk open <file> --web` to view a complete file in the browser and write notes on any of its lines.

- [#1419](https://github.com/modem-dev/hunk/pull/1419) [`77591ee`](https://github.com/modem-dev/hunk/commit/77591ee5b5783e653c4d97c3bd4138c12e9e63b5) - Local tools can embed the browser review: set `HUNK_REVIEW_FRAME_ORIGINS` to the loopback origins allowed to show the page in a frame.

### Patch Changes

- [#1429](https://github.com/modem-dev/hunk/pull/1429) [`9397241`](https://github.com/modem-dev/hunk/commit/9397241ccd1462783236a180184c59db3ba6cc13) - Keep session comments, navigation and agent notes on the requested file when the diff also contains a copy of it.

- [#1420](https://github.com/modem-dev/hunk/pull/1420) [`25aa843`](https://github.com/modem-dev/hunk/commit/25aa84324123172bb9aea1eb71ef2ecc510a6789) - Keep an open note draft editable, with its cursor in place, when the terminal is resized.

- [#1377](https://github.com/modem-dev/hunk/pull/1377) [`85bfd7f`](https://github.com/modem-dev/hunk/commit/85bfd7fc95f92f1a5cf5c6d3dd0ec79de4bbc152) - Keep the note editor responsive when the working tree changes and refresh the diff after the draft is saved or canceled.

- [#1412](https://github.com/modem-dev/hunk/pull/1412) [`6df59b5`](https://github.com/modem-dev/hunk/commit/6df59b504515a4dc6ce57b801a4924c0d8eecaf9) - Preserve review selection when deleting a note: deleting a reply selects its parent note and deleting a top-level note selects the line directly above it.

- [#1413](https://github.com/modem-dev/hunk/pull/1413) [`cd47c07`](https://github.com/modem-dev/hunk/commit/cd47c0766e71abed5a4dafce99f27cdc970d33b4) - Name the browser tab after the review in `--web`, so several open previews can be told apart.

- [#1381](https://github.com/modem-dev/hunk/pull/1381) [`2122557`](https://github.com/modem-dev/hunk/commit/2122557a0def2ceb0ef9dab8ae4559d91bd4162a) - Keep inline notes and keyboard navigation aligned when a note moves to a different line or hunk without changing its text.

- [#1384](https://github.com/modem-dev/hunk/pull/1384) [`f2332f0`](https://github.com/modem-dev/hunk/commit/f2332f0ae3f72b88fefdc3966321044ca63a0641) - Keep filenames readable in the Files sidebar when the folder tree is nested deeper than the sidebar is wide, instead of showing only `…`.

- [#1392](https://github.com/modem-dev/hunk/pull/1392) [`045b7e9`](https://github.com/modem-dev/hunk/commit/045b7e9e4df09bee70afdeed4f06559a107a7ee2) - Keep the sidebar's selected file following the review stream when scrolling moves a selected note out of view.

- [#1393](https://github.com/modem-dev/hunk/pull/1393) [`d047c77`](https://github.com/modem-dev/hunk/commit/d047c77eabc8af6da1498b7ff0817c3dc6877a71) - A line step (`↓`/`j` or `↑`/`k`) pressed right after hunk or file navigation now moves from where that navigation landed, instead of snapping the current line and viewport back to the previous hunk.

- [#1396](https://github.com/modem-dev/hunk/pull/1396) [`4cc8ba6`](https://github.com/modem-dev/hunk/commit/4cc8ba6c7e67c340cc24c69955eff248d7b7a42b) - Point the chevron on unchanged-lines rows by state: `▸` while the lines are hidden, `▾` once they are shown, loading, or failed to load.

- [#1411](https://github.com/modem-dev/hunk/pull/1411) [`8e39926`](https://github.com/modem-dev/hunk/commit/8e39926a488d081f0152a5077c8521a876bfb08f) - Show renamed and copied files correctly when a patch uses `--no-prefix` or mnemonic prefixes and a path contains spaces.

- [#1433](https://github.com/modem-dev/hunk/pull/1433) [`a236375`](https://github.com/modem-dev/hunk/commit/a236375bae3333376c6e0b27d30debc11df72251) - Resizing an embedded browser review no longer takes keyboard focus from the page around it, and refreshing from the narrow View menu keeps the keyboard in the menu.

- [#1421](https://github.com/modem-dev/hunk/pull/1421) [`a0bd5ff`](https://github.com/modem-dev/hunk/commit/a0bd5ffa5ced6c6386bdd2b9140ee833999d9427) - The browser review keeps its title readable in windows 680 to 900 pixels wide, and names the next unviewed file in narrow ones.

- [#1368](https://github.com/modem-dev/hunk/pull/1368) [`186e55e`](https://github.com/modem-dev/hunk/commit/186e55e0e0870ab19fd562f314b4fbde85d04239) - Keep the web review toolbar and review bar controls within reach on phone-width screens.

- [#1423](https://github.com/modem-dev/hunk/pull/1423) [`928af60`](https://github.com/modem-dev/hunk/commit/928af6031f4d55a949b695efbf1a88d8251a2437) - In narrow windows, the browser review's View menu keeps keyboard focus when the window is resized, shows shortcuts for the actions moved into it, and spins while a refresh runs.

## 0.26.0

### Minor Changes

- [#1309](https://github.com/modem-dev/hunk/pull/1309) [`97e667f`](https://github.com/modem-dev/hunk/commit/97e667f8472af2bee3f5b13a875bf58d769af39b) - Review in your browser: `hunk diff --web` (also `show`, `stash show`, `patch`, and `difftool`) opens the review in a local page with the terminal's stream, keys, and themes, and `hunk session open` or **File → Open in browser** opens a running terminal review there. The page adds mouse line-range notes, a command palette, go to file, viewed files with progress, an overview and notes panel, a minimap, image comparisons, and rendered Markdown, and it is served only on your machine's loopback address, so nothing leaves it.

- [#1293](https://github.com/modem-dev/hunk/pull/1293) [`3a9e016`](https://github.com/modem-dev/hunk/commit/3a9e01614d1a006beb75b364a85a3943249a7678) - Add `Y` (`hunk.review.copySelectedHunk`, also under File → Copy selected hunk) to copy the selected hunk's raw diff text to the clipboard.

  `Y` is now a built-in key, so an extension command that binds `Y` has that chord refused at load; its other chords and menu entry keep working. Rebind the extension command, or move `hunk.review.copySelectedHunk` off `Y` in your keybindings to free the key.

- [#1394](https://github.com/modem-dev/hunk/pull/1394) [`c6bfe5a`](https://github.com/modem-dev/hunk/commit/c6bfe5a4298fa0e2645d19b6fb2cb33b30a05b4f) - Come back after a terminal restart: in a terminal that supports the Program Resume Protocol (OSC 7577), such as Rex, Hunk reports `hunk resume <session-id>` for each terminal review it can reopen, so the terminal can start the review again in the same pane with the same session id, view options, selected hunk, and notes.

  `resume` is now a built-in command name, so an extension can no longer register a CLI command called `resume`. Hunk also removes `OSC7577_TOKEN` from its environment at startup, so the processes it starts no longer inherit it.

- [#1341](https://github.com/modem-dev/hunk/pull/1341) [`89f8cb7`](https://github.com/modem-dev/hunk/commit/89f8cb791e611f08702a151d4e12465a0427de0c) - `hunk pager` now tags its static output with [OSC 1717 diff line metadata](https://github.com/stefanhaller/diff-line-metadata-spec) when the host asks for it through the `OSC1717` environment variable, so LazyGit 0.66+ keeps Hunk's rendering while you stage hunks and lines from its diff panel instead of falling back to Git's plain diff. Output without that variable is unchanged.

- [#1192](https://github.com/modem-dev/hunk/pull/1192) [`e10445d`](https://github.com/modem-dev/hunk/commit/e10445def39e2680c23788a6ca524c8cc25c2fca) - Add `HUNK_RUNTIME_DIR` as an override for session runtime state and credentials, ahead of `XDG_RUNTIME_DIR`.

### Patch Changes

- [#1357](https://github.com/modem-dev/hunk/pull/1357) [`659f331`](https://github.com/modem-dev/hunk/commit/659f33129d0724a871f5411313206cf168ab9eb7) - `hunk gh pr`, `hunk gh commit`, and `hunk gh compare` accept `--web`, `--no-open`, and `--no-watch`, so a GitHub pull request, commit, or comparison opens in the browser review like a local diff.

- [#1311](https://github.com/modem-dev/hunk/pull/1311) [`f394a00`](https://github.com/modem-dev/hunk/commit/f394a0094733706783b0803530a5e39cd0b56553) - Short non-diff output such as `jj status` now prints and exits when Hunk is jj's pager, instead of holding the screen in `less`. When Hunk falls back to `less` for plain text and `LESS` is unset, it now sets `LESS=FRX`, the same default Git uses.

- [#1351](https://github.com/modem-dev/hunk/pull/1351) [`6eea614`](https://github.com/modem-dev/hunk/commit/6eea614ae537a3f6592c3ada5695d78afebaa65b) - A review too large for the session daemon now shows "Session daemon rejected this review" in the terminal instead of silently resending it, and a browser review exits with its file count and a `-- <pathspec>` hint instead of printing a link that never loads.

- [#1314](https://github.com/modem-dev/hunk/pull/1314) [`60e7b3f`](https://github.com/modem-dev/hunk/commit/60e7b3fac429b2ad420b2c9862a88ec063da34c1) - Keep each file's patch text intact in plain unified diffs (without `diff --git` headers) when a hunk removes a line starting with `--` next to an added line starting with `++`, so in-diff search and per-file patch exports no longer lose or misattribute lines.

- [#1395](https://github.com/modem-dev/hunk/pull/1395) [`46e25a5`](https://github.com/modem-dev/hunk/commit/46e25a579a2c27a2a296d74a9179d786b058636c) - `hunk diff --watch` and other long-running reviews no longer use more memory with every reload; Hunk now ships React's production build.

- [#1388](https://github.com/modem-dev/hunk/pull/1388) [`924f95a`](https://github.com/modem-dev/hunk/commit/924f95a1fec4d554ce61abae61e3a75333820809) - Update the Hunk review skill to fall back to reviewing the diff without live controls when the agent cannot reach the local daemon, rather than asking for broader permissions.

- [#1387](https://github.com/modem-dev/hunk/pull/1387) [`56ed087`](https://github.com/modem-dev/hunk/commit/56ed087e0d9ea3ea98860b5121cbe0c268d4186e) - Restore terminal syntax highlighting in compiled Hunk binaries while keeping browser review available from the same executable.

- [#1328](https://github.com/modem-dev/hunk/pull/1328) [`995af56`](https://github.com/modem-dev/hunk/commit/995af56a22c5199e120022418a21ee446f9b0023) - Restore the breathing row above the commit and PR summary pane and draw a single divider between it and the diff, instead of two.

- [#1309](https://github.com/modem-dev/hunk/pull/1309) [`97e667f`](https://github.com/modem-dev/hunk/commit/97e667f8472af2bee3f5b13a875bf58d769af39b) - Fix review reloads and hunk navigation: a watched review with `--agent-context` outside the repository keeps updating, a review keeps following file edits after `hunk session reload`, and next/previous hunk from a file with no hunks moves to the nearest hunk instead of jumping to the edge of the review.

- [#1353](https://github.com/modem-dev/hunk/pull/1353) [`555be5a`](https://github.com/modem-dev/hunk/commit/555be5a18d1bd3e6fb54cc21d2a77be6de658be0) - `hunk diff --web` now also stops on SIGQUIT (Ctrl+\), as the terminal review does.

- [#1350](https://github.com/modem-dev/hunk/pull/1350) [`1882b7b`](https://github.com/modem-dev/hunk/commit/1882b7b6e8630ed71cd41a6a7d022d45a1617c66) - Read a symlink in the working tree as its link target text, as Git records it, so rendered Markdown, image previews, and expanded context never show the contents of the file a symlink points to.

- [#1329](https://github.com/modem-dev/hunk/pull/1329) [`1a6af60`](https://github.com/modem-dev/hunk/commit/1a6af60ee56048c0ccec67222d5cb8ed5864e302) - The browser review page now reserves its accent color for your position and focus, so pressed toggles, checked segments, resting note cards, and the minimap viewport use a neutral "on" style instead.

- [#1334](https://github.com/modem-dev/hunk/pull/1334) [`9bc163a`](https://github.com/modem-dev/hunk/commit/9bc163a83cf97593d1846a3d736fe1ad111c0dc2) - The browser review page's file headers dim the directory so the file name reads first, say what kind of change a file is in a quiet chip ("new", "renamed, no content changes", "binary", "too large") instead of a body sentence, hide `+0 −0`, fold any file from a chevron (viewed files start folded, with no extra row), copy the file's path from a button shown on hover, and draw the Viewed checkbox as a bordered control that turns green when checked.

- [#1356](https://github.com/modem-dev/hunk/pull/1356) [`9698058`](https://github.com/modem-dev/hunk/commit/969805846e7a2b95eb4b0162a1c76bf996ab36e5) - The browser review's empty states now match the terminal: a filter that matches nothing says "No files match the current filter." and offers a **Clear filter** button, and a review with no files says "No changes to review."

- [#1347](https://github.com/modem-dev/hunk/pull/1347) [`2a34420`](https://github.com/modem-dev/hunk/commit/2a344203ec5b41806dd335e9872f5ba718207f34) - The browser review page's "unchanged lines" rows now span the diff instead of widening the line-number gutter to fit their label.

- [#1358](https://github.com/modem-dev/hunk/pull/1358) [`015d39b`](https://github.com/modem-dev/hunk/commit/015d39bf325cdaece3074a357785bb242e15b4c2) - The browser review now shows bidirectional control and invisible Unicode characters as visible code-point markers in code, file names, notes, and Markdown, and warns on files that contain them, so a "Trojan Source" line or a file named to fake its extension can no longer look like something it is not.

- [#1354](https://github.com/modem-dev/hunk/pull/1354) [`70c505a`](https://github.com/modem-dev/hunk/commit/70c505a4c8de5990a0b09826609e4467d85c3ad6) - Load the files a browser review is showing, or was just asked to jump to, before the rest of a large review, and keep a jumped-to file in place while the others arrive.

- [#1349](https://github.com/modem-dev/hunk/pull/1349) [`eb84f74`](https://github.com/modem-dev/hunk/commit/eb84f749c02b0666311fa2077f38ae50a6bc508e) - Make `{` and `}` in the browser review activate the hunk's first note, so `E`, `R`, and `D` work from the keyboard without clicking the note card.

- [#1333](https://github.com/modem-dev/hunk/pull/1333) [`d7b2857`](https://github.com/modem-dev/hunk/commit/d7b2857bd26dffbadb728a91f65d87a692ceeea1) - The browser review page draws each note thread as one card with an avatar, author, and role per message, names lines in words ("line 13", "lines 14–16"), turns Reply, Edit, and Delete into icon buttons with a "Reply…" row at the foot of each thread, and rings the active note in the accent color.

- [#1352](https://github.com/modem-dev/hunk/pull/1352) [`f60e5be`](https://github.com/modem-dev/hunk/commit/f60e5be5bb430ec54419b08f7747981e476c53a8) - `hunk --web` now honors `--sidebar`/`--no-sidebar`, `theme = "auto"` (following the browser's light or dark scheme), and a config `watch = false`, and the top-level help lists `--web` and `--no-open`.

- [#1332](https://github.com/modem-dev/hunk/pull/1332) [`55611fc`](https://github.com/modem-dev/hunk/commit/55611fc94b1f9b8b9b1c3e34c5701cd52f9721b5) - The browser review minimap is now a slim strip of faint file blocks with thin change ticks, and viewed files fade back.

- [#1355](https://github.com/modem-dev/hunk/pull/1355) [`f5de530`](https://github.com/modem-dev/hunk/commit/f5de5300a3a9447dde77d75075be02b428a7bc93) - Fix the browser review losing or misapplying keys pressed in quick succession: `]`, `.`, and the other navigation keys pressed right after `g`, Space, or another hunk jump now land exactly where the same keys pressed slowly do.

- [#1331](https://github.com/modem-dev/hunk/pull/1331) [`efaaea5`](https://github.com/modem-dev/hunk/commit/efaaea521e71498f7fed38629aff78ec79be4d8f) - The browser review page now groups digits in line counts, sorts the empty command palette into category sections with key-cap shortcuts, draws one "unchanged lines" row in split view, and uses icons instead of text glyphs for its close buttons and disclosure arrows.

- [#1337](https://github.com/modem-dev/hunk/pull/1337) [`57a90b4`](https://github.com/modem-dev/hunk/commit/57a90b47ca3a581af1f0b88cf9ebae46144e91fd) - The browser review page now has a review bar along the bottom with viewed progress, a "Next unviewed" button, key hints that follow your `[keybindings]`, the note count, and a button that copies every visible note as Markdown for an agent or issue.

- [#1335](https://github.com/modem-dev/hunk/pull/1335) [`4ad8d40`](https://github.com/modem-dev/hunk/commit/4ad8d400fb3746c6cb0492db512f001e9ede31e6) - The browser review page's files sidebar now shows review state at a glance: note counts as a comment icon, viewed files dimmed with a check, a refresh mark on files changed since they were viewed, viewed counts on folders, and the file count and an icon Tree / Flat switch in its header.

- [#1336](https://github.com/modem-dev/hunk/pull/1336) [`de281ef`](https://github.com/modem-dev/hunk/commit/de281ef3b370330cd9f5e78146e6d99a84b52044) - The browser review page now opens with a one-line summary above the review (size, what most of the changes are, and file roles) and its side panel starts closed until you open it, on Notes when the review has notes; the Overview tab also drops empty rows and says what "Meaningful" leaves out.

- [#1330](https://github.com/modem-dev/hunk/pull/1330) [`673bb93`](https://github.com/modem-dev/hunk/commit/673bb933d33cc13bc084dedf603fd244507f64fd) - The browser review page's toolbar is now one compact row of icon controls that stays on one line in narrow windows, with wrapping, line numbers, agent notes, hidden viewed files, and the theme moved into a new View menu and a Commands button that opens the command palette.

## 0.26.0-beta.1

### Minor Changes

- [#1394](https://github.com/modem-dev/hunk/pull/1394) [`c6bfe5a`](https://github.com/modem-dev/hunk/commit/c6bfe5a4298fa0e2645d19b6fb2cb33b30a05b4f) - Come back after a terminal restart: in a terminal that supports the Program Resume Protocol (OSC 7577), such as Rex, Hunk reports `hunk resume <session-id>` for each terminal review it can reopen, so the terminal can start the review again in the same pane with the same session id, view options, selected hunk, and notes.

  `resume` is now a built-in command name, so an extension can no longer register a CLI command called `resume`. Hunk also removes `OSC7577_TOKEN` from its environment at startup, so the processes it starts no longer inherit it.

### Patch Changes

- [#1395](https://github.com/modem-dev/hunk/pull/1395) [`46e25a5`](https://github.com/modem-dev/hunk/commit/46e25a579a2c27a2a296d74a9179d786b058636c) - `hunk diff --watch` and other long-running reviews no longer use more memory with every reload; Hunk now ships React's production build.

- [#1388](https://github.com/modem-dev/hunk/pull/1388) [`924f95a`](https://github.com/modem-dev/hunk/commit/924f95a1fec4d554ce61abae61e3a75333820809) - Update the Hunk review skill to fall back to reviewing the diff without live controls when the agent cannot reach the local daemon, rather than asking for broader permissions.

- [#1387](https://github.com/modem-dev/hunk/pull/1387) [`56ed087`](https://github.com/modem-dev/hunk/commit/56ed087e0d9ea3ea98860b5121cbe0c268d4186e) - Restore terminal syntax highlighting in compiled Hunk binaries while keeping browser review available from the same executable.

## 0.26.0-beta.0

### Minor Changes

- [#1309](https://github.com/modem-dev/hunk/pull/1309) [`97e667f`](https://github.com/modem-dev/hunk/commit/97e667f8472af2bee3f5b13a875bf58d769af39b) - Review in your browser: `hunk diff --web` (also `show`, `stash show`, `patch`, and `difftool`) opens the review in a local page with the terminal's stream, keys, and themes, and `hunk session open` or **File → Open in browser** opens a running terminal review there. The page adds mouse line-range notes, a command palette, go to file, viewed files with progress, an overview and notes panel, a minimap, image comparisons, and rendered Markdown, and it is served only on your machine's loopback address, so nothing leaves it.

- [#1293](https://github.com/modem-dev/hunk/pull/1293) [`3a9e016`](https://github.com/modem-dev/hunk/commit/3a9e01614d1a006beb75b364a85a3943249a7678) - Add `Y` (`hunk.review.copySelectedHunk`, also under File → Copy selected hunk) to copy the selected hunk's raw diff text to the clipboard.

  `Y` is now a built-in key, so an extension command that binds `Y` has that chord refused at load; its other chords and menu entry keep working. Rebind the extension command, or move `hunk.review.copySelectedHunk` off `Y` in your keybindings to free the key.

- [#1341](https://github.com/modem-dev/hunk/pull/1341) [`89f8cb7`](https://github.com/modem-dev/hunk/commit/89f8cb791e611f08702a151d4e12465a0427de0c) - `hunk pager` now tags its static output with [OSC 1717 diff line metadata](https://github.com/stefanhaller/diff-line-metadata-spec) when the host asks for it through the `OSC1717` environment variable, so LazyGit 0.66+ keeps Hunk's rendering while you stage hunks and lines from its diff panel instead of falling back to Git's plain diff. Output without that variable is unchanged.

- [#1192](https://github.com/modem-dev/hunk/pull/1192) [`e10445d`](https://github.com/modem-dev/hunk/commit/e10445def39e2680c23788a6ca524c8cc25c2fca) - Add `HUNK_RUNTIME_DIR` as an override for session runtime state and credentials, ahead of `XDG_RUNTIME_DIR`.

### Patch Changes

- [#1357](https://github.com/modem-dev/hunk/pull/1357) [`659f331`](https://github.com/modem-dev/hunk/commit/659f33129d0724a871f5411313206cf168ab9eb7) - `hunk gh pr`, `hunk gh commit`, and `hunk gh compare` accept `--web`, `--no-open`, and `--no-watch`, so a GitHub pull request, commit, or comparison opens in the browser review like a local diff.

- [#1311](https://github.com/modem-dev/hunk/pull/1311) [`f394a00`](https://github.com/modem-dev/hunk/commit/f394a0094733706783b0803530a5e39cd0b56553) - Short non-diff output such as `jj status` now prints and exits when Hunk is jj's pager, instead of holding the screen in `less`. When Hunk falls back to `less` for plain text and `LESS` is unset, it now sets `LESS=FRX`, the same default Git uses.

- [#1351](https://github.com/modem-dev/hunk/pull/1351) [`6eea614`](https://github.com/modem-dev/hunk/commit/6eea614ae537a3f6592c3ada5695d78afebaa65b) - A review too large for the session daemon now shows "Session daemon rejected this review" in the terminal instead of silently resending it, and a browser review exits with its file count and a `-- <pathspec>` hint instead of printing a link that never loads.

- [#1314](https://github.com/modem-dev/hunk/pull/1314) [`60e7b3f`](https://github.com/modem-dev/hunk/commit/60e7b3fac429b2ad420b2c9862a88ec063da34c1) - Keep each file's patch text intact in plain unified diffs (without `diff --git` headers) when a hunk removes a line starting with `--` next to an added line starting with `++`, so in-diff search and per-file patch exports no longer lose or misattribute lines.

- [#1328](https://github.com/modem-dev/hunk/pull/1328) [`995af56`](https://github.com/modem-dev/hunk/commit/995af56a22c5199e120022418a21ee446f9b0023) - Restore the breathing row above the commit and PR summary pane and draw a single divider between it and the diff, instead of two.

- [#1309](https://github.com/modem-dev/hunk/pull/1309) [`97e667f`](https://github.com/modem-dev/hunk/commit/97e667f8472af2bee3f5b13a875bf58d769af39b) - Fix review reloads and hunk navigation: a watched review with `--agent-context` outside the repository keeps updating, a review keeps following file edits after `hunk session reload`, and next/previous hunk from a file with no hunks moves to the nearest hunk instead of jumping to the edge of the review.

- [#1353](https://github.com/modem-dev/hunk/pull/1353) [`555be5a`](https://github.com/modem-dev/hunk/commit/555be5a18d1bd3e6fb54cc21d2a77be6de658be0) - `hunk diff --web` now also stops on SIGQUIT (Ctrl+\), as the terminal review does.

- [#1350](https://github.com/modem-dev/hunk/pull/1350) [`1882b7b`](https://github.com/modem-dev/hunk/commit/1882b7b6e8630ed71cd41a6a7d022d45a1617c66) - Read a symlink in the working tree as its link target text, as Git records it, so rendered Markdown, image previews, and expanded context never show the contents of the file a symlink points to.

- [#1329](https://github.com/modem-dev/hunk/pull/1329) [`1a6af60`](https://github.com/modem-dev/hunk/commit/1a6af60ee56048c0ccec67222d5cb8ed5864e302) - The browser review page now reserves its accent color for your position and focus, so pressed toggles, checked segments, resting note cards, and the minimap viewport use a neutral "on" style instead.

- [#1334](https://github.com/modem-dev/hunk/pull/1334) [`9bc163a`](https://github.com/modem-dev/hunk/commit/9bc163a83cf97593d1846a3d736fe1ad111c0dc2) - The browser review page's file headers dim the directory so the file name reads first, say what kind of change a file is in a quiet chip ("new", "renamed, no content changes", "binary", "too large") instead of a body sentence, hide `+0 −0`, fold any file from a chevron (viewed files start folded, with no extra row), copy the file's path from a button shown on hover, and draw the Viewed checkbox as a bordered control that turns green when checked.

- [#1356](https://github.com/modem-dev/hunk/pull/1356) [`9698058`](https://github.com/modem-dev/hunk/commit/969805846e7a2b95eb4b0162a1c76bf996ab36e5) - The browser review's empty states now match the terminal: a filter that matches nothing says "No files match the current filter." and offers a **Clear filter** button, and a review with no files says "No changes to review."

- [#1347](https://github.com/modem-dev/hunk/pull/1347) [`2a34420`](https://github.com/modem-dev/hunk/commit/2a344203ec5b41806dd335e9872f5ba718207f34) - The browser review page's "unchanged lines" rows now span the diff instead of widening the line-number gutter to fit their label.

- [#1358](https://github.com/modem-dev/hunk/pull/1358) [`015d39b`](https://github.com/modem-dev/hunk/commit/015d39bf325cdaece3074a357785bb242e15b4c2) - The browser review now shows bidirectional control and invisible Unicode characters as visible code-point markers in code, file names, notes, and Markdown, and warns on files that contain them, so a "Trojan Source" line or a file named to fake its extension can no longer look like something it is not.

- [#1354](https://github.com/modem-dev/hunk/pull/1354) [`70c505a`](https://github.com/modem-dev/hunk/commit/70c505a4c8de5990a0b09826609e4467d85c3ad6) - Load the files a browser review is showing, or was just asked to jump to, before the rest of a large review, and keep a jumped-to file in place while the others arrive.

- [#1349](https://github.com/modem-dev/hunk/pull/1349) [`eb84f74`](https://github.com/modem-dev/hunk/commit/eb84f749c02b0666311fa2077f38ae50a6bc508e) - Make `{` and `}` in the browser review activate the hunk's first note, so `E`, `R`, and `D` work from the keyboard without clicking the note card.

- [#1333](https://github.com/modem-dev/hunk/pull/1333) [`d7b2857`](https://github.com/modem-dev/hunk/commit/d7b2857bd26dffbadb728a91f65d87a692ceeea1) - The browser review page draws each note thread as one card with an avatar, author, and role per message, names lines in words ("line 13", "lines 14–16"), turns Reply, Edit, and Delete into icon buttons with a "Reply…" row at the foot of each thread, and rings the active note in the accent color.

- [#1352](https://github.com/modem-dev/hunk/pull/1352) [`f60e5be`](https://github.com/modem-dev/hunk/commit/f60e5be5bb430ec54419b08f7747981e476c53a8) - `hunk --web` now honors `--sidebar`/`--no-sidebar`, `theme = "auto"` (following the browser's light or dark scheme), and a config `watch = false`, and the top-level help lists `--web` and `--no-open`.

- [#1332](https://github.com/modem-dev/hunk/pull/1332) [`55611fc`](https://github.com/modem-dev/hunk/commit/55611fc94b1f9b8b9b1c3e34c5701cd52f9721b5) - The browser review minimap is now a slim strip of faint file blocks with thin change ticks, and viewed files fade back.

- [#1355](https://github.com/modem-dev/hunk/pull/1355) [`f5de530`](https://github.com/modem-dev/hunk/commit/f5de5300a3a9447dde77d75075be02b428a7bc93) - Fix the browser review losing or misapplying keys pressed in quick succession: `]`, `.`, and the other navigation keys pressed right after `g`, Space, or another hunk jump now land exactly where the same keys pressed slowly do.

- [#1331](https://github.com/modem-dev/hunk/pull/1331) [`efaaea5`](https://github.com/modem-dev/hunk/commit/efaaea521e71498f7fed38629aff78ec79be4d8f) - The browser review page now groups digits in line counts, sorts the empty command palette into category sections with key-cap shortcuts, draws one "unchanged lines" row in split view, and uses icons instead of text glyphs for its close buttons and disclosure arrows.

- [#1337](https://github.com/modem-dev/hunk/pull/1337) [`57a90b4`](https://github.com/modem-dev/hunk/commit/57a90b47ca3a581af1f0b88cf9ebae46144e91fd) - The browser review page now has a review bar along the bottom with viewed progress, a "Next unviewed" button, key hints that follow your `[keybindings]`, the note count, and a button that copies every visible note as Markdown for an agent or issue.

- [#1335](https://github.com/modem-dev/hunk/pull/1335) [`4ad8d40`](https://github.com/modem-dev/hunk/commit/4ad8d400fb3746c6cb0492db512f001e9ede31e6) - The browser review page's files sidebar now shows review state at a glance: note counts as a comment icon, viewed files dimmed with a check, a refresh mark on files changed since they were viewed, viewed counts on folders, and the file count and an icon Tree / Flat switch in its header.

- [#1336](https://github.com/modem-dev/hunk/pull/1336) [`de281ef`](https://github.com/modem-dev/hunk/commit/de281ef3b370330cd9f5e78146e6d99a84b52044) - The browser review page now opens with a one-line summary above the review (size, what most of the changes are, and file roles) and its side panel starts closed until you open it, on Notes when the review has notes; the Overview tab also drops empty rows and says what "Meaningful" leaves out.

- [#1330](https://github.com/modem-dev/hunk/pull/1330) [`673bb93`](https://github.com/modem-dev/hunk/commit/673bb933d33cc13bc084dedf603fd244507f64fd) - The browser review page's toolbar is now one compact row of icon controls that stays on one line in narrow windows, with wrapping, line numbers, agent notes, hidden viewed files, and the theme moved into a new View menu and a Commands button that opens the command palette.

## 0.25.0

### Minor Changes

- [#993](https://github.com/modem-dev/hunk/pull/993) [`3775bd6`](https://github.com/modem-dev/hunk/commit/3775bd6856e9535634a1918eb0965719980f72ab) - Highlight active built-in and extension panes with accent-weighted separators.

- [#1262](https://github.com/modem-dev/hunk/pull/1262) [`52df7dd`](https://github.com/modem-dev/hunk/commit/52df7dda9fe00dc247e7e8e62c6b6e140242efce) - Add `hunk feedback` and Help → Send feedback, which send a message to the Hunk team only after showing exactly what is sent and asking you to confirm.

- [#1264](https://github.com/modem-dev/hunk/pull/1264) [`fc489ec`](https://github.com/modem-dev/hunk/commit/fc489ec726be9b1482c21a411dfa3485223d2b70) - `hunk gh pr|commit|compare` now works with GitHub Enterprise Cloud (`<tenant>.ghe.com`). Pull-request and commit URLs and the local `origin` remote select the host automatically; `--repo host/owner/repo` and `GH_HOST` select it for short forms.

- [#1210](https://github.com/modem-dev/hunk/pull/1210) [`348e707`](https://github.com/modem-dev/hunk/commit/348e707ab110dccf1f20ab6ab657bd3554528365) - Preview changed PNG, JPEG, GIF, and WebP files inline with `i`, drawing the before and after images where "Binary file skipped" appears, and let extensions read exact file bytes through `input.readBytes` and VCS `readFileBytes` (extension API 33).

- [#1207](https://github.com/modem-dev/hunk/pull/1207) [`450897b`](https://github.com/modem-dev/hunk/commit/450897b93e4615acdb1de62fe3838c1cccac50d5) - Remove the `--fast` flag, which has been a no-op since 0.24.0 made worker highlighting the default. Drop `--fast` from shell aliases, scripts, and pager configs such as Git's `core.pager` or LazyGit; Hunk now rejects it as an unknown option or command.

### Patch Changes

- [`1b90e54`](https://github.com/modem-dev/hunk/commit/1b90e54d01e5026e5a0f1212e660e43a2390f050) - Text typed in the same input chunk as Tab now fills the file filter instead of triggering global shortcuts.

- [#1247](https://github.com/modem-dev/hunk/pull/1247) [`f56c85f`](https://github.com/modem-dev/hunk/commit/f56c85fa7393a920087720a852c9af1c89ce340e) - Show UTC commit dates in `hunk log` the same way on every Git version, instead of `+00:00` on older Git releases.

- [#975](https://github.com/modem-dev/hunk/pull/975) [`78101bf`](https://github.com/modem-dev/hunk/commit/78101bf078cff3363539b79abf8464a6f551f19a) - Keep readable files in a review when another file has an unparseable diff, and preserve patch line counts when stripping terminal control sequences from binary-looking content.

- [#1225](https://github.com/modem-dev/hunk/pull/1225) [`a3c2592`](https://github.com/modem-dev/hunk/commit/a3c2592c4c38f3b8060cc9c9885c2c775a1c6d40) - Numpad navigation keys such as PgUp and PgDn now trigger the same shortcuts as their main-keyboard counterparts.

- [`2b59853`](https://github.com/modem-dev/hunk/commit/2b5985371cde93a282ab9588826e17e9764bc91f) - Fall back to the bundled Bun runtime when the npm launcher cannot start the prebuilt binary, such as when Windows Application Control blocks it.

- [#1267](https://github.com/modem-dev/hunk/pull/1267) [`d6e460b`](https://github.com/modem-dev/hunk/commit/d6e460bf703c63036404a85fb88729a8891249c8) - Let deprecated `registerSidebarView` components sort or extend their `files` array without crashing the sidebar.

- [`3368209`](https://github.com/modem-dev/hunk/commit/3368209089b06e06d9816bce54a81aa1db313555) - Keep an open note draft accepting input when a live agent reply lands in the same thread.

- [#1263](https://github.com/modem-dev/hunk/pull/1263) [`c5297b1`](https://github.com/modem-dev/hunk/commit/c5297b114971ed48bbfb2d570445e4ce5dae2eae) - Pressing `c` while a note card is selected now opens the new draft on that note's line, below its thread, instead of on the first added line of the hunk.

- [#1241](https://github.com/modem-dev/hunk/pull/1241) [`4d0d972`](https://github.com/modem-dev/hunk/commit/4d0d972da0f7273343ca8da6504a40ed12ef48c3) - Render large unwrapped diffs within the size limits without exhausting native text buffers during startup.

- [#1184](https://github.com/modem-dev/hunk/pull/1184) [`2425fe1`](https://github.com/modem-dev/hunk/commit/2425fe1c63cef85b0139c84086b689424c51820d) - Faster, more forgiving patch parsing. Quoted `diff --git` filenames with escaped characters (spaces, non-ASCII) now decode to the real file name, and hunks whose declared line counts disagree with their body are repaired instead of dropped. Syntax highlighting is unchanged.

- [#1094](https://github.com/modem-dev/hunk/pull/1094) [`277a60f`](https://github.com/modem-dev/hunk/commit/277a60f8a26d9e18605df615f40fba8405a22bf7) - Compact menu-bar labels before truncating the current review title on narrow terminals.

- [#1256](https://github.com/modem-dev/hunk/pull/1256) [`e21c5b2`](https://github.com/modem-dev/hunk/commit/e21c5b26abb44ee614a81847da67427ec3ad98e1) - Upgrade `shell-quote` to 1.12.0 and `zod` to 4.6.x. This clears GHSA-pqg4-j6r4-53mv (critical, command injection through `quote()` when a line terminator follows a `{ comment }` token, fixed in 1.11.0) and GHSA-mrhx-c7xc-m3w5 (high, memory exhaustion while validating oversized constrained collections, fixed in 4.6.6). Both advisories reach every `hunkdiff` install through the published dependencies.

- [#1239](https://github.com/modem-dev/hunk/pull/1239) [`a4e2ff0`](https://github.com/modem-dev/hunk/commit/a4e2ff063d5d87dddd21a0b41215a25e1fe1e58a) - Keep the unchanged-lines gap rows when a presentation scope retains every hunk of a file, so expand (`z`) and gap clicks keep working inside that scope.

- [`3910f11`](https://github.com/modem-dev/hunk/commit/3910f11fd8b1c83efce5b35e4335d18252c6321a) - Pointer skills installed with `npx skills add modem-dev/hunk` now fall back to `hunk skill path` when the installed Hunk predates `hunk skill show`.

- [#1240](https://github.com/modem-dev/hunk/pull/1240) [`90c20a2`](https://github.com/modem-dev/hunk/commit/90c20a26cacadebfbab737923a6693febdec9256) - Load symlinked extension files with Hunk's React and JSX runtime so their panes and hooks work like copied files.

- [#1271](https://github.com/modem-dev/hunk/pull/1271) [`15288a4`](https://github.com/modem-dev/hunk/commit/15288a4250ea88b2c5f05374055fb8e7a32e0a93) - Require Hunk 0.24.x or newer in agent skill pointers instead of falling back to instructions for older versions.

- [#1269](https://github.com/modem-dev/hunk/pull/1269) [`a65bffc`](https://github.com/modem-dev/hunk/commit/a65bffc2cd485fed1e6263dd6a1ddd5ff0c26c07) - Keep portable watch mode observing changes after a missing review directory is created or recreated.

- [#1197](https://github.com/modem-dev/hunk/pull/1197) [`f03bc97`](https://github.com/modem-dev/hunk/commit/f03bc97a1220e4350ce5a5a03095bbd59f2ab4d0) - Report that Windows ARM64 is not supported by the current bundled runtime instead of crashing with a low-context Bun FFI error.

## 0.24.1

### Patch Changes

- [#1218](https://github.com/modem-dev/hunk/pull/1218) [`8da0984`](https://github.com/modem-dev/hunk/commit/8da098499e44808a19d6bfe6df91ac9ebd26521e) - Upgrade the bundled Bun runtime to 1.4.4 so Hunk's own HTTPS requests (GitHub review via `hunk gh`, extension fetches) reject certificates issued by the compromised eMudhra intermediate CAs.

- [#1214](https://github.com/modem-dev/hunk/pull/1214) [`43138ca`](https://github.com/modem-dev/hunk/commit/43138ca1b997a1245fa3d2e5523a140f7d456766) - Build the Nix package with the same script as the npm and GitHub release binaries, so Nix installs always ship the same entrypoints and x64 baseline runtime policy.

- [#1211](https://github.com/modem-dev/hunk/pull/1211) [`96619db`](https://github.com/modem-dev/hunk/commit/96619dbcde205b3a296df6970aa82e46b33e955b) - Fix missing syntax highlighting in Nix-built binaries by bundling the highlighting worker.

- [#1212](https://github.com/modem-dev/hunk/pull/1212) [`0f33a95`](https://github.com/modem-dev/hunk/commit/0f33a952b5610c7aa7e5d8c0341716a7398343e0) - `n` / `N` now stop at every search match, including later matches in the same hunk or on the same line, in on-screen order: top to bottom in unified view and row by row, old side first, in split view. Extension API 32 adds `ctx.selection.layout`, the resolved `split` or `unified` layout; TypeScript authors constructing `ExtensionReviewSelection` must add the field. A new `/` search now starts at the cursor line instead of skipping the selected hunk.

## 0.24.0

### Minor Changes

- [#1170](https://github.com/modem-dev/hunk/pull/1170) [`8d93ef6`](https://github.com/modem-dev/hunk/commit/8d93ef691ba43f56795d44652649188828061dcd) - Add an `auto_split_min_width` config setting with a default of 160 available diff columns, accounting for side panes and outer padding so auto layout switches between unified and split as panes open, close, or resize.

- [#1171](https://github.com/modem-dev/hunk/pull/1171) [`38b1231`](https://github.com/modem-dev/hunk/commit/38b1231e30c371c4ba5fe9a34ff96ab81296aca0) - Reveal left and right extension panes independently and add `ctx.panes.isVisible()` so guide toggles leave the files pane's state untouched.

- [#1148](https://github.com/modem-dev/hunk/pull/1148) [`82642e0`](https://github.com/modem-dev/hunk/commit/82642e0b0d90696087dec4c72546fe0f2ab41151) - Add `hunk open` to view complete syntax-highlighted files and browse directories with lazy loading, live refresh, and keyboard/mouse navigation.

- [#1167](https://github.com/modem-dev/hunk/pull/1167) [`d464cff`](https://github.com/modem-dev/hunk/commit/d464cffe527ec1725c88949613e7411c6e7b559d) - Add `hunk skill show [name]` and publish pointer skills installable with `npx skills add modem-dev/hunk -g --skill hunk-review` or `--skill hunk-extensions`, delegating agent installation to the skills CLI while loading version-matched instructions from the installed Hunk binary.

- [#1162](https://github.com/modem-dev/hunk/pull/1162) [`f0aa9af`](https://github.com/modem-dev/hunk/commit/f0aa9af122c1d7203613e7dc086041b0af573f41) - Support scoped npm packages, versions, ranges, and tags in `hunk extension install` and the shared list/update/remove workflow while preserving Git installs and blocking npm lifecycle scripts.

- [#1109](https://github.com/modem-dev/hunk/pull/1109) [`7828628`](https://github.com/modem-dev/hunk/commit/782862886a64e1d61b588d10bfa2b1d6fc374d34) - Add a `scroll_off` setting (and `--scroll-off <rows>` flag) that defaults to keeping five rows of context around the current line while stepping through a diff, like Vim's `scrolloff`, with `scroll_off = 0` or `--scroll-off 0` restoring edge-only scrolling.

- [#962](https://github.com/modem-dev/hunk/pull/962) [`55c5ac1`](https://github.com/modem-dev/hunk/commit/55c5ac1670aae213c6ea069663e60def7d542328) - Make the note composer save shortcut remappable via `hunk.review.saveNote` (default `ctrl+s`).

- [#1157](https://github.com/modem-dev/hunk/pull/1157) [`74596a0`](https://github.com/modem-dev/hunk/commit/74596a067024c71ba084dacf89e6f01e5f66e6fa) - Add `hunk completion bash` and `hunk completion zsh` to print shell completion scripts for commands, flags, and enumerated flag values.

- [#1067](https://github.com/modem-dev/hunk/pull/1067) [`49bebf7`](https://github.com/modem-dev/hunk/commit/49bebf7385cf532a9beb40f8f7a32d945b456a2e) - Add a live read-only workspace status view with sibling inspection, shared-theme navigation into Log and full diff reviews, indented tracked/untracked groups with readable theme-colored staging facts and independent ten-file expansion, clearly separated sibling worktrees, and static or versioned JSON output.

- [#1118](https://github.com/modem-dev/hunk/pull/1118) [`09a76af`](https://github.com/modem-dev/hunk/commit/09a76af7e6379d7e83c269704c0b5df5a450b952) - Add extension-owned, generation-scoped presentation filters for selecting runtime files and hunks without changing canonical review state.

- [#1105](https://github.com/modem-dev/hunk/pull/1105) [`69d1d2f`](https://github.com/modem-dev/hunk/commit/69d1d2fe2fc86a40b28b74482347a683d5045f24) - Syntax highlighting now runs in the worker by default, and the worker starts compiling the review's grammars during startup, so the first key after the review appears is no longer blocked by highlighting. `--fast` is accepted as a no-op and will be removed in a later release; Windows compiled binaries and custom themes with `syntax_scopes` keep highlighting inline.

### Patch Changes

- [#1148](https://github.com/modem-dev/hunk/pull/1148) [`82642e0`](https://github.com/modem-dev/hunk/commit/82642e0b0d90696087dec4c72546fe0f2ab41151) - Store document save coordination in the account's Hunk state directory without creating a `.hunk` project marker in the user home. This preserves project discovery and reload bounds for directories beneath the home, including Windows temporary files.

- [#1147](https://github.com/modem-dev/hunk/pull/1147) [`8111914`](https://github.com/modem-dev/hunk/commit/8111914e03f56063e0800ce882edbbad06ccfd93) - `{`/`}` and `hunk session navigate --next-comment`/`--prev-comment` no longer skip notes drawn outside the diff’s changed lines, such as after a reload moves the hunks.

- [#1157](https://github.com/modem-dev/hunk/pull/1157) [`74596a0`](https://github.com/modem-dev/hunk/commit/74596a067024c71ba084dacf89e6f01e5f66e6fa) - Respect option arguments and the `--` pathspec separator in Bash and Zsh completions, and offer help and supported leading CLI flags.

- [#1164](https://github.com/modem-dev/hunk/pull/1164) [`4acc46f`](https://github.com/modem-dev/hunk/commit/4acc46fde7ccd18c5d0b8e4a9e3716c49ad0222b) - Restore the original comment target when wheel events return the viewport in a single burst.

- [#785](https://github.com/modem-dev/hunk/pull/785) [`d2e85a0`](https://github.com/modem-dev/hunk/commit/d2e85a0847fcee8911ce386ea7b03888586049e4) - Stop re-running a failed large-diff highlight on every scroll, pick up a later successful retry
  without remounting the file, and charge worker highlight results to the cache budget by the payload
  they actually retain.

- [#1102](https://github.com/modem-dev/hunk/pull/1102) [`0871387`](https://github.com/modem-dev/hunk/commit/0871387d211dbeb0f3319db64ac6c0d5e3dbedde) - Render Git combined conflict diffs from `git diff` during paused merges and rebases.

- [#1140](https://github.com/modem-dev/hunk/pull/1140) [`f4beb16`](https://github.com/modem-dev/hunk/commit/f4beb1650c7cab6ca8accc171383d2110f80f71c) - Resolve releases from `hunk.dev/api/release/latest` so macOS no longer blocks pasting the curl install command as malware.

- [#1148](https://github.com/modem-dev/hunk/pull/1148) [`82642e0`](https://github.com/modem-dev/hunk/commit/82642e0b0d90696087dec4c72546fe0f2ab41151) - Capture the document editor's file and visible line when editing is requested, so later scrolling or selection during copy preparation cannot retarget the launch.

- [#1148](https://github.com/modem-dev/hunk/pull/1148) [`82642e0`](https://github.com/modem-dev/hunk/commit/82642e0b0d90696087dec4c72546fe0f2ab41151) - Harden document browsing and editor saves against path replacement, reject incomplete Git ignore results, and fix Windows path checks.

- [#1148](https://github.com/modem-dev/hunk/pull/1148) [`82642e0`](https://github.com/modem-dev/hunk/commit/82642e0b0d90696087dec4c72546fe0f2ab41151) - Allow document menu shortcuts to refresh, edit, and quit with configured keybindings while keeping help and theme dialogs isolated.

- [#1182](https://github.com/modem-dev/hunk/pull/1182) [`08c3da7`](https://github.com/modem-dev/hunk/commit/08c3da70d82b512c61c585c9445dd94599144b16) - Show an empty-review message instead of claiming an active filter hid files when there are no changes to review.

- [#1156](https://github.com/modem-dev/hunk/pull/1156) [`9af06b3`](https://github.com/modem-dev/hunk/commit/9af06b32082a04266bbd15f7a38db00772aa54fc) - Show the directory only once in same-directory rename labels so both filenames fit more easily in review headers.

- [#1163](https://github.com/modem-dev/hunk/pull/1163) [`7ca7eb9`](https://github.com/modem-dev/hunk/commit/7ca7eb90e4b1853c72e475cd4b68e6aa5ceff802) - Folder extensions resolve installed packages in compiled binaries with the correct export conditions while preserving documentation strings, unrelated method calls, and locally bound `require` functions.

- [#1148](https://github.com/modem-dev/hunk/pull/1148) [`82642e0`](https://github.com/modem-dev/hunk/commit/82642e0b0d90696087dec4c72546fe0f2ab41151) - Coordinate document saves across Hunk windows in the same OS account to prevent overlapping writeback and preserve losing editors' recovery copies.

- [#1148](https://github.com/modem-dev/hunk/pull/1148) [`82642e0`](https://github.com/modem-dev/hunk/commit/82642e0b0d90696087dec4c72546fe0f2ab41151) - Dismiss document-browser menus when clicking the document or tree so subsequent keys follow the newly focused content.

- [#1186](https://github.com/modem-dev/hunk/pull/1186) [`d8cd77b`](https://github.com/modem-dev/hunk/commit/d8cd77bbfc053bedbeeb049207effcd4ba86039c) - The bundled `hunk-review` skill now tells agents that agent notes start hidden, `hunk gh --help` lists its options and token variables, and the hunk.dev docs add `hunk log` and `hunk gh` to the CLI reference and correct stale install, platform, pager, watch, Jujutsu, and extension details.

- [#1125](https://github.com/modem-dev/hunk/pull/1125) [`e5f4a05`](https://github.com/modem-dev/hunk/commit/e5f4a05cb726dbdf39774e08d3b45c5fde539b5f) - Preserve text typed immediately after opening a note editor, including immediate saves, without triggering global shortcuts.

- [#1130](https://github.com/modem-dev/hunk/pull/1130) [`9566e33`](https://github.com/modem-dev/hunk/commit/9566e33d930e8844a0fe910e7b9d0f822b0728cb) - Refresh the `terminal` theme about three times faster after a terminal color-scheme switch, pick up switches from terminals that answer slowly, and settle on the final palette instead of a mix of old and new colors after rapid switches.

- [#1148](https://github.com/modem-dev/hunk/pull/1148) [`82642e0`](https://github.com/modem-dev/hunk/commit/82642e0b0d90696087dec4c72546fe0f2ab41151) - Fill initial document and tree viewports without requiring scrolling when native layout temporarily reports a negative scroll position.

- [#1153](https://github.com/modem-dev/hunk/pull/1153) [`291fe75`](https://github.com/modem-dev/hunk/commit/291fe755b9161844d03b932615a69b2dbb6dc7dd) - Measure text containing U+113D1 (and other grapheme Prepend characters) with the correct terminal width instead of counting the prepend as its own cell, so slicing and wrapping agree with `string-width`.

- [#1067](https://github.com/modem-dev/hunk/pull/1067) [`49bebf7`](https://github.com/modem-dev/hunk/commit/49bebf7385cf532a9beb40f8f7a32d945b456a2e) - Keep workspace-status reviews tied to launch configuration across reloads, serialize returns from history, and keep expanded status navigation responsive.

- [#1148](https://github.com/modem-dev/hunk/pull/1148) [`82642e0`](https://github.com/modem-dev/hunk/commit/82642e0b0d90696087dec4c72546fe0f2ab41151) - Preserve the visible source line in complete documents when wrapping, resizing, toggling line numbers, or refreshing shortened files.

- [#1202](https://github.com/modem-dev/hunk/pull/1202) [`4dd9448`](https://github.com/modem-dev/hunk/commit/4dd9448670cb6d4d2d0f303186a6437d2e4292bd) - Reduce memory use in large reviews by keeping copy-selection row content lazy during keyboard navigation.

- [#1161](https://github.com/modem-dev/hunk/pull/1161) [`58ecbc5`](https://github.com/modem-dev/hunk/commit/58ecbc5bf6ebb23ba3856482f81c1ac1681a3e72) - Keep the file filter focused in pager mode when files reappear after a filter matches no files.

- [#1148](https://github.com/modem-dev/hunk/pull/1148) [`82642e0`](https://github.com/modem-dev/hunk/commit/82642e0b0d90696087dec4c72546fe0f2ab41151) - Allow bounded cold PowerShell startup time when locating the Windows account's document save namespace. Account lookup failures still refuse writeback and preserve recovery copies.

- [#1112](https://github.com/modem-dev/hunk/pull/1112) [`606a3dc`](https://github.com/modem-dev/hunk/commit/606a3dcb9a1c8e45f886e547a241309322a71671) - Fix plain-text Git pager output being truncated or failing with EPIPE when stdout is piped.

- [#1146](https://github.com/modem-dev/hunk/pull/1146) [`e1ec8c1`](https://github.com/modem-dev/hunk/commit/e1ec8c1f9d802cc6bfe2393391364b5a55e045c5) - Name the repository in every Jujutsu source-read diagnostic. A missing `jj` binary and an unreadable `jj` stream now log the repo path beside the revision and file, as a failed `jj file show` already did.

- [#1199](https://github.com/modem-dev/hunk/pull/1199) [`4b15946`](https://github.com/modem-dev/hunk/commit/4b1594692ff67e5680ab7cfe72573d39177ff031) - Stop repeatedly resubmitting rejected reviews to an unchanged healthy session daemon while preserving recovery after review replacement or daemon changes.

- [#920](https://github.com/modem-dev/hunk/pull/920) [`f3e78cb`](https://github.com/modem-dev/hunk/commit/f3e78cb6d38203180f2b8795f774ce434b2d1ac3) - Store persistent Hunk state under the XDG state directory while preserving existing state and global extension locations.

- [#1148](https://github.com/modem-dev/hunk/pull/1148) [`82642e0`](https://github.com/modem-dev/hunk/commit/82642e0b0d90696087dec4c72546fe0f2ab41151) - Preserve pending filesystem refreshes when selecting a file or changing expanded directories in the document browser.

- [#1149](https://github.com/modem-dev/hunk/pull/1149) [`252f59d`](https://github.com/modem-dev/hunk/commit/252f59dd39409b2390d02b0f9e003819c9d41176) - `hunk session` commands that select a window with `--repo` or `--session-path` now say which path matched no live session, instead of failing with `protocol-validation-failed` (for example, when run from a different git worktree than the Hunk window). The session daemon produces this message, so it appears once a daemon from this release is running; an older daemon keeps answering with `protocol-validation-failed` until it restarts.

- [#1183](https://github.com/modem-dev/hunk/pull/1183) [`b0afaab`](https://github.com/modem-dev/hunk/commit/b0afaabeafc93357c1618c80c87ed8753a7f56e3) - Reject nonempty patch input without recognizable file changes instead of silently opening an empty review.

- [#1080](https://github.com/modem-dev/hunk/pull/1080) [`8e0bc1a`](https://github.com/modem-dev/hunk/commit/8e0bc1af1c5c970ddd6b44712b6c050db4c0faa8) - Extension VCS operation registration now requires `watchSignature` and `watchPlan` to be absent or callable. A non-callable hook is dropped along with its operation at registration instead of throwing a `TypeError` the first time watch planning invokes it.

- [#1201](https://github.com/modem-dev/hunk/pull/1201) [`1c9ae6b`](https://github.com/modem-dev/hunk/commit/1c9ae6ba11f80a7753fc9cb396b77dc5836e9bc5) - Fix a memory leak in `--watch` and other live reloads where every reload kept the previous review's files and render state alive, so long-running sessions grew without bound.

- [#1131](https://github.com/modem-dev/hunk/pull/1131) [`8dae12f`](https://github.com/modem-dev/hunk/commit/8dae12f75e619027d08d545607705fdd0152d970) - `hunk session reload` onto a diff that leaves out a file holding a live note keeps the session connected, and the note returns when a later reload brings its file back.

- [#1195](https://github.com/modem-dev/hunk/pull/1195) [`483ea47`](https://github.com/modem-dev/hunk/commit/483ea47d3db4c8e3d06c5be191ea7c1fe7051d8a) - Restore `github-dark-default` as the default theme. The `terminal` theme remains available explicitly through config, `--theme terminal`, or the theme picker.

- [#1148](https://github.com/modem-dev/hunk/pull/1148) [`82642e0`](https://github.com/modem-dev/hunk/commit/82642e0b0d90696087dec4c72546fe0f2ab41151) - Preserve every unique document editor failure notice and print its full recovery location after terminal teardown, even after later successful edits.

- [#1178](https://github.com/modem-dev/hunk/pull/1178) [`d3543c6`](https://github.com/modem-dev/hunk/commit/d3543c618374b648510183237904cdd5251f6425) - Binary files can be selected again with next/previous file navigation (`.` and `,`) and by clicking them in the files pane.

- [#1148](https://github.com/modem-dev/hunk/pull/1148) [`82642e0`](https://github.com/modem-dev/hunk/commit/82642e0b0d90696087dec4c72546fe0f2ab41151) - Prevent overlapping document edits and lost recovery notices on quit, preserve wrapped text beside scrollbars, release vanished directory expansions, and restore keyboard scrolling in controls help.

- [#1165](https://github.com/modem-dev/hunk/pull/1165) [`529f110`](https://github.com/modem-dev/hunk/commit/529f1109efdb29c28f45e273e8b9e96dff1919c3) - Terminal editor handoffs release Hunk's stdin reader before launching the editor so Windows keyboard input does not wait for an extra Enter press.

- [#1157](https://github.com/modem-dev/hunk/pull/1157) [`74596a0`](https://github.com/modem-dev/hunk/commit/74596a067024c71ba084dacf89e6f01e5f66e6fa) - Handle Bash word-break fragments, nested session reload commands, and `--fast` shorthand in shell completion, and use Zsh's native argument completion for options and values.

- [#1148](https://github.com/modem-dev/hunk/pull/1148) [`82642e0`](https://github.com/modem-dev/hunk/commit/82642e0b0d90696087dec4c72546fe0f2ab41151) - Keep document browser watch subscriptions alive across unchanged refreshes so files created during directory metadata queries appear automatically.

- [#1148](https://github.com/modem-dev/hunk/pull/1148) [`82642e0`](https://github.com/modem-dev/hunk/commit/82642e0b0d90696087dec4c72546fe0f2ab41151) - Keep document browsing updates live after watched directories are replaced or deleted and recreated at the same path.

- [#1067](https://github.com/modem-dev/hunk/pull/1067) [`49bebf7`](https://github.com/modem-dev/hunk/commit/49bebf7385cf532a9beb40f8f7a32d945b456a2e) - Report history cursor cleanup failures when quitting during or after a refresh.

- [#1085](https://github.com/modem-dev/hunk/pull/1085) [`654a14a`](https://github.com/modem-dev/hunk/commit/654a14a8d13caabc1f56b5888d4d960cd1b74c88) - Keep the selected file visible in the sidebar during held next-file or previous-file navigation and terminal resizing without snapping ordinary manual scrolling back to the selection.

- [#1134](https://github.com/modem-dev/hunk/pull/1134) [`9eb1421`](https://github.com/modem-dev/hunk/commit/9eb142125ff6832efb7b1fca3dc4ec6889e2e799) - Keep Hunk sessions alive while window is suspended.

- [#1148](https://github.com/modem-dev/hunk/pull/1148) [`82642e0`](https://github.com/modem-dev/hunk/commit/82642e0b0d90696087dec4c72546fe0f2ab41151) - Keep document focus, help, themes, and menus consistent when keyboard or mouse actions arrive before the next render.

- [#1160](https://github.com/modem-dev/hunk/pull/1160) [`48e6981`](https://github.com/modem-dev/hunk/commit/48e69810b72d6cdade7a83609544636b3dc1965e) - Reveal the full note composer when opening a draft near the bottom of the diff pane, scrolling only when needed to keep the input and Save/Cancel controls visible.

- [#1200](https://github.com/modem-dev/hunk/pull/1200) [`4051955`](https://github.com/modem-dev/hunk/commit/4051955ff43c66010f30de7afc75e300c4819913) - Reduce diff geometry allocation and retention when resizing nonwrapped reviews without inline notes.

- [#1166](https://github.com/modem-dev/hunk/pull/1166) [`7572a22`](https://github.com/modem-dev/hunk/commit/7572a2281576094ba135d4b2be65d8c9a3ca97db) - Link the matching GitHub release notes after `hunk update` installs a version, reports one as already current, or checks for a newer one.

- [#1143](https://github.com/modem-dev/hunk/pull/1143) [`b237c18`](https://github.com/modem-dev/hunk/commit/b237c18c21aae2bba5f5fe5856241d5270843f7f) - Fix stale comment targets after scrolling or stepping the cursor.

## 0.24.0-beta.1

### Patch Changes

- [#1182](https://github.com/modem-dev/hunk/pull/1182) [`08c3da7`](https://github.com/modem-dev/hunk/commit/08c3da70d82b512c61c585c9445dd94599144b16) - Show an empty-review message instead of claiming an active filter hid files when there are no changes to review.

- [#1186](https://github.com/modem-dev/hunk/pull/1186) [`d8cd77b`](https://github.com/modem-dev/hunk/commit/d8cd77bbfc053bedbeeb049207effcd4ba86039c) - The bundled `hunk-review` skill now tells agents that agent notes start hidden, `hunk gh --help` lists its options and token variables, and the hunk.dev docs add `hunk log` and `hunk gh` to the CLI reference and correct stale install, platform, pager, watch, Jujutsu, and extension details.

- [#1183](https://github.com/modem-dev/hunk/pull/1183) [`b0afaab`](https://github.com/modem-dev/hunk/commit/b0afaabeafc93357c1618c80c87ed8753a7f56e3) - Reject nonempty patch input without recognizable file changes instead of silently opening an empty review.

- [#1178](https://github.com/modem-dev/hunk/pull/1178) [`d3543c6`](https://github.com/modem-dev/hunk/commit/d3543c618374b648510183237904cdd5251f6425) - Binary files can be selected again with next/previous file navigation (`.` and `,`) and by clicking them in the files pane.

- [#1085](https://github.com/modem-dev/hunk/pull/1085) [`654a14a`](https://github.com/modem-dev/hunk/commit/654a14a8d13caabc1f56b5888d4d960cd1b74c88) - Keep the selected file visible in the sidebar during held next-file or previous-file navigation and terminal resizing without snapping ordinary manual scrolling back to the selection.

## 0.24.0-beta.0

### Minor Changes

- [#1170](https://github.com/modem-dev/hunk/pull/1170) [`8d93ef6`](https://github.com/modem-dev/hunk/commit/8d93ef691ba43f56795d44652649188828061dcd) - Add an `auto_split_min_width` config setting with a default of 160 available diff columns, accounting for side panes and outer padding so auto layout switches between unified and split as panes open, close, or resize.

- [#1171](https://github.com/modem-dev/hunk/pull/1171) [`38b1231`](https://github.com/modem-dev/hunk/commit/38b1231e30c371c4ba5fe9a34ff96ab81296aca0) - Reveal left and right extension panes independently and add `ctx.panes.isVisible()` so guide toggles leave the files pane's state untouched.

- [#1148](https://github.com/modem-dev/hunk/pull/1148) [`82642e0`](https://github.com/modem-dev/hunk/commit/82642e0b0d90696087dec4c72546fe0f2ab41151) - Add `hunk open` to view complete syntax-highlighted files and browse directories with lazy loading, live refresh, and keyboard/mouse navigation.

- [#1167](https://github.com/modem-dev/hunk/pull/1167) [`d464cff`](https://github.com/modem-dev/hunk/commit/d464cffe527ec1725c88949613e7411c6e7b559d) - Add `hunk skill show [name]` and publish pointer skills installable with `npx skills add modem-dev/hunk -g --skill hunk-review` or `--skill hunk-extensions`, delegating agent installation to the skills CLI while loading version-matched instructions from the installed Hunk binary.

- [#1162](https://github.com/modem-dev/hunk/pull/1162) [`f0aa9af`](https://github.com/modem-dev/hunk/commit/f0aa9af122c1d7203613e7dc086041b0af573f41) - Support scoped npm packages, versions, ranges, and tags in `hunk extension install` and the shared list/update/remove workflow while preserving Git installs and blocking npm lifecycle scripts.

- [#1109](https://github.com/modem-dev/hunk/pull/1109) [`7828628`](https://github.com/modem-dev/hunk/commit/782862886a64e1d61b588d10bfa2b1d6fc374d34) - Add a `scroll_off` setting (and `--scroll-off <rows>` flag) that defaults to keeping five rows of context around the current line while stepping through a diff, like Vim's `scrolloff`, with `scroll_off = 0` or `--scroll-off 0` restoring edge-only scrolling.

- [#962](https://github.com/modem-dev/hunk/pull/962) [`55c5ac1`](https://github.com/modem-dev/hunk/commit/55c5ac1670aae213c6ea069663e60def7d542328) - Make the note composer save shortcut remappable via `hunk.review.saveNote` (default `ctrl+s`).

- [#1157](https://github.com/modem-dev/hunk/pull/1157) [`74596a0`](https://github.com/modem-dev/hunk/commit/74596a067024c71ba084dacf89e6f01e5f66e6fa) - Add `hunk completion bash` and `hunk completion zsh` to print shell completion scripts for commands, flags, and enumerated flag values.

- [#1067](https://github.com/modem-dev/hunk/pull/1067) [`49bebf7`](https://github.com/modem-dev/hunk/commit/49bebf7385cf532a9beb40f8f7a32d945b456a2e) - Add a live read-only workspace status view with sibling inspection, shared-theme navigation into Log and full diff reviews, indented tracked/untracked groups with readable theme-colored staging facts and independent ten-file expansion, clearly separated sibling worktrees, and static or versioned JSON output.

- [#1118](https://github.com/modem-dev/hunk/pull/1118) [`09a76af`](https://github.com/modem-dev/hunk/commit/09a76af7e6379d7e83c269704c0b5df5a450b952) - Add extension-owned, generation-scoped presentation filters for selecting runtime files and hunks without changing canonical review state.

- [#1105](https://github.com/modem-dev/hunk/pull/1105) [`69d1d2f`](https://github.com/modem-dev/hunk/commit/69d1d2fe2fc86a40b28b74482347a683d5045f24) - Syntax highlighting now runs in the worker by default, and the worker starts compiling the review's grammars during startup, so the first key after the review appears is no longer blocked by highlighting. `--fast` is accepted as a no-op and will be removed in a later release; Windows compiled binaries and custom themes with `syntax_scopes` keep highlighting inline.

### Patch Changes

- [#1148](https://github.com/modem-dev/hunk/pull/1148) [`82642e0`](https://github.com/modem-dev/hunk/commit/82642e0b0d90696087dec4c72546fe0f2ab41151) - Store document save coordination in the account's Hunk state directory without creating a `.hunk` project marker in the user home. This preserves project discovery and reload bounds for directories beneath the home, including Windows temporary files.

- [#1147](https://github.com/modem-dev/hunk/pull/1147) [`8111914`](https://github.com/modem-dev/hunk/commit/8111914e03f56063e0800ce882edbbad06ccfd93) - `{`/`}` and `hunk session navigate --next-comment`/`--prev-comment` no longer skip notes drawn outside the diff’s changed lines, such as after a reload moves the hunks.

- [#1157](https://github.com/modem-dev/hunk/pull/1157) [`74596a0`](https://github.com/modem-dev/hunk/commit/74596a067024c71ba084dacf89e6f01e5f66e6fa) - Respect option arguments and the `--` pathspec separator in Bash and Zsh completions, and offer help and supported leading CLI flags.

- [#1164](https://github.com/modem-dev/hunk/pull/1164) [`4acc46f`](https://github.com/modem-dev/hunk/commit/4acc46fde7ccd18c5d0b8e4a9e3716c49ad0222b) - Restore the original comment target when wheel events return the viewport in a single burst.

- [#785](https://github.com/modem-dev/hunk/pull/785) [`d2e85a0`](https://github.com/modem-dev/hunk/commit/d2e85a0847fcee8911ce386ea7b03888586049e4) - Stop re-running a failed large-diff highlight on every scroll, pick up a later successful retry
  without remounting the file, and charge worker highlight results to the cache budget by the payload
  they actually retain.

- [#1102](https://github.com/modem-dev/hunk/pull/1102) [`0871387`](https://github.com/modem-dev/hunk/commit/0871387d211dbeb0f3319db64ac6c0d5e3dbedde) - Render Git combined conflict diffs from `git diff` during paused merges and rebases.

- [#1140](https://github.com/modem-dev/hunk/pull/1140) [`f4beb16`](https://github.com/modem-dev/hunk/commit/f4beb1650c7cab6ca8accc171383d2110f80f71c) - Resolve releases from `hunk.dev/api/release/latest` so macOS no longer blocks pasting the curl install command as malware.

- [#1148](https://github.com/modem-dev/hunk/pull/1148) [`82642e0`](https://github.com/modem-dev/hunk/commit/82642e0b0d90696087dec4c72546fe0f2ab41151) - Capture the document editor's file and visible line when editing is requested, so later scrolling or selection during copy preparation cannot retarget the launch.

- [#1148](https://github.com/modem-dev/hunk/pull/1148) [`82642e0`](https://github.com/modem-dev/hunk/commit/82642e0b0d90696087dec4c72546fe0f2ab41151) - Harden document browsing and editor saves against path replacement, reject incomplete Git ignore results, and fix Windows path checks.

- [#1148](https://github.com/modem-dev/hunk/pull/1148) [`82642e0`](https://github.com/modem-dev/hunk/commit/82642e0b0d90696087dec4c72546fe0f2ab41151) - Allow document menu shortcuts to refresh, edit, and quit with configured keybindings while keeping help and theme dialogs isolated.

- [#1156](https://github.com/modem-dev/hunk/pull/1156) [`9af06b3`](https://github.com/modem-dev/hunk/commit/9af06b32082a04266bbd15f7a38db00772aa54fc) - Show the directory only once in same-directory rename labels so both filenames fit more easily in review headers.

- [#1163](https://github.com/modem-dev/hunk/pull/1163) [`7ca7eb9`](https://github.com/modem-dev/hunk/commit/7ca7eb90e4b1853c72e475cd4b68e6aa5ceff802) - Folder extensions resolve installed packages in compiled binaries with the correct export conditions while preserving documentation strings, unrelated method calls, and locally bound `require` functions.

- [#1148](https://github.com/modem-dev/hunk/pull/1148) [`82642e0`](https://github.com/modem-dev/hunk/commit/82642e0b0d90696087dec4c72546fe0f2ab41151) - Coordinate document saves across Hunk windows in the same OS account to prevent overlapping writeback and preserve losing editors' recovery copies.

- [#1148](https://github.com/modem-dev/hunk/pull/1148) [`82642e0`](https://github.com/modem-dev/hunk/commit/82642e0b0d90696087dec4c72546fe0f2ab41151) - Dismiss document-browser menus when clicking the document or tree so subsequent keys follow the newly focused content.

- [#1125](https://github.com/modem-dev/hunk/pull/1125) [`e5f4a05`](https://github.com/modem-dev/hunk/commit/e5f4a05cb726dbdf39774e08d3b45c5fde539b5f) - Preserve text typed immediately after opening a note editor, including immediate saves, without triggering global shortcuts.

- [#1130](https://github.com/modem-dev/hunk/pull/1130) [`9566e33`](https://github.com/modem-dev/hunk/commit/9566e33d930e8844a0fe910e7b9d0f822b0728cb) - Refresh the `terminal` theme about three times faster after a terminal color-scheme switch, pick up switches from terminals that answer slowly, and settle on the final palette instead of a mix of old and new colors after rapid switches.

- [#1148](https://github.com/modem-dev/hunk/pull/1148) [`82642e0`](https://github.com/modem-dev/hunk/commit/82642e0b0d90696087dec4c72546fe0f2ab41151) - Fill initial document and tree viewports without requiring scrolling when native layout temporarily reports a negative scroll position.

- [#1153](https://github.com/modem-dev/hunk/pull/1153) [`291fe75`](https://github.com/modem-dev/hunk/commit/291fe755b9161844d03b932615a69b2dbb6dc7dd) - Measure text containing U+113D1 (and other grapheme Prepend characters) with the correct terminal width instead of counting the prepend as its own cell, so slicing and wrapping agree with `string-width`.

- [#1067](https://github.com/modem-dev/hunk/pull/1067) [`49bebf7`](https://github.com/modem-dev/hunk/commit/49bebf7385cf532a9beb40f8f7a32d945b456a2e) - Keep workspace-status reviews tied to launch configuration across reloads, serialize returns from history, and keep expanded status navigation responsive.

- [#1148](https://github.com/modem-dev/hunk/pull/1148) [`82642e0`](https://github.com/modem-dev/hunk/commit/82642e0b0d90696087dec4c72546fe0f2ab41151) - Preserve the visible source line in complete documents when wrapping, resizing, toggling line numbers, or refreshing shortened files.

- [#1161](https://github.com/modem-dev/hunk/pull/1161) [`58ecbc5`](https://github.com/modem-dev/hunk/commit/58ecbc5bf6ebb23ba3856482f81c1ac1681a3e72) - Keep the file filter focused in pager mode when files reappear after a filter matches no files.

- [#1148](https://github.com/modem-dev/hunk/pull/1148) [`82642e0`](https://github.com/modem-dev/hunk/commit/82642e0b0d90696087dec4c72546fe0f2ab41151) - Allow bounded cold PowerShell startup time when locating the Windows account's document save namespace. Account lookup failures still refuse writeback and preserve recovery copies.

- [#1112](https://github.com/modem-dev/hunk/pull/1112) [`606a3dc`](https://github.com/modem-dev/hunk/commit/606a3dcb9a1c8e45f886e547a241309322a71671) - Fix plain-text Git pager output being truncated or failing with EPIPE when stdout is piped.

- [#1146](https://github.com/modem-dev/hunk/pull/1146) [`e1ec8c1`](https://github.com/modem-dev/hunk/commit/e1ec8c1f9d802cc6bfe2393391364b5a55e045c5) - Name the repository in every Jujutsu source-read diagnostic. A missing `jj` binary and an unreadable `jj` stream now log the repo path beside the revision and file, as a failed `jj file show` already did.

- [#920](https://github.com/modem-dev/hunk/pull/920) [`f3e78cb`](https://github.com/modem-dev/hunk/commit/f3e78cb6d38203180f2b8795f774ce434b2d1ac3) - Store persistent Hunk state under the XDG state directory while preserving existing state and global extension locations.

- [#1148](https://github.com/modem-dev/hunk/pull/1148) [`82642e0`](https://github.com/modem-dev/hunk/commit/82642e0b0d90696087dec4c72546fe0f2ab41151) - Preserve pending filesystem refreshes when selecting a file or changing expanded directories in the document browser.

- [#1149](https://github.com/modem-dev/hunk/pull/1149) [`252f59d`](https://github.com/modem-dev/hunk/commit/252f59dd39409b2390d02b0f9e003819c9d41176) - `hunk session` commands that select a window with `--repo` or `--session-path` now say which path matched no live session, instead of failing with `protocol-validation-failed` (for example, when run from a different git worktree than the Hunk window). The session daemon produces this message, so it appears once a daemon from this release is running; an older daemon keeps answering with `protocol-validation-failed` until it restarts.

- [#1080](https://github.com/modem-dev/hunk/pull/1080) [`8e0bc1a`](https://github.com/modem-dev/hunk/commit/8e0bc1af1c5c970ddd6b44712b6c050db4c0faa8) - Extension VCS operation registration now requires `watchSignature` and `watchPlan` to be absent or callable. A non-callable hook is dropped along with its operation at registration instead of throwing a `TypeError` the first time watch planning invokes it.

- [#1131](https://github.com/modem-dev/hunk/pull/1131) [`8dae12f`](https://github.com/modem-dev/hunk/commit/8dae12f75e619027d08d545607705fdd0152d970) - `hunk session reload` onto a diff that leaves out a file holding a live note keeps the session connected, and the note returns when a later reload brings its file back.

- [#1148](https://github.com/modem-dev/hunk/pull/1148) [`82642e0`](https://github.com/modem-dev/hunk/commit/82642e0b0d90696087dec4c72546fe0f2ab41151) - Preserve every unique document editor failure notice and print its full recovery location after terminal teardown, even after later successful edits.

- [#1148](https://github.com/modem-dev/hunk/pull/1148) [`82642e0`](https://github.com/modem-dev/hunk/commit/82642e0b0d90696087dec4c72546fe0f2ab41151) - Prevent overlapping document edits and lost recovery notices on quit, preserve wrapped text beside scrollbars, release vanished directory expansions, and restore keyboard scrolling in controls help.

- [#1165](https://github.com/modem-dev/hunk/pull/1165) [`529f110`](https://github.com/modem-dev/hunk/commit/529f1109efdb29c28f45e273e8b9e96dff1919c3) - Terminal editor handoffs release Hunk's stdin reader before launching the editor so Windows keyboard input does not wait for an extra Enter press.

- [#1157](https://github.com/modem-dev/hunk/pull/1157) [`74596a0`](https://github.com/modem-dev/hunk/commit/74596a067024c71ba084dacf89e6f01e5f66e6fa) - Handle Bash word-break fragments, nested session reload commands, and `--fast` shorthand in shell completion, and use Zsh's native argument completion for options and values.

- [#1148](https://github.com/modem-dev/hunk/pull/1148) [`82642e0`](https://github.com/modem-dev/hunk/commit/82642e0b0d90696087dec4c72546fe0f2ab41151) - Keep document browser watch subscriptions alive across unchanged refreshes so files created during directory metadata queries appear automatically.

- [#1148](https://github.com/modem-dev/hunk/pull/1148) [`82642e0`](https://github.com/modem-dev/hunk/commit/82642e0b0d90696087dec4c72546fe0f2ab41151) - Keep document browsing updates live after watched directories are replaced or deleted and recreated at the same path.

- [#1067](https://github.com/modem-dev/hunk/pull/1067) [`49bebf7`](https://github.com/modem-dev/hunk/commit/49bebf7385cf532a9beb40f8f7a32d945b456a2e) - Report history cursor cleanup failures when quitting during or after a refresh.

- [#1134](https://github.com/modem-dev/hunk/pull/1134) [`9eb1421`](https://github.com/modem-dev/hunk/commit/9eb142125ff6832efb7b1fca3dc4ec6889e2e799) - Keep Hunk sessions alive while window is suspended.

- [#1148](https://github.com/modem-dev/hunk/pull/1148) [`82642e0`](https://github.com/modem-dev/hunk/commit/82642e0b0d90696087dec4c72546fe0f2ab41151) - Keep document focus, help, themes, and menus consistent when keyboard or mouse actions arrive before the next render.

- [#1160](https://github.com/modem-dev/hunk/pull/1160) [`48e6981`](https://github.com/modem-dev/hunk/commit/48e69810b72d6cdade7a83609544636b3dc1965e) - Reveal the full note composer when opening a draft near the bottom of the diff pane, scrolling only when needed to keep the input and Save/Cancel controls visible.

- [#1166](https://github.com/modem-dev/hunk/pull/1166) [`7572a22`](https://github.com/modem-dev/hunk/commit/7572a2281576094ba135d4b2be65d8c9a3ca97db) - Link the matching GitHub release notes after `hunk update` installs a version, reports one as already current, or checks for a newer one.

- [#1143](https://github.com/modem-dev/hunk/pull/1143) [`b237c18`](https://github.com/modem-dev/hunk/commit/b237c18c21aae2bba5f5fe5856241d5270843f7f) - Fix stale comment targets after scrolling or stepping the cursor.

## 0.23.0

### Minor Changes

- [#1129](https://github.com/modem-dev/hunk/pull/1129) [`0a67560`](https://github.com/modem-dev/hunk/commit/0a67560cfd4f4ad2a01251018c4caa538a1f107a) - Bundle `hunk gh` for reviewing GitHub pull requests, commits, and comparisons without a separate extension or the GitHub CLI, with exact-id controls through `[extensions] disabled`, `--disable-extension`, and `--enable-extension`.

- [#1096](https://github.com/modem-dev/hunk/pull/1096) [`0a41a76`](https://github.com/modem-dev/hunk/commit/0a41a7613e5d017f466b8e4a18851d261da48288) - `/` now searches diff content from a `less`-style prompt on the status row and `n` / `N` step through matches with in-diff marks; the file filter stays on Tab and in the menu (`"hunk.review.focusFilter" = "/"` restores it), note stepping ships unbound, and extension API 27 adds `ctx.selection.files`.

- [#1099](https://github.com/modem-dev/hunk/pull/1099) [`392cb7f`](https://github.com/modem-dev/hunk/commit/392cb7f99661270ff77df1f6c6bae9d9f5a0f156) - Make a session daemon left over from a previous Hunk build visible and replaceable.

  A window the daemon refuses now shows a sticky status-bar notice naming which side is older and
  what to do: run `hunk daemon restart` when the daemon is the older build, or relaunch the window
  when it is the newer one. A window whose registration the daemon rejects after the handshake gets
  its own notice instead of silently reconnecting.

  `hunk session` commands fail with a structured `daemon-build-mismatch` error that says which side
  is older, counts the attached windows, and recommends an action; under `--json` it is returned
  in-band with the build details.

  New `hunk daemon status` reports the daemon's version, uptime, and attached windows, and new
  `hunk daemon restart` replaces the daemon with one from the current build after confirming how
  many windows that disconnects. Under `HUNK_DEBUG=1` the daemon logs which parser rejected a
  registration.

- [#1053](https://github.com/modem-dev/hunk/pull/1053) [`ee556ac`](https://github.com/modem-dev/hunk/commit/ee556ac841c1b5a872b80f247816a71e8104605f) - Let file-view extensions declare complete code documents and map symbolic spans into them for host-owned, theme-aware syntax highlighting with bounded worker, cache, and plain-fallback behavior.

- [#1095](https://github.com/modem-dev/hunk/pull/1095) [`515188e`](https://github.com/modem-dev/hunk/commit/515188eaf688751fd01e48f9b8528443cdb4a8e1) - The bottom status row is now a host-owned status line with real inline inputs for the file filter and `hunk log` search, and extension API 26 lets extensions set status items (`ctx.statusLine`) and ask for a line of text inline (`ctx.prompts.line()`).

- [#1128](https://github.com/modem-dev/hunk/pull/1128) [`6c95708`](https://github.com/modem-dev/hunk/commit/6c9570858e644f59cd6ffb070a0dfb5a7040690a) - Add a `terminal` theme that follows the terminal's own foreground, background, and ANSI palette for diffs, chrome, and syntax highlighting, and make it the default theme. Hunk re-reads the terminal's colors and repaints when the terminal reports a color-scheme change or on `SIGWINCH`, so switching terminal themes restyles a running Hunk.

### Patch Changes

- [#853](https://github.com/modem-dev/hunk/pull/853) [`dc17b5d`](https://github.com/modem-dev/hunk/commit/dc17b5d19c73a0d5cbb761263b3d43c80c6a898a) - Let reviewers configure a fixed number of rows per mouse-wheel event for faster large-diff scrolling.

- [#1095](https://github.com/modem-dev/hunk/pull/1095) [`515188e`](https://github.com/modem-dev/hunk/commit/515188eaf688751fd01e48f9b8528443cdb4a8e1) - Keep the focused file filter and its current text open across content reloads.

- [#1099](https://github.com/modem-dev/hunk/pull/1099) [`392cb7f`](https://github.com/modem-dev/hunk/commit/392cb7f99661270ff77df1f6c6bae9d9f5a0f156) - npm installs now fall back to the bundled JavaScript runtime when the prebuilt binary cannot run on the machine, report signal exits as 128 + signal, and pick the native arm64 build under Rosetta.

- [#1108](https://github.com/modem-dev/hunk/pull/1108) [`b72696a`](https://github.com/modem-dev/hunk/commit/b72696a7b1c0d5ea1e3e0dbb2faf1fdbe697d8a5) - Fix `hunk patch` (and other review flows) under the Nix flake package by installing the `hunkdiff` alias next to `hunk`, mirroring the npm package's dual binaries. Without it the review flow fails with "unable to execute '…/bin/hunkdiff'".

- [#1095](https://github.com/modem-dev/hunk/pull/1095) [`515188e`](https://github.com/modem-dev/hunk/commit/515188eaf688751fd01e48f9b8528443cdb4a8e1) - Truncate long status prompt lead-ins so typed input stays visible beside the keyboard-mode badge on narrow terminals.

- [#1079](https://github.com/modem-dev/hunk/pull/1079) [`33eb12f`](https://github.com/modem-dev/hunk/commit/33eb12f92cff9dd2539814e7a564dd4d40b4ee41) - Opening the help dialog or menu for the first time no longer waits ~300 ms.

- [#1111](https://github.com/modem-dev/hunk/pull/1111) [`5e802c2`](https://github.com/modem-dev/hunk/commit/5e802c2fe1f8f3f474f39e4208f7f9063107f0dc) - Large reviews no longer print a `MaxListenersExceededWarning` over the terminal UI when more than ten files are on screen.

- [#1096](https://github.com/modem-dev/hunk/pull/1096) [`0a41a76`](https://github.com/modem-dev/hunk/commit/0a41a7613e5d017f466b8e4a18851d261da48288) - Preserve surrounding whitespace in content search queries when matching, repeating, and reopening the prompt.

- [#1096](https://github.com/modem-dev/hunk/pull/1096) [`0a41a76`](https://github.com/modem-dev/hunk/commit/0a41a7613e5d017f466b8e4a18851d261da48288) - Highlight every non-overlapping search occurrence on a matching line while keeping only the first landed match current.

- [#1116](https://github.com/modem-dev/hunk/pull/1116) [`a7ba8bc`](https://github.com/modem-dev/hunk/commit/a7ba8bc0e2a75e0e12ec416d7bd401ef88bd6367) - Resolve bundled skills from the nearest matching directory, preferring `hunkdiff/skills`, then `skills`, then `node_modules/hunkdiff/skills` within that directory to avoid unrelated ancestor and nested-package copies.

- [#1078](https://github.com/modem-dev/hunk/pull/1078) [`f86a04e`](https://github.com/modem-dev/hunk/commit/f86a04ed0325e641d7d96067992f14849016ec8b) - Reduce startup input stalls by loading syntax-highlighting WASM without synchronous base64 decoding.

- [#1073](https://github.com/modem-dev/hunk/pull/1073) [`9b95a71`](https://github.com/modem-dev/hunk/commit/9b95a71b76c472bad21ffa5cc6b01b204e2f6f7a) - Pass the selected line to Zed (`zed` and `zeditor`) when opening a file with `e`, matching the existing Helix support.

## 0.22.0

### Minor Changes

- [#1044](https://github.com/modem-dev/hunk/pull/1044) [`2124066`](https://github.com/modem-dev/hunk/commit/21240662080433a987fe9dc98f5e2ff865b3b813) - Add visible keyboard selection for review notes. Line-by-line movement now stops on every comment and reply in rendered order; saving or clicking a note makes it active, with next/previous note navigation and persistent edit, reply, and delete shortcuts on the active note.

- [#1012](https://github.com/modem-dev/hunk/pull/1012) [`a83da6d`](https://github.com/modem-dev/hunk/commit/a83da6d7d11a873da80c824e26497b046201e9c7) - Add session CLI support for replying to existing inline review notes with inherited code anchors.

- [#931](https://github.com/modem-dev/hunk/pull/931) [`d0bf162`](https://github.com/modem-dev/hunk/commit/d0bf162dda6d5de828f64fd432ba9e6660489ef7) - Add persistent mouse and keyboard diff selections with explicit Comment, Copy, and Clear actions, including multiline review-note anchors.

- [#986](https://github.com/modem-dev/hunk/pull/986) [`7d27181`](https://github.com/modem-dev/hunk/commit/7d2718133b381aacde5362cd1807a3372ae1bc0d) - Let extension CLI commands attach validated provider-neutral review metadata when they delegate a patch into Hunk, expose it to extension panes and live-session snapshots, and show delegated change-request identity in a concise built-in top pane.

- [#1039](https://github.com/modem-dev/hunk/pull/1039) [`93250a8`](https://github.com/modem-dev/hunk/commit/93250a8128f183939bb00fc84ca27c48d1eb7a22) - Add configurable `hunk.history.*` command keybindings to the interactive history view.

- [#1009](https://github.com/modem-dev/hunk/pull/1009) [`e1001ae`](https://github.com/modem-dev/hunk/commit/e1001ae8493806aab2c120ac4f9edd1dfb79f7cf) - Allow folders in the wide sidebar tree to be collapsed and expanded with the mouse while file navigation reveals destinations hidden inside collapsed folders.

- [#1016](https://github.com/modem-dev/hunk/pull/1016) [`07c5892`](https://github.com/modem-dev/hunk/commit/07c58927fe13395cb5e7c10d498d78dcefbd3725) - Show history-style commit metadata in the review-info panel when opening a commit from interactive `hunk log`, with a copyable right-aligned revision and public pane clipboard/theme support.

- [#1064](https://github.com/modem-dev/hunk/pull/1064) [`661534f`](https://github.com/modem-dev/hunk/commit/661534f40a4c258f756679797c7e6738b72051da) - Show commit and comparison information, including short revision IDs, above direct CLI revision
  reviews for Git, Jujutsu, and Sapling.

- [#1031](https://github.com/modem-dev/hunk/pull/1031) [`e3e4a6a`](https://github.com/modem-dev/hunk/commit/e3e4a6ab82272b44c08c9cc651fbe61a1a5e11ad) - Add cancellable contiguous multi-commit selection to unfiltered interactive history with Shift+Arrow, J/K, and Shift-click controls, opening the inclusive cumulative change in one review.

- [#1011](https://github.com/modem-dev/hunk/pull/1011) [`bf3c2a7`](https://github.com/modem-dev/hunk/commit/bf3c2a7aad763079232cb2da8b4b7b3723537922) - Redesign interactive `hunk log` with themed GitHub-style day groups, account-like author handles, relative timestamps, and an optional commit graph view.

- [#1038](https://github.com/modem-dev/hunk/pull/1038) [`9919017`](https://github.com/modem-dev/hunk/commit/99190170947c8392944f1f6c65bb79bb1d1270f9) - Add `v` visual range selection plus shared full-page and half-page movement keys to interactive history.

- [#979](https://github.com/modem-dev/hunk/pull/979) [`9219562`](https://github.com/modem-dev/hunk/commit/921956215557de8792a953758358b07c23d1c33c) - Add themed, static-first Git and Jujutsu history with compact output and an interactive browser that opens selected commits in Hunk.

- [#988](https://github.com/modem-dev/hunk/pull/988) [`622c0a3`](https://github.com/modem-dev/hunk/commit/622c0a363724ec20eeec6c392cc3058e3aacec52) - Let extension lifecycle and custom-event handlers request a coalesced host review reload after external agents change reviewed files.

- [#987](https://github.com/modem-dev/hunk/pull/987) [`1598b0d`](https://github.com/modem-dev/hunk/commit/1598b0d4f1acb3784a6aa7c5da3937586f7f134a) - Open `hunk log` as an auto-responsive terminal browser with GitHub-inspired rows, right-aligned commit links and copy actions, while preserving static output for pipes and `--static`.

- [#983](https://github.com/modem-dev/hunk/pull/983) [`b4d4f6b`](https://github.com/modem-dev/hunk/commit/b4d4f6b588b6a04cc3d71db4bd74f058c895369f) - Add Hunk's desktop menu chrome, live theme picker, and provider-owned merge-parent selection to the interactive repository history browser.

- [#941](https://github.com/modem-dev/hunk/pull/941) [`f55894d`](https://github.com/modem-dev/hunk/commit/f55894dcd3774f21c77b73d4eb19a2a56102858d) - Animate docked panes as they open and close, moving the review pane alongside them.

- [#945](https://github.com/modem-dev/hunk/pull/945) [`a4e3d7a`](https://github.com/modem-dev/hunk/commit/a4e3d7a705f30602baf368fce961e120f3b3e67f) - Rename the single-column diff layout to unified, add canonical OpenTUI and extension API v23 fields, and retain deprecated stack compatibility across existing CLI, config, command, OpenTUI, and extension integrations.

### Patch Changes

- [#1075](https://github.com/modem-dev/hunk/pull/1075) [`0d68a61`](https://github.com/modem-dev/hunk/commit/0d68a6107f3b1b9512d1970feea8aaa04074297f) - Watch mode no longer freezes the review while checking Git for changes, and extension API generation 25 adds Promise-returning, cancellable `watchSignature` hooks.

- [#1045](https://github.com/modem-dev/hunk/pull/1045) [`e2beb21`](https://github.com/modem-dev/hunk/commit/e2beb21e72924ecea66acb0811b4e7a3f342fca3) - Keep diff view preferences active when moving between history and commit reviews in the same session.

- [#990](https://github.com/modem-dev/hunk/pull/990) [`f41a03d`](https://github.com/modem-dev/hunk/commit/f41a03d6378c6bcf10a6d2f742558dc6e63f399a) - Upgrade the bundled Bun runtime to 1.4.2 for lower memory use and runtime fixes.

- [#1032](https://github.com/modem-dev/hunk/pull/1032) [`5ecc4dd`](https://github.com/modem-dev/hunk/commit/5ecc4dda1c131d6a8ea503ea6bbc83f7418fd1a2) - Show multi-commit history metadata as compact responsive rows with reusable click-to-copy revision actions, and let extension panes derive a preferred size from current review facts.

- [#1050](https://github.com/modem-dev/hunk/pull/1050) [`4f95ca5`](https://github.com/modem-dev/hunk/commit/4f95ca52095e327d92ec435545a4f049a3e044f2) - Prevent delayed editor updates from crashing a review after a note is saved.

- [#1036](https://github.com/modem-dev/hunk/pull/1036) [`7947ca9`](https://github.com/modem-dev/hunk/commit/7947ca935f8a6ed2307248ce267e6914f109fb57) - Cap pane animation rendering at 30 FPS to avoid unnecessary CPU usage, and add an `animations = false` config setting for immediate pane transitions.

- [#1069](https://github.com/modem-dev/hunk/pull/1069) [`f5b8b24`](https://github.com/modem-dev/hunk/commit/f5b8b247f2d9a20ff96fc1e53be8377b2b2397f4) - Route curl-install release checks through globally refreshed metadata by default while retaining direct GitHub fallback and analytics opt-outs.

- [#992](https://github.com/modem-dev/hunk/pull/992) [`554cfc0`](https://github.com/modem-dev/hunk/commit/554cfc04c613f014d5e3044febc9079e534499d4) - Keep commit reviews responsive while bundled VCS commands run, and share one correctly owned extension lifecycle across retained history and embedded reviews.

- [#1043](https://github.com/modem-dev/hunk/pull/1043) [`f143e8e`](https://github.com/modem-dev/hunk/commit/f143e8ee1bb8544a590fcdc5e041d5743541098e) - Restore fast first-frame rendering for long wrapped split-view lines while preserving multiline copy selections and note range guides.

- [#989](https://github.com/modem-dev/hunk/pull/989) [`e884bca`](https://github.com/modem-dev/hunk/commit/e884bca4c8d9c9c38e54adfee5bc03a8162bed6b) - Keep the themed history loading screen visible until a selected commit review is ready to claim the terminal.

- [#1040](https://github.com/modem-dev/hunk/pull/1040) [`f9ef7ce`](https://github.com/modem-dev/hunk/commit/f9ef7ceff546575b35cf1ac9b95abefe7fc039cd) - Keep theme changes active when moving between history and review surfaces in the same session.

- [#969](https://github.com/modem-dev/hunk/pull/969) [`0aa24d3`](https://github.com/modem-dev/hunk/commit/0aa24d38f63f7460bc4adf0e6148f8a525f2607d) - Add an opt-in, privacy-preserving cached endpoint for curl-install release checks, rate-limit automatic checks, and retain direct GitHub fallback and analytics opt-outs.

- [#1054](https://github.com/modem-dev/hunk/pull/1054) [`c5bb30d`](https://github.com/modem-dev/hunk/commit/c5bb30d470ab55003f24f281ce419eab4854d699) - Restore automatic and manual reloads for direct-file comparisons launched outside repositories.

- [#991](https://github.com/modem-dev/hunk/pull/991) [`6d4440a`](https://github.com/modem-dev/hunk/commit/6d4440a5021ad72493c914e35e5561a319d7161a) - Make `alt` and `option` keybindings work with both legacy terminal and Kitty keyboard encodings while preserving distinct Meta bindings when the terminal reports them.

- [#992](https://github.com/modem-dev/hunk/pull/992) [`554cfc0`](https://github.com/modem-dev/hunk/commit/554cfc04c613f014d5e3044febc9079e534499d4) - Keep `hunk log` and opened commit reviews in one terminal renderer so returning never exposes previous terminal output.

- [#927](https://github.com/modem-dev/hunk/pull/927) [`dee21c4`](https://github.com/modem-dev/hunk/commit/dee21c497c139b4ab441fa1f4d0d180c489af3b3) - Report the underlying health-probe failure when a reachable session daemon port cannot be verified.

- [#1015](https://github.com/modem-dev/hunk/pull/1015) [`cbf77de`](https://github.com/modem-dev/hunk/commit/cbf77de94abe164a5b02c86dc4bb6401ea8d4bb0) - Prompt to save theme changes when quitting an interactive `hunk log` session, matching other review commands.

- [#1046](https://github.com/modem-dev/hunk/pull/1046) [`923ce03`](https://github.com/modem-dev/hunk/commit/923ce0352707468f60676dc4820d3d54fc933b69) - Stop drawing duplicate right-side range connectors on threaded reply cards.

- [#1076](https://github.com/modem-dev/hunk/pull/1076) [`0a2d52f`](https://github.com/modem-dev/hunk/commit/0a2d52f255a8f4d18ab734f56c908bee4267d90c) - Keep automatic refresh working on Linux after deleting and recreating nested directories.

- [#1076](https://github.com/modem-dev/hunk/pull/1076) [`0a2d52f`](https://github.com/modem-dev/hunk/commit/0a2d52f255a8f4d18ab734f56c908bee4267d90c) - Watch mode registers directory watchers in small batches so large repositories stay responsive during the first interaction on Linux.

- [#1035](https://github.com/modem-dev/hunk/pull/1035) [`09f06a2`](https://github.com/modem-dev/hunk/commit/09f06a247283d754464b9c36977dcc94f7018533) - Shorten full Git commit IDs to seven characters in comparison titles so the title bar stays compact.

- [#1068](https://github.com/modem-dev/hunk/pull/1068) [`795d835`](https://github.com/modem-dev/hunk/commit/795d83501e3d42535d63c237f3e04ab9401c4715) - Use `1` for unified diffs and `2` for split diffs by default.

- [#1029](https://github.com/modem-dev/hunk/pull/1029) [`367dbbe`](https://github.com/modem-dev/hunk/commit/367dbbe5c1d9eb5337999ef79fd878ccadf947e9) - Print reviews as static plain text instead of launching the interactive TUI when stdout is not a terminal.

- [#996](https://github.com/modem-dev/hunk/pull/996) [`c6d15c0`](https://github.com/modem-dev/hunk/commit/c6d15c06b13e5ec920290c7a4a19c155b7c4c4de) - Keep suspended Hunk jobs alive so `fg` restores the TUI and its in-progress state.

- [#1051](https://github.com/modem-dev/hunk/pull/1051) [`64c0abd`](https://github.com/modem-dev/hunk/commit/64c0abd7a6a89570d0b7a53c85951182c8668505) - Keep wrapped diff rows responsive by sharing one hover target across their visual lines.

## 0.22.0-beta.1

### Minor Changes

- [#1064](https://github.com/modem-dev/hunk/pull/1064) [`661534f`](https://github.com/modem-dev/hunk/commit/661534f40a4c258f756679797c7e6738b72051da) - Show commit and comparison information, including short revision IDs, above direct CLI revision
  reviews for Git, Jujutsu, and Sapling.

### Patch Changes

- [#1069](https://github.com/modem-dev/hunk/pull/1069) [`f5b8b24`](https://github.com/modem-dev/hunk/commit/f5b8b247f2d9a20ff96fc1e53be8377b2b2397f4) - Route curl-install release checks through globally refreshed metadata by default while retaining direct GitHub fallback and analytics opt-outs.

- [#1068](https://github.com/modem-dev/hunk/pull/1068) [`795d835`](https://github.com/modem-dev/hunk/commit/795d83501e3d42535d63c237f3e04ab9401c4715) - Use `1` for unified diffs and `2` for split diffs by default.

## 0.22.0-beta.0

### Minor Changes

- [#1044](https://github.com/modem-dev/hunk/pull/1044) [`2124066`](https://github.com/modem-dev/hunk/commit/21240662080433a987fe9dc98f5e2ff865b3b813) - Add visible keyboard selection for review notes. Line-by-line movement now stops on every comment and reply in rendered order; saving or clicking a note makes it active, with next/previous note navigation and persistent edit, reply, and delete shortcuts on the active note.

- [#1012](https://github.com/modem-dev/hunk/pull/1012) [`a83da6d`](https://github.com/modem-dev/hunk/commit/a83da6d7d11a873da80c824e26497b046201e9c7) - Add session CLI support for replying to existing inline review notes with inherited code anchors.

- [#931](https://github.com/modem-dev/hunk/pull/931) [`d0bf162`](https://github.com/modem-dev/hunk/commit/d0bf162dda6d5de828f64fd432ba9e6660489ef7) - Add persistent mouse and keyboard diff selections with explicit Comment, Copy, and Clear actions, including multiline review-note anchors.

- [#986](https://github.com/modem-dev/hunk/pull/986) [`7d27181`](https://github.com/modem-dev/hunk/commit/7d2718133b381aacde5362cd1807a3372ae1bc0d) - Let extension CLI commands attach validated provider-neutral review metadata when they delegate a patch into Hunk, expose it to extension panes and live-session snapshots, and show delegated change-request identity in a concise built-in top pane.

- [#1039](https://github.com/modem-dev/hunk/pull/1039) [`93250a8`](https://github.com/modem-dev/hunk/commit/93250a8128f183939bb00fc84ca27c48d1eb7a22) - Add configurable `hunk.history.*` command keybindings to the interactive history view.

- [#1009](https://github.com/modem-dev/hunk/pull/1009) [`e1001ae`](https://github.com/modem-dev/hunk/commit/e1001ae8493806aab2c120ac4f9edd1dfb79f7cf) - Allow folders in the wide sidebar tree to be collapsed and expanded with the mouse while file navigation reveals destinations hidden inside collapsed folders.

- [#1016](https://github.com/modem-dev/hunk/pull/1016) [`07c5892`](https://github.com/modem-dev/hunk/commit/07c58927fe13395cb5e7c10d498d78dcefbd3725) - Show history-style commit metadata in the review-info panel when opening a commit from interactive `hunk log`, with a copyable right-aligned revision and public pane clipboard/theme support.

- [#1031](https://github.com/modem-dev/hunk/pull/1031) [`e3e4a6a`](https://github.com/modem-dev/hunk/commit/e3e4a6ab82272b44c08c9cc651fbe61a1a5e11ad) - Add cancellable contiguous multi-commit selection to unfiltered interactive history with Shift+Arrow, J/K, and Shift-click controls, opening the inclusive cumulative change in one review.

- [#1011](https://github.com/modem-dev/hunk/pull/1011) [`bf3c2a7`](https://github.com/modem-dev/hunk/commit/bf3c2a7aad763079232cb2da8b4b7b3723537922) - Redesign interactive `hunk log` with themed GitHub-style day groups, account-like author handles, relative timestamps, and an optional commit graph view.

- [#1038](https://github.com/modem-dev/hunk/pull/1038) [`9919017`](https://github.com/modem-dev/hunk/commit/99190170947c8392944f1f6c65bb79bb1d1270f9) - Add `v` visual range selection plus shared full-page and half-page movement keys to interactive history.

- [#979](https://github.com/modem-dev/hunk/pull/979) [`9219562`](https://github.com/modem-dev/hunk/commit/921956215557de8792a953758358b07c23d1c33c) - Add themed, static-first Git and Jujutsu history with compact output and an interactive browser that opens selected commits in Hunk.

- [#988](https://github.com/modem-dev/hunk/pull/988) [`622c0a3`](https://github.com/modem-dev/hunk/commit/622c0a363724ec20eeec6c392cc3058e3aacec52) - Let extension lifecycle and custom-event handlers request a coalesced host review reload after external agents change reviewed files.

- [#987](https://github.com/modem-dev/hunk/pull/987) [`1598b0d`](https://github.com/modem-dev/hunk/commit/1598b0d4f1acb3784a6aa7c5da3937586f7f134a) - Open `hunk log` as an auto-responsive terminal browser with GitHub-inspired rows, right-aligned commit links and copy actions, while preserving static output for pipes and `--static`.

- [#983](https://github.com/modem-dev/hunk/pull/983) [`b4d4f6b`](https://github.com/modem-dev/hunk/commit/b4d4f6b588b6a04cc3d71db4bd74f058c895369f) - Add Hunk's desktop menu chrome, live theme picker, and provider-owned merge-parent selection to the interactive repository history browser.

- [#941](https://github.com/modem-dev/hunk/pull/941) [`f55894d`](https://github.com/modem-dev/hunk/commit/f55894dcd3774f21c77b73d4eb19a2a56102858d) - Animate docked panes as they open and close, moving the review pane alongside them.

- [#945](https://github.com/modem-dev/hunk/pull/945) [`a4e3d7a`](https://github.com/modem-dev/hunk/commit/a4e3d7a705f30602baf368fce961e120f3b3e67f) - Rename the single-column diff layout to unified, add canonical OpenTUI and extension API v23 fields, and retain deprecated stack compatibility across existing CLI, config, command, OpenTUI, and extension integrations.

### Patch Changes

- [#1045](https://github.com/modem-dev/hunk/pull/1045) [`e2beb21`](https://github.com/modem-dev/hunk/commit/e2beb21e72924ecea66acb0811b4e7a3f342fca3) - Keep diff view preferences active when moving between history and commit reviews in the same session.

- [#990](https://github.com/modem-dev/hunk/pull/990) [`f41a03d`](https://github.com/modem-dev/hunk/commit/f41a03d6378c6bcf10a6d2f742558dc6e63f399a) - Upgrade the bundled Bun runtime to 1.4.2 for lower memory use and runtime fixes.

- [#1032](https://github.com/modem-dev/hunk/pull/1032) [`5ecc4dd`](https://github.com/modem-dev/hunk/commit/5ecc4dda1c131d6a8ea503ea6bbc83f7418fd1a2) - Show multi-commit history metadata as compact responsive rows with reusable click-to-copy revision actions, and let extension panes derive a preferred size from current review facts.

- [#1050](https://github.com/modem-dev/hunk/pull/1050) [`4f95ca5`](https://github.com/modem-dev/hunk/commit/4f95ca52095e327d92ec435545a4f049a3e044f2) - Prevent delayed editor updates from crashing a review after a note is saved.

- [#1036](https://github.com/modem-dev/hunk/pull/1036) [`7947ca9`](https://github.com/modem-dev/hunk/commit/7947ca935f8a6ed2307248ce267e6914f109fb57) - Cap pane animation rendering at 30 FPS to avoid unnecessary CPU usage, and add an `animations = false` config setting for immediate pane transitions.

- [#992](https://github.com/modem-dev/hunk/pull/992) [`554cfc0`](https://github.com/modem-dev/hunk/commit/554cfc04c613f014d5e3044febc9079e534499d4) - Keep commit reviews responsive while bundled VCS commands run, and share one correctly owned extension lifecycle across retained history and embedded reviews.

- [#1043](https://github.com/modem-dev/hunk/pull/1043) [`f143e8e`](https://github.com/modem-dev/hunk/commit/f143e8ee1bb8544a590fcdc5e041d5743541098e) - Restore fast first-frame rendering for long wrapped split-view lines while preserving multiline copy selections and note range guides.

- [#989](https://github.com/modem-dev/hunk/pull/989) [`e884bca`](https://github.com/modem-dev/hunk/commit/e884bca4c8d9c9c38e54adfee5bc03a8162bed6b) - Keep the themed history loading screen visible until a selected commit review is ready to claim the terminal.

- [#1040](https://github.com/modem-dev/hunk/pull/1040) [`f9ef7ce`](https://github.com/modem-dev/hunk/commit/f9ef7ceff546575b35cf1ac9b95abefe7fc039cd) - Keep theme changes active when moving between history and review surfaces in the same session.

- [#969](https://github.com/modem-dev/hunk/pull/969) [`0aa24d3`](https://github.com/modem-dev/hunk/commit/0aa24d38f63f7460bc4adf0e6148f8a525f2607d) - Add an opt-in, privacy-preserving cached endpoint for curl-install release checks, rate-limit automatic checks, and retain direct GitHub fallback and analytics opt-outs.

- [#1054](https://github.com/modem-dev/hunk/pull/1054) [`c5bb30d`](https://github.com/modem-dev/hunk/commit/c5bb30d470ab55003f24f281ce419eab4854d699) - Restore automatic and manual reloads for direct-file comparisons launched outside repositories.

- [#991](https://github.com/modem-dev/hunk/pull/991) [`6d4440a`](https://github.com/modem-dev/hunk/commit/6d4440a5021ad72493c914e35e5561a319d7161a) - Make `alt` and `option` keybindings work with both legacy terminal and Kitty keyboard encodings while preserving distinct Meta bindings when the terminal reports them.

- [#992](https://github.com/modem-dev/hunk/pull/992) [`554cfc0`](https://github.com/modem-dev/hunk/commit/554cfc04c613f014d5e3044febc9079e534499d4) - Keep `hunk log` and opened commit reviews in one terminal renderer so returning never exposes previous terminal output.

- [#927](https://github.com/modem-dev/hunk/pull/927) [`dee21c4`](https://github.com/modem-dev/hunk/commit/dee21c497c139b4ab441fa1f4d0d180c489af3b3) - Report the underlying health-probe failure when a reachable session daemon port cannot be verified.

- [#1015](https://github.com/modem-dev/hunk/pull/1015) [`cbf77de`](https://github.com/modem-dev/hunk/commit/cbf77de94abe164a5b02c86dc4bb6401ea8d4bb0) - Prompt to save theme changes when quitting an interactive `hunk log` session, matching other review commands.

- [#1046](https://github.com/modem-dev/hunk/pull/1046) [`923ce03`](https://github.com/modem-dev/hunk/commit/923ce0352707468f60676dc4820d3d54fc933b69) - Stop drawing duplicate right-side range connectors on threaded reply cards.

- [#1035](https://github.com/modem-dev/hunk/pull/1035) [`09f06a2`](https://github.com/modem-dev/hunk/commit/09f06a247283d754464b9c36977dcc94f7018533) - Shorten full Git commit IDs to seven characters in comparison titles so the title bar stays compact.

- [#1029](https://github.com/modem-dev/hunk/pull/1029) [`367dbbe`](https://github.com/modem-dev/hunk/commit/367dbbe5c1d9eb5337999ef79fd878ccadf947e9) - Print reviews as static plain text instead of launching the interactive TUI when stdout is not a terminal.

- [#996](https://github.com/modem-dev/hunk/pull/996) [`c6d15c0`](https://github.com/modem-dev/hunk/commit/c6d15c06b13e5ec920290c7a4a19c155b7c4c4de) - Keep suspended Hunk jobs alive so `fg` restores the TUI and its in-progress state.

- [#1051](https://github.com/modem-dev/hunk/pull/1051) [`64c0abd`](https://github.com/modem-dev/hunk/commit/64c0abd7a6a89570d0b7a53c85951182c8668505) - Keep wrapped diff rows responsive by sharing one hover target across their visual lines.

## 0.21.1

### Patch Changes

- [#978](https://github.com/modem-dev/hunk/pull/978) [`bfbfac8`](https://github.com/modem-dev/hunk/commit/bfbfac8d2b3a54e1f72256d6dc24e873882d722f) - Fix `hunk pager` pegging a CPU core and growing to gigabytes of memory on large color-heavy
  input. Restoring preserved ANSI styling rescanned and reallocated the whole document once per
  sequence, so a `git log --graph --color=always` stream from a host like LazyGit took minutes of
  solid CPU per process and never produced output. Styling is now restored in a single pass: a 3 MB
  branch log pages through in well under a second.

- [#978](https://github.com/modem-dev/hunk/pull/978) [`bfbfac8`](https://github.com/modem-dev/hunk/commit/bfbfac8d2b3a54e1f72256d6dc24e873882d722f) - Fix `hunk pager` truncating its output at 64 KB when a host reads it through a pipe, which cut off
  large documents for Git's pager contract, LazyGit, and `| less`. Headless commands now hand the
  whole document to the stdout descriptor before exiting, so a piped consumer receives every byte.

## 0.21.0

### Minor Changes

- [#845](https://github.com/modem-dev/hunk/pull/845) [`a572286`](https://github.com/modem-dev/hunk/commit/a572286e687fabaca3e95213c78e949ca1c5c03f) - Navigate a live review directly to a comment returned by `hunk session comment list`.

- [#865](https://github.com/modem-dev/hunk/pull/865) [`4bb3f84`](https://github.com/modem-dev/hunk/commit/4bb3f84fa59ce228a7e34a1ba116ef93a3aa423a) - Make the vertical space between files and hunks configurable.

- [#909](https://github.com/modem-dev/hunk/pull/909) [`a78dac9`](https://github.com/modem-dev/hunk/commit/a78dac9e11487458f419d2e7c4f2bdfb12f4ba32) - Add a `dim` tone to `hunk.registerLineHighlighter` and `hunk session highlight add` for fading diff text toward line backgrounds while preserving syntax highlighting token hues.

- [#851](https://github.com/modem-dev/hunk/pull/851) [`4d8b000`](https://github.com/modem-dev/hunk/commit/4d8b000aa131b1392d80947df48777e90e48202f) - Let extensions select syntax highlighting by exact filename or basename/path glob, in addition to file extensions.

- [#888](https://github.com/modem-dev/hunk/pull/888) [`79fd010`](https://github.com/modem-dev/hunk/commit/79fd010a8d6cb239085790f0422eed8c136ae44f) - Let extensions register generic top-level CLI command trees with raw arguments, cancellable streaming I/O, validated exit statuses, and one-time delegation into built-in Hunk commands, including a dependency-free `hunk gh 123` example that fetches GitHub pull-request diffs directly.

- [#939](https://github.com/modem-dev/hunk/pull/939) [`e1c292b`](https://github.com/modem-dev/hunk/commit/e1c292b5caa9e9b2adcd4b346f07a416083361aa) - Publish `hunk_viewed` and store-backed `note_changed` extension lifecycle events so progress and note UIs can follow hunk navigation and agent comments.

- [#940](https://github.com/modem-dev/hunk/pull/940) [`2454101`](https://github.com/modem-dev/hunk/commit/2454101d326fc0513e40e38c47a6a945b4b733b1) - Give opted-in extension panes the current line's `{ side, line }` source address on `currentLine`, matching command selection, so a pane can follow the cursor without waiting for a keypress.

- [#917](https://github.com/modem-dev/hunk/pull/917) [`cf226e0`](https://github.com/modem-dev/hunk/commit/cf226e0f5a44a60cacf4e613930abf6b76fe1127) - Require Node.js 22 or newer for npm installs. Standalone Hunk binaries continue to run without Node.js.

- [#924](https://github.com/modem-dev/hunk/pull/924) [`15cdd7c`](https://github.com/modem-dev/hunk/commit/15cdd7c5ef491726cf091f7b95189843fe059027) - Resize the built-in files sidebar with the terminal, showing its compact projection at medium widths and keeping split review after the sidebar hides. Extension API v12 adds `ExtensionPaneSize.fraction` for bounded body-axis fractional sizing while preserving manual overrides.

- [#933](https://github.com/modem-dev/hunk/pull/933) [`8d17357`](https://github.com/modem-dev/hunk/commit/8d17357595adb66d115f8a1bdd945f2e4fc3c447) - Authenticate local session producers and CLI controls with automatically discovered owner-private credentials, signed responses, scoped reconnect replacement, and bounded handshakes. Expose only minimal public daemon health, refuse unsafe PID-based replacement, and let interactive Hunk windows reconnect automatically after an incompatible incumbent becomes idle.

- [#925](https://github.com/modem-dev/hunk/pull/925) [`f401472`](https://github.com/modem-dev/hunk/commit/f401472820034948e7e670c783df044a778a036d) - Add editable inline review notes and arbitrarily nested threaded replies with mouse and keyboard actions, including reviewer dismissal of reply-free live agent notes.

- [#965](https://github.com/modem-dev/hunk/pull/965) [`034796a`](https://github.com/modem-dev/hunk/commit/034796a959193c1637a1ef676d7dbccb41d377be) - Add a pane-wide `onActivate` callback to the extension API for primary mouse presses.

- [#938](https://github.com/modem-dev/hunk/pull/938) [`598e084`](https://github.com/modem-dev/hunk/commit/598e084074e0a188f71e3a0c24abae63d87be6ac) - Support backend-native `hunk diff <from> <to>` reviews across Git, Jujutsu, and Sapling, with pinned source expansion, working-copy isolation, explicit `hunk diff --files <left> <right>` file comparison, and structured `rangeEndpoints` in extension API generation 14.

- [#921](https://github.com/modem-dev/hunk/pull/921) [`7f7d84c`](https://github.com/modem-dev/hunk/commit/7f7d84cd1ec8d8a6858ffe89e1ef8cadb48f447a) - Show a fully expanded file tree when the file sidebar reaches its preferred 34-column width, and keep resize drags active while its layout changes.

### Patch Changes

- [#890](https://github.com/modem-dev/hunk/pull/890) [`5012b2f`](https://github.com/modem-dev/hunk/commit/5012b2f2a4c415a4f9cd6044446d1885bf19023f) - Enable unchanged-context expansion in Jujutsu-backed reviews.

- [#968](https://github.com/modem-dev/hunk/pull/968) [`566220b`](https://github.com/modem-dev/hunk/commit/566220bf910204c64c04605c49a41f6e00d98882) - Add a `/compare/` section to hunk.dev with head-to-head pages for delta, difftastic, diff-so-fancy, `git diff`, and Plannotator, each also served as Markdown for coding agents.

- [#774](https://github.com/modem-dev/hunk/pull/774) [`bf629ce`](https://github.com/modem-dev/hunk/commit/bf629ce17034acc5b2525518b427b9250f911a04) - Provide complete key event data to command matchers and programmatically invoked handlers.

- [#855](https://github.com/modem-dev/hunk/pull/855) [`c6ebba9`](https://github.com/modem-dev/hunk/commit/c6ebba98e0797680151dfaa3edb45b0ee1ca9087) - Add Ctrl-D and Ctrl-U aliases for half-page review scrolling.

- [#955](https://github.com/modem-dev/hunk/pull/955) [`9b5d419`](https://github.com/modem-dev/hunk/commit/9b5d4190cdfe68628794174adcda4db5e14e275b) - Fence late session lifecycle commits so stopped or replaced generations cannot authenticate, reconnect, publish daemon launch metadata, or mutate broker client state.

- [#928](https://github.com/modem-dev/hunk/pull/928) [`a7c8508`](https://github.com/modem-dev/hunk/commit/a7c8508bb648ece92003063b1172077a1167fea8) - Keep explicit top and bottom jumps from being overridden by a pending selection reveal.

- [#908](https://github.com/modem-dev/hunk/pull/908) [`708fd3a`](https://github.com/modem-dev/hunk/commit/708fd3a0ada303144f288b09faccbb179f51b709) - Stop installing Bun beside prebuilt Hunk packages so pnpm global updates cannot corrupt Bun's shared platform-package projection. Standalone platform binaries continue to work without a separate Bun installation.

- [#922](https://github.com/modem-dev/hunk/pull/922) [`dfa9aa4`](https://github.com/modem-dev/hunk/commit/dfa9aa4cd16242ebb4a8a18fda9dd21403624d78) - Fill the review stream on first paint instead of leaving it blank until the user scrolls.

- [#956](https://github.com/modem-dev/hunk/pull/956) [`be35bb5`](https://github.com/modem-dev/hunk/commit/be35bb591eca9d2547c77dccaa111640485046f7) - Contain unexpected session broker lifecycle failures behind one fixed, redacted user-visible message.

- [#954](https://github.com/modem-dev/hunk/pull/954) [`39217ae`](https://github.com/modem-dev/hunk/commit/39217ae09b5935fb1a6dd9be42c3042e1ede972a) - Let focused editors inside extension panes receive keys before Hunk's global shortcuts.

- [#919](https://github.com/modem-dev/hunk/pull/919) [`6df80a9`](https://github.com/modem-dev/hunk/commit/6df80a983efbc35c2a9f0c5e1af9f8f6ab531872) - Make the checksum-aware curl installer the default across the website and docs, add an accessible tabbed install selector, and establish `hunk update` as the canonical updater from Hunk 0.20 onward.

- [#950](https://github.com/modem-dev/hunk/pull/950) [`d4b1286`](https://github.com/modem-dev/hunk/commit/d4b1286aec23854c186f398499138fc3e2dd1bfd) - Retry session broker connections after synchronous WebSocket startup failures.

- [#936](https://github.com/modem-dev/hunk/pull/936) [`ad0baaa`](https://github.com/modem-dev/hunk/commit/ad0baaacac22f5ab36a95c2465b11c5fc07bec21) - Keep iTerm2 sessions connected to the local session daemon when their terminal identifiers contain native punctuation.

- [#858](https://github.com/modem-dev/hunk/pull/858) [`97a44be`](https://github.com/modem-dev/hunk/commit/97a44be5d589d9ecdfe2f4a76403e6af4eecc88b) - Keep wrapped diff geometry aligned with rendered note-guide and add-note columns.

- [#937](https://github.com/modem-dev/hunk/pull/937) [`6e39a34`](https://github.com/modem-dev/hunk/commit/6e39a343b5c4c539a830e883644927678c157227) - Accept the documented `dim` tone when routing line-highlight commands through the session daemon.

- [#850](https://github.com/modem-dev/hunk/pull/850) [`65d1c20`](https://github.com/modem-dev/hunk/commit/65d1c20cbe9d462ab2fc84f640642df21ddd0449) - Recognize pacman/AUR-managed installations via `HUNK_INSTALL_SOURCE=pacman` and suppress automatic update notices for them.

- [#914](https://github.com/modem-dev/hunk/pull/914) [`8992abd`](https://github.com/modem-dev/hunk/commit/8992abd1cecb0e4394c2918966485714ae59baba) - Upgrade the OpenTUI runtime and reusable component peer requirement to 0.5.6.

- [#961](https://github.com/modem-dev/hunk/pull/961) [`1e97cf4`](https://github.com/modem-dev/hunk/commit/1e97cf42ebc77224bd1338769f83bb2e80296582) - Publish dated prerelease notes on hunk.dev without promoting them as the latest stable release or default install target.

- [#960](https://github.com/modem-dev/hunk/pull/960) [`e9726c4`](https://github.com/modem-dev/hunk/commit/e9726c47eecb499da68f936da04a459367f5d18c) - Refuse curl installs alongside competing Hunk binaries unless explicitly forced, and print each conflicting path, version, PATH precedence, and package-manager removal guidance.

- [#724](https://github.com/modem-dev/hunk/pull/724) [`76565a6`](https://github.com/modem-dev/hunk/commit/76565a63c48769a4ebc4ab93452db7037d663330) - Exit cleanly when the terminal hosting a review disconnects instead of leaving an unreachable Hunk process behind.

- [#942](https://github.com/modem-dev/hunk/pull/942) [`42d2b9d`](https://github.com/modem-dev/hunk/commit/42d2b9dd2f3144e33080f159f4cc9c2824ad1708) - Restore first-frame and scroll responsiveness for large review streams.

- [#828](https://github.com/modem-dev/hunk/pull/828) [`f0fc408`](https://github.com/modem-dev/hunk/commit/f0fc40812b634f1cd20182a93c8e2303b257df90) - Fix washed-out or wrong-hue diff colors in ~25 bundled themes (gruvbox, rosé pine, tokyo-night, material, everforest, laserwave, night-owl, slack, and others) by re-harvesting every theme's diff accents from its real VS Code accent tokens.

- [#825](https://github.com/modem-dev/hunk/pull/825) [`b2fc6fc`](https://github.com/modem-dev/hunk/commit/b2fc6fccc24cf2fc3da8e4b55e58e3a9836e2fb1) - Stop the theme contrast guards from washing out diff accents: low-contrast sign colors now get the smallest readable adjustment instead of a fixed 45% blend, and word-level diff emphasis is derived to the renderer's own separation floor so the highlight you see is the one the theme defines.

- [#902](https://github.com/modem-dev/hunk/pull/902) [`034ec9e`](https://github.com/modem-dev/hunk/commit/034ec9e45aec156cb9fafda6c0de995716f33907) - Refuse to start watch mode under Bun versions older than 1.3.14, which can deadlock filesystem watcher cleanup and leave Hunk unresponsive.

## 0.21.0-beta.1

### Minor Changes

- [#965](https://github.com/modem-dev/hunk/pull/965) [`034796a`](https://github.com/modem-dev/hunk/commit/034796a959193c1637a1ef676d7dbccb41d377be) - Add a pane-wide `onActivate` callback to the extension API for primary mouse presses.

### Patch Changes

- [#955](https://github.com/modem-dev/hunk/pull/955) [`9b5d419`](https://github.com/modem-dev/hunk/commit/9b5d4190cdfe68628794174adcda4db5e14e275b) - Fence late session lifecycle commits so stopped or replaced generations cannot authenticate, reconnect, publish daemon launch metadata, or mutate broker client state.

- [#956](https://github.com/modem-dev/hunk/pull/956) [`be35bb5`](https://github.com/modem-dev/hunk/commit/be35bb591eca9d2547c77dccaa111640485046f7) - Contain unexpected session broker lifecycle failures behind one fixed, redacted user-visible message.

- [#954](https://github.com/modem-dev/hunk/pull/954) [`39217ae`](https://github.com/modem-dev/hunk/commit/39217ae09b5935fb1a6dd9be42c3042e1ede972a) - Let focused editors inside extension panes receive keys before Hunk's global shortcuts.

- [#950](https://github.com/modem-dev/hunk/pull/950) [`d4b1286`](https://github.com/modem-dev/hunk/commit/d4b1286aec23854c186f398499138fc3e2dd1bfd) - Retry session broker connections after synchronous WebSocket startup failures.

- [#961](https://github.com/modem-dev/hunk/pull/961) [`1e97cf4`](https://github.com/modem-dev/hunk/commit/1e97cf42ebc77224bd1338769f83bb2e80296582) - Publish dated prerelease notes on hunk.dev without promoting them as the latest stable release or default install target.

- [#960](https://github.com/modem-dev/hunk/pull/960) [`e9726c4`](https://github.com/modem-dev/hunk/commit/e9726c47eecb499da68f936da04a459367f5d18c) - Refuse curl installs alongside competing Hunk binaries unless explicitly forced, and print each conflicting path, version, PATH precedence, and package-manager removal guidance.

## 0.21.0-beta.0

### Minor Changes

- [#845](https://github.com/modem-dev/hunk/pull/845) [`a572286`](https://github.com/modem-dev/hunk/commit/a572286e687fabaca3e95213c78e949ca1c5c03f) - Navigate a live review directly to a comment returned by `hunk session comment list`.

- [#865](https://github.com/modem-dev/hunk/pull/865) [`4bb3f84`](https://github.com/modem-dev/hunk/commit/4bb3f84fa59ce228a7e34a1ba116ef93a3aa423a) - Make the vertical space between files and hunks configurable.

- [#909](https://github.com/modem-dev/hunk/pull/909) [`a78dac9`](https://github.com/modem-dev/hunk/commit/a78dac9e11487458f419d2e7c4f2bdfb12f4ba32) - Add a `dim` tone to `hunk.registerLineHighlighter` and `hunk session highlight add` for fading diff text toward line backgrounds while preserving syntax highlighting token hues.

- [#851](https://github.com/modem-dev/hunk/pull/851) [`4d8b000`](https://github.com/modem-dev/hunk/commit/4d8b000aa131b1392d80947df48777e90e48202f) - Let extensions select syntax highlighting by exact filename or basename/path glob, in addition to file extensions.

- [#888](https://github.com/modem-dev/hunk/pull/888) [`79fd010`](https://github.com/modem-dev/hunk/commit/79fd010a8d6cb239085790f0422eed8c136ae44f) - Let extensions register generic top-level CLI command trees with raw arguments, cancellable streaming I/O, validated exit statuses, and one-time delegation into built-in Hunk commands, including a dependency-free `hunk gh 123` example that fetches GitHub pull-request diffs directly.

- [#939](https://github.com/modem-dev/hunk/pull/939) [`e1c292b`](https://github.com/modem-dev/hunk/commit/e1c292b5caa9e9b2adcd4b346f07a416083361aa) - Publish `hunk_viewed` and store-backed `note_changed` extension lifecycle events so progress and note UIs can follow hunk navigation and agent comments.

- [#940](https://github.com/modem-dev/hunk/pull/940) [`2454101`](https://github.com/modem-dev/hunk/commit/2454101d326fc0513e40e38c47a6a945b4b733b1) - Give opted-in extension panes the current line's `{ side, line }` source address on `currentLine`, matching command selection, so a pane can follow the cursor without waiting for a keypress.

- [#917](https://github.com/modem-dev/hunk/pull/917) [`cf226e0`](https://github.com/modem-dev/hunk/commit/cf226e0f5a44a60cacf4e613930abf6b76fe1127) - Require Node.js 22 or newer for npm installs. Standalone Hunk binaries continue to run without Node.js.

- [#924](https://github.com/modem-dev/hunk/pull/924) [`15cdd7c`](https://github.com/modem-dev/hunk/commit/15cdd7c5ef491726cf091f7b95189843fe059027) - Resize the built-in files sidebar with the terminal, showing its compact projection at medium widths and keeping split review after the sidebar hides. Extension API v12 adds `ExtensionPaneSize.fraction` for bounded body-axis fractional sizing while preserving manual overrides.

- [#933](https://github.com/modem-dev/hunk/pull/933) [`8d17357`](https://github.com/modem-dev/hunk/commit/8d17357595adb66d115f8a1bdd945f2e4fc3c447) - Authenticate local session producers and CLI controls with automatically discovered owner-private credentials, signed responses, scoped reconnect replacement, and bounded handshakes. Expose only minimal public daemon health, refuse unsafe PID-based replacement, and let interactive Hunk windows reconnect automatically after an incompatible incumbent becomes idle.

- [#925](https://github.com/modem-dev/hunk/pull/925) [`f401472`](https://github.com/modem-dev/hunk/commit/f401472820034948e7e670c783df044a778a036d) - Add editable inline review notes and arbitrarily nested threaded replies with mouse and keyboard actions, including reviewer dismissal of reply-free live agent notes.

- [#938](https://github.com/modem-dev/hunk/pull/938) [`598e084`](https://github.com/modem-dev/hunk/commit/598e084074e0a188f71e3a0c24abae63d87be6ac) - Support backend-native `hunk diff <from> <to>` reviews across Git, Jujutsu, and Sapling, with pinned source expansion, working-copy isolation, explicit `hunk diff --files <left> <right>` file comparison, and structured `rangeEndpoints` in extension API generation 14.

- [#921](https://github.com/modem-dev/hunk/pull/921) [`7f7d84c`](https://github.com/modem-dev/hunk/commit/7f7d84cd1ec8d8a6858ffe89e1ef8cadb48f447a) - Show a fully expanded file tree when the file sidebar reaches its preferred 34-column width, and keep resize drags active while its layout changes.

### Patch Changes

- [#890](https://github.com/modem-dev/hunk/pull/890) [`5012b2f`](https://github.com/modem-dev/hunk/commit/5012b2f2a4c415a4f9cd6044446d1885bf19023f) - Enable unchanged-context expansion in Jujutsu-backed reviews.

- [#774](https://github.com/modem-dev/hunk/pull/774) [`bf629ce`](https://github.com/modem-dev/hunk/commit/bf629ce17034acc5b2525518b427b9250f911a04) - Provide complete key event data to command matchers and programmatically invoked handlers.

- [#855](https://github.com/modem-dev/hunk/pull/855) [`c6ebba9`](https://github.com/modem-dev/hunk/commit/c6ebba98e0797680151dfaa3edb45b0ee1ca9087) - Add Ctrl-D and Ctrl-U aliases for half-page review scrolling.

- [#928](https://github.com/modem-dev/hunk/pull/928) [`a7c8508`](https://github.com/modem-dev/hunk/commit/a7c8508bb648ece92003063b1172077a1167fea8) - Keep explicit top and bottom jumps from being overridden by a pending selection reveal.

- [#908](https://github.com/modem-dev/hunk/pull/908) [`708fd3a`](https://github.com/modem-dev/hunk/commit/708fd3a0ada303144f288b09faccbb179f51b709) - Stop installing Bun beside prebuilt Hunk packages so pnpm global updates cannot corrupt Bun's shared platform-package projection. Standalone platform binaries continue to work without a separate Bun installation.

- [#922](https://github.com/modem-dev/hunk/pull/922) [`dfa9aa4`](https://github.com/modem-dev/hunk/commit/dfa9aa4cd16242ebb4a8a18fda9dd21403624d78) - Fill the review stream on first paint instead of leaving it blank until the user scrolls.

- [#919](https://github.com/modem-dev/hunk/pull/919) [`6df80a9`](https://github.com/modem-dev/hunk/commit/6df80a983efbc35c2a9f0c5e1af9f8f6ab531872) - Make the checksum-aware curl installer the default across the website and docs, add an accessible tabbed install selector, and establish `hunk update` as the canonical updater from Hunk 0.20 onward.

- [#936](https://github.com/modem-dev/hunk/pull/936) [`ad0baaa`](https://github.com/modem-dev/hunk/commit/ad0baaacac22f5ab36a95c2465b11c5fc07bec21) - Keep iTerm2 sessions connected to the local session daemon when their terminal identifiers contain native punctuation.

- [#858](https://github.com/modem-dev/hunk/pull/858) [`97a44be`](https://github.com/modem-dev/hunk/commit/97a44be5d589d9ecdfe2f4a76403e6af4eecc88b) - Keep wrapped diff geometry aligned with rendered note-guide and add-note columns.

- [#937](https://github.com/modem-dev/hunk/pull/937) [`6e39a34`](https://github.com/modem-dev/hunk/commit/6e39a343b5c4c539a830e883644927678c157227) - Accept the documented `dim` tone when routing line-highlight commands through the session daemon.

- [#850](https://github.com/modem-dev/hunk/pull/850) [`65d1c20`](https://github.com/modem-dev/hunk/commit/65d1c20cbe9d462ab2fc84f640642df21ddd0449) - Recognize pacman/AUR-managed installations via `HUNK_INSTALL_SOURCE=pacman` and suppress automatic update notices for them.

- [#914](https://github.com/modem-dev/hunk/pull/914) [`8992abd`](https://github.com/modem-dev/hunk/commit/8992abd1cecb0e4394c2918966485714ae59baba) - Upgrade the OpenTUI runtime and reusable component peer requirement to 0.5.6.

- [#724](https://github.com/modem-dev/hunk/pull/724) [`76565a6`](https://github.com/modem-dev/hunk/commit/76565a63c48769a4ebc4ab93452db7037d663330) - Exit cleanly when the terminal hosting a review disconnects instead of leaving an unreachable Hunk process behind.

- [#942](https://github.com/modem-dev/hunk/pull/942) [`42d2b9d`](https://github.com/modem-dev/hunk/commit/42d2b9dd2f3144e33080f159f4cc9c2824ad1708) - Restore first-frame and scroll responsiveness for large review streams.

- [#828](https://github.com/modem-dev/hunk/pull/828) [`f0fc408`](https://github.com/modem-dev/hunk/commit/f0fc40812b634f1cd20182a93c8e2303b257df90) - Fix washed-out or wrong-hue diff colors in ~25 bundled themes (gruvbox, rosé pine, tokyo-night, material, everforest, laserwave, night-owl, slack, and others) by re-harvesting every theme's diff accents from its real VS Code accent tokens.

- [#825](https://github.com/modem-dev/hunk/pull/825) [`b2fc6fc`](https://github.com/modem-dev/hunk/commit/b2fc6fccc24cf2fc3da8e4b55e58e3a9836e2fb1) - Stop the theme contrast guards from washing out diff accents: low-contrast sign colors now get the smallest readable adjustment instead of a fixed 45% blend, and word-level diff emphasis is derived to the renderer's own separation floor so the highlight you see is the one the theme defines.

- [#902](https://github.com/modem-dev/hunk/pull/902) [`034ec9e`](https://github.com/modem-dev/hunk/commit/034ec9e45aec156cb9fafda6c0de995716f33907) - Refuse to start watch mode under Bun versions older than 1.3.14, which can deadlock filesystem watcher cleanup and leave Hunk unresponsive.

## 0.20.1

### Patch Changes

- [`29f18c8`](https://github.com/modem-dev/hunk/commit/29f18c8e3bcb7fa148245f722a4c1feabc713f22) - Prevent syntax-highlight cache collisions from displaying stale code after review reloads.

- [`e76dbcc`](https://github.com/modem-dev/hunk/commit/e76dbcc8acc2d17ba0bd0340b1e1b4102c736985) - Keep the theme selector responsive and its highlighted row visible during rapid keyboard navigation.

- [`3fb3e15`](https://github.com/modem-dev/hunk/commit/3fb3e155f653d5d5b1ae7e6c1c959769a926eead) - Reject session reload inputs whose VCS `range` or `ref` values look like command options. A caller reaching the session broker could otherwise inject `git` flags such as `--output=<path>` through a `/session-api` reload request and make Hunk write diff output to an arbitrary path.

## 0.20.0

### Minor Changes

- [#799](https://github.com/modem-dev/hunk/pull/799) [`61ca92d`](https://github.com/modem-dev/hunk/commit/61ca92de477efa357aeb0d16e354cc6b97a121a1) - Add a curl installer (`curl -fsSL https://hunk.dev/install.sh | sh`) with checksum verification, and teach `hunk update` to update curl installs.

- [#779](https://github.com/modem-dev/hunk/pull/779) [`bf28a59`](https://github.com/modem-dev/hunk/commit/bf28a591616f36e92e0437ef272fd9eb8579745c) - Let extension commands inspect `ctx.selection.currentLine`; TypeScript authors constructing `ExtensionReviewSelection` must add its required field.

- [#833](https://github.com/modem-dev/hunk/pull/833) [`1210c08`](https://github.com/modem-dev/hunk/commit/1210c084d38f0d8898d009b82a9142638c21ad80) - Let extension commands capture immutable snapshots of stable review files and every saved review note.

- [#788](https://github.com/modem-dev/hunk/pull/788) [`7d25fbf`](https://github.com/modem-dev/hunk/commit/7d25fbfcb4c7fdd1fba4bdbb90d5ab9edfcb2375) - Add `hunk update` to self-update Hunk with the package manager that installed it (npm or Homebrew), with guidance for Nix, mise, and source installs.

### Patch Changes

- [#809](https://github.com/modem-dev/hunk/pull/809) [`8a2e0d8`](https://github.com/modem-dev/hunk/commit/8a2e0d86c3696e796eb058d8193e8e553545fb68) - Keep the active code line fixed in place while an inline comment form pushes following content down.

- [#784](https://github.com/modem-dev/hunk/pull/784) [`4aea1e1`](https://github.com/modem-dev/hunk/commit/4aea1e16f6df1672c4c1de04ecce113931141617) - Keep `hunk --version`, `--help`, `daemon serve`, and `hunk session *` off the diff-engine startup
  path again, and release the syntax worker when the review app exits instead of at startup.

- [#810](https://github.com/modem-dev/hunk/pull/810) [`0436ba1`](https://github.com/modem-dev/hunk/commit/0436ba1279f0d7c7fe1b7757d7147510961c0d33) - Make `--fast` offload eligible syntax highlighting for files with 40 or more lines.

- [#840](https://github.com/modem-dev/hunk/pull/840) [`bff4fbe`](https://github.com/modem-dev/hunk/commit/bff4fbe4cd2cf3c2d749d1f83d3fa36798d76d06) - Let mouse clicks reliably select exact code lines, including blank lines, for keyboard review actions.

- [#786](https://github.com/modem-dev/hunk/pull/786) [`52543ea`](https://github.com/modem-dev/hunk/commit/52543ea2e4b5854fcd99e6b991b550675230e192) - Fail clearly when an OpenTUI upgrade removes the shifted-wheel scroll reset Hunk requires.

- [#803](https://github.com/modem-dev/hunk/pull/803) [`dc66723`](https://github.com/modem-dev/hunk/commit/dc66723b64a58337b9f7fb542233e1311a98b90a) - Reduce hunk navigation latency by avoiding unnecessary diff, sidebar, and syntax-highlighting work.

- [#791](https://github.com/modem-dev/hunk/pull/791) [`6c8cacf`](https://github.com/modem-dev/hunk/commit/6c8cacf3c50a062d6d3d0eae9c03fc79bd475c14) - Reuse worker-highlighted diffs after the terminal cache evicts them.

## 0.19.1

### Patch Changes

- [`5cb62af`](https://github.com/modem-dev/hunk/commit/5cb62af8c7c51c8ac63b17db005cc5dab91fb2f1) - Stop installing Pierre dependencies for CLI-only npm users.

- [`3e58eff`](https://github.com/modem-dev/hunk/commit/3e58effad32c6a550921bb312a7022c4997cd0a7) - Restore executable permissions for platform binaries installed through npm.

- [`da696b1`](https://github.com/modem-dev/hunk/commit/da696b1f6bdbdc17b48e432976774815ec994c58) - Accelerate complex Unicode text width measurement in reviews.

- [`87b654c`](https://github.com/modem-dev/hunk/commit/87b654cea79337fe960f14db5c05158173b94cae) - Git's `color.moved` highlights are no longer lost when `wrap_lines` is on.

- [`62441cf`](https://github.com/modem-dev/hunk/commit/62441cfb10dc3e1d6f9375026395fa2c01ca9bbb) - Build the x64 binaries for CPUs without AVX2, so Hunk no longer dies with an illegal instruction on pre-Haswell machines and conservative VM CPU models.

## 0.19.0

### Highlights

Hunk 0.19.0 expands the extension platform, makes live agent guidance more precise, and keeps large reviews responsive.

- **Install and build richer extensions.** Install shared extensions from Git, dock panes on every edge, add session-scoped keyboard modes and guided workflows, and use the bundled authoring skill to discover the public API.
- **Point agents and reviewers at exact code.** Live sessions and extensions can highlight character ranges and navigate directly to a source line, while `$EDITOR` opens at the line currently under review.
- **Stay responsive in large repositories.** Untracked-file diffs avoid per-file subprocesses, syntax caches follow the active review, generated files skip expensive highlighting, and experimental `--fast` highlighting can offload eligible large diffs to a worker.
- **Control the workspace more precisely.** Configure sidebar visibility, keep files and extension panes independent, and use review keybindings consistently in selectors and extension modes.
- **Verify and install releases confidently.** Release archives carry build provenance attestations, and mise installation is documented across macOS, Linux, and Windows.

### Minor Changes

- [#728](https://github.com/modem-dev/hunk/pull/728) [`bb6405e`](https://github.com/modem-dev/hunk/commit/bb6405e43c22bee359cd75b24b3c0fc08b0f24fa) - Agents can now light up exact character ranges in a live review with `hunk session highlight add` / `clear` (five contrast-guaranteed tones, painted through the same pipeline as extension line highlights), and `hunk session navigate` line targets now land the viewport on the exact line instead of just its hunk.

- [#697](https://github.com/modem-dev/hunk/pull/697) [`cb91c4b`](https://github.com/modem-dev/hunk/commit/cb91c4bb5f94be1a009d010ee82fd5875cefc407) - Ship an extension-authoring skill for coding agents and let `hunk skill path [name]` print any bundled skill.

- [#713](https://github.com/modem-dev/hunk/pull/713) [`ee97fef`](https://github.com/modem-dev/hunk/commit/ee97fefbc492a52543bfb4fe8be2a56e8f420622) - Open `$EDITOR` at the current line instead of the start of the selected hunk.

- [#710](https://github.com/modem-dev/hunk/pull/710) [`cd0df72`](https://github.com/modem-dev/hunk/commit/cd0df72e402ea968c74f38239d98790ac86432bd) - Generalize extension sidebars into dockable panes on all four review edges.

- [#717](https://github.com/modem-dev/hunk/pull/717) [`fe9373b`](https://github.com/modem-dev/hunk/commit/fe9373bcc7cd19d8c86333dcbf1079aa9c6fce6b) - Add extension APIs for transient sessions and observing or navigating guided review workflows.

- [#712](https://github.com/modem-dev/hunk/pull/712) [`994f66d`](https://github.com/modem-dev/hunk/commit/994f66d7bcdfe48a5f17b78436cb078dde0f12b3) - Install shared extensions straight from git with `hunk extension install <owner>/<repo>[@ref]` (plus `list`, `update`, and `remove`), let extension manifests declare a minimum API version via `"hunk": {"apiVersion": N}`, and find community extensions under the `hunk-extension` GitHub topic.

- [#726](https://github.com/modem-dev/hunk/pull/726) [`9bdb0bb`](https://github.com/modem-dev/hunk/commit/9bdb0bb94c28ce6b5ca5b052d3717ab6763ca2fb) - Extensions can mark character ranges inside diff lines with `hunk.registerLineHighlighter` (API v5): source-addressed, tone-based marks painted inside Hunk's own rendering with guaranteed contrast on every line kind, invalidated through `ctx.highlights.refresh`.

- [#749](https://github.com/modem-dev/hunk/pull/749) [`76e5eb2`](https://github.com/modem-dev/hunk/commit/76e5eb22efd759025615c96c7cafa98dfaa35ca1) - Hunk now runs on OpenTUI 0.5, picking up its faster FFI layout reads and a fix for duplicate live frame timers. Embedders of `hunkdiff/opentui` need to move their `@opentui/core` and `@opentui/react` peer installs to `^0.5.1`.

- [#706](https://github.com/modem-dev/hunk/pull/706) [`51df868`](https://github.com/modem-dev/hunk/commit/51df86850184b2b1a68be24c51b73465d32d50fb) - Let extensions invoke public Hunk review commands with atomic movement counts.

- [`f1bc9bf`](https://github.com/modem-dev/hunk/commit/f1bc9bfb562dad43023d88e49a57b7a1f26ace9c) - Let every configured vertical review key move open selection dialogs, including the theme selector.

- [#727](https://github.com/modem-dev/hunk/pull/727) [`b941e0f`](https://github.com/modem-dev/hunk/commit/b941e0f7e05b7e18516ddc4b8bd5748494dae0c1) - Extensions can jump the review to one exact source line with `ctx.navigation.revealLine(fileId, side, line)` (API v5), so a target deep inside a tall hunk lands near the top of the viewport instead of pages below its anchor.

- [#708](https://github.com/modem-dev/hunk/pull/708) [`61cc6b1`](https://github.com/modem-dev/hunk/commit/61cc6b167b09f3238f83c6c4e45a128972a44771) - Let extensions activate visible session-scoped keyboard modes that route keys through Hunk's public semantic commands.

- [#648](https://github.com/modem-dev/hunk/pull/648) [`c16206f`](https://github.com/modem-dev/hunk/commit/c16206f54da138b9fc21be60d8d414838af89a68) - Add configuration and CLI flags to control the sidebar in non-pager mode.

- [#711](https://github.com/modem-dev/hunk/pull/711) [`e31f7ad`](https://github.com/modem-dev/hunk/commit/e31f7ad8dac6b5e84523d6aac7aee67fe7b152cd) - Decouple bundled VCS providers from core, add provider-neutral repository bootstrapping, and let extension source readers report files that exceed their safe read limit.

### Patch Changes

- [#714](https://github.com/modem-dev/hunk/pull/714) [`bf981ee`](https://github.com/modem-dev/hunk/commit/bf981eed6eabd4390fadb29d57bcd459383e93e0) - Publish GitHub build provenance attestations for the release archives so installs can be cryptographically verified.

- [#743](https://github.com/modem-dev/hunk/pull/743) [`f5314d6`](https://github.com/modem-dev/hunk/commit/f5314d65757062091892105c19921a397fafd7a8) - Make the theme picker scroll independently, preview themes after a brief hover, and apply them on click.

- [#695](https://github.com/modem-dev/hunk/pull/695) [`63babe0`](https://github.com/modem-dev/hunk/commit/63babe0021396357ed9aa8cd4ea9617b01ce95c4) - Fix malformed `@@` hunk headers so each side's line range and count are emitted correctly.

- [#750](https://github.com/modem-dev/hunk/pull/750) [`781074d`](https://github.com/modem-dev/hunk/commit/781074d81c946e65744d93dece07e541ede96c44) - Start up faster for commands that never build a changeset. `hunk --version`, `--help`,
  `daemon serve`, the markup commands, and `hunk session *` no longer load the VCS, extension, and
  diff-engine graph before answering.

- [#714](https://github.com/modem-dev/hunk/pull/714) [`bf981ee`](https://github.com/modem-dev/hunk/commit/bf981eed6eabd4390fadb29d57bcd459383e93e0) - Document installing Hunk with mise, and note that Hunk ships as a default Omarchy tool.

- [#682](https://github.com/modem-dev/hunk/pull/682) [`cbd77c4`](https://github.com/modem-dev/hunk/commit/cbd77c4890ee4a07bed679162f6dbc1bf6e34885) - Wrap draft review notes by terminal cells instead of scrolling horizontally, so long CJK notes stay fully visible while typing; previously the composer stayed one row high and hid everything before the cursor.

- [#740](https://github.com/modem-dev/hunk/pull/740) [`772212d`](https://github.com/modem-dev/hunk/commit/772212dd9a1d8a5ced8b5290c6efafbf762ac5f6) - Agent notes anchored to collapsed or expanded-away lines now render beside their owning hunk instead of the top of the file.

- [#754](https://github.com/modem-dev/hunk/pull/754) [`859bdac`](https://github.com/modem-dev/hunk/commit/859bdac0027dfb7260a9c556164d6fbfd442a2bf) - Budget the syntax highlighting cache by lines instead of file count, so reviews of many small files stop re-highlighting as you scroll and reviews of very large files stay within a bounded memory footprint.

- [#757](https://github.com/modem-dev/hunk/pull/757) [`6d8752a`](https://github.com/modem-dev/hunk/commit/6d8752a132c96a8a618404f34e2e9c3fa073eda7) - Toggle the files pane without hiding independently controlled extension panes.

- [#733](https://github.com/modem-dev/hunk/pull/733) [`ef5798e`](https://github.com/modem-dev/hunk/commit/ef5798ee3998f6ec026b204adfcc0fb6aa827054) - Fix extension line highlights: marks now paint per file as they resolve instead of waiting for every file, never paint a previous review's offsets onto a reloaded file, stay visible on transparent line backgrounds, keep every active file's result retained however large the review is, and paint a row carrying thousands of ranges in milliseconds instead of seconds. Marks still resolve their tint against an assumed background on transparent cells, and a range covering only zero-width characters paints nothing.

- [#754](https://github.com/modem-dev/hunk/pull/754) [`859bdac`](https://github.com/modem-dev/hunk/commit/859bdac0027dfb7260a9c556164d6fbfd442a2bf) - Keep syntax highlighting cached for the files you are actually reviewing, so scrolling back to a recent file no longer re-highlights it.

- [#693](https://github.com/modem-dev/hunk/pull/693) [`505d9d3`](https://github.com/modem-dev/hunk/commit/505d9d373aec50b7c855e536dbab477560e5168d) - Keep the top menu bar inside the same one-column margin as the rest of the app instead of painting its background into the outer gutter.

- [#759](https://github.com/modem-dev/hunk/pull/759) [`5ebe975`](https://github.com/modem-dev/hunk/commit/5ebe97549edeeef855da92f1086f7bdc41354377) - Add an experimental `hunk --fast` mode that keeps eligible large syntax-highlighted diffs responsive with a Bun worker.

- [#714](https://github.com/modem-dev/hunk/pull/714) [`bf981ee`](https://github.com/modem-dev/hunk/commit/bf981eed6eabd4390fadb29d57bcd459383e93e0) - Recognize mise-managed installs and skip the startup update notice for them, since mise already keeps Hunk up to date.

- [#777](https://github.com/modem-dev/hunk/pull/777) [`bdec620`](https://github.com/modem-dev/hunk/commit/bdec620a7e977d0aaa8d6670b4f2d349590838f6) - Document that `mise use -g hunk` now installs Hunk on Windows with mise 2026.8.6 or newer.

- [#753](https://github.com/modem-dev/hunk/pull/753) [`cfe8eee`](https://github.com/modem-dev/hunk/commit/cfe8eee842a60d1f7946d1dbbb24b184b7ef62f8) - Improved diff alignment when a change block adds and removes different numbers of lines: the changed line now pairs with the line it actually resembles instead of whichever line happened to sit in the same position, so split view lines up correctly and the word-level highlight marks just the edited part instead of most of an unrelated line.

- [#703](https://github.com/modem-dev/hunk/pull/703) [`5afddf1`](https://github.com/modem-dev/hunk/commit/5afddf130c16a20870b20f36b6c2e869da28e182) - Keep Git's colors in non-diff `hunk pager` output for captured pager hosts, so LazyGit's branch log renders in its normal per-branch palette instead of a single color.

- [#754](https://github.com/modem-dev/hunk/pull/754) [`859bdac`](https://github.com/modem-dev/hunk/commit/859bdac0027dfb7260a9c556164d6fbfd442a2bf) - Render diffs larger than 10,000 lines as plain rows instead of syntax highlighting them, so a regenerated lockfile appears immediately and stops delaying color on the files around it.

- [#738](https://github.com/modem-dev/hunk/pull/738) [`58c7d48`](https://github.com/modem-dev/hunk/commit/58c7d48fffa693eeee5e6a9ef94e9e892439b8fe) - Fix `hunk diff` taking tens of seconds in repos with many untracked files by synthesizing untracked diffs in-process instead of spawning one `git diff --no-index` subprocess per file.

- [#760](https://github.com/modem-dev/hunk/pull/760) [`e5116b3`](https://github.com/modem-dev/hunk/commit/e5116b3a35a8733eb9e4985dade9a66e0327f3ca) - Name the public files-pane command `hunk.view.toggleFilesPane`, preserve `hunk.view.toggleSidebar` as a compatibility alias, and require `hunk:files` when directly controlling the built-in pane.

## 0.18.2

### Patch Changes

- [#742](https://github.com/modem-dev/hunk/pull/742) [`568e7a5`](https://github.com/modem-dev/hunk/commit/568e7a50ff34ba64fb1784cc74ffd1c7d0baaafc) - Fix `hunk diff` taking tens of seconds in repos with many untracked files by synthesizing untracked diffs in-process instead of spawning one `git diff --no-index` subprocess per file.

## 0.18.1

### Patch Changes

- [`f0c2d88`](https://github.com/modem-dev/hunk/commit/f0c2d88bbc5cd6c98cb1174988466eda640fe12c) - Fix malformed `@@` hunk headers so each side's line range and count are emitted correctly.

- [`85f441b`](https://github.com/modem-dev/hunk/commit/85f441b1474b02a00cc029c1e6db06287c0b571e) - Keep the top menu bar inside the same one-column margin as the rest of the app instead of painting its background into the outer gutter.

- [`a890077`](https://github.com/modem-dev/hunk/commit/a89007730f46b7a809a457039c856f736e0d22be) - Keep Git's colors in non-diff `hunk pager` output for captured pager hosts, so LazyGit's branch log renders in its normal per-branch palette instead of a single color.

## 0.18.0

### Highlights

Hunk 0.18.0 makes reviews more precise, customizable, and extensible—while improving performance and reliability across large repositories and diverse terminals.

- **A full extension platform.** Install TypeScript extensions that add VCS backends, commands, sidebars, dialogs, interactive file views, themes, and workspace actions.
- **Line-level review and commenting.** A visible cursor moves with `j`/`k`, and `c` adds a comment exactly where you are looking—even across large reviews and wrapped lines.
- **Richer agent context.** Experimental STML notes can present structured, terminal-native explanations with preview tools and layout-aware feedback.
- **Full reviews from pipelines.** Piped diffs now retain Hunk’s navigation, filtering, layouts, sidebars, and other review controls.
- **A UI that follows your preferences.** Remappable shortcuts appear correctly in menus and help, view settings can be saved on quit, and tabs and syntax colors are configurable.
- **Faster and more dependable reviews.** Watch mode uses less CPU, navigation retains less memory, Unicode filenames render correctly, narrow terminals stay readable, and saved state and session behavior are more resilient.

### Minor Changes

- [#570](https://github.com/modem-dev/hunk/pull/570) [`94d61e1`](https://github.com/modem-dev/hunk/commit/94d61e173c1934513b53b178f3b3c2e55ae98aa5) - Let custom themes override exact Shiki/TextMate syntax scopes while keeping deprecated syntax-role colors compatible.

- [#629](https://github.com/modem-dev/hunk/pull/629) [`e65e84a`](https://github.com/modem-dev/hunk/commit/e65e84a1d0f3d381c95a0626899ffb12c9d43192) - Let extension commands navigate directly to visible files and hunks.

- [#616](https://github.com/modem-dev/hunk/pull/616) [`fe21ef9`](https://github.com/modem-dev/hunk/commit/fe21ef9ee3fbac7e9ee8366e6f88b65bf6e48605) - Give extension commands a snapshot of the file and hunk the user is reviewing.

- [#588](https://github.com/modem-dev/hunk/pull/588) [`928f607`](https://github.com/modem-dev/hunk/commit/928f607d897227b10ad3453f397c684dec54a18d) - Render tabs at four-column stops by default, with CLI and config overrides.

- [#632](https://github.com/modem-dev/hunk/pull/632) [`86bf722`](https://github.com/modem-dev/hunk/commit/86bf722550fa0e4552b62e6a90e06cc32d5199f9) - Add experimental React/OpenTUI component rows to extension file views without giving up Hunk's review navigation and notes.

- [#662](https://github.com/modem-dev/hunk/pull/662) [`5150d21`](https://github.com/modem-dev/hunk/commit/5150d211babd504a05219891d40b5f9ac78fd80f) - Add a visible current-line cursor so `j`/`k` move line by line and `c` comments exactly where the cursor sits.

- [#617](https://github.com/modem-dev/hunk/pull/617) [`548f56d`](https://github.com/modem-dev/hunk/commit/548f56d9985e187bbcb069573e3263852742a74a) - Let extension commands open Hunk-native confirmation, selection, and text-input dialogs.

- [#619](https://github.com/modem-dev/hunk/pull/619) [`926324d`](https://github.com/modem-dev/hunk/commit/926324d978b430e08284626ea9827528f4dd17f6) - Add extension UI lifecycle events, sidebar controls, and inter-extension events.

- [#599](https://github.com/modem-dev/hunk/pull/599) [`883fad7`](https://github.com/modem-dev/hunk/commit/883fad7920a3039dbc1038a0d40ea5b2ec4feab0) - Add experimental TypeScript extensions for custom themes, VCS backends, changeset transforms, lifecycle hooks, config, and notifications.

- [#675](https://github.com/modem-dev/hunk/pull/675) [`efa2203`](https://github.com/modem-dev/hunk/commit/efa2203f86845e1da5849ae64fe7cd50ceeba06e) - Let interactive extension file views handle keys until Escape returns control to Hunk.

- [#673](https://github.com/modem-dev/hunk/pull/673) [`378ec4b`](https://github.com/modem-dev/hunk/commit/378ec4b3f7043dcd8ceecec2d22041a71e7bf8b1) - Let stateful extension file views refresh their rendered layouts in place.

- [#615](https://github.com/modem-dev/hunk/pull/615) [`1501eb6`](https://github.com/modem-dev/hunk/commit/1501eb669e807061bd9ff70dd9e9e8351ac3e64c) - Expose resolved user keybindings to extension sidebars so their controls honor remapping and unbinding.

- [#512](https://github.com/modem-dev/hunk/pull/512) [`8a8dbc7`](https://github.com/modem-dev/hunk/commit/8a8dbc7b014cdd0eb9554b9f7677948d5deb6108) - Add experimental rich STML agent notes with preview commands and live width feedback.

- [#614](https://github.com/modem-dev/hunk/pull/614) [`fa0500d`](https://github.com/modem-dev/hunk/commit/fa0500d5dbca558fabfc7be705b1e4d08c26bf89) - Make menus and help reflect actual keybindings, and add an Extensions menu for contributed commands.

- [#611](https://github.com/modem-dev/hunk/pull/611) [`449b328`](https://github.com/modem-dev/hunk/commit/449b328b0c32415ba2fbd7586fbd73989b0ac054) - Let extensions add commands and multiple sidebars, with configurable keybindings and safe conflict handling.

- [#647](https://github.com/modem-dev/hunk/pull/647) [`aa1c24a`](https://github.com/modem-dev/hunk/commit/aa1c24a152ac11dc8f2343b24d932774cde70632) - Give piped pager reviews the same navigation, filtering, layout, and sidebar controls as regular reviews.

- [#626](https://github.com/modem-dev/hunk/pull/626) [`b6737d8`](https://github.com/modem-dev/hunk/commit/b6737d8d1df08349168329bf24bc597cfa3c2d83) - Expose stable hunk summaries to extension events, sidebars, commands, and file views.

- [#632](https://github.com/modem-dev/hunk/pull/632) [`86bf722`](https://github.com/modem-dev/hunk/commit/86bf722550fa0e4552b62e6a90e06cc32d5199f9) - Add an experimental extension file-view API and an optional rendered Markdown example.

- [#468](https://github.com/modem-dev/hunk/pull/468) [`e098b3a`](https://github.com/modem-dev/hunk/commit/e098b3a3dc12143aafad3582ac9096b5c8db646b) - Offer to save changed themes and view preferences when quitting.

- [#609](https://github.com/modem-dev/hunk/pull/609) [`46ef38a`](https://github.com/modem-dev/hunk/commit/46ef38acfcd733cdb706a7bd41458b2c96c3d136) - Let extensions replace file navigation with custom React sidebars while safely falling back to Hunk's sidebar on errors.

- [#674](https://github.com/modem-dev/hunk/pull/674) [`4a656c7`](https://github.com/modem-dev/hunk/commit/4a656c7dc11117ce75f40147f73a06958f011a0f) - Let extension commands read reviewed files and write them back with user confirmation.

### Patch Changes

- [#531](https://github.com/modem-dev/hunk/pull/531) [`2458366`](https://github.com/modem-dev/hunk/commit/2458366fbf028759ac7ca7da729f4f6089e22b02) - Reduce Git polling and CPU use in watch mode while preserving reliable refreshes.

- [#599](https://github.com/modem-dev/hunk/pull/599) [`883fad7`](https://github.com/modem-dev/hunk/commit/883fad7920a3039dbc1038a0d40ea5b2ec4feab0) - Make repo-extension trust persist across symlinked and alternate path spellings.

- [#684](https://github.com/modem-dev/hunk/pull/684) [`0886985`](https://github.com/modem-dev/hunk/commit/0886985702235347a3bd31baf4842c13b241bc9e) - Show the changed-file count beside addition and deletion totals.

- [#669](https://github.com/modem-dev/hunk/pull/669) [`ab570a0`](https://github.com/modem-dev/hunk/commit/ab570a006e54b34140210523d8edd1d9519dc491) - Preserve syntax highlighting when visible hunks begin inside folded multiline constructs.

- [#675](https://github.com/modem-dev/hunk/pull/675) [`efa2203`](https://github.com/modem-dev/hunk/commit/efa2203f86845e1da5849ae64fe7cd50ceeba06e) - Make remapped `ctrl+letter` shortcuts work when terminals send bare control characters.

- [#625](https://github.com/modem-dev/hunk/pull/625) [`8396284`](https://github.com/modem-dev/hunk/commit/8396284c48a8157ab751f71cf26b02f0e4334864) - Discover `.tsx` and `.jsx` extension entries and clarify extension authoring guidance.

- [#606](https://github.com/modem-dev/hunk/pull/606) [`a9910f1`](https://github.com/modem-dev/hunk/commit/a9910f1d1ea5b43cbe1a3cb29f473a90f151467e) - Let folder extensions declare multiple entry points and dependencies in `package.json`.

- [#685](https://github.com/modem-dev/hunk/pull/685) [`61a561a`](https://github.com/modem-dev/hunk/commit/61a561a744f1dee11472d5a0f79a52515ff88ef4) - Keep current-line navigation responsive and memory-efficient in large reviews and long wrapped rows.

- [#599](https://github.com/modem-dev/hunk/pull/599) [`883fad7`](https://github.com/modem-dev/hunk/commit/883fad7920a3039dbc1038a0d40ea5b2ec4feab0) - Make extensions safer and more reliable across loading, reloads, themes, lifecycle handlers, and custom VCS detection.

- [#606](https://github.com/modem-dev/hunk/pull/606) [`a9910f1`](https://github.com/modem-dev/hunk/commit/a9910f1d1ea5b43cbe1a3cb29f473a90f151467e) - Load a directory passed as an extension from its `index` entry instead of treating every file as a separate extension.

- [#668](https://github.com/modem-dev/hunk/pull/668) [`5230cc5`](https://github.com/modem-dev/hunk/commit/5230cc56a81655d3a86e9f54a4536a38ad269705) - Keep file statistics visible and paths readable on narrow terminals.

- [#649](https://github.com/modem-dev/hunk/pull/649) [`815f343`](https://github.com/modem-dev/hunk/commit/815f34378e6cb334eddb1e8b7e67ab589477348d) - Prevent one keypress from triggering both a modal action and the focused review control.

- [#589](https://github.com/modem-dev/hunk/pull/589) [`6ccc3a6`](https://github.com/modem-dev/hunk/commit/6ccc3a6812eb3500297f5bcd0694fed7bd699755) - Require `--experimental` before rendering rich STML agent notes.

- [#519](https://github.com/modem-dev/hunk/pull/519) [`dcf66e8`](https://github.com/modem-dev/hunk/commit/dcf66e8074e177cfdd7b700e06bdb213ac139eb7) - Label repository-root files with `./` in the sidebar.

- [#531](https://github.com/modem-dev/hunk/pull/531) [`2458366`](https://github.com/modem-dev/hunk/commit/2458366fbf028759ac7ca7da729f4f6089e22b02) - Reduce watch-mode startup time on macOS and Windows with native recursive observation.

- [#670](https://github.com/modem-dev/hunk/pull/670) [`45af37c`](https://github.com/modem-dev/hunk/commit/45af37c5e048dbaa84e06b04acdc304ea6d3739b) - Display tracked CJK and emoji filenames correctly throughout reviews and session APIs.

- [#574](https://github.com/modem-dev/hunk/pull/574) [`53fcb2c`](https://github.com/modem-dev/hunk/commit/53fcb2cdace2cc2788790f712165f842ec6b9cf3) - Warn when deprecated custom syntax colors are translated to approximate Shiki scopes.

- [#572](https://github.com/modem-dev/hunk/pull/572) [`d3d90d8`](https://github.com/modem-dev/hunk/commit/d3d90d8eea899489b7e2a9f46d328fa8e2d21b78) - Restart stale session daemons after upgrades so live comments keep working.

- [#627](https://github.com/modem-dev/hunk/pull/627) [`afc2b89`](https://github.com/modem-dev/hunk/commit/afc2b89ed05df18aae66d9cf211436b27b9efea9) - Resolve a shell-quote denial-of-service vulnerability and keep direct-file watch refreshes responsive.

- [#630](https://github.com/modem-dev/hunk/pull/630) [`076ac6f`](https://github.com/modem-dev/hunk/commit/076ac6f6186a03345bd091748d34b57fb8efccd7) - Document the supported scrolling and selection-following contract for custom extension sidebars.

- [#596](https://github.com/modem-dev/hunk/pull/596) [`31fc677`](https://github.com/modem-dev/hunk/commit/31fc677bd44678f3e7a473ba8596a18d2c336c11) - Generate the bundled review skill from the CLI surface so commands, errors, and flags stay accurate.

- [#652](https://github.com/modem-dev/hunk/pull/652) [`89052f5`](https://github.com/modem-dev/hunk/commit/89052f51f6a1f5005d7870023845f38700798add) - Avoid preparing inactive custom file views, reducing work and retained memory in normal diff reviews.

- [#655](https://github.com/modem-dev/hunk/pull/655) [`c2ad4dc`](https://github.com/modem-dev/hunk/commit/c2ad4dc35666ccb1fc71c57336161fc7f612111c) - Keep file navigation focused on the file it just selected, even on loaded machines.

- [#645](https://github.com/modem-dev/hunk/pull/645) [`8e1f5fd`](https://github.com/modem-dev/hunk/commit/8e1f5fd265da3d0b45978db67350436cfaa05c05) - Keep one-line scrolling consistent after clicking inside the review stream.

- [#599](https://github.com/modem-dev/hunk/pull/599) [`883fad7`](https://github.com/modem-dev/hunk/commit/883fad7920a3039dbc1038a0d40ea5b2ec4feab0) - Write saved state atomically and preserve corrupt state files for recovery.

- [#573](https://github.com/modem-dev/hunk/pull/573) [`1887d46`](https://github.com/modem-dev/hunk/commit/1887d46b578c927c1bde433c32eb0065eaf8a0d2) - Improve STML guidance for composing rich content inside Hunk's native note frame.

- [#598](https://github.com/modem-dev/hunk/pull/598) [`cbf652e`](https://github.com/modem-dev/hunk/commit/cbf652edab44bbec7912de308ecc1ee27b20320c) - Show Nix-specific update instructions for Nix installations.

## 0.18.0-beta.0

### Minor Changes

- [#570](https://github.com/modem-dev/hunk/pull/570) - Add exact Shiki/TextMate overrides via `custom_theme.syntax_scopes`, with compatibility for deprecated `custom_theme.syntax`.

- [#629](https://github.com/modem-dev/hunk/pull/629) - Add live `ctx.navigation.selectFile` and `selectHunk` APIs for guarded review-stream navigation.

- [#616](https://github.com/modem-dev/hunk/pull/616) - Give extension commands a frozen snapshot of the current review selection through `ctx.selection`.

- [#588](https://github.com/modem-dev/hunk/pull/588) - Render tabs at four-column stops by default, configurable through `tab_width`, `-x`, or `--tab-width`.

- [#632](https://github.com/modem-dev/hunk/pull/632) - Advance the extension API to v2 with experimental fixed-height React/OpenTUI file-view rows and semantic theme painting.

- [#617](https://github.com/modem-dev/hunk/pull/617) - Add queued `ctx.dialogs.confirm`, `select`, and `input` prompts to extension commands.

- [#619](https://github.com/modem-dev/hunk/pull/619) - Add extension UI lifecycle events, sidebar controls for event handlers, and an inter-extension event bus.

- [#599](https://github.com/modem-dev/hunk/pull/599) - Add experimental TypeScript extensions, bundled VCS adapters, multiple custom themes, trust controls, and configurable loading paths.

- [#615](https://github.com/modem-dev/hunk/pull/615) - Expose resolved command keybindings to custom extension sidebars so they honor remapping and unbinding.

- [#512](https://github.com/modem-dev/hunk/pull/512) - Add experimental STML agent-note markup, `hunk markup guide`/`render`, and live note-width validation APIs.

- [#614](https://github.com/modem-dev/hunk/pull/614) - Make menus and help reflect remapped keys, add an Extensions menu, and expose formerly menu-only actions as commands.

- [#611](https://github.com/modem-dev/hunk/pull/611) - Add extension commands, multiple sidebar views, configurable `[keybindings]`, shared key APIs, and namespaced command/view IDs.

- [#647](https://github.com/modem-dev/hunk/pull/647) - Give `hunk pager` the full review controls while keeping its menu bar and sidebar initially hidden.

- [#626](https://github.com/modem-dev/hunk/pull/626) - Expose ordered `ExtensionDiffHunk` summaries with headers, indexes, and inclusive line spans in public file views.

- [#632](https://github.com/modem-dev/hunk/pull/632) - Add an experimental host-rendered extension file-view contract and an optional Markdown preview example.

- [#468](https://github.com/modem-dev/hunk/pull/468) - Offer to save changed view preferences on quit, with a persistent “never ask” option.

- [#609](https://github.com/modem-dev/hunk/pull/609) - Let extensions replace file navigation with React sidebars that receive live review props and safe navigation actions.

### Patch Changes

- [#531](https://github.com/modem-dev/hunk/pull/531) - Reduce Git polling and CPU use in watch mode while preserving continuous refreshes with a polling fallback.

- [#599](https://github.com/modem-dev/hunk/pull/599) - Store repo-extension trust by canonical root so trusted extensions load through symlinked and Windows short paths.

- [#625](https://github.com/modem-dev/hunk/pull/625) - Discover `.tsx` and `.jsx` extension entries alongside TypeScript and JavaScript entries.

- [#606](https://github.com/modem-dev/hunk/pull/606) - Support folder-extension entry points and multiple entries through `package.json` `hunk.extensions` manifests.

- [#599](https://github.com/modem-dev/hunk/pull/599) - Harden extension types, themes, lifecycle data, reloads, VCS detection, configured paths, and user-facing failures.

- [#606](https://github.com/modem-dev/hunk/pull/606) - Load directories with `index.ts`, `index.js`, or `index.mjs` as single folder extensions.

- [#649](https://github.com/modem-dev/hunk/pull/649) - Prevent one keypress from triggering both a modal action and the focused widget beneath it.

- [#589](https://github.com/modem-dev/hunk/pull/589) - Require `--experimental` for STML note rendering and advertise the `stml` capability only in opted-in sessions.

- [#519](https://github.com/modem-dev/hunk/pull/519) - Label repo-root file runs with a `./` sidebar header without changing review order.

- [#531](https://github.com/modem-dev/hunk/pull/531) - Reduce watch-mode startup cost on macOS and Windows with bounded native recursive filesystem observation.

- [#574](https://github.com/modem-dev/hunk/pull/574) - Show a startup notice when deprecated `custom_theme.syntax` colors are translated to approximate Shiki scopes.

- [#572](https://github.com/modem-dev/hunk/pull/572) - Restart stale session daemons during upgrades so rich STML comments reach live reviews.

- [#627](https://github.com/modem-dev/hunk/pull/627) - Upgrade `shell-quote` against a denial-of-service flaw and keep file-watch refreshes responsive after missed events.

- [#630](https://github.com/modem-dev/hunk/pull/630) - Document the supported scrollbox ref, stable row IDs, selection following, and pane geometry APIs for custom sidebars.

- [#596](https://github.com/modem-dev/hunk/pull/596) - Generate the hunk-review skill from typed session commands and document missing note, markup, rationale, and author flags.

- [#652](https://github.com/modem-dev/hunk/pull/652) - Skip inactive custom file-view preparation to reduce rerenders and retained memory in raw-diff reviews.

- [#655](https://github.com/modem-dev/hunk/pull/655) - Keep delayed scroll alignment from changing the file selected by navigation.

- [#645](https://github.com/modem-dev/hunk/pull/645) - Preserve one-line keyboard scrolling after clicking in the review stream.

- [#599](https://github.com/modem-dev/hunk/pull/599) - Write `state.json` atomically and preserve unreadable state as `state.json.corrupt`.

- [#573](https://github.com/modem-dev/hunk/pull/573) - Teach STML authors to compose within Hunk’s native note frame while preserving focused inset boxes.

- [#598](https://github.com/modem-dev/hunk/pull/598) - Show Nix-aware update guidance instead of suggesting npm installation for the Nix package.

## 0.17.7

### Patch Changes

- f7eff9d: Fix session commands when the local daemon uses the IPv6 loopback address.
- dc61750: Fix Nix flake evaluation on Nixpkgs 26.11, which dropped `x86_64-darwin`. Hunk's flake no longer declares that system, and it now pins bun2nix's `systems` input to the same list so building the `aarch64-darwin` package never forces an Intel macOS Nixpkgs. The system list is exposed as a `systems` flake input for consumers that need to override it.

## 0.17.6

### Patch Changes

- 736b1d7: Republish the 0.17.5 application changes as 0.17.6 so the GitHub release includes downloadable binaries for every supported platform. Application behavior is unchanged from 0.17.5.

## 0.17.5

### Patch Changes

- 034ec93: Avoid loading OpenTUI's embedded native library for headless commands. Help, version, session polling, daemon serving, markup rendering, and non-interactive pager paths now stay behind a lightweight CLI entrypoint, preventing Bun from leaking a native temp file for commands that never open the review UI.
- aa123df: Optimize terminal cell width measurement so diffs with CJK, emoji, and chrome-glyph runs render faster: single-scalar clusters now measure through a fast zero-width check plus the East Asian Width table instead of string-width's expensive emoji regexes, while multi-scalar clusters still defer to string-width for identical results.

## 0.17.4

### Patch Changes

- a9b8694: Restore OpenTUI's platform-default renderer threading to improve interactive startup on macOS.
- 67674fa: Rapidly pressing Ctrl+S (or double-clicking Save) while saving a draft note no longer saves the same note twice, and saved note ids stay unique even within one millisecond.

## 0.17.3

### Patch Changes

- 9d1c346: Extend static pager diff-row backgrounds to the edge of host panels such as Lazygit.
- 05d6c17: Wrap plain-text agent notes by terminal cells instead of UTF-16 code
  units, so CJK and emoji text wraps correctly instead of being truncated
  with silent content loss. Long unbroken words split on grapheme
  boundaries, so wide characters and surrogate pairs are never cut apart.

## 0.17.2

### Patch Changes

- 7e934a0: Reject malformed and unsafe line and hunk numbers instead of accepting their numeric prefix.
- d1d36fc: Fix mouse-selection copy misalignment on lines with wide (CJK, emoji) characters: drag, double-click, and triple-click selections now convert terminal cell columns into string indices before slicing, so the copied text matches the selected cells exactly. File-header rows with wide-character filenames now copy with the same cell alignment, and invisible zero-width characters at a selection boundary round-trip through the clipboard.

## 0.17.1

### Patch Changes

- cb8d626: Prevent Windows crashes when scrolling to the end of a diff and suppress Yoga NaN warning spam in Apple Silicon npm installs by upgrading OpenTUI to 0.4.3.
- 45f6402: Reduced retained memory for large reviews by lazily materializing cached geometry row plans only when copy selection needs them.
- 7ae443d: Fix global config discovery on Windows when `HOME` is unavailable.

## 0.17.0

### Minor Changes

- 6cd39c9: Add a configurable menu bar toggle so keyboard-driven reviews can reclaim one row of terminal space.
- 8945272: Add an `enableClaudeIntegration` home-manager option that links the packaged `hunk-review` skill into `~/.claude/skills`, so Nix users get the Claude Code review skill without manual setup.
- d2be4e7: Add an `enableJujutsuIntegration` home-manager option that sets hunk as the jujutsu pager and switches `ui.diff-formatter` to `:git` so jj emits diffs hunk can render.

### Patch Changes

- 0a3cc06: Add an Agent menu dialog that shows and copies the Hunk review skill setup prompt.
- d7f1558: Upgrade OpenTUI to 0.4.2 and Bun to 1.3.14 for renderer, input, and platform fixes.
- 675104f: Fix a transient bottom-edge scroll clamp: mounted diff sections now always render their agent-note rows, so the review stream's painted height matches its measured layout height and over-scrolling at the bottom can no longer snap short by the height of an offscreen note.
- 65a2740: Highlight `.mts` and `.cts` files as TypeScript instead of plain text.
- ed8268a: Stop treating Escape as a global quit shortcut; use `q` to quit while preserving Escape for dialogs and focused controls.
- 290ebcd: Keep live review sessions from being pruned after the machine wakes from sleep.
- ae57101: Avoid transient mixed-color frames when previewing or accepting themes from the theme selector.
- 916cd8a: Preserve added and removed diff row tints when transparent background mode is enabled in the interactive TUI.
- d4b829f: Fix session daemon auto-launch on Windows: the compiled binary's virtual `B:\~BUN\...` entrypoint was mistaken for a script path and passed to the relaunched daemon as a bogus argument, so `hunk session` commands never found a live session.

## 0.16.0

### Minor Changes

- 8ffe0ba: Refresh Hunk's built-in theme system, default to `github-dark-default`, and simplify theme selection around one `theme` setting with `View -> Themes…` / `t` opening the selector. Custom themes can inherit from any built-in theme with `custom_theme.base` while keeping explicit syntax color overrides, and removed theme ids such as `graphite` and `paper` remain accepted as compatibility aliases.

### Patch Changes

- 4bef148: Allow session comment cleanup commands to remove human `c` notes: `comment rm` accepts `user:*` note ids, and `comment clear --include-user`/`--all` clears user notes alongside live agent comments.
- 48b97ac: Adopt Changesets for release-note fragments so pull requests can avoid conflicting `CHANGELOG.md` edits.
- c0cf637: Prevent standalone Hunk binaries from loading `bunfig.toml` files from the caller's working directory.
- c28c266: Improve React review-stream responsiveness by reducing offscreen file mounting work while preserving adjacent highlight prefetching.
- 3906f39: Honor explicit split layout mode in static pager output for captured hosts like LazyGit.
- 8ffe0ba: Improve generated theme contrast checks for built-in themes, including diff rows, metadata, chrome, and fallback token colors.
- 59fcdbb: Require an explicit click or keyboard action before previewing a theme from the theme selector, while keeping mouse-wheel navigation available inside the selector.

## [0.15.3] - 2026-06-13

### Added

- Added release benchmark snapshots and a release workflow gate that blocks publishing when committed benchmark results show material performance regressions, with auditable accepted-regression records for intentional release tradeoffs.

### Changed

### Fixed

- Fixed Windows launches from Cygwin, Git Bash, and WSL-style VCS paths by normalizing Unix-style repo roots before reusing them as subprocess working directories or filesystem roots.
- Fixed release staging so benchmark comparison artifacts are not mistaken for platform binary artifacts.
- Reduced hunk-navigation latency and memory growth on large reviews by keeping diff geometry memoized when the selected hunk changes.
- Reduced scroll and hunk-navigation latency on large reviews by avoiding repeated separator measurement and preserving memoized offscreen/visible diff rows across viewport updates.
- Reduced main diff pane rendering work on large reviews by virtualizing offscreen file sections behind exact-height spacers.
- Reduced sidebar rendering work on many-file reviews by virtualizing offscreen file rows behind exact-height spacers.

## [0.15.2] - 2026-06-13

### Added

### Changed

- Coalesced scroll-position React updates into a single per-frame read and shifted background syntax highlighting from microtasks to timers, so rapid wheel or held-arrow scrolling no longer produces visible jank from per-delta state updates or per-file highlight work starving input and render callbacks.

### Fixed

- Honored `--transparent-bg` and `transparent_background` in static pager output, so captured pager hosts like LazyGit let translucent terminal backgrounds through on context lines, gutters, and hunk headers while added/removed rows keep their tinted backgrounds.
- Kept menu dropdowns and the help dialog on the base theme in transparent-background mode so popups remain readable over translucent terminals.
- Resolved `hunk session ... --repo <path>` selectors to the containing repo root before matching, so `--repo .` (and any path inside the tree) targets the live session from a subdirectory instead of reporting no match.

## [0.15.1] - 2026-06-09

### Fixed

- Restored the `e` keyboard shortcut and menu hint for opening the selected file in `$EDITOR`.
- Added timeouts to `hunk session *` daemon capability and API calls so unresponsive daemons fail instead of hanging indefinitely.
- Updated OpenTUI so light and dark theme backgrounds render without the native renderer's color shift.
- Prevented Git watch polling from taking optional index locks while discovering untracked files.

## [0.15.0] - 2026-06-08

### Added

- Show the newly selected theme in the footer status bar when switching themes.
- Added Catppuccin Frappé and Macchiato as built-in themes, completing the four official Catppuccin flavors.
- Added a Zenburn built-in theme (`theme = "zenburn"`), a warm low-contrast dark palette inspired by Jani Nurminen's original Zenburn. It also works as a custom-theme `base`.
- Added a `--transparent-bg` flag and `transparent_background` config option for translucent terminal setups.
- Added Sapling VCS backend support for `hunk diff` and `hunk show`.

### Changed

### Fixed

- Preserved split diff alignment when horizontal scrolling starts inside a wide CJK or emoji character.
- Made diff syntax highlighting follow the active theme: keyword, function, number, and variable token colors now resolve to the configured theme's palette (including custom themes) in both light and dark, instead of passing through Pierre's built-in syntax colors.
- Expanded the diff window during rapid scrolling bursts so large reviews keep real rows mounted instead of falling back to blank placeholder regions.

## [0.14.1] - 2026-06-01

### Added

- Added local performance benchmarks for Hunk startup, loading, rendering, highlighting, navigation, memory, and optional competitor comparisons.

### Changed

### Fixed

- Fixed npm installs by pinning `@pierre/diffs` to the version Hunk is tested with instead of allowing the broken `1.2.6` release.

## [0.14.0] - 2026-05-26

### Added

- Added Catppuccin Latte and Mocha as built-in themes.
- Added mouse-drag text selection in diff views that copies selected rows to the system clipboard via OSC 52. A `View > Copy decorations` toggle (or `copy_decorations` config) controls whether the clipboard includes diff rails, gutters, and file headers or only the changed code.
- Added inline expansion for collapsed unchanged file content. Click an unchanged-context row (`▾ N unchanged lines` when expandable, otherwise the static `··· N unchanged lines ···` form) or press `e` while a hunk is selected to reveal surrounding and trailing file lines without leaving the review. The affordance is shown only for input modes that have reachable source content (`hunk diff`, `show`, `stash show`, file-pair `diff` and `difftool`, untracked files); raw `hunk patch` input still renders as before. Failed and in-flight loads surface a one-line status ("Loading…", "Could not load N unchanged lines") on the gap row. Expanded context rows use the same syntax highlighting as the surrounding diff.
- Surfaced the agent author name in inline notes and the matching agent popover so multi-agent reviews are readable at a glance, with a fallback title when an annotation has no author.

### Changed

### Fixed

- Preserved Git log ANSI colors when `hunk pager` falls back to a plain-text terminal pager for non-diff output.
- Capped inline context expansion source reads so huge files cannot freeze or exhaust memory when expanding unchanged lines.
- Hardened plain-text pager startup so `PAGER` and `HUNK_TEXT_PAGER` shell metacharacters are passed as arguments instead of being evaluated implicitly.
- Hardened terminal rendering against control-sequence injection from diffs, file paths, notes, expanded context, copied selections, and pager fallback output.
- Fixed custom theme configuration so Catppuccin Latte and Mocha can be used as base themes.
- Fixed inline note draft shortcuts so copy chords such as Ctrl-C and Ctrl-Shift-C no longer trigger note actions.
- Fixed split diff alignment for wide CJK and emoji characters by measuring rendered text in terminal cells.
- Fixed Ctrl-S saving for inline notes when tmux sends CSI-u keyboard input.
- Stabilized hover backgrounds on wrapped diff rows so add-note affordances do not shift row layout.
- Restricted session reloads so daemon commands cannot read files outside the initial Hunk session root.
- Fixed static pager output so captured pager hosts honor configured custom themes.
- Made `hunk pager` pass non-diff text through in captured pager and dumb-terminal contexts instead of spawning `less`.
- Fixed the `e` editor shortcut when Hunk is launched from a repo subdirectory.
- Fixed VCS auto-detection so a Git repository nested under a parent Jujutsu workspace still uses Git mode by default.

## [0.13.1] - 2026-05-19

### Fixed

- Hid the inline add-note affordance while scrolling and only show it after deliberate pointer movement, so it no longer flickers during review navigation.
- Hardened the local session daemon against browser-originated requests by validating Host and Origin headers and requiring JSON content types for API posts.
- Disabled the generic broker HTTP API by default so Hunk's supported session API is the only app-daemon command surface.
- Bounded session daemon memory by capping HTTP request body and websocket message sizes and rejecting session registrations with oversized file, hunk, patch, comment, or note payloads.

## [0.13.0] - 2026-05-18

### Added

- Added an `e` shortcut to open the selected diff file in `$EDITOR`.
- Added `g` and `G` keyboard aliases for jump-to-top and jump-to-bottom review navigation.
- Added session-persistent user-authored inline notes with `c` to draft/save notes.
- Added `hunk session comment list --type <live|all|ai|agent|user>` so agents can read human-authored notes through the comment workflow.

### Changed

- Clarified inline note draft actions by labeling buttons as `Save (^S)` and `Cancel (Esc)`.

### Fixed

- Fixed draft note focus handling so app shortcuts resume after the note textarea blurs without discarding the draft.
- Preserved the resolved auto theme across `--watch` refreshes instead of falling back to the default dark theme.
- Fixed standalone release archive generation so staged npm package directories are not accidentally packaged as GitHub release assets.

## [0.12.1] - 2026-05-14

### Fixed

- Included the bundled Hunk review skill in standalone prebuilt release archives so `hunk skill path` works after extracting a tarball or installing via Homebrew.

## [0.12.0] - 2026-05-12

### Added

- Added Homebrew tap release automation and Homebrew-aware startup update notices.
- Added lower-level `hunkdiff/opentui` primitives for embedding Hunk diff bodies, file headers, file navigation, and multi-file review streams in custom OpenTUI apps.
- Added row windowing for large single-file reviews to keep huge diffs responsive.
- Added Windows x64 prebuilt artifact publishing to the release workflow.
- Added native Windows support in the README, contributor guide, and local build/install scripts.
- Added Nix flake app outputs for `nix run`, a named `hunk` package output, and package validation.
- Added automatic light/dark theme detection from the terminal background when `theme = "auto"` is enabled.

### Changed

- Ported `build:npm`, `build:bin`, and `install:bin` from bash scripts to cross-platform Bun-runnable TypeScript so native Windows contributors no longer need Git Bash to build or install Hunk locally.

### Fixed

- Fixed the prebuilt npm package so the `hunkdiff/opentui` export and bundled type declarations are included.
- Fixed the npm package so `npx hunkdiff` and other package-name executable lookups resolve to the Hunk CLI.
- Made `hunk pager` emit static highlighted diff output for captured pager contexts like LazyGit, and pass diff input through unchanged when stdout is non-interactive.
- Fixed Ctrl-Z job-control suspend support so Hunk can suspend and resume cleanly from a terminal.
- Fixed Windows compatibility issues across paths, packaging, and tests.
- Fixed Ctrl-C in the live TUI so it exits through Hunk's full shutdown path instead of only destroying the renderer.

## [0.11.1] - 2026-05-10

### Added

### Changed

- Auto-detect Jujutsu checkouts for `hunk diff` and `hunk show`, while keeping explicit `vcs` config overrides.

### Fixed

- Fixed large tracked and untracked file handling so very large diffs render as skipped placeholders instead of slowing startup or overflowing the JavaScript call stack.
- Fixed Git patch parsing for `diff.noprefix=true` input so Hunk restores parser-safe `a/` and `b/` prefixes without mangling real paths.
- Fixed `hunk pager` parsing for Git diffs emitted with `diff.mnemonicPrefix=true` so file paths do not keep `i/`, `w/`, `c/`, `1/`, or `2/` side prefixes.
- Fixed review scrolling so viewport updates are coalesced and no longer risk a render loop.
- Fixed agent comment hunk ranges so context lines from hunk headers remain part of the target range.
- Fixed untracked-file reviews in repositories with external diff tools configured by passing `--no-ext-diff`.
- Fixed diff geometry for hunks with multiple agent notes so offscreen notes no longer skew scrolling measurements.

## [0.11.0] - 2026-05-09

### Added

- Added `vcs = "jj"` support, enabling `hunk diff [revset]` and `hunk show [revset]`.
- Added a pager-mode sidebar file tree that can be revealed with the existing `s` shortcut while keeping pager chrome hidden by default.

### Changed

### Fixed

- Fixed `git log -p` and multi-commit `git show -p` inputs so patch parsing ignores commit metadata instead of emitting Pierre parser warnings.
- Fixed cross-file hunk navigation so near-boundary jumps keep the selected file pinned and backward jumps reveal the target hunk instead of the file top.
- Fixed the View menu sidebar checkmark so it follows whether the responsive layout is actually rendering the sidebar.

## [0.10.0] - 2026-04-21

### Added

- Added agent comment counts in the sidebar so review-heavy files stand out at a glance.
- Added `hunk daemon serve` as the standard daemon entrypoint and published reusable session-broker packages plus an OpenTUI diff component for integrators.

### Changed

- Included untracked files when `hunk diff <ref>` still compares against the live working tree, while keeping explicit revset diffs commit-to-commit only.

### Fixed

- Enabled mouse scrolling in pager mode.
- Balanced Pierre word-level highlights so split-view inline changes stay visible without overpowering the surrounding diff row.
- Smoothed mouse-wheel review scrolling so small diffs stay precise while sustained wheel gestures still speed up.
- Fixed Shift+mouse-wheel horizontal scrolling so it no longer leaks a one-line vertical scroll in some terminals.

## [0.9.5] - 2026-04-21

### Added

- Added a Modem sponsor block to the README.

### Changed

### Fixed

## [0.9.4] - 2026-04-14

### Added

- Added `hunk skill path` to print the bundled Hunk review skill path for direct loading or symlinking in coding agents.

### Changed

- Show a one-time startup notice after version changes that points users with copied agent skills to `hunk skill path`.

### Fixed

- Restored execute permissions for packaged prebuilt binaries so `npm install -g hunkdiff` works on root-owned installs without `spawnSync … EACCES` failures.

## [0.9.3] - 2026-04-13

### Fixed

- Normalized rename-only diff paths so pure renames keep one clean `old/path -> new/path` header in the review UI ([#194](https://github.com/modem-dev/hunk/pull/194)).
- Stripped Pierre's empty-line newline placeholder spans so blank additions and deletions keep stable line numbers and diff row backgrounds ([#201](https://github.com/modem-dev/hunk/pull/201)).

## [0.9.2] - 2026-04-11

### Fixed

- Fixed a bottom-edge scrolling regression where short last files could snap back and make upward navigation feel stuck near the end of the review stream ([#196](https://github.com/modem-dev/hunk/pull/196)).

## [0.9.1] - 2026-04-10

### Fixed

- Preserved viewport position when switching layouts ([#185](https://github.com/modem-dev/hunk/pull/185)).
- Skipped binary file contents in reviews while keeping binary files visible in the review stream with a `Binary file skipped` placeholder ([#187](https://github.com/modem-dev/hunk/pull/187)).

## [0.9.0] - 2026-04-08

### Added

- Added `hunk session review --json` for full live-session exports ([#160](https://github.com/modem-dev/hunk/pull/160)).
- Added horizontal code-column scrolling in review mode ([#171](https://github.com/modem-dev/hunk/pull/171)).
- Added batch apply support for live session comments in agent review flows ([#179](https://github.com/modem-dev/hunk/pull/179)).

### Changed

- Pinned the current file header while scrolling the review pane ([#141](https://github.com/modem-dev/hunk/pull/141)).
- Made session comment focus opt-in instead of forcing comment focus by default ([#163](https://github.com/modem-dev/hunk/pull/163)).
- Synced active hunks to mouse scrolling and prefetched diff highlighting for smoother navigation ([#172](https://github.com/modem-dev/hunk/pull/172)).
- Hid zero-value sidebar file stats to reduce visual noise ([#174](https://github.com/modem-dev/hunk/pull/174)).
- Updated in-app controls help ([#175](https://github.com/modem-dev/hunk/pull/175)).
- Sped up syntax-highlight row building in large diffs ([#177](https://github.com/modem-dev/hunk/pull/177)).

### Fixed

- Reported the packaged version correctly in installed builds ([#153](https://github.com/modem-dev/hunk/pull/153)).
- Fixed stale syntax highlights after reloads ([#146](https://github.com/modem-dev/hunk/pull/146)).
- Fixed diff pane header popping while scrolling ([#159](https://github.com/modem-dev/hunk/pull/159)).
- Avoided failures on untracked directory symlinks ([#169](https://github.com/modem-dev/hunk/pull/169)).
- Aligned top-menu dropdowns correctly ([#176](https://github.com/modem-dev/hunk/pull/176)).
- Restored live escape handling in PTY flows ([#173](https://github.com/modem-dev/hunk/pull/173)).
- Kept viewport-follow selection from jumping unexpectedly ([#181](https://github.com/modem-dev/hunk/pull/181)).
- Refreshed stale daemons after upgrades ([#178](https://github.com/modem-dev/hunk/pull/178)).
- Rejected incompatible live session registrations more clearly ([#180](https://github.com/modem-dev/hunk/pull/180)).
- Versioned daemon compatibility separately from other MCP behavior ([#183](https://github.com/modem-dev/hunk/pull/183)).

## [0.8.1] - 2026-03-30

### Fixed

- Enabled `j` and `k` step scrolling in normal mode ([#131](https://github.com/modem-dev/hunk/pull/131)).
- Aligned inline note rendering more cleanly beside diffs ([#137](https://github.com/modem-dev/hunk/pull/137)).

## [0.8.0] - 2026-03-29

### Added

- Added file state indicators to the sidebar ([#128](https://github.com/modem-dev/hunk/pull/128)).
- Added comment-to-comment navigation in review mode ([#126](https://github.com/modem-dev/hunk/pull/126)).
- Included TTY and tmux pane metadata in session lists ([#90](https://github.com/modem-dev/hunk/pull/90)).
- Added worktree-based session path targeting for session workflows ([#118](https://github.com/modem-dev/hunk/pull/118)).

### Changed

- Included untracked files in working-tree diff reviews by default ([#123](https://github.com/modem-dev/hunk/pull/123)).
- Surfaced a transient startup update notice ([#127](https://github.com/modem-dev/hunk/pull/127)).
- Refined top-level CLI help text and files/filter focus copy ([#129](https://github.com/modem-dev/hunk/pull/129), [#121](https://github.com/modem-dev/hunk/pull/121)).

### Fixed

- Fixed keyboard help dialog row overlap ([#122](https://github.com/modem-dev/hunk/pull/122)).
- Fixed scrollbar click-drag behavior on large diffs ([#120](https://github.com/modem-dev/hunk/pull/120)).

## [0.7.0] - 2026-03-25

### Added

- Grouped sidebar files by folder for easier navigation in large reviews ([#99](https://github.com/modem-dev/hunk/pull/99)).
- Added `Ctrl+D`, `Ctrl+U`, and `Shift+Space` navigation shortcuts ([#102](https://github.com/modem-dev/hunk/pull/102)).
- Added an auto-hiding vertical scrollbar to the diff pane ([#93](https://github.com/modem-dev/hunk/pull/93)).
- Added Linux arm64 prebuilt package release support ([#107](https://github.com/modem-dev/hunk/pull/107)).

### Fixed

- Prevented scroll snapback when using `Space`, `PageUp`, and `PageDown` ([#105](https://github.com/modem-dev/hunk/pull/105)).
- Normalized Git patch prefixes for parser compatibility ([#106](https://github.com/modem-dev/hunk/pull/106)).
- Kept selected hunks fully visible when they fit in the viewport ([#108](https://github.com/modem-dev/hunk/pull/108)).
- Fixed wrap-toggle redraws while preserving the viewport anchor ([#110](https://github.com/modem-dev/hunk/pull/110)).

## [0.6.1] - 2026-03-24

### Added

- Added watch mode for reloadable reviews ([#91](https://github.com/modem-dev/hunk/pull/91)).

### Changed

- Fit menu dropdowns to their contents ([#92](https://github.com/modem-dev/hunk/pull/92)).

### Fixed

- Shut down idle session daemons more reliably ([#96](https://github.com/modem-dev/hunk/pull/96)).
- Coordinated singleton daemon launches to avoid duplicate background processes ([#97](https://github.com/modem-dev/hunk/pull/97)).
- Exited the daemon process cleanly after shutdown ([#98](https://github.com/modem-dev/hunk/pull/98)).

## [0.6.0] - 2026-03-23

### Added

- Added a reload shortcut for the current diff ([#83](https://github.com/modem-dev/hunk/pull/83)).

### Changed

- Optimized large split review streams for faster rendering on big changesets ([#76](https://github.com/modem-dev/hunk/pull/76)).
- Replaced footer hints with a keyboard help modal ([#88](https://github.com/modem-dev/hunk/pull/88)).

### Fixed

- Restored daemon autostart for prebuilt npm binaries ([#84](https://github.com/modem-dev/hunk/pull/84)).
- Detected `$bunfs` virtual paths correctly when autostarting daemons from Bun binaries ([#86](https://github.com/modem-dev/hunk/pull/86)).
- Published prerelease tags to npm under the `beta` dist-tag ([#87](https://github.com/modem-dev/hunk/pull/87)).

## [0.5.1] - 2026-03-23

### Fixed

- Improved friendly Git command errors during CLI failures ([#75](https://github.com/modem-dev/hunk/pull/75)).

## [0.5.0] - 2026-03-22

### Added

- Added inline agent notes across the review stream, including side-aware range guides ([#69](https://github.com/modem-dev/hunk/pull/69), [#62](https://github.com/modem-dev/hunk/pull/62)).
- Added a session control CLI and a session reload command for live review workflows ([#50](https://github.com/modem-dev/hunk/pull/50), [#63](https://github.com/modem-dev/hunk/pull/63)).
- Added live session comment lifecycle support and expanded the MCP tool surface ([#53](https://github.com/modem-dev/hunk/pull/53), [#39](https://github.com/modem-dev/hunk/pull/39)).
- Added curated Hunk demo examples ([#34](https://github.com/modem-dev/hunk/pull/34)).

### Changed

- Made Graphite the default theme ([#57](https://github.com/modem-dev/hunk/pull/57)).
- Switched review rendering and scroll math to an explicit review row plan for more consistent navigation ([#64](https://github.com/modem-dev/hunk/pull/64), [#67](https://github.com/modem-dev/hunk/pull/67)).

### Fixed

- Hardened MCP daemon lifecycle handling and kept the daemon loopback-only by default ([#36](https://github.com/modem-dev/hunk/pull/36), [#46](https://github.com/modem-dev/hunk/pull/46)).
- Refreshed stale MCP daemons when using the session CLI ([#55](https://github.com/modem-dev/hunk/pull/55)).
- Let the sidebar shortcut force the files pane open ([#56](https://github.com/modem-dev/hunk/pull/56)).

## [0.4.0] - 2026-03-22

### Added

- Auto-started the MCP daemon when needed for live sessions ([#29](https://github.com/modem-dev/hunk/pull/29)).
- Added arrow-key line-by-line scrolling ([#30](https://github.com/modem-dev/hunk/pull/30)).

## [0.3.0] - 2026-03-22

### Added

- Added prebuilt npm binary packaging and automated npm releases, including beta tag support ([#12](https://github.com/modem-dev/hunk/pull/12), [#14](https://github.com/modem-dev/hunk/pull/14), [#15](https://github.com/modem-dev/hunk/pull/15)).
- Added a top-level `hunk --version` command ([#19](https://github.com/modem-dev/hunk/pull/19)).
- Added the experimental MCP daemon for live Hunk sessions ([#22](https://github.com/modem-dev/hunk/pull/22)).

### Changed

- Always showed the diff rail while dimming inactive hunks ([#16](https://github.com/modem-dev/hunk/pull/16)).
- Decoupled sidebar visibility from layout toggles ([#18](https://github.com/modem-dev/hunk/pull/18)).
- Stopped auto-saving view preferences to config files ([#13](https://github.com/modem-dev/hunk/pull/13)).

### Fixed

- Used a supported Intel macOS runner for prebuilt release builds ([#17](https://github.com/modem-dev/hunk/pull/17)).
- Preserved executable permissions for prebuilt binaries after installation.

## [0.2.0] - 2026-03-20

### Fixed

- Fixed npm installs by bundling Bun in published packages ([#11](https://github.com/modem-dev/hunk/pull/11)).

## [0.1.0] - 2026-03-20

### Added

- Initial Hunk release with split and stack terminal diff views built around a single multi-file review stream.
- Added git-style `diff` and `show` commands plus a general Git pager wrapper for drop-in review workflows.
- Added persistent Hunk view preferences across sessions ([#7](https://github.com/modem-dev/hunk/pull/7)).
- Added agent-note anchored review flows, responsive layouts, and display toggles for line numbers, wrapping, and hunk metadata.

### Changed

- Simplified the review chrome around a menu bar, lighter borders, and diff-focused headers.
- Improved startup and large-review performance with windowed diff sections and deferred syntax highlighting.

### Fixed

- Stabilized diff repainting, active-hunk scrolling, syntax highlighting, pager stdin patch handling, and terminal cleanup on exit.

[Unreleased]: https://github.com/modem-dev/hunk/compare/v0.15.3...HEAD
[0.15.3]: https://github.com/modem-dev/hunk/compare/v0.15.2...v0.15.3
[0.15.2]: https://github.com/modem-dev/hunk/compare/v0.15.1...v0.15.2
[0.15.1]: https://github.com/modem-dev/hunk/compare/v0.15.0...v0.15.1
[0.15.0]: https://github.com/modem-dev/hunk/compare/v0.14.1...v0.15.0
[0.14.1]: https://github.com/modem-dev/hunk/compare/v0.14.0...v0.14.1
[0.14.0]: https://github.com/modem-dev/hunk/compare/v0.13.1...v0.14.0
[0.13.1]: https://github.com/modem-dev/hunk/compare/v0.13.0...v0.13.1
[0.13.0]: https://github.com/modem-dev/hunk/compare/v0.12.1...v0.13.0
[0.12.1]: https://github.com/modem-dev/hunk/compare/v0.12.0...v0.12.1
[0.12.0]: https://github.com/modem-dev/hunk/compare/v0.11.1...v0.12.0
[0.11.1]: https://github.com/modem-dev/hunk/compare/v0.11.0...v0.11.1
[0.11.0]: https://github.com/modem-dev/hunk/compare/v0.10.0...v0.11.0
[0.10.0]: https://github.com/modem-dev/hunk/compare/v0.9.5...v0.10.0
[0.9.5]: https://github.com/modem-dev/hunk/compare/v0.9.4...v0.9.5
[0.9.4]: https://github.com/modem-dev/hunk/compare/v0.9.3...v0.9.4
[0.9.3]: https://github.com/modem-dev/hunk/compare/v0.9.2...v0.9.3
[0.9.2]: https://github.com/modem-dev/hunk/compare/v0.9.1...v0.9.2
[0.9.1]: https://github.com/modem-dev/hunk/compare/v0.9.0...v0.9.1
[0.9.0]: https://github.com/modem-dev/hunk/compare/v0.8.1...v0.9.0
[0.8.1]: https://github.com/modem-dev/hunk/compare/v0.8.0...v0.8.1
[0.8.0]: https://github.com/modem-dev/hunk/compare/v0.7.0...v0.8.0
[0.7.0]: https://github.com/modem-dev/hunk/compare/v0.6.1...v0.7.0
[0.6.1]: https://github.com/modem-dev/hunk/compare/v0.6.0...v0.6.1
[0.6.0]: https://github.com/modem-dev/hunk/compare/v0.5.1...v0.6.0
[0.5.1]: https://github.com/modem-dev/hunk/compare/v0.5.0...v0.5.1
[0.5.0]: https://github.com/modem-dev/hunk/compare/v0.4.0...v0.5.0
[0.4.0]: https://github.com/modem-dev/hunk/compare/v0.3.0...v0.4.0
[0.3.0]: https://github.com/modem-dev/hunk/compare/v0.2.0...v0.3.0
[0.2.0]: https://github.com/modem-dev/hunk/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/modem-dev/hunk/tree/v0.1.0

---
title: Browser review
description: Review a changeset in a browser page served by Hunk on your machine, with or without a terminal UI.
---

Hunk can serve a review to a browser page on your own machine. The page shows the same review stream as the terminal, with the same keys, commands, and themes, and adds tools that need a mouse or more room than a terminal has.

## Start a browser review

Add `--web` to a review command:

```bash
hunk diff --web
hunk show HEAD~1 --web
hunk diff --staged --web
hunk gh pr 123 --web
hunk open src/app.ts --web   # one complete file, not a diff
```

`--web` works on `diff`, `show`, `stash show`, `patch`, `difftool`, `open` with a file, and the GitHub commands `gh pr`, `gh commit`, and `gh compare`. Hunk starts the review without a terminal UI, prints the review URL once the session daemon has accepted the review, opens it in your default browser, and stays in the foreground until you press Ctrl+C. Ctrl+C ends the review; an open page then says the session has ended.

Standard output is exactly one URL line. The review keeps running and never closes its standard output, so `URL=$(hunk diff --web --no-open)` never returns; see [Use the URL from a script](#use-the-url-from-a-script). At a terminal, one line follows on standard error: `hunk: review ready in your browser. Press Ctrl+C to stop.`, or `hunk: open the URL above in a browser. Press Ctrl+C to stop.` with `--no-open`. If the daemon restarts, the review keeps serving and reconnects to it; if the terminal running the review goes away, the review ends.

| Flag         | Effect                                                                                                                         |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------ |
| `--no-open`  | Print the URL without opening a browser.                                                                                       |
| `--no-watch` | Do not reload when the input changes. With `--web`, Hunk watches its input by default unless your config sets `watch = false`. |

Input that cannot be read again, such as `some-command | hunk patch - --web`, is served once without watching, as in [watch mode](/docs/workflows/watch-mode/).

A GitHub review serves the diff Hunk fetched when the command started, exactly as the terminal does. Refresh and watching reread that copy rather than asking GitHub again, so run the command again to see commits pushed since.

### Use the URL from a script

Start the review in the background, send its output to a file, and read the first line once it appears. Stop the review when the script is done:

```bash
url_file=$(mktemp)
hunk diff --web --no-open > "$url_file" &
review=$!
until [ -s "$url_file" ]; do sleep 0.1; done
URL=$(head -n 1 "$url_file")
# ... use "$URL" ...
kill "$review"
```

A review that is already running can print its URL again with `hunk session open --repo . --no-open`. In a pipe such as `hunk diff --web --no-open | head -n 1`, the review does not end when `head` exits: as with the terminal UI, it ends on a signal such as Ctrl+C, or at its next write to the closed pipe, which may not come. Stop it yourself.

### Open a running review

`hunk session open` opens the browser page for a review that is already running, including one in a terminal:

```bash
hunk session open --repo .          # the session for this repository
hunk session open <session-id>      # one session, from `hunk session list`
hunk session open --repo . --no-open # print the URL instead
```

In the terminal UI, **File → Open in browser** does the same for the review you are looking at. The command id is `hunk.app.openInBrowser`; it has no key by default, and you can [bind one](/docs/configure/keybindings/).

## What you see

- A toolbar with the review title, file count, totals, the shared file filter, refresh, copy link, viewed progress and **Hide viewed**, layout (auto, split, unified), wrap, line numbers, and the theme picker.
- For a pull request, commit, or comparison, a header with its title, author, and other details, as in the terminal. A pull request shows its state and branches and links to its page; a commit has a button that copies its full revision.
- The files sidebar, as a tree or a flat list. Selecting a file jumps to it in the stream. Drag its edge to resize it, or focus the edge and use the arrow keys, Home, and End.
- One top-to-bottom stream of every visible file, with collapsed unchanged lines you can expand (each names the function or section that follows), inline notes, and agent highlights.
- A side panel with **Overview** (totals by role, change kind, and directory, the largest files, and notes per file) and **Notes** (every note as threads by file, with author and text filters). Drag its edge to resize it, or focus the edge and use the arrow keys, Home, and End.
- A minimap beside the stream that marks changed regions and notes.

In a narrow window, such as a phone or a small embedded frame, the sidebar and the side panel start closed and open over the code. Choosing a file or a note closes them, as do Esc and a tap beside them.

## Shared with the terminal, and kept per browser

The page and any terminal showing the same review are two views of one session.

- **Shared:** notes and replies, the file filter, whether agent notes are shown, viewed marks, and the review contents after a reload. An agent's `hunk session navigate` and focused comments move every view.
- **Per view:** your selection and scroll position. Moving in the browser does not move the terminal, and the other way round.
- **Per browser:** layout, wrap, line numbers, sidebar mode and width, side panel and minimap, **Hide viewed**, and the theme. The page starts on the session's theme, including a custom one; with `theme = "auto"`, it picks GitHub light or dark from the browser's color scheme. Choosing another theme in the page changes only that browser. The sidebar starts open or closed from `--sidebar` / `--no-sidebar` and the `sidebar` config setting, and stays closed on a viewport too narrow for it, as in the terminal. **Use session theme** in the palette goes back.

## Keys

The page answers to the terminal's command ids and default keys, and to your `[keybindings]` table: `[` and `]` move between hunks, `r` refreshes, `c` adds a note, `Y` copies the selected hunk as diff text, and so on. Press `?` for the full list as it applies in the page. In a hunk taller than the window, `c` writes on the line nearest the middle of what you see; click or drag line numbers to choose the lines yourself.

The first Tab stop is a **Skip to review** link. Screen readers hear the file and hunk each move lands on, and when a note is saved or deleted.

Except for the ones listed here, chords that use Ctrl, Cmd, Alt, Tab, or a function key stay with the browser and are not bound in the page. The page adds its own commands, under `hunk.web.*` ids in the palette. Your `[keybindings]` table [remaps them](/docs/configure/keybindings/) like any other command, except the Ctrl+K, Ctrl+P, and Ctrl+F (Cmd on macOS) shortcuts, which are fixed; if you give one of their keys to another command, your binding wins and the page command stays in the palette without a key:

| Key                     | Action                                                      |
| ----------------------- | ----------------------------------------------------------- |
| Ctrl+K (Cmd+K on macOS) | Command palette                                             |
| Ctrl+P (Cmd+P on macOS) | Go to file                                                  |
| Ctrl+F (Cmd+F on macOS) | Find in the diff; press it again for the browser's own find |
| Ctrl+Enter (Cmd+Enter)  | Save the note you are writing                               |
| Esc                     | Cancel the note, or close a dialog                          |
| `p`                     | Show or hide the side panel                                 |
| `O`                     | Side panel: Overview                                        |
| `N`                     | Side panel: Notes                                           |
| `V`                     | Mark the selected file viewed, or clear the mark            |

## Tools only in the browser

- **Line-range notes.** Drag in the line-number gutter to select lines and write a note on them. Several notes can be open at once, and an unsaved note survives reloading the tab.
- **Notes.** Add, edit, reply to, and delete your notes from the note card or with the same keys as the terminal.
- **Command palette and go to file.** Every command the page supports, searchable, with its key.
- **Find in the diff.** Ctrl+F (Cmd+F on macOS) searches the changed lines and the context around them in every file the page shows, including files that have not been drawn yet, which the browser's own find misses. Enter goes to the next match, Shift+Enter to the previous one, and Esc closes the bar. A search in lowercase ignores case. It skips unchanged lines outside the hunks and files hidden by the filter or **Hide viewed**.
- **Links.** The address bar follows the file, hunk, or note you are on, so back and forward work. **Copy link** copies a link to the review or to the current hunk or note. A link to something the page hides (a filtered file, a file "Hide viewed" hides, or an agent note while agent notes are off) says so in a notice instead of changing your view.
- **Image previews.** Changed images compare side by side, by swipe, or by onion skin. Added and deleted images show their one side.
- **Viewed files.** The **Viewed** checkbox on a file header or flat sidebar row, or `V` on the selected file, marks it viewed; the toolbar counts "N of M viewed". A viewed file collapses to one row that opens on click. Marks belong to the session, so every page on the review sees them, and a file whose content changes on reload loses its mark and says "Changed since viewed". **Hide viewed** (`hunk.web.toggleHideViewed`) takes viewed files out of the stream, sidebar, and minimap in this browser only.
- **Rendered Markdown.** A Markdown file's header has a **Diff | Rendered** switch; the highlighted side is the one showing.

## Security

- The page is served by Hunk's session daemon on `127.0.0.1` only. It loads nothing from the network, and nothing about the review leaves your machine.
- Each review URL carries an access key for that one session (`#capability=…`). When the page loads, it moves the key out of the address bar into storage for that tab, so the key does not stay in the address bar or the tab's history. A reload of the same tab keeps working; a new tab needs the full URL again.
- Anyone who has the full URL and can reach the daemon on your machine can read the review and add, edit, or delete notes in it. Treat a copied link like a password. **Copy link** says when the copied link includes the key.
- The key stops working when the session ends.
- Other pages cannot show the review in a frame, unless you name them. See [embed the page in a local tool](#embed-the-page-in-a-local-tool).

### Embed the page in a local tool

A tool with its own local page can show a review in an `<iframe>` when `HUNK_REVIEW_FRAME_ORIGINS` names that page's origin. Separate several origins with commas:

```bash
HUNK_MCP_PORT=47658 HUNK_REVIEW_FRAME_ORIGINS=http://127.0.0.1:8797 hunk diff --web --no-open
```

Only exact loopback origins are accepted: no wildcards, paths, remote hosts, or IPv6 addresses (use `http://localhost:<port>` instead). Name only pages you trust, because a page that frames the review can cover it to steer your clicks.

The setting belongs to the session daemon, which reads it when it starts. A daemon that is already running keeps its own setting, and the pages you name may frame every review on that daemon. Give the tool its own `HUNK_MCP_PORT`, as above, so it starts a separate daemon and your other reviews stay out of reach.

To let **Copy link** and the other copy buttons work inside the frame, add `allow="clipboard-write"` to the `<iframe>`.

## Limits

- Loopback only: the page is not reachable from another machine.
- The browser shows reviews and single files. `hunk log`, `hunk status`, and browsing a directory with `hunk open` stay in the terminal.
- Extension panes, dialogs, and commands run only in the terminal UI. In a browser-only review, repository-local extensions that are not trusted yet stay disabled.
- All sessions share one daemon port, `47657` by default. Set `HUNK_MCP_PORT` to use another loopback port.

## Troubleshooting

**The page says "This review link does not match a review the Hunk daemon is serving."** The tab has no access key (for example, an address copied from the address bar after the page loaded), the key belongs to a session that has ended, or the daemon refused the review. Run `hunk session open --repo .` for a current link.

**`hunk diff --web` says the review has more files than the session daemon can hold.** The daemon keeps a bounded amount of data per review, a few thousand changed files, and Hunk exits with status 1 and prints no URL rather than a link that will not load. Narrow the review with a pathspec, for example `hunk diff --web -- src/`. A terminal review of the same changes still works, but shows "Session daemon rejected this review" and cannot be reached with `hunk session` commands.

**The page says "This review session has ended."** The Hunk process that served the review stopped (Ctrl+C, a closed terminal, or a crash). What the page already shows stays readable, but notes, the filter, viewed marks, and refresh are disabled. Run `hunk diff --web` again, or `hunk session open` for a review that is still running.

**The browser did not open.** Hunk prints a warning on standard error and keeps serving; open the printed URL yourself. Hunk uses `$BROWSER` when it is set.

**Port already in use.** If another program holds the daemon's port, `hunk diff --web` prints no URL and exits with status 1 within a few seconds, with `hunk: could not serve this review through the session daemon on 127.0.0.1:<port>. Session broker port 127.0.0.1:<port> is already in use by another process. Stop the conflicting process or set HUNK_MCP_PORT to a different loopback port.` Stop that program, or set `HUNK_MCP_PORT=<port>` to a free loopback port. Every Hunk command that should reach the same review needs the same value.

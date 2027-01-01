---
title: Terminal and platform compatibility
description: Understand Hunk's OS requirements and the terminal capabilities behind mouse, color, copy, and layout behavior.
---

Hunk publishes prebuilt binaries for macOS (arm64, x64), Linux (arm64, x64; glibc), and Windows (x64). There are no prebuilt binaries for Windows on arm64 or for musl-based Linux such as Alpine. On x86-64, Hunk needs a CPU with SSE4.2. npm installs require Node.js 22 or newer; standalone installs do not require Node.js. Git is recommended; Jujutsu and Sapling support requires their respective command-line tools.

## Terminal capabilities

Hunk is a terminal-native application built on OpenTUI. The best experience needs:

- a modern terminal with Unicode and truecolor support
- alternate-screen and mouse protocol support
- enough columns for split mode (auto mode uses unified layout on narrow screens)
- OSC 52 support when Hunk copies through the terminal clipboard protocol

If a terminal omits one capability, keyboard navigation and unified layout remain the safest fallback.

## Remote sessions and multiplexers

SSH, tmux, and similar layers can filter mouse, clipboard, keyboard, or color sequences. Verify the behavior in the underlying terminal, then ensure each intermediate layer forwards the relevant protocol. Use keyboard shortcuts when mouse reporting is captured by a multiplexer.

## Coming back after a terminal restart

A terminal that supports the [Program Resume Protocol (OSC 7577)](https://www.superlogical.com/rex/docs/build/program-resume), such as Rex, can start a review again after the terminal itself restarts for an update, a crash, or a reboot. Such a terminal sets `OSC7577_TOKEN`; Hunk then tells it which command brings the review back:

```bash
hunk resume <session-id>
```

Hunk reports this for a terminal review it can reopen from files or VCS state: `hunk diff`, `hunk show`, `hunk stash show`, and `hunk patch <file>`. A patch read from stdin, `hunk pager`, `--pager`, `hunk difftool`, and `--web` are not reported, and neither are the history, status, and document browsers.

The resumed review:

- reloads from its original input, in its original directory. A target such as `main...HEAD` or the working tree is evaluated again, so you see the current changes, not a snapshot;
- keeps its session id, so an agent that was driving it with `hunk session` keeps addressing the same session;
- restores the layout, theme, and view toggles, the selected hunk, viewed marks, and every agent and reviewer note with its id. A note on a file whose content changed meanwhile stays where it was and is marked stale. A reload inside a running review also moves a note whose lines only shifted; a resume does not.

The command names only the session. Everything else is in a state file under `$XDG_STATE_HOME/hunk/resume` (default `~/.local/state/hunk/resume`), readable only by you. Hunk removes the file and withdraws the command when you quit the review, and removes a file that was not used for 30 days. When the terminal ends Hunk instead, by closing or restarting, both stay in place.

The terminal decides whether to run the command. Rex resumes only commands a rule trusts; add this to `~/.config/rex/init.lua`:

```lua
rex.set("resume.trust.hunk", {
  command = { "hunk", "resume", rex.match.uuid },
})
```

The terminal runs `hunk` by name, so the review comes back with whichever Hunk is first on your shell's `PATH`. A Hunk older than this feature does not know the command and leaves you at a shell prompt. If you run Hunk with `HUNK_MCP_PORT` or another `HUNK_*` variable set by hand, have the rule keep it, for example `rex.set("resume.trust.hunk.env.HUNK_MCP_PORT", "keep")`, because a resumed program starts with a new terminal's environment.

Hunk removes `OSC7577_TOKEN` from its own environment at startup, so Git, `$EDITOR`, extensions, and the session daemon never see it.

## Windows notes

Run Hunk in a modern Windows terminal. npm installs require Node.js 22 or newer on `PATH`; standalone mise installs do not require Node.js.

Hunk uses the same directory layout on Windows as on macOS and Linux, rooted at your home directory (`HOME` if set, otherwise `%USERPROFILE%`) rather than `%APPDATA%`:

| File                | Default location                              |
| ------------------- | --------------------------------------------- |
| User config         | `%USERPROFILE%\.config\hunk\config.toml`      |
| Saved state (trust) | `%USERPROFILE%\.local\state\hunk\state.json`  |
| Global extensions   | `%USERPROFILE%\.local\share\hunk\extensions\` |

Set `XDG_CONFIG_HOME`, `XDG_STATE_HOME`, or `XDG_DATA_HOME` to move them. Extensions that an earlier version kept under `%USERPROFILE%\.config\hunk\extensions\` still load from there. The plain-text pager falls back to `more`, and `hunk completion` supports bash and zsh only.

Git Bash, PowerShell, and other shells quote commands differently, so adapt multi-line shell examples to your environment.

## Light and dark backgrounds

The default `terminal` theme reads your terminal's palette and falls back to a standard xterm-style palette when the terminal doesn't answer. `--theme auto` queries the terminal background and falls back to `github-dark-default`. Choose `github-light-default` or another explicit theme when terminal reporting, transparency, or remote layers make detection unreliable.

For a specific failure, continue with [Troubleshooting](/docs/help/troubleshooting/).

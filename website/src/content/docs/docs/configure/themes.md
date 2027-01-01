---
title: Themes
description: Choose a built-in Shiki-backed theme, detect terminal background, or define precise color overrides.
---

By default Hunk uses `github-dark-default`. Set `theme = "terminal"` to follow your terminal's own colors: at startup Hunk reads the terminal's foreground, background, and 16-color ANSI palette, and draws diffs, chrome, and syntax highlighting from them. Hunk keeps following the terminal while it runs: when the terminal reports a color-scheme change (mode 2031, sent by Ghostty, kitty, herdr, and others) or Hunk receives `SIGWINCH` (what tmux-aware theme tools send after rewriting a pane's colors), it probes the palette again and repaints, usually within a tenth of a second and for terminals that take up to a second and a half to answer, including when Hunk reads a piped patch. Terminals that do not answer palette queries get a standard xterm-style palette for their light or dark background.

Press `t` in Hunk or choose **View → Themes…** to preview and select a different theme. Persist it in TOML:

```toml
theme = "github-dark-default"
```

Use `theme = "auto"` to query the terminal background at startup. Hunk chooses `github-light-default` for light terminals, `github-dark-default` for dark terminals, and falls back to dark if the terminal does not answer.

## Create a custom theme

```toml
theme = "custom"

[custom_theme]
base = "catppuccin-mocha"
label = "My Theme"
accent = "#7fd1ff"
panel = "#10161d"
noteBorder = "#c49bff"

[custom_theme.syntax_scopes]
"comment" = "#6e85a7"
"punctuation.definition.comment" = "#6e85a7"
"keyword.operator" = "#7fd1ff"
```

A custom theme inherits from a built-in base, then overlays semantic Hunk colors and exact Shiki/TextMate scopes. Colors must be six-digit hex values.

Quote scope selectors containing dots. Later equal-specificity declarations win, but a more-specific base selector can beat a broad override, so add grammar-specific selectors when needed.

The old `[custom_theme.syntax]` role table is deprecated and temporarily translated. Prefer `syntax_scopes` for new themes.

## Replaced lines in split view

By default a replaced line is red on the left and green on the right, like any other removal and addition. Set `modifiedBg` and `modifiedContentBg` to give both sides one color, so that edits stand apart from lines that were only added or removed:

```toml
[themes.my-theme]
base = "github-dark-default"
modifiedBg = "#25323e"
modifiedContentBg = "#385570"
```

`modifiedBg` colors the whole line and its line number, and `modifiedContentBg` colors the changed text within it. Either works alone, and a theme that omits them keeps the added and removed colors.

Lines count as replaced when split view shows an old and a new line side by side. Extra lines in the same change keep their added or removed color, as do both lines when either one was moved. Unified view and the browser review do not use these colors.

## Name several themes

`[custom_theme]` is the single theme named `custom`. To keep more than one of your own themes around, declare `[themes.<id>]` tables instead and select one by id:

```toml
theme = "midnight-ink"

[themes.midnight-ink]
base = "catppuccin-mocha"
label = "Midnight Ink"
accent = "#7fd1ff"

[themes.paper-trail]
base = "github-light-default"
label = "Paper Trail"
```

Every `[themes.<id>]` table accepts exactly the keys `[custom_theme]` accepts, and each theme appears in the theme picker. Ids are lowercase words separated by `-` or `_`; ids already taken by a built-in theme, by `auto`, or by `[custom_theme]` are skipped with a startup notice. A repository config can refine a user theme with the same id field by field.

## Override some terminal colors

Set `base = "terminal"` to replace a few colors and let the rest keep following the terminal. This helps when the terminal's red and green make weak diff backgrounds:

```toml
theme = "my-terminal"

[themes.my-terminal]
base = "terminal"
addedBg = "#cfeccf"
addedContentBg = "#a9dca9"
removedBg = "#f8d0d0"
removedContentBg = "#f0aaaa"
```

Colors you set are fixed: they stay the same when the terminal switches between light and dark, so choose values that suit the backgrounds you use. The text on them still follows the terminal.

See the [config reference](/docs/reference/config/#named-themes) for the full rules.

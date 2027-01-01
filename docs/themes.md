# Themes

Hunk uses `github-dark-default` by default. You can instead follow your terminal's
own colors, choose another built-in theme, select one from your terminal background, or create a
custom theme in `~/.config/hunk/config.toml` or `.hunk/config.toml`.

```toml
theme = "github-dark-default"
```

You can also change themes while reviewing: press `t` or choose
`View -> Themes…`. The selector lists the `terminal` theme first, then dark
themes, then light themes. Press `Left` to jump to the dark themes and `Right`
to jump to the light ones.

## Terminal theme

Set `theme = "terminal"` to follow your terminal's colors. At startup Hunk asks the terminal for its
foreground, background, and 16-color ANSI palette, then draws diffs, chrome,
and syntax highlighting from those colors: green for additions and strings, red
for removals, blue for functions and accents, magenta for keywords, and so on.
Hunk therefore matches whatever color scheme your terminal already uses.

Hunk keeps following the terminal while it runs. When the terminal reports a
color-scheme change (mode 2031, sent by Ghostty, kitty, herdr, and others) or
Hunk receives `SIGWINCH` (what tmux-aware theme tools send after rewriting a
pane's colors), Hunk probes the palette again and repaints if it changed. The
probe ends as soon as the terminal has answered, so a responsive terminal
repaints about a tenth of a second after it switches, and slower terminals,
including ones answering over SSH, are picked up as long as they reply within a
second and a half. This works the same when Hunk reads a piped patch
(`git diff | hunk patch -`, `hunk pager`). If the terminal announces a switch
again while a probe is still answering, Hunk discards that probe and asks again,
so rapid switches settle on the final palette.

Terminals that do not answer palette queries get a standard xterm-style palette
for their light or dark background.

### Override some terminal colors

Set `base = "terminal"` in a [custom theme](#custom-themes) to replace a few
colors and let the rest keep following the terminal. This helps when the
terminal's red and green make weak diff backgrounds:

```toml
theme = "my-terminal"

[themes.my-terminal]
base = "terminal"
addedBg = "#cfeccf"
addedContentBg = "#a9dca9"
removedBg = "#f8d0d0"
removedContentBg = "#f0aaaa"
```

Colors you set are fixed: they stay the same when the terminal switches between
light and dark, so choose values that suit the backgrounds you use. The text on
them still follows the terminal.

## Automatic theme selection

`theme = "auto"` and `--theme auto` query the terminal background at startup.
Hunk chooses `github-light-default` for light backgrounds and
`github-dark-default` for dark backgrounds, falling back to
`github-dark-default` when the terminal does not answer.

Older theme ids such as `graphite` and `paper` remain accepted as compatibility
aliases.

## Custom themes

Custom themes inherit from a built-in theme and only need to override the
colors you care about:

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
"entity.name.function" = "#8ed4ff"
```

Define as many themes as you like by giving each one its own
`[themes.<id>]` table, using the same keys. The table id is the name you select
with `theme = "<id>"` or `--theme <id>`:

```toml
theme = "ocean"

[themes.ocean]
base = "nord"
label = "Ocean"
accent = "#7fd1ff"

[themes.ocean.syntax_scopes]
"keyword.operator" = "#7fd1ff"

[themes.paper-review]
base = "github-light-default"
accent = "#0969da"
```

Theme ids must be lowercase words separated by `-` or `_`, and cannot reuse a
built-in theme id. Hunk skips invalid ids with a startup notice instead of
failing the session. `[custom_theme]` is the theme with id `custom`, so it
takes precedence over a `[themes.custom]` table.

Custom themes appear in the selector after the built-in themes of the same
light or dark appearance as their base, in the order you declare them. A repo
`.hunk/config.toml` overrides a user config table by table for the same id.

## Replaced lines in split view

By default a replaced line is red on the left and green on the right, like any other removal and
addition. Set `modifiedBg` and `modifiedContentBg` to give both sides one color, so that edits stand
apart from lines that were only added or removed:

```toml
[themes.my-theme]
base = "github-dark-default"
modifiedBg = "#25323e"
modifiedContentBg = "#385570"
```

`modifiedBg` colors the whole line and its line number, and `modifiedContentBg` colors the changed
text within it. Either works alone, and a theme that omits them keeps the added and removed colors.

Lines count as replaced when split view shows an old and a new line side by side. Extra lines in the
same change keep their added or removed color, as do both lines when either one was moved. Unified
view and the browser review do not use these colors.

## Syntax scopes

`syntax_scopes` uses [Shiki/TextMate scope selectors](https://shiki.style/guide/themes#token-colors)
directly, so matching and precedence follow Shiki's theme rules without a
Hunk-specific translation layer. Quote selectors containing dots. Declaration
order is preserved: later rules win when matching selectors have equal
specificity, while a more-specific base-theme selector beats a broader override.
Add the grammar-specific selector when that happens. All custom theme colors
must use `#rrggbb` hex values.

## Migrating the legacy syntax table

The former `[custom_theme.syntax]` role table is deprecated but temporarily
translated into approximate scopes for compatibility. Both tables can coexist
while migrating, and an exact `syntax_scopes` entry overrides a translated entry
with the same selector.

Because semantic roles have no one-to-one TextMate mapping, migrate when
practical. For example, replace `comment = "#ffffff"` with both
`"comment" = "#ffffff"` and `"punctuation.definition.comment" = "#ffffff"`
under `[custom_theme.syntax_scopes]`, adding language-specific selectors when a
grammar uses more specific scopes. The compatibility table will be removed in
the next major release.

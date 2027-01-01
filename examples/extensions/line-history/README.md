# Line history extension

Shows who last touched the code a change replaces, and why. A pane under the review follows the
current line and prints the commit behind it: hash, author, age, subject, and message. A summary
says how many commits and authors the selected hunk overwrites.

Run it from this checkout against any Git review:

```bash
bun run packages/hunk/src/main.tsx -- diff --mode split --extension ./examples/extensions/line-history
```

| Key | Command               | Does                                                     |
| --- | --------------------- | -------------------------------------------------------- |
| `B` | `line-history.toggle` | Open or close the pane                                   |
| `<` | `line-history.older`  | Show the current line, then step to each earlier version |
| `>` | `line-history.newer`  | Step back toward the version under review                |

**older** and **newer** in the pane are clickable too, and every command is in the Extensions menu.

## What each line shows

- **Removed and unchanged lines** show the commit that last changed them on the old side.
- **Added lines** show the removed line they most resemble. When nothing resembles them, the pane
  says "New line, beside removed old line N", or that the line is new.
- **Split layout** follows the cursor. Hunk does not report the current line to panes in unified
  layout, so there the pane lists the commits behind the selected hunk. Press `<` to look up a line.

## Which revision is blamed

The extension API does not say which revision a review compares against. The extension guesses from
the review's title and metadata, then accepts a guess only when that revision's file has the blob id
recorded in the patch. If nothing matches, the pane says so instead of showing another version's
authors. The same check lets it work on `hunk patch` input when your clone has the matching base.

Staged content under an unstaged change is blamed on top of `HEAD`, with staged lines marked as not
committed. In a shallow clone, lines that reach the cut-off say that they may be older.

## Limits

- Git only. Jujutsu and Sapling reviews work only where Git can read the same repository.
- Each file is read once, in the background, until the review reloads. Git gets 20 seconds and
  32 MB of output per command.
- Partial clones are read without downloading missing objects, so their history may be unavailable.
- Pairing an added line with a removed one is a text comparison, not a parse.

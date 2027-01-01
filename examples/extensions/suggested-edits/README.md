# Suggested edits extension

Turns `suggestion` blocks in review notes into edits you can apply with one key. An agent or a person writes the replacement in a note; you preview it against the lines it replaces and write it to the working tree.

Run it directly from this checkout:

```bash
bun run packages/hunk/src/main.tsx -- diff --extension ./examples/extensions/suggested-edits
```

An agent leaves a suggestion through the ordinary session command:

````bash
hunk session comment add --repo . --file src/cart.ts --new-line 9 --author reviewer \
  --summary 'Leftover debug output.
```suggestion
```'
````

| Key  | Command                    | What it does                                      |
| ---- | -------------------------- | ------------------------------------------------- |
| `f7` | `suggested-edits.next`     | Preview the next suggestion and jump to its lines |
| `f6` | `suggested-edits.previous` | Preview the previous one                          |
| `A`  | `suggested-edits.apply`    | Apply the suggestion at the current line or hunk  |
| `f8` | `suggested-edits.toggle`   | Open or close the list                            |

All four are also in the **Extensions** menu, and a row in the pane is clickable. Hunk asks before every write.

## Writing a suggestion

- ` ```suggestion ` replaces the lines the note covers. A note made on a line selection covers all of them.
- ` ```suggestion:-1+2 ` also replaces 1 line above and 2 below, as on GitLab. Session comments attach to a single line, so an agent needs this form to replace several.
- An empty block deletes the lines.
- The block may be in the note's summary or its rationale, and one note may hold several.

New lines take the line ending of the text they replace, and a file without a final newline stays that way.

## When it refuses

A suggestion is only applied to the text its author saw. It is refused when the file changed since the note was written, when the file on disk no longer matches the review, when the note is orphaned or sits on deleted lines, and when it reaches past the lines the diff shows. Refused suggestions stay in the list, marked `!`, with the reason.

Applying one suggestion changes the file under the others. Those are moved by the known number of lines and stay usable while the file still holds exactly what was written. A suggestion that overlapped the applied one is refused.

Writes need an unstaged working-tree review (`hunk diff`). In other reviews the suggestions can be read but not applied.

## How it is put together

- `suggestions.ts` parses blocks and splices text.
- `tracker.ts` decides which suggestions are still safe to apply.
- `index.tsx` registers the commands, the pane, and the line marks.

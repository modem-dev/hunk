# Ripple extension

Shows what else uses the code a review changes. Ripple reads the diff for definitions that were removed, moved to another file, reshaped, or edited, then lists the places in the repository that still name them and that the diff does not touch. A removed or renamed function with callers left behind is ranked first.

Run it directly from this checkout, in any Git working tree:

```bash
bun run packages/hunk/src/main.tsx -- diff --extension ./examples/extensions/ripple
```

When code still uses a removed name, the status line says so as soon as the review loads. Press `U` (**Extensions → Leftover uses**) to open the pane.

| Key              | Action                                                                       |
| ---------------- | ---------------------------------------------------------------------------- |
| `↑`/`↓`, `j`/`k` | Move between uses. Terminals 100 columns or wider show the surrounding lines |
| `Tab`            | Switch between the whole review and the selected hunk                        |
| `Enter`          | Jump to the changed definition                                               |
| `y`              | Copy the use as `path:line`                                                  |
| `Esc`            | Give the keys back to the review and leave the pane open                     |
| `U`              | Close the pane, or take the keys again after `Esc`                           |

Clicking a use, a heading, or the title row does the same as moving to it, `Enter`, and `Tab`. Other keys, such as `[` and `]`, still work while the pane has the keyboard.

The whole-review list covers removed, moved, and reshaped definitions. Editing a function's body rarely breaks a caller, so those appear only for the selected hunk.

## Which reviews it can search

Ripple searches the files on disk, so it first checks that every reviewed file it understands matches them. `hunk diff`, `hunk show HEAD` in a clean checkout, and an applied patch pass. An older commit, or a file edited after the review loaded, does not, and the pane says so instead of listing misleading uses. Press `r` to reload a stale review. The search uses `git grep`, so it needs a Git working tree. Untracked files are included; ignored files and submodules are not.

## What it gets wrong

Ripple matches names line by line. It is not a parser or a type checker, and an empty list is not proof that nothing broke.

- It understands TypeScript, JavaScript, Python, Go, and Rust definitions. Other languages are skipped.
- A different thing with the same name can be listed. Files that define the name themselves are left out, and a heading says when another file defines the same name, but a method called through an object cannot be told apart.
- Text inside a multi-line string or comment can pass for a definition.
- One-word lowercase names such as `load`, names under four letters, and a short list of names such as `Config` are not followed outside their own file. They match too much unrelated code.
- Uses built at run time, such as `object["load" + kind]`, are missed. So is a quoted name, and a definition whose name is not on its first line.
- A name with more than 60 uses is counted but not listed. One search covers up to 200 symbols, 5 seconds, and 8 MiB of matches. The title row says when a limit cut it short.
- New definitions are not searched, because nothing can depend on them yet.

`symbols.ts` finds definitions, `references.ts` searches and filters, and `index.tsx` holds the pane and keys.

---
title: Working trees and commits
description: Review repository changes, staged work, refs, and path-limited changesets.
---

Use `diff` for working-copy or comparison input and `show` for one committed change. For a concise overview of Git-specific workflows, see [Hunk for Git](/git/).

## Review the working tree

```bash
hunk diff
```

For Git and Sapling working-copy reviews, Hunk includes untracked or unknown files by default. Exclude them explicitly:

```bash
hunk diff --exclude-untracked
```

Review only staged Git changes with either spelling:

```bash
hunk diff --staged
hunk diff --cached
```

## Compare against a target

```bash
hunk diff main                    # working tree against main
hunk diff main...feature -- src/core
hunk diff v1.2.0 v1.3.0           # two revisions
```

Arguments after `--` are pathspecs. Before `--`, the target is interpreted by the detected VCS. In Jujutsu, a single target means something different; see [Jujutsu and Sapling](/docs/workflows/jujutsu-and-sapling/).

## Review a commit

```bash
hunk show
hunk show HEAD~2 -- README.md src/ui
```

`show` defaults to the latest commit in Git and Sapling, and to the working-copy change `@` in Jujutsu. The loaded files still form one review stream, so path filtering changes the input rather than changing navigation behavior.

In Git and Jujutsu, the commit's full message sits above the diff with its original line breaks. Long messages scroll inside that header, and you can drag its divider to make it taller. Subject-only commits keep the compact two-row header. In interactive `hunk log`, press `m` to expand or collapse the selected commit's message inline.

## Review a stash

Git repositories can open a stash directly:

```bash
hunk stash show
hunk stash show stash@{2}
```

Staging areas and stashes are Git-only. Hunk reports a focused error if these operations are requested under a VCS that does not support them.

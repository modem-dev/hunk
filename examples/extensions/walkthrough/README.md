# Walkthrough extension

Adds `hunk walk`, which opens files that have not changed as one review, so people and agents can read and annotate existing code with Hunk's normal navigation and notes.

Run it directly from this checkout:

```bash
bun run packages/hunk/src/main.tsx --extension ./examples/extensions/walkthrough walk packages/hunk/src/core/review/store.ts packages/hunk/src/core/review/reducer.ts:1-60
```

- `path` shows the whole file. `path:40-90` shows those lines, and `path:40-` runs to the end.
- A directory shows every Git-tracked file below it. A walk holds at most 100 files.
- Files appear in the order given. A file named twice appears once, with both ranges.
- Review options go after `--`, such as `hunk walk src/app.ts -- --wrap`.

Binary, empty, non-UTF-8, and oversized files (over 1 MB or 20,000 lines) are refused when named and skipped with a message inside a directory. Paths outside the repository and paths through symbolic links are always refused.

## Tours

`hunk walk --tour tour.json` opens an ordered walk with notes beside the code. Paths start at the repository root:

```json
{
  "title": "How a review becomes shared state",
  "author": "claude",
  "stops": [
    {
      "file": "packages/hunk/src/core/review/store.ts",
      "lines": "15-52",
      "note": "Start here: one store holds every review.",
      "detail": "Optional longer explanation."
    },
    { "file": "packages/hunk/src/core/review/reducer.ts" }
  ]
}
```

## Annotating a live walk

Agents use the ordinary session commands. Address the session by id, because a patch review has no repository for `--repo` to match:

```bash
hunk session list
hunk session comment add <id> --file packages/hunk/src/core/review/store.ts --new-line 46 --summary "Subscribers hear about a change here."
hunk session navigate <id> --file packages/hunk/src/core/review/store.ts --new-line 46
```

## How it works

The command writes a temporary patch whose hunks contain only context lines, plus an `--agent-context` sidecar for a tour's notes, then delegates to built-in `hunk patch`. It removes both when the session ends. The review is a snapshot from launch: refreshing does not pick up later edits, and hidden lines around a range cannot be expanded.

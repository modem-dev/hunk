---
"hunkdiff": minor
---

Come back after a terminal restart: in a terminal that supports the Program Resume Protocol (OSC 7577), such as Rex, Hunk reports `hunk resume <session-id>` for each terminal review it can reopen, so the terminal can start the review again in the same pane with the same session id, view options, selected hunk, and notes.

`resume` is now a built-in command name, so an extension can no longer register a CLI command called `resume`. Hunk also removes `OSC7577_TOKEN` from its environment at startup, so the processes it starts no longer inherit it.

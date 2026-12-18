---
"hunkdiff": minor
---

Read full commit messages in the terminal. `hunk show` and commits opened from `hunk log` now show the message body above the diff with its original line breaks, and long messages scroll inside that header. In `hunk log`, press `m` (or use **Commit → Show full message**) to expand or collapse the selected commit's message inline. Subject-only commits look the same as before. Extensions can attach the same `body` to commit review descriptors (extension API 34).

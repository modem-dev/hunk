---
"hunkdiff": patch
---

`hunk status` no longer fails after `git rm --cached` when the file is still on disk. The file is listed once, as deleted (staged) and untracked (unstaged).

---
"hunkdiff": patch
---

Reviews with thousands of files now register with the session daemon, so `hunk session` commands work on them. `hunk session list` shows any open window the daemon still has to refuse, with the reason, and `hunk session review --include-patch` says when the patches are too large to export instead of failing with `capacity-exceeded`.

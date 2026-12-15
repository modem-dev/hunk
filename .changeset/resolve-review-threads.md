---
"hunkdiff": minor
---

Resolve and reopen review threads without deleting them: press `C` (`hunk.review.toggleActiveThreadResolved`) in the TUI, use a thread's Resolve and Reopen buttons in the browser, or run `hunk session comment resolve`/`reopen`. Resolved threads collapse to their first note, the shared **Resolved thread replies** toggle shows them in full, a new reply reopens a thread, and `hunk session comment list --status open|resolved` filters by thread state.

`C` is now a built-in key, so an extension command that binds `C` has that chord refused at load; its other chords and menu entry keep working.

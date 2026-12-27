---
"hunkdiff": patch
---

Pressing Ctrl+C while a selection is held now runs the same copy as `y` and clears the selection instead of quitting, so VTE terminals such as GNOME Terminal and Ptyxis, which send Ctrl+Shift+C as Ctrl+C, no longer end the review when text is selected.

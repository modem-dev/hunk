---
"hunkdiff": minor
---

The file filter now takes several words that must all match, in any order, plus `"quoted phrases"`, globs such as `*.tsx` or `{docs,web}/**`, and `!word` / `!*.lock` exclusions. The terminal and browser reviews share the same syntax.

Filter words now match independently, in any order: a file must match every word, where before the whole query had to appear as one phrase. Quote a phrase to match it as before.

---
"@omega/cli": patch
---

Fixed: `omega -p` and `omega chat` without a terminal write the notice of a newer version to standard error. It stood on standard output, in front of the answer, so a script that keeps the answer got the notice with it. With `--json` there was none, and there is none now.

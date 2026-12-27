---
"@omega/cli": patch
---

Fixed: `omega auth status` shows the same of every stored key, whichever way it was saved: at most its last four characters, and none of one shorter than 20.

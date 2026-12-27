---
"@omega/cli": patch
---

Fixed: `omega update` says when it ignores an invalid release channel, and which channel it uses instead. A script gets that line on stderr; its stdout stays as it was.

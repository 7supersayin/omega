---
"@omega/core": patch
"@omega/cli": patch
---

Fixed: in a line that also holds git commands, the question before it runs now takes into account every file the line writes, so a file that asks alone asks there too.

---
"@omega/core": patch
"@omega/cli": patch
---

Fixed: a very long command line in which one program starts the next again and again, such as `xargs` behind `xargs` or `find -exec` inside `find -exec`, is read in a few seconds. Omega does not read such a line to its end: it asks before it runs it and says so, and where nobody can be asked it does not run.

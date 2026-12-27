---
"@omega/core": patch
"@omega/cli": patch
---

Fixed: a command starts and ends sooner in a project with many files. Omega looks at every protected file before and after each command, and this look takes less time now. What it notices is the same.

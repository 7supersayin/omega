---
"@omega/cli": patch
---

Fixed: the installed `omega` takes less room on the disk. The TypeScript compiler in it, which reads orchestration scripts and TypeScript projects, no longer holds its comments and long local names.

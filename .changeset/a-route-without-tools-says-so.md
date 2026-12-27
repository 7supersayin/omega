---
"@omega/cli": patch
---

Fixed: `omega society run` on the `fixed` and `tree` routes, whose members have no tools, sends the text of a file that the goal names along with the goal, and says so on stderr. A goal that needs a folder, a longer file or a protected one is no longer reported as done there: the run names `--route elastic` and exits 1.

---
"@omega/cli": patch
---

Fixed: the receipt of `/merge-task` no longer calls a merge applied when the reply wrote only a file outside your folder. It says `no_changes`, and the task keeps its own copy of the work, so you can merge it again.

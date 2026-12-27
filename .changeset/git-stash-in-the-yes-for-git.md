---
"@omega/cli": patch
---

Changed: the yes for git commands in a chat now covers `git stash` too, which loses nothing. Taking the changes back in (`pop`, `apply`) and deleting them (`drop`) still ask each time.

---
"@omega/cli": patch
---

Changed: the yes for git commands in a chat covers `git stash` too, which loses nothing. Taking the changes back in (`pop`, `apply`) and deleting them (`drop`) ask each time. `git stash` asks each time too when a changed file is one that needs a yes of its own, such as `package.json`.

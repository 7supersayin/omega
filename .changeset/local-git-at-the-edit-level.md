---
"@omega/cli": patch
---

Changed: at "edits without asking", Omega can run `git add`, `git commit`, a new branch and a new tag without a question, in the open folder, when you trust it and the system keeps commands inside it, also if you chose that level before. Other git commands keep the questions they had. In a line such as `npm test && git add -A`, `npm test` needs no yes of its own there, as when it stands alone. To be asked again, choose "asks first" with Shift+Tab or `/permissions`.

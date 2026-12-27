---
"@omega/cli": patch
---

Changed: at "edits without asking", in a folder that you trust and where the system keeps commands inside it, Omega runs `git add`, `git commit`, a new branch and a new tag without a question, also if you chose that level before. It asks when the project has checks of its own that would not run (hooks), when a file that can hold secrets would go in, when something is signed with your key or committed under another name, address or date, and for everything that can lose or replace work, brings another version of your files, or talks to another computer. In a line such as `npm test && git add -A`, `npm test` needs no yes of its own there, as when it stands alone. To be asked again, choose "asks first" with Shift+Tab or `/permissions`.

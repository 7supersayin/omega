---
"@omega/cli": patch
---

Fixed: on a Node.js that is too old, Omega ended with "No such built-in module: node:sqlite" when an editor or a script had started its file omega.mjs instead of the command omega. It now says which version it needs and how to get it, as the command does.

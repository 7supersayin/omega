---
"@omega/core": patch
"@omega/cli": patch
---

Fixed: on Linux, Omega looked up all protected files and folders again and again before a command started, up to eight times for one command, and the chat took no key meanwhile. It looks them up once now, when the command starts.

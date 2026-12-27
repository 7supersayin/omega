---
"@omega/core": patch
"@omega/cli": patch
---

Fixed: in the chat, `omega run`, and SDK runs, answers and agents no longer fail when the model thinks for longer than a minute before it sends anything (`omega society run` keeps its 60-second member limit). Omega waits longer now for the first sign of an answer, and you can stop it at any time.

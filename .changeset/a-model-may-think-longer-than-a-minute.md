---
"@omega/core": patch
"@omega/cli": patch
---

Fixed: in the chat, agents and answers no longer fail when the model thinks for longer than a minute before it sends anything. Omega waits longer now for the first sign of an answer, and you can stop it at any time.

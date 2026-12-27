---
"@omega/core": patch
"@omega/cli": patch
---

Fixed: when a command that Omega runs had printed very much, the chat took no key at its end for up to a second. The output is now looked through and saved in small steps, and you can go on typing.

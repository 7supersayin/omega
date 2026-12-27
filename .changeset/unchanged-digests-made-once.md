---
"@omega/cli": patch
"@omega/core": patch
---

Fixed: digests of the same functions and of an unchanged key are made once in a chat, and the names of environment variables are looked at once, not again for every message. Each message still checks that the key is there and has not changed.

---
"@omega/cli": patch
---

Fixed: after many searches in one chat, a search through the project took longer and longer, because it also read the chats and outputs that Omega stores there. Searches with `grep`, `rg`, `git grep --no-index`, and `find` in front of one of them, now pass over these places, also after a yes on a card. A line that names such a place reads it, and your own files in `.omega` are found as before.

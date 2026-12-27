---
"@omega/cli": patch
---

Fixed: when `omega update` is the first command you run, it makes `~/.omega` for you alone, as the other commands do. Before, the chats after that opened more slowly.

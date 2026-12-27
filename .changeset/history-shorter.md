---
"@omega/cli": patch
---

Fixed: chats of this version no longer lose lines of the input history when the file gets long and Omega shortens it while another chat writes. One limit: while a chat of an older version is still open, lines of a new chat can be lost when the history is full. That ends when the older chat is closed.

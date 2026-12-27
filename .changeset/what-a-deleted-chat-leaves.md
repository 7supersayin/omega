---
"@omega/cli": patch
---

Fixed: what Omega knows of a chat goes when the chat is deleted, whichever window deletes it. A window that had the chat open and has gone on to another one forgets it before its next message. `omega memory erase --sessions` also erases what memory kept of these chats, as `/delete confirm` does, and counts it in a line of its own. A fact you had saved stays.

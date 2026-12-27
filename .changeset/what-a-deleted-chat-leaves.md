---
"@omega/cli": patch
---

Fixed: what Omega knows of a chat goes when the chat is deleted, whichever window deletes it. A window that had the chat open and has gone on to another one forgets it before its next message. A fact you had saved stays. `omega memory erase --sessions` also takes what Omega had noted of these chats, as `/delete confirm` does, and counts it in a line of its own. A summary that it made from the notes of several chats goes when one of them is erased; the other chats and their own notes stay. The notes of a chat that you gave a name of your own, such as `--session main`, stay as well; `/delete confirm` in that chat takes them.

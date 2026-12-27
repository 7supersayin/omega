---
"@omega/cli": patch
---

Fixed: "search this chat" in the `/` list searches. With the message box at the bottom it opens the search, and `/find discount` opens it with the word; before, it printed the last twelve messages, and the word you typed next went to the model. Where your terminal scrolls the chat, `/find` alone opens the whole chat with the search, and `/find discount` lists the messages that hold it, as before.

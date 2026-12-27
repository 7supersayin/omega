---
"@omega/cli": patch
---

Fixed: the line about a command beside the chat that ended by itself gives the program's own last words, and it stands in the chat to which the command belongs, also when another chat of the window was open at that moment. When the chat is opened again, these lines stand where they were said. A command is named by what it does, not by an `exit` at its end.

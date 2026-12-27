---
"@omega/cli": patch
---

Fixed: a server that you start yourself, as with `! npm run dev`, no longer holds up the chat. Press Down, choose the command, and then "Go on talking while it runs": what it printed so far stands in the chat, messages that waited go out, and Esc does not end it. The list under Down shows its address. It ends with "Stop it" there, or when you leave the chat. What it prints stays with the chat that you started it in.

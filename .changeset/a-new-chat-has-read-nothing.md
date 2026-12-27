---
"@omega/cli": patch
---

Fixed: a chat that you begin with `/new` or `/clear context` starts without what the chat before it had read. Before, once Omega had read a web page or run a command, it asked in every later chat of the same window before it saved a rule out of a longer message, or a fact with a name that you did not type there. A chat that takes a summary along, as `/fresh-start` makes one, still asks, and so does an earlier chat that you open again in that window.

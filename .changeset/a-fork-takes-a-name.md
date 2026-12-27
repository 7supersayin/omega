---
"@omega/cli": patch
---

Changed: `/fork` takes a name as you would write it, such as `/fork second try`, and says in plain words what it did. A name of two words was refused before. `/fork <name> <turn>` and `/fork <turn>` work as before; put a name that ends in a number in quotation marks. What a chat says about a second window with the same chat needs no id any more: choose this chat in `/resume` to bring in what was written there, or `/fork` to go on alone.

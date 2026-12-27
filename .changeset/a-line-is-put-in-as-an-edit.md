---
"@omega/cli": patch
---

Fixed: when a Claude model puts new lines at a place in a file, Omega now does it as an ordinary change. Before, that call was refused, and the model then wrote the whole file again or took a command for it. The question shows only the new lines, and `/undo` takes them back. It counts only for a file that Omega has read in this chat and that nobody has changed since; otherwise the model hears what to do instead.

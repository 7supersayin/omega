---
"@omega/cli": patch
---

Fixed: the undo point before the first edit of a message takes less time in a very large project. It holds the same files, and now also those in a folder whose name begins with two dots.

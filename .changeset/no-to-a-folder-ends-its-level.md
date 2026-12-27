---
"@omega/cli": patch
---

Fixed: when you answer "Not now" to a folder, the permission level that the folder's own settings or profile had set ends at once, in this chat and in every other open chat of the folder. That holds for `/trust` and for `omega permissions trust-directory reduced`. One line says which level holds now. A level that you set yourself stays, and `/trust` says so; a task that you gave full access keeps it until it is over.

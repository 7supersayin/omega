---
"@omega/cli": patch
---

Fixed: the line chat prints the names of files and branches on one line, with control characters, line breaks and marks that turn the reading direction written out as `\u001b`, `\u000a` or `\u202e`. This holds for the file check after a turn, `/undo`, `/redo`, `/rewind`, `/diff`, `/ls`, `/add`, `/map`, `/task`, the notices for `@file` and attachments, and the branch in the status line. `--json` has the names as before.

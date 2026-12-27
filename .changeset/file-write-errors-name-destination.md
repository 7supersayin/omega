---
"@omega/core": patch
---

Fixed: a file that cannot be written is named in the error, for example `EACCES: permission denied, open '/work/README.md'`. The error named a hidden temporary file before.

Upgrade: nothing to change. The error keeps its class and its `code`; only its `message`, `path` and `dest` name the file that was asked for.

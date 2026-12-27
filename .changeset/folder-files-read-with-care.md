---
"@omega/core": patch
"@omega/cli": patch
---

Fixed: `omega chat` starts, and `omega permissions trust-directory status` answers, also when a file that a folder brings in `.omega` is a named pipe, a device or a file without an end. It counts as a file that cannot be read. Ordinary files are read as before; one of more than 64 MB is not read any more.

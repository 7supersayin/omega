---
"@omega/core": patch
"@omega/cli": patch
---

Fixed: a command in the Linux sandbox starts sooner on a computer with many host sockets. They are hidden by one program in place of two for each, and each one is still looked at and tried before the command runs.

---
"@omega/cli": patch
---

Fixed: rules that you kept, folders that you trust, your permission level, plugins, profiles and hooks stay as they were after a power cut. Omega waits until the disk has them. This needs a file system that can wait for the disk; some network folders cannot. On a disk that is busy, the chat can stand still for about half a second, rarely longer, when Omega keeps such a decision.

---
"@omega/cli": patch
---

Fixed: rules that you kept, folders that you trust, your permission level, tool servers, plugins, profiles and hooks stay as they were after a power cut. Omega waits until the disk has them. This needs a file system that can wait for the disk; some network folders cannot.

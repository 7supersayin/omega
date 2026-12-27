---
"@omega/cli": patch
---

Fixed: two saves of a chat that came right after it was opened could change places. The older one was then written last, so a chat that had failed could stand as still running. They keep their order now.

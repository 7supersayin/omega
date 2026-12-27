---
"@omega/cli": patch
---

Fixed: the whole output of a command is no longer saved when the disk has little room left. It could take the last of it, and then the chat could not be saved. The list says ", not kept" then.

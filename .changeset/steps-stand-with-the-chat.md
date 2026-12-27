---
"@omega/core": patch
"@omega/cli": patch
---

Fixed: Omega knows what it did for the earlier messages of a chat also when you open that chat again, in a new window or after an update: which tools ran, on which files or with which command, and how each ended. Before, it could doubt its own work there or do it once more. The saved chat keeps this as short names with keys masked, and nothing of what was written or printed. After `/forget` the names of files and commands are gone from it. After `/undo` the next message tells the model that you took the change back.

Upgrade: nothing to do.

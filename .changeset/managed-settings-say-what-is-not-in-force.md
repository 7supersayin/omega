---
"@omega/cli": patch
---

Added: `omega chat` says which keys of the managed settings are not in force, one line each with the file, on standard error or once in the full screen. Before, a key that Omega does not know, such as `blockedServers`, was dropped without a word. The chat still starts, the other settings apply, and `--json` output is the same. `omega doctor` lists the same keys with the file they are in.

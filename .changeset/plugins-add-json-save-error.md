---
"@omega/cli": patch
---

Fixed: `omega plugins add --json` prints its JSON answer, with `installed: false` and the reason in `errors`, also when the list of plugins is damaged or cannot be saved. Before, it printed plain text there. When Omega may not write to that folder, a line on stderr names the file and says what to do. The exit code stays 1.

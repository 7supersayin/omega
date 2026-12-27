---
"@omega/cli": patch
---

Fixed: when the connection drops in the middle of a long answer, the saved chat of line mode, `-p` and `--json` keeps all of the text that had arrived. Before, it kept the first 4,000 characters.

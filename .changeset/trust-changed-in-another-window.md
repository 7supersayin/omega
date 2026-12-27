---
"@omega/cli": patch
---

Fixed: when you change your answer about a folder in one window, or with `omega permissions trust-directory`, a chat that is open in another window follows within a few seconds and says so in one line. Before, its bottom row went on showing the old answer, and the next message changed it without a word.

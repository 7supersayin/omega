---
"@omega/cli": patch
---

Fixed: when the window changed its width while a permission question was open, a text that had been read already had to be shown again before the yes. What was read now stays read at every size of the window, for exactly that text. A text that has only just come up when the window becomes smaller is shown first, as in a window that was small from the beginning.

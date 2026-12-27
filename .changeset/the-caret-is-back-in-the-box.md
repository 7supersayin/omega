---
"@omega/cli": patch
---

Fixed: after Ctrl+Z and `fg`, and after a question has closed, the cursor stands in the message box at once. It stood at the left edge of the window until the next key.

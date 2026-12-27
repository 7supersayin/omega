---
"@omega/cli": patch
---

Fixed: Enter on a misspelled value such as `/mode full-acess` runs it as typed, so the chat names the modes there are. It used to complete the line to `/mode full-access` and wait. Esc now takes back a value that Enter completed, so it no longer stays in front of the next command: one press closes the list and empties the box, where it took two before. While the chat is working, a second Esc stops the turn.

---
"@omega/cli": patch
---

Fixed: the page that stops a command that runs beside the chat shows its whole line, such as `while true; do date; sleep 5; done`. It named one small command out of it, so you could not see what you were about to stop. Keys in the line are masked.

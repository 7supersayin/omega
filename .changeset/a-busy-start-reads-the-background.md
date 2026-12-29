---
"@omega/cli": patch
---

Fixed: a chat that took long to start on a busy computer no longer forgets the background its terminal reported. Its answer came in time but was read only after the wait for it had ended, so Omega took the terminal for one that does not answer and drew the chat in its default colours, which can be hard to read on a white window.

---
"@omega/cli": patch
---

Fixed: in the terminal chat what a key does is on the screen right behind the key. Before, a key held down, fast typing, and typing while an answer is written waited for the next frame. The same holds for the wheel in the full-screen chat, except over ssh.

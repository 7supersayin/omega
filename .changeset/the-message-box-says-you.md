---
"@omega/cli": minor
---

Changed: the message box begins with your name, so you see at a glance where you write and what Omega said. Its last row says the one thing that is useful now: what Enter does while Omega works, that a pasted text goes out in full, `Esc again clears it`, `Cleared. Up brings it back.` or `Ctrl+C again leaves`. These words no longer stay behind in the chat, and nothing moves when they come.

Messages that wait stand in the box, each with when it goes out. A long paste is one word, `300 pasted lines`; Ctrl+L shows its lines, and Ctrl+L again folds them. A word that you write right behind a pasted text begins a line of its own. There is one cursor, a thin bar.

The rows below the box say `95% of context left` with a bar, `effort high`, how many helpers work and which commands run, by name.

Fixed: a backslash before Enter breaks the line and no longer stays in the message, and a message that ends with one can be sent. Esc takes back the beginning of a command such as `/mo`, so the next command is not typed behind it.

Upgrade: nothing to do. Lines and drafts that an earlier version saved keep their pastes.

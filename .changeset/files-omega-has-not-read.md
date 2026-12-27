---
"@omega/cli": patch
---

Fixed: when you have allowed all edits, or in full access, Omega no longer gives a file a whole new text while the file holds something you saved after its last look. Nothing is written then: Omega reads the file again and makes its change on your text. That happens before a question too, so the card shows the right change from the start. When the file changes once more after that look, Omega writes and says so, and names `/undo` when that brings your version back.

Added: a line says what a whole new text went over in a file that Omega had not read in this chat: "Wrote greet.html anew over the 41 lines that were there; /undo brings them back."

Upgrade: scripts, `--json` and pipes write as before, and so does the `file_write` tool of `@omega/core`.

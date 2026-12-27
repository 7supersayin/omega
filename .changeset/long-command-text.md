---
"@omega/core": minor
"@omega/cli": patch
---

Fixed: the chat keeps taking keys while it checks a command with a very long text, such as a page in quotes, and while it shows the card for one. A command that is too long for the system to start is answered at once: nobody is asked about it, and the answer names the limit and what to do (write the text to a file first). `commandTooLongToStart` in `@omega/core` gives the same answer to your own tools.

---
"@omega/cli": patch
---

Fixed: in a chat with rules for tools, a command with a here-document whose end word has a hyphen no longer ends the message with an error. Omega does not run that one command, says so in a sentence, and goes on.

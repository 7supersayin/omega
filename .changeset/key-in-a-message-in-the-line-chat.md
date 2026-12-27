---
"@omega/cli": patch
---

Fixed: in the chat without the full screen (`--no-tui`) Omega recognizes a key that you type or paste: it is hidden on the input line, and Omega asks before a message with it goes to the model, as in the full screen. Scripts, pipes and `--json` stay as they are.

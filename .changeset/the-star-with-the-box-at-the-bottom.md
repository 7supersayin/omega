---
"@omega/cli": patch
---

Fixed: with the message box at the bottom (`/message-box on` or `--fullscreen`) a chat opens with the star too. The star and the first words are the beginning of the chat now: they scroll away with it, and PageUp brings them back. Before, these words stood fixed above the chat and were gone after your first message. While a list or a question needs the rows, the words stand there without the star.

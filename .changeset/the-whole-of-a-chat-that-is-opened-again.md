---
"@omega/cli": patch
---

Fixed: when a chat is opened again, all of it can be read. The chat said that `/history` has all messages, and `/history` showed the last twelve, each cut to two lines. On the full screen `/history` now opens the reader with the whole chat, every answer in full, and `/history <word>` opens it at the newest place of that word. It stands in the list under Down too. When Ctrl+F does not find a word in what stands on the screen, Enter looks for it in the whole chat. `/history --all <word>` and `--json` print as before.

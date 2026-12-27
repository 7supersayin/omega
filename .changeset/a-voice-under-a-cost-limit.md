---
"@omega/cli": patch
---

Changed: with `--max-budget-usd`, replies are read aloud only by a voice whose price Omega knows, so that the limit holds for spoken replies too. With any other voice the chat says once why it stays silent, and what to do. A voice that costs you nothing speaks once you have named its price as 0. In the full screen you can also choose to hear the replies all the same: Down from the message, then the line about money. The cost of the voice is then not counted, and every sum of the chat says so, at the bottom and in `/cost` too: `$0.41, voice not counted`.

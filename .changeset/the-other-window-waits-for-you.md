---
"@omega/cli": patch
---

Fixed: when a chat is open in two windows and one of them stands at a question, the other one says so above the box: `Waiting for your answer in another window`. When you type `/continue` in both of them, one after the other, the work goes on once, and the window that starts nothing says why. `/history <word>` says `Nothing found for "<word>".` when the word is not in the chat.

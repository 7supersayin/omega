---
"@omega/cli": patch
---

Fixed: two numbers no longer disappear from the rows below the message box. With `gpt-6.2-sol` chosen by hand the row said "9k tokens of context used" instead of how much is left; now it says that too, of the 272,000 tokens that the list price covers, and the chat is folded before a request gets longer than that. And one message to a model without a price, such as one on your computer, took away what the chat had cost: now the row says "at least $0.17".

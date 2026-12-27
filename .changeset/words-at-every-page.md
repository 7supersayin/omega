---
"@omega/cli": patch
---

Fixed: words that you type or paste at a page such as `/help`, `/theme`, `/steps`, `/rewind`, `/manage`, `/auth` or `/effort` go into the message box and close the page. Before, they were lost there, and at `/auth` a typed `d` removed the marked login; the list of `/help` took typed words, but no paste. The mouse wheel at the list of `/memory` is no longer taken for text.

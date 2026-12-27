---
"@omega/cli": patch
---

Fixed: the bot of `omega gateway` did not answer a message that came while it summed up a long chat, and every message after it waited too, for up to ten minutes. It now answers as soon as the summary is done.

---
"@omega/core": patch
"@omega/cli": patch
---

Fixed: a right answer had "A Python script failed" below it when the last command had only searched for something and found nothing. Omega now says that a command failed only when it did. When the exit code can mean both, the row says "ended with exit code 1".

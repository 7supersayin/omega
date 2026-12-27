---
"@omega/core": patch
"@omega/cli": patch
---

Fixed: a model call reads its own request once, not three times, when it checks whether the request may be sent again.

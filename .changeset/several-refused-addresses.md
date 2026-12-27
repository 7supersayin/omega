---
"@omega/core": patch
"@omega/cli": patch
---

Changed: a call of `web_fetch_many` whose addresses all lie on this computer or in its own network ends at once with the reason, like one of `web_fetch`, and nobody is asked about it.

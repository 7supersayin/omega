---
"@omega/cli": patch
---

Fixed: an open chat needs less memory. The text of the program is kept with one byte for each letter; one arrow or dash in a comment had doubled nearly every large part of it.

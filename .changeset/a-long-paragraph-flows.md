---
"@omega/cli": patch
---

Fixed: a very long paragraph no longer holds the screen while it is written. Every new line drew the whole paragraph again, so an answer of thousands of short lines without an empty line between them stood still for seconds, and the letters you typed meanwhile came late.

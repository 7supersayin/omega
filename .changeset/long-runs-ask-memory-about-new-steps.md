---
"@omega/core": patch
"@omega/cli": patch
---

Fixed: a message of thousands of steps slows down less. At each step the memory compared the question with everything stored before; now it looks at new entries only. What it finds is the same.

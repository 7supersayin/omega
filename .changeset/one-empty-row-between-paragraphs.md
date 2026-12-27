---
"@omega/cli": patch
---

Fixed: two empty rows could stand between two paragraphs of an answer, when a paragraph ended with a space and its last words filled the row. There is always one now, while the answer is written, after Esc and at the end.

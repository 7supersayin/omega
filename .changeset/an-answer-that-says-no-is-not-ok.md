---
"@omega/core": patch
"@omega/cli": patch
---

Fixed: a tool of a connected service can say in plain words that nothing happened, such as "Message not sent: the address is invalid." In the list of its earlier steps the model now reads that such a step may have failed, with the first words of the answer.

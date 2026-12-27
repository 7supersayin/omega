---
"@omega/studio-protocol": patch
---

Fixed: when a Studio run request sends `entryId`, the refusal now also says `did you mean entry?`. The code, the status and the answer to every other unknown key stay as they were.

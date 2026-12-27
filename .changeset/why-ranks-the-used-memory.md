---
"@omega/core": minor
"@omega/cli": patch
---

Fixed: On a terminal, when several recalled memory records have the same score, `/why` now puts the one that shares the most words with the answer first. For the first question of a chat, that is the record the answer was made from. Later in the chat, it can be an earlier message of the same chat that repeats that record. Before, such records were in the order of their ids, so `/why` could name an unrelated one as the top cause and propose to roll it back. In code, `attributeRun` takes `rankTiesByAnswer: true` for the same order.

Upgrade: nothing to change. Without the new option, `attributeRun`, `omega attribute` and `/why` in a script give the same scores, order and fingerprint as before.

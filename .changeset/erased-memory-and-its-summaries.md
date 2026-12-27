---
"@omega/memory": minor
"@omega/cli": patch
---

Fixed: when you erase a memory, the summaries and lessons that dreams made of it are erased too. `omega memory delete <id> --erase`, the forget tool of the model and `verifiablyDeleteMemory` do this now, as `/forget` did for remembered facts. The answer says how many went, and the receipt counts them in `summariesErased`. The other memories a summary was made of stay, so a later dream can make a new one without the erased memory. The saved receipts of dreams have none of the erased words either, also where two memories disagreed or said the same, and a rollback of a dream does not bring them back. `/forget` says in one line how many summaries went; `/forget undo` brings back the facts and not the summaries. For apps, the new option `keepSummaryIds` of `verifiablyDeleteMemory` leaves the summaries you name, and the receipt then reads `verified: false`.

Upgrade: an erase with an earlier version may have left words of the memory in summaries that dreams made of it; run `omega memory delete <id> --erase` with the same id again to remove them.

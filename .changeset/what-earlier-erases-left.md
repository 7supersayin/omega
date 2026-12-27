---
"@omega/cli": patch
---

Fixed: `omega memory erase --sessions ... --transcripts` of versions before 1.14.6 erased a chat but left notes from it in the project's memory, so later chats in that folder were given them. The first chat in each folder now takes them out, once, and says in one line how many there were. It takes only notes from before the erase, of chats that 1.12.0 or a later version marked as erased and that are not saved any more. A summary made from several chats goes when one of them was erased. What you asked Omega to remember stays.

Upgrade: nothing to do. The page on upgrading says how to clean up after versions before 1.12.0.

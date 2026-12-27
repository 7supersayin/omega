---
"@omega/cli": patch
---

Fixed: going back to an old chat, and the list of chats, take less time in a folder with many of them. Omega read every saved chat of the folder twice before it showed the one you chose; now it reads that one.

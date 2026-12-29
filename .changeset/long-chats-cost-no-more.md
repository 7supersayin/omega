---
"@omega/cli": patch
---

Fixed: a long chat no longer gets slower with every message. Each save read the whole saved chat, checked every text in it for keys again and wrote it out, about seven times for one message. Omega now keeps the chat as it stands in its file and works only on what is new. The file keeps its form: older chats open, and an older version of Omega opens the chats of this one. When another window, or an older version, wrote the chat meanwhile, it is read again. A long output that is saved with its card in short form now says how much of it is missing; before, it always said "22 chars truncated".

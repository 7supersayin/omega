---
"@omega/cli": patch
---

Fixed: one list for everything that runs beside the chat. `/tasks` said "No background tasks in this session" while a dev server ran; now it names each command, and how the others ended. The end of a build was on the screen for eight seconds and then nowhere: now the chat has a line for it, `npm run build is done, after 1m 33s.` or `failed after 14s` with the last line that it printed, also after the chat is opened again. The goodbye names what stops with the chat. And the Down key no longer says "Nothing runs beside this chat" while Omega works, nor does its list cover the rows about the answer.

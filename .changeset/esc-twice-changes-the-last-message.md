---
"@omega/cli": patch
---

Changed: Esc twice in an empty message box brings your last message back, and what you send from there takes its place: the old message and its answer go out of the chat when you press Enter, not before. Before, the old one stayed in the chat and the changed one was a further message. It is the same chat, so what you allowed in it holds and what runs beside it runs on; files stay as they are. The old message and its answer stay saved with the chat: `/rewind` has a line that brings them back, also after you closed Omega and opened the chat again. An emptied box, or another line that Up fetched, leaves the chat as it was. Behind a command such as `/cost`, Esc twice brings that command back, as before.

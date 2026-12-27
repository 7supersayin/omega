---
"@omega/cli": patch
---

Changed: the level that you choose in the full-screen chat with Shift+Tab or `/mode` stays for your next chats in the same folder. Before, every chat began at "asks first", and who works with "edits without asking" had to set it again each time. The row below the message box shows it from the first moment, the chat says "As last time, it edits files without asking", and the next choice takes its place. It holds only in a folder that you trust. "Rarely asks" is never kept: the next chat asks first again and says so. `--dangerously-allow-all-tools` counts for that chat only, and managed settings come first. Scripts, pipes and background tasks work as before.

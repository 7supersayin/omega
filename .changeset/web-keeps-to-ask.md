---
"@omega/cli": patch
---

Fixed: in a folder where you chose "Yes, but ask me before each change", `omega web` and `omega code-worker` only read files, because neither can ask. One line at the start says so and names the command that lets them do more.

---
"@omega/cli": patch
---

Fixed: In the full screen with the steps open, a long run of steps, such as a team of agents leaves behind, no longer stays in memory as a whole for as long as the chat is open. Omega keeps only the steps near the window drawn. When the steps are closed, a run of more than 24 steps is one line that says how many there were and how many failed. A chat in lines is as before.

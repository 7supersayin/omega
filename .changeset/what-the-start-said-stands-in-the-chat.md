---
"@omega/cli": patch
---

Fixed: with the message box at the bottom, what Omega says while it starts stands in the chat. A limit such as `--cost-budget-usd` that is not in force, a flag that was left out, a chat that was not found and a new version were written before the chat took the screen, and nobody saw them before leaving. That also holds for the notice that usage data is sent: it stands in the chat, and nothing is sent before.

Fixed: after Ctrl+Z and `fg` the star is there again, leaving while an answer is written leaves no mark behind it in the shell, and the wheel scrolls also over ssh out of tmux.

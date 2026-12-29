---
"@omega/cli": patch
---

Fixed: in a terminal that draws slowly, the chat went on scrolling long after the fingers had stopped, and letters and questions came late. A new picture waits now until the terminal has taken the last one, and shows the newest state.

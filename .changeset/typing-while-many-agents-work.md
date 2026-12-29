---
"@omega/cli": patch
---

Fixed: While many agents work at the same time, typed letters and scrolling wait less. The steps of the agents reach the screen together, up to four times a second, once more than five come in a second, and the looks at the running processes around their commands are shared.

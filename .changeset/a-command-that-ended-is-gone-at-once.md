---
"@omega/cli": patch
---

Fixed: when a server or another command beside the chat ended by itself, or somebody ended it from outside, the row below the message box went on naming it for up to ten seconds, and then gave it that time too: a job of 6 seconds "ended after 14s". Now the row says it within a second or two, with the time that it really ran, and a new one stands there as soon as it has started.

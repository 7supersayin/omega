---
"@omega/cli": patch
---

Changed: when Omega stops a message in the full-screen chat because its steps bring nothing new, one row below the answer says so, such as `✗ Not finished: the same step came 34 times, reading 1 file.`, with the files that were changed. Before, the chat showed a pause with a command to type, or a tick and a second line that spoke against it. To go on, write what Omega should do next, or `/continue`.

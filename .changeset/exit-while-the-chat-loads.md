---
"@omega/cli": patch
---

Changed: `/exit` ends the chat at once also in its first seconds. Before, it waited until the rest of the chat was loaded, which could take several seconds; `Ctrl+C` and `Ctrl+D` did not wait. With a message in front of it that waits, everything is as before: the chat takes that message first.

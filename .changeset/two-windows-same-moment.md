---
"@omega/cli": patch
---

Fixed: when two windows of one chat send a message to a local model in the same millisecond, each now sees that something was said in the other one. Before, the chat could then go on with a provider, though nobody had chosen to send it there.

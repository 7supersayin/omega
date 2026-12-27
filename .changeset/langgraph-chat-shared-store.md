---
"@omega/studio": patch
---

Fixed: with `omega serve --run-store-url`, the page of a LangGraph agent's thread offers the chat. It showed the Graph alone unless the address named a run, because the change stream names no threads on a store that several servers can use.

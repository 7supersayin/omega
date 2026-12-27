---
"@omega/core": patch
"@omega/cli": patch
---

Fixed: an MCP server that Omega started itself and that ignores the request to end no longer keeps running after you leave a chat. It has four seconds to save what it holds, then it is ended. You do not wait for it.

Upgrade: nothing to do.

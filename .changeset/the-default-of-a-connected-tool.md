---
"@omega/core": patch
"@omega/cli": patch
---

Fixed: where a connected tool (MCP) names a password, key or token as the default of a field or as an example, Omega leaves it out of what the model reads. For a default the field says that the server has one, and a call may leave the field out. The chat keeps such a tool.

---
"@omega/core": patch
"@omega/cli": patch
---

Fixed: a connected tool (MCP) with a field named like `headers`, `env` or `password` no longer stops every message of the full-screen chat and of a bot of `omega gateway`, nor a managed agent built with `@omega/core`.

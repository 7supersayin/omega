---
"@omega/cli": patch
---

Fixed: when `/mcp reconnect` fails in full-screen chat, the answer now names the server and the reason, such as a command that is not on PATH or a server that did not answer in time. Before, most failures gave only the code `TUI-MCP-006`.

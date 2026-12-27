---
"@omega/agent-server": patch
"@omega/cli": patch
---

Fixed: a second `omega serve` for the same project now names the store that the first one uses and what to do: stop the first one, or pass `--store <file>`. It spoke of an "MCP continuation store at this path", with no path. A lock file that cannot be used for another reason, such as a damaged file, is now named with that reason; it was reported as in use too.

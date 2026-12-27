---
"@omega/cli": patch
---

Fixed: `omega chat -p`, a prompt as an argument and a piped chat print their warnings on stderr: about the config, full access, a waiting update, hooks, MCP servers, memory that was not saved, stored skills, forged tools and old checkouts. They were on stdout before, between the lines that a script reads; with `--json`, only the ones about forged tools. Every other line, every `--json` record and the exit code stay as they were. For the answer alone on stdout there is `omega run`, and `omega chat --help` says so.

Upgrade: if a script looks for such a warning in the stdout of `omega chat`, read stderr too, for example with `2>&1`.

---
"@omega/cli": patch
---

Fixed: `tools.deny` and `tools.ask` of a company's `managed-settings.json` count in `omega web`, `omega code-worker` and `omega run` too. Deny is a no in all three, before anybody is asked. With `omega run --review`, ask puts the question to the person who approves. `omega web` says no, because it cannot ask. `omega code-worker` and `omega run` go on without an answer and say so on standard error.

Upgrade: without such a file there is nothing to do. With one, a step that it denies is refused in these programs, also in a script.

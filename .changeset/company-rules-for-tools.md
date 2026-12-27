---
"@omega/cli": patch
---

Fixed: `tools.deny` and `tools.ask` of a company's `managed-settings.json` count in `omega run` too, and in `omega web` and `omega code-worker` on macOS and Linux. A step that they recognise as denied is refused before anybody is asked. The rules read a command as it is written and stop what they recognise; they are no replacement for a sandbox, nor for not giving Omega the credentials. With `omega run --review`, ask puts the question to the person who approves. `omega web` says no, because it does not ask. `omega code-worker` and `omega run` go on without an answer and say so on standard error.

Upgrade: without such a file there is nothing to do. With one, a step that it denies can be refused in these programs now, also in a script.

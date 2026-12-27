---
"@omega/cli": minor
---

Changed: a chat without a terminal says on stderr what it waits for when it takes long, as it does at a terminal: after a minute and then every two minutes. A program that starts `omega chat --json` or `-p` can tell a long wait from a chat that hangs. What stdout holds and the exit code are the same. At a terminal the first line of `-p` also says that Ctrl+C ends Omega, and names the command that goes on with the chat, with the options that protect or limit it.

Upgrade: stderr of `omega chat` can hold these lines now also when nothing went wrong. Look at the exit code, not at whether stderr is empty. Windows PowerShell 5.1 with `$ErrorActionPreference = "Stop"` ends a script at the first line on stderr as soon as stderr is redirected, with `2>&1`, `2>file` or `2>$null`. There, leave the redirect out, set `$ErrorActionPreference = "Continue"` around the call and read `$LASTEXITCODE`, or let cmd do it: `cmd /c "omega chat --json -p ""your question"" 2>nul"`. PowerShell 7 needs no change.

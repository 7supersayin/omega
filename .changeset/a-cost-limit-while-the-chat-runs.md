---
"@omega/cli": minor
---

Added: `/budget` in a chat. `/budget` shows the cost limit, what is used and what is left; `/budget 10` sets the limit to $10, also in a chat that was started without `--max-budget-usd`. What was used since you opened Omega is in it, also before a `/new`; the next start counts from zero. The chat says once when 80% of the limit is used. At its limit a chat in a terminal stays open now, and the message names the command that raises it. `/cost` shows the limit too. The limit never changes by itself, and the lines of a script can lower it but not raise it. `/cd`, `/restart` and the commands that go on with a chat take the limit you set along. `/cd` takes the model along that you chose with `/model`.

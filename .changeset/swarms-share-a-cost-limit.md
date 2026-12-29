---
"@omega/cli": minor
---

Changed: with `--max-budget-usd` or `/budget` a second swarm no longer waits for the first one. All of them share the limit: before a call of an agent goes out, the most that it can cost is set aside, so that swarms side by side do not spend more than the limit together. A call that does not fit waits, and one that no longer fits at all is not sent; the board then says that the cost limit is reached.

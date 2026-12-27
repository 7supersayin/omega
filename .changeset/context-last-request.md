---
"@omega/cli": patch
---

Fixed: `/context` shows how large the last answered request to the model really was, with recalled memory, and how many of the chat's tools it carried. Before, it counted every tool and left recalled memory out. `/context --json` has the new field `budget.lastRequest`.

---
"@omega/cli": minor
---

Added: a price that you name for a model counts in the chat. After `omega models add <model> --provider <provider> --input-price 1 --output-price 4`, `/cost` shows dollars for that model, and `--max-budget-usd` and `/budget` hold it. A list price that Omega knows goes first. Only your own list of models counts, not the one of a project. The refusal of a cost limit for a model without a known price names this command.

---
"@omega/core": patch
"@omega/cli": patch
---

Fixed: `omega chat` and `omega society run` count a Claude call that ran in fast mode at Anthropic's fast mode price, which is twice the standard price. With `/fast on`, `/cost`, `--cost-budget-usd` and `--max-budget-usd` counted half of what the call cost. A call that Anthropic served at standard speed still counts at the standard price. A chat with a cost limit and `/fast on` now stops after fewer calls, because each call counts for what it costs.

Added: `claude-fable-5-2` and `claude-mythos-5-2` have a built-in price.

Added: the reasoning of a model behind an OpenAI-compatible Chat Completions route streams as `model.stream.reasoning` events while it arrives. Before, it came only with the finished answer.

Fixed: text with half of an emoji, left when a long text is cut, no longer makes PostgreSQL refuse a workflow store value or a promotion decision, and no longer goes out in a request to an OpenAI, Anthropic or OpenAI-compatible model. It becomes U+FFFD, and so does a NUL character in such a request or decision.

Fixed: `omega society run --cost-budget-usd` and the cost shown while you type use the price you gave in `models.json` for a model on a server you added, also when Omega lists a model of the same name.

Added: `@omega/core` exports `modelResponseServiceTier`, the service tier or speed that an answer says served it.

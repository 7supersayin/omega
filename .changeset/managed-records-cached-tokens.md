---
"@omega/core": minor
---

Added: the record of a managed model call says how much of its input was cached. `ManagedModelUsageRecord` and `ManagedModelSpendSettlement` have three new optional fields, `cacheReadInputTokens`, `cacheWriteInputTokens` and `cacheWrite1hInputTokens`, filled from what the provider reported. Before, the record kept only the whole input count, so a host that priced from it charged every cached token at the full input rate. The fields are parts of `inputTokens` and are never added to it or to `totalTokens`. They are left out when the provider reports no cached tokens or reports more than the input. The settlement a spend ledger passes to `onSettle` has the same counts as `cachedInput`. The cost Omega settles already used the cache rates and does not change.

Upgrade: nothing to do. The fields are new and optional, and records written before stay as they are. To use them, price them at the provider's cache rates and only the rest of `inputTokens` at the input rate.

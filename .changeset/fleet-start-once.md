---
"@omega/sdk": minor
"@omega/cli": minor
"@omega/agent-server": minor
---

Changed: `FleetClient` in `@omega/sdk`, the Python client and `omega fleet invoke` give each start a random `Idempotency-Key` of its own when you give none. When the answer to a start gets lost, they ask again with the same key, so on a server that keeps such keys, for example `omega serve`, the work starts once and you get its run. A start on an agent route of a Console is not asked for again. A request that may have been carried out already is not sent to another route of the server any more. After a lost connection, each wait before a new attempt is now twice as long as the one before.

Upgrade: nothing to change. A key that you set is used as before.

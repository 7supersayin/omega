---
"@omega/cli": minor
"@omega/studio-protocol": minor
"@omega/studio": minor
---

Fixed: when an agent asks another agent, Studio counts what the other one used. The line under the answer says it after the turn's own numbers ("with asked agents: 4 model calls, 2737 tokens, $0.0099"), and Monitor's tokens, cost and models include it. `omega runs cost` and `omega runs stats` count it too, also for `--budget`. Before, the calls of asked agents were in no total, so the shown cost was too low.

New: `GET /studio/v1/runs/{runId}/totals` and a conversation's totals have an optional `asked` with the runs, calls, tokens and cost of the agents that were asked, at any depth. The numbers beside it are still the run's own.

Upgrade: `studioRunModelGroups` in `@omega/studio-protocol` also reads the optional `asked` of a run's totals. Totals without it give the same groups as before, and a call needs no change. If you want the run's own models only, pass `{ byModel: totals.byModel }`.

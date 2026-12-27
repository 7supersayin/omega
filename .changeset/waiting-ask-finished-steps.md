---
"@omega/core": patch
"@omega/cli": patch
---

Fixed: an agent asked with `ask_agent` that waits for a person's approval no longer runs the earlier calls of the same reply a second time once the approval is there. Its model reads their first results. They are saved with the wait: secrets masked, unless `redactToolResultSecrets` is `false`, and what a guardrail redacted or withheld as the model read it. A wait can hold 256 KiB in all. What does not fit is left out, the largest first: artifacts and media the model did not read and the text of memories and learning items the call wrote with any field your own store added, then whole results with what their guardrails found. A call whose result is left out is not run again: its model reads which one it is, unless the agent's own journal has its result. The same goes for a call that may already have run in a wait that an earlier version saved.

Upgrade: nothing to do. An `@omega/core` run that is waiting at an ask still goes on after the update.
